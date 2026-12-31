import assert from "node:assert/strict";
import { artifactDir, attachPage, createWorkerSession, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const url = "https://www.bilibili.com/video/BV1mAam6tEL8/?biliscript_reader=1";
const html = `<!doctype html><meta charset="utf-8"><title>批量总结播放测试</title>
  <div class="bpx-player-container"><video width="640" height="360" muted></video></div>
  <script>
    const frame = document.createElement("canvas");
    const stream = frame.captureStream(0);
    function playVideo(video) {
      video.muted = true;
      video.srcObject = stream;
      frame.getContext("2d").fillRect(0, 0, 30, 30);
      stream.getVideoTracks()[0].requestFrame();
      return video.play();
    }
  </script>`;

async function click(cdp, selector) {
  let previous;
  const point = await waitFor(selector, async () => {
    const next = await cdp.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return rect.width && rect.height && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    const stable = next && next.x === previous?.x && next.y === previous?.y;
    previous = next;
    return stable && next;
  });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

const evidence = await withBrowser({}, async (ctx) => {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const worker = createWorkerSession({
    browser: ctx.browser,
    pageCdp: cdp,
    onReconnect: async (handle) => {
      ctx.cdps.push(handle.cdp);
      await handle.cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.bilibili.com/*" }] }, handle.sessionId);
    }
  });
  assert.ok(await worker.ensureAlive());
  await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
  cdp.on("Fetch.requestPaused", ({ requestId }) => cdp.send("Fetch.fulfillRequest", {
    requestId, responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
    body: Buffer.from(html).toString("base64")
  }));
  await cdp.send("Page.navigate", { url });
  await click(cdp, "#biliscript-reading-tab-chat");
  await click(cdp, "#biliscript-reading-chat-more-btn");
  await click(cdp, "#biliscript-reading-chat-batch-btn");
  await cdp.evaluate("playVideo(document.querySelector('video'))");
  assert.equal(await cdp.evaluate("document.querySelector('video').paused"), false);
  await click(cdp, '[data-batch-form-action="start"]');
  const started = await waitFor("批次启动并暂停主视频", () => cdp.evaluate(`
    document.querySelector(".chat-batch-bar")?.dataset.state === "running" && document.querySelector("video").paused
  `));

  await cdp.send("Target.createTarget", { url: "about:blank" });
  await waitFor("视频页进入后台", () => cdp.evaluate("document.hidden"));
  const switched = await cdp.evaluate(`(async () => {
    history.pushState({}, "", "/video/BV1FyHn6JE86/?biliscript_reader=1");
    const video = document.createElement("video");
    document.querySelector("video").replaceWith(video);
    const paused = new Promise(resolve => video.addEventListener("pause", resolve, { once: true }));
    void playVideo(video).catch(() => {});
    await paused;
    return document.hidden && video.paused && document.querySelector(".chat-batch-bar").dataset.state === "running";
  })()`, { timeoutMs: 5000 });
  assert.equal(switched, true);
  await cdp.send("Page.bringToFront");
  await click(cdp, '[data-batch-bar-action="stop"]');
  const resumed = await cdp.evaluate(`(async () => {
    const video = document.querySelector("video");
    await playVideo(video);
    const playing = !video.paused;
    video.pause();
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    return playing && document.querySelector(".chat-batch-bar").dataset.state === "stopped";
  })()`);
  assert.equal(resumed, true);
  const retryTarget = "https://www.bilibili.com/video/BV1FyHn6JE86/?p=2";
  const retryPlan = {
    config: { prompt: "测试总结", maxCount: 2, stopBvid: null, existingSummaryPolicy: "skip", skipNoSubtitle: true },
    items: [
      { videoKey: "bilibili:BV1mAam6tEL8:p1", bvid: "BV1mAam6tEL8", pageIndex: 1, url, title: "第一集", outcome: "failed" },
      { videoKey: "bilibili:BV1FyHn6JE86:p2", bvid: "BV1FyHn6JE86", pageIndex: 2, url: retryTarget, title: "第二集", outcome: "failed" }
    ],
    indices: [1]
  };
  const staged = await worker.evaluate(`(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://www.bilibili.com/video/*" });
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: plan => chrome.runtime.sendMessage({ type: "batch-retry", action: "stage", plan }),
      args: [${JSON.stringify(retryPlan)}]
    });
    return result.result?.ok;
  })()`);
  assert.equal(staged, true);
  await cdp.send("Page.navigate", { url: retryTarget });
  const retryRunning = () => cdp.evaluate(`
    document.body?.dataset.biliscriptReaderMode === "1" &&
    document.querySelector(".chat-batch-bar")?.dataset.state === "running" &&
    document.querySelector(".chat-batch-bar").textContent.includes("重试剩余 1 项")
  `).catch(() => false);
  const transferred = await waitFor("换页后恢复指定分 P 的重试", retryRunning);
  await click(cdp, '[data-batch-bar-action="stop"]');
  await click(cdp, '[data-batch-retry="0"]');
  await click(cdp, '.confirm-dialog-cancel');
  await click(cdp, '[data-batch-retry="0"]');
  await click(cdp, '.confirm-dialog-confirm');
  const retried = await waitFor("点击单项重试后只切回目标集", async () =>
    await retryRunning() && await cdp.evaluate("location.pathname === '/video/BV1mAam6tEL8/'").catch(() => false));
  await click(cdp, '[data-batch-bar-action="stop"]');
  await click(cdp, '[data-batch-retry="all"]');
  await click(cdp, '.confirm-dialog-confirm');
  await waitFor("批量重试保留两条失败记录", () =>
    cdp.evaluate('document.querySelector(".chat-batch-bar").textContent.includes("重试剩余 2 项")'));
  await click(cdp, '[data-batch-bar-action="stop"]');
  await click(cdp, '[data-batch-bar-action="dismiss"]');
  assert.equal(await cdp.evaluate('document.querySelector(".chat-batch-bar").hidden'), true);
  return { started, switched, resumed, transferred, retried };
});
await writeEvidence(artifactDir("scenarios/batch-summary"), evidence);
