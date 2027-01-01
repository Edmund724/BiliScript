import { openReaderSettings } from "../reader-actions.mjs";
import assert from "node:assert/strict";
import { readFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import {
  CDP, artifactDir, attachPage, createWorkerSession, listTargets, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const output = artifactDir("scenarios/help-feedback");
const video = "https://www.bilibili.com/video/BV1mAam6tEL8/?biliscript_reader=1";
const host = 'body[data-biliscript-reader-mode="1"] #biliscript-reading-view.open ';
const marker = "excluded-response-text";

async function offline({ cdp, sessionId }) {
  cdp.on("Fetch.requestPaused", ({ request, requestId }, source) => {
    if ((source ?? null) !== (sessionId ?? null)) return;
    const html = request.url === video;
    const update = new URL(request.url).hostname === "api.github.com";
    const body = html ? '<!doctype html><meta charset="utf-8"><div class="bpx-player-container"></div>'
      : JSON.stringify({ code: 0, data: {}, message: marker });
    return cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: update ? 503 : 200,
      responseHeaders: [{ name: "Content-Type", value: html ? "text/html" : "application/json" }],
      body: Buffer.from(body).toString("base64")
    }, sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }, { urlPattern: "http://*" }] }, sessionId);
}

async function click(page, selector) {
  const point = await waitFor("命中 " + selector, () => page.evaluate(`(async () => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.disabled || !element.getClientRects().length) return null;
    element.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(requestAnimationFrame);
    const box = element.getBoundingClientRect();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await new Promise(requestAnimationFrame);
    return box.width && box.height && element.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`));
  await page.send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
  await page.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await page.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function openPage(ctx, url) {
  await waitFor("打开 " + url, async () => (await listTargets(ctx.browser.port)).some(t => t.url === url));
  const page = await attachPage(ctx.browser);
  ctx.cdps.push(page.cdp);
  assert.equal(page.target.url, url);
  return page.cdp;
}

async function ready(page) {
  await waitFor("读取诊断摘要", () => page.evaluate('document.querySelector("#enabled")?.disabled === false'));
}

await withBrowser({}, async ctx => {
  const { browser } = ctx;
  const { cdp } = await attachPage(browser);
  ctx.cdps = [cdp];
  await offline({ cdp });
  const worker = createWorkerSession({ browser, pageCdp: cdp, onReconnect: offline });
  const handle = await worker.connect();
  ctx.cdps.push(handle.cdp);
  await offline(handle);
  const base = await worker.evaluate(`(async () => {
    await chrome.storage.sync.set({ autoGenerateOverview: false, asrAutoFallback: "manual" });
    return chrome.runtime.getURL("");
  })()`);
  await cdp.send("Page.navigate", { url: video });
  await openReaderSettings(cdp);
  await click(cdp, host + "#openAboutSettingsBtn");
  await click(cdp, host + "#aboutCheckUpdateBtn");
  await waitFor("更新检查失败", () => cdp.evaluate('!document.querySelector("#aboutUpdateFeedback").hidden && !document.querySelector("#aboutCheckUpdateBtn").disabled'));
  await click(cdp, host + "#aboutLicenseToggle");
  await click(cdp, host + "#openThirdPartyNoticesBtn");
  const notices = await openPage(ctx, base + "third-party-notices.txt");
  await waitFor("读取离线声明", () => notices.evaluate('document.body.innerText.includes("haixiong1997") && /mediabunny/i.test(document.body.innerText)'));
  await cdp.send("Page.bringToFront");
  await click(cdp, host + "#biliscript-reading-settings-back-btn");
  await click(cdp, host + "#biliscriptSettingsSearchBtn");
  await click(cdp, host + "#biliscriptSettingsSearchInput");
  await cdp.send("Input.insertText", { text: "反馈邮箱" });
  await click(cdp, host + '[data-search-result-id="feedback.open"]');
  await click(cdp, host + "#openFeedbackBtn");
  const page = await openPage(ctx, base + "entry/feedback.html");
  await ready(page);
  await waitFor("本地故障", () => page.evaluate('document.querySelector("#summary").textContent.includes("检查更新")'));
  assert.equal(await page.evaluate('document.querySelector("#include").checked && document.querySelector("#enabled").checked'), true);
  assert.equal(await page.evaluate('document.querySelector("#address").textContent'), "biliscript@163.com");
  assert.equal(await page.evaluate('document.querySelector("#video-comments").href'), "https://www.bilibili.com/video/BV1zwWh61E8D");
  assert.equal(await page.evaluate('document.querySelector("#issues").href'), "https://github.com/Edmund724/BiliScript/issues");
  assert.ok(await page.evaluate('Boolean(document.querySelector("#video-comments").compareDocumentPosition(document.querySelector("#issues")) & Node.DOCUMENT_POSITION_FOLLOWING)'));
  assert.ok(await page.evaluate('Boolean(document.querySelector("#issues").compareDocumentPosition(document.querySelector("#email-title")) & Node.DOCUMENT_POSITION_FOLLOWING)'));
  await click(page, "#include");
  assert.equal(await page.evaluate('document.querySelector("#include").checked'), false);
  await click(page, "#include");
  await click(page, "#history summary");
  const history = await waitFor("展开日志预览", () => page.evaluate('document.querySelector("#records").textContent'));
  assert.match(history, /检查更新/);
  assert.doesNotMatch(history, new RegExp(marker + "|BV1mAam6tEL8|https?://"));
  await screenshot(page, path.join(output, "feedback.png"));
  const downloadPath = await mkdtemp(path.join(output, "export-"));
  const root = await CDP.connect(browser.version.webSocketDebuggerUrl);
  ctx.cdps.push(root);
  let download;
  root.on("Browser.downloadProgress", event => { download = event; });
  await root.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath, eventsEnabled: true });
  await click(page, "#export");
  await waitFor("完成日志下载", () => download?.state === "completed");
  const saved = await readFile(path.join(downloadPath, download.guid), "utf8");
  assert.ok(saved.replaceAll("\r\n", "\n").includes(history.trim()));
  await click(page, "#clear");
  await click(page, "#cancel-change");
  assert.equal(await page.evaluate('document.querySelector("#records").textContent'), history);
  await click(page, "#clear");
  await click(page, "#confirm-change");
  await waitFor("仅清空日志", () => page.evaluate('document.querySelector("#export").disabled && document.querySelector("#enabled").checked && document.querySelector("#confirm").hidden'));
  await cdp.send("Page.bringToFront");
  await click(cdp, host + "#openAboutSettingsBtn");
  await click(cdp, host + "#aboutCheckUpdateBtn");
  await page.send("Page.bringToFront");
  await waitFor("清空后继续记录", () => page.evaluate('!document.querySelector("#export").disabled'));
  await click(page, "#enabled");
  await click(page, "#confirm-change");
  await waitFor("关闭并清空", () => page.evaluate('!document.querySelector("#enabled").checked && document.querySelector("#confirm").hidden && document.querySelector("#export").disabled'));
  const loaded = new Promise(resolve => page.on("Page.loadEventFired", resolve));
  await page.send("Page.reload");
  await loaded;
  await ready(page);
  assert.equal(await page.evaluate('document.querySelector("#enabled").checked'), false);
  assert.equal(await page.evaluate('document.querySelector("#export").disabled'), true);
  await writeEvidence(output, { offlineNotices: true, search: true, exportMatchesPreview: true, persistedDisabled: true });
});
