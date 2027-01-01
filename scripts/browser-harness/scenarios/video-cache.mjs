import { openReaderSettings } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import { artifactDir, attachPage, createWorkerSession, screenshot, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const out = artifactDir("scenarios/video-cache");
const video = "https://www.bilibili.com/video/BV1mAam6tEL8/?biliscript_reader=1";

async function offline({ cdp, sessionId }) {
  cdp.on("Fetch.requestPaused", ({ request, requestId }, id) => {
    if ((id ?? null) !== (sessionId ?? null)) return;
    if (request.url !== video) {
      return cdp.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }, sessionId);
    }
    const html = '<!doctype html><meta charset="utf-8"><title>存储测试</title><div class="bpx-player-container"></div>';
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, body: Buffer.from(html).toString("base64"),
      responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }]
    }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }, sessionId);
}

async function click(cdp, selector) {
  const point = await waitFor(selector, () => cdp.evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled || document.body.dataset.biliscriptReaderMode !== "1") return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(resolve));
    const r = el.getBoundingClientRect();
    const x = r.left + r.width/2, y = r.top + r.height/2;
    return r.width && r.height && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

await withBrowser({}, async ctx => {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await offline({ cdp });
  const worker = createWorkerSession({ browser: ctx.browser, pageCdp: cdp, onReconnect: offline });
  assert.ok(await worker.ensureAlive());
  ctx.cdps.push(worker.handle.cdp);
  const url = await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({ autoGenerateOverview: false, asrAutoFallback: "manual" });
    return chrome.runtime.getURL("onboarding.html");
  })()`);
  const openExtension = async () => {
    await cdp.send("Page.navigate", { url });
    await waitFor("扩展页", () => cdp.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`));
  };
  const rpc = async (op, args = {}) => {
    const res = await cdp.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: "subtitle-cache", op, ...args })})`);
    assert.equal(res?.ok, true, op);
    return res;
  };
  await openExtension();
  const clip = { bvid: "BV1mAam6tEL8", cid: "100" };
  const items = [{ from: 1, to: 2, content: "本地字幕" }];
  await rpc("put-raw", { ...clip, kind: "manual-cc", trackKey: "id_zh", items });
  await rpc("put-raw", { ...clip, kind: "srt", trackKey: "id_srt-import", items });
  await rpc("put-raw", { ...clip, kind: "ocr", trackKey: "id_ocr-edited", edited: true, items });
  await rpc("put-conversation", { conversation: {
    id: "test_chat", updatedAt: 1000, messages: [{ role: "user", content: "测试会话".repeat(200) }]
  } });
  await rpc("put-chat-image", { chatImage: {
    id: "txt_file", conversationId: "test_chat", mime: "text/plain", kind: "text", data: "YWJj".repeat(1024)
  } });
  const usage = () => cdp.evaluate(`["conversationUsage", "chatAttachmentsUsage", "videoCacheUsage"]
    .map(id => document.getElementById(id)?.textContent)`);
  try {
    await cdp.send("Page.navigate", { url: video });
    await openReaderSettings(cdp);
    await click(cdp, "#openSystemHubBtn");
    await waitFor("读取占用", async () => (await usage())[1] === "3.0 KB");
    const before = await usage();
    assert.match(before[0], /KB$/);
    assert.match(before[2], /KB \/ 150 MB$/);
    await screenshot(cdp, path.join(out, "usage.png"));
    await click(cdp, "#clearVideoCacheBtn");
    await click(cdp, ".confirm-dialog-cancel");
    assert.deepEqual(await usage(), before);
    await click(cdp, "#clearVideoCacheBtn");
    await waitFor("清空确认弹窗", () => cdp.evaluate(`(async () => {
      const dialog = document.querySelector(".confirm-dialog");
      if (!dialog) return false;
      await Promise.allSettled(dialog.parentElement.getAnimations({ subtree: true }).map(a => a.finished));
      return dialog.textContent.includes("手动校对");
    })()`));
    await screenshot(cdp, path.join(out, "confirmation.png"));
    await click(cdp, ".confirm-dialog-confirm");
    await waitFor("清空缓存", async () => (await usage())[2] === "0 MB / 150 MB");
    const after = await usage();
    assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
    await openExtension();
    const { page } = await rpc("get-page", clip);
    const tracks = Object.keys(page.rawTracks).sort();
    assert.deepEqual(tracks, ["id_ocr-edited", "id_srt-import"]);
    assert.equal((await rpc("get-chat-attachments-usage")).usage.totalBytes, 3072);
    assert.equal((await rpc("get-conversation", { id: "test_chat" })).conversation.messages.length, 1);
    await writeEvidence(out, { before, after, tracks, browser: ctx.browser.version.Browser });
  } catch (error) {
    await screenshot(cdp, path.join(out, "failed.png"));
    throw error;
  }
});
