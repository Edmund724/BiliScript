import assert from "node:assert/strict";
import { attachPage, createWorkerSession, waitFor, withBrowser } from "../harness.mjs";

const url = "https://www.bilibili.com/list/watchlater?bvid=BV17x411w7KC&oid=170001";
const player = `<!doctype html>
<style>
  .bpx-player-container { position: relative; width: 960px; height: 540px; }
  .bpx-player-ending-wrap { position: absolute; inset: 0; z-index: 55; }
</style>
<div id="bilibili-player">
  <div class="bpx-player-container">
    <div class="bpx-player-video-area">
      <video preload="none"></video>
      <div class="bpx-player-ending-wrap" data-select="1"></div>
    </div>
  </div>
</div>`;

await withBrowser({}, async (ctx) => {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
  await worker.connect();
  ctx.cdps.push(worker.handle.cdp);
  await worker.evaluate("chrome.storage.sync.set({ autoOpenReader: false, enableWatchLaterRemoveButton: true })");
  await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
  cdp.on("Fetch.requestPaused", ({ requestId }) => cdp.send("Fetch.fulfillRequest", {
    requestId,
    responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
    body: Buffer.from(player).toString("base64")
  }));
  await cdp.send("Page.navigate", { url });
  await waitFor("悬浮按钮挂载", () => cdp.evaluate(`
    !!document.querySelector(".biliscript-player-ai-wrap") && !!document.querySelector(".biliscript-watchlater-remove-wrap")
  `));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 480, y: 270 });
  await waitFor("片尾悬浮按钮显示", () => cdp.evaluate(`
    [".biliscript-player-ai-wrap", ".biliscript-watchlater-remove-wrap"]
      .every(selector => getComputedStyle(document.querySelector(selector)).opacity === "1")
  `));
  const hits = await cdp.evaluate(`
    ["biliscript-player-ai-quick-action", "biliscript-watchlater-remove-btn"].map(id => {
      const button = document.getElementById(id);
      const { x, y, width, height } = button.getBoundingClientRect();
      const stack = document.elementsFromPoint(x + width / 2, y + height / 2);
      return {
        id,
        overEnding: stack.includes(document.querySelector(".bpx-player-ending-wrap")),
        clickable: width > 0 && height > 0 && !button.disabled && button.contains(stack[0])
      };
    })
  `);
  console.log(hits);
  assert.ok(hits.every(hit => hit.overEnding && hit.clickable), "片尾推荐显示时，总结和删除按钮中心应可点击");
});
