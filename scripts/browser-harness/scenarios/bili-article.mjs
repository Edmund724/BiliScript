#!/usr/bin/env node
import path from "node:path";
import {
  CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir("scenarios/bili-article");
const checks = [];
const pageUrl = "https://www.bilibili.com/read/cv123";
const imageUrl = "https://i0.hdslb.com/bfs/article/lesson.jpg";
const calls = [];
const requests = [];
const errors = [];

function check(name, ok) {
  checks.push({ name, ok: Boolean(ok) });
  log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) throw new Error(name);
}

async function attach(ctx, url) {
  const target = await waitFor(url, async () => {
    const list = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
    return list.find(item => item.url === url);
  });
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  ctx.cdps.push(cdp);
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => errors.push(exceptionDetails.text));
  await cdp.send("Runtime.enable");
  return cdp;
}

function respond(cdp, requestId, type, body, sessionId) {
  return cdp.send("Fetch.fulfillRequest", {
    requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: type + "; charset=utf-8" }],
    body: Buffer.from(body).toString("base64")
  }, sessionId);
}

async function serve(cdp, sessionId) {
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.hostname === "api.openai.com") {
      requests.push(request.postData || "");
      const data = { choices: [{ index: 0, delta: { content: "已核对勘误" }, finish_reason: "stop" }] };
      return respond(cdp, requestId, "text/event-stream", "data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n", sessionId);
    }
    calls.push(url.pathname);
    const latest = url.searchParams.get("mode") === "2";
    const data = url.pathname === "/x/article/view"
      ? { id: 123, title: "新版教程", type: 0, author: { name: "作者" },
          content: `<p>原始操作说明</p><img data-src="${imageUrl}">` }
      : { replies: latest ? [{ rpid: 6, ctime: 1700000000, content: { message: "新版已改用第二种方法" } }] : [] };
    return respond(cdp, requestId, "application/json", JSON.stringify({ code: 0, data }), sessionId);
  });
  await cdp.send("Fetch.enable", { patterns: [
    { urlPattern: "https://api.openai.com/*" }, { urlPattern: "https://api.bilibili.com/*" }
  ] }, sessionId);
}

const inside = expression => `(() => {
  const frame = document.querySelector("iframe");
  const d = frame?.contentDocument;
  if (d?.body?.dataset.biliscriptReaderMode !== "1") return null;
  return ${expression};
})()`;

async function click(panel, selector, label = "") {
  const point = await waitFor(label || selector, () => panel.evaluate(inside(`(() => {
    const el = [...d.querySelectorAll(${JSON.stringify(selector)})].find(node =>
      !node.disabled && node.textContent.includes(${JSON.stringify(label)}));
    if (!el) return null;
    const r = el.getBoundingClientRect(), f = frame.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return r.width && r.height && el.contains(d.elementFromPoint(x,y)) &&
      document.elementFromPoint(x+f.x,y+f.y) === frame ? {x:x+f.x,y:y+f.y} : null;
  })()`)));
  await panel.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
  await panel.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

try {
  await withBrowser({ muted: true }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    const worker = createWorkerSession({
      pageCdp: cdp, browser: ctx.browser, onReconnect: handle => serve(handle.cdp, handle.sessionId)
    });
    await worker.ensureAlive();
    ctx.cdps = [cdp, worker.handle.cdp];
    const contexts = [];
    cdp.on("Runtime.executionContextCreated", ({ context }) => contexts.push(context));
    cdp.on("Fetch.requestPaused", ({ requestId }) =>
      respond(cdp, requestId, "text/html", "<!doctype html><title>新版教程</title><article>PAGE_PLACEHOLDER</article>"));
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: pageUrl + "*" }] });
    await cdp.send("Page.navigate", { url: pageUrl });
    await waitFor("专栏标签页", () => cdp.evaluate('document.title === "新版教程"'));
    await worker.evaluate(`chrome.storage.sync.set({ webSearchEnabled:false, aiProviders: [{
      id:"article-test", presetId:"custom", name:"本地测试", baseUrl:"https://api.openai.com/v1",
      enabled:true, requiresKey:false, protocol:"openai", models:["article"]
    }], defaultAiModel:"article-test::article" })`);
    const id = await worker.evaluate("chrome.runtime.id");
    const tabId = await worker.evaluate(`chrome.tabs.query({active:true,currentWindow:true}).then(t => t[0].id)`);
    await worker.evaluate(`chrome.scripting.executeScript({target:{tabId:${tabId}},func:()=>true})`);
    const context = await waitFor("扩展隔离环境", () => contexts.find(item => item.origin.includes(id)));
    const openGeneral = () => cdp.send("Runtime.evaluate", {
      expression: 'chrome.runtime.sendMessage({type:"open-general-chat"})', contextId: context.id,
      userGesture: true, awaitPromise: true, returnByValue: true
    });
    const { result } = await openGeneral();
    check("专栏页打开原生侧栏", result?.value?.ok);
    const panel = await attach(ctx, `chrome-extension://${id}/side-panel.html?general=1&tabId=${tabId}`);
    await panel.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 760, deviceScaleFactor: 1, mobile: false });
    try {
      const offscreen = await attach(ctx, `chrome-extension://${id}/entry/offscreen.html`);
      await serve(offscreen);
      await click(panel, ".general-page-label", "伴读本文和评论");
      await waitFor("附上专栏", () => panel.evaluate(inside('d.querySelector(".general-page-label")?.textContent.includes("新版教程")')));
      check("确认发送前不读取正文、不请求模型", !calls.length && !requests.length);
      await click(panel, "#biliscript-reading-chat-input");
      await panel.send("Input.insertText", { text: "总结本文和最新评论" });
      await screenshot(panel, path.join(out, "draft.png"));
      await click(panel, ".chat-send-btn");
      await waitFor("图文回答", () => panel.evaluate(inside('d.body.innerText.includes("已核对勘误")')));
      check("模型收到原文、配图和最新修正", requests.length === 1 && requests[0].includes("原始操作说明") &&
        requests[0].includes(imageUrl) && requests[0].includes("新版已改用第二种方法") && !requests[0].includes("PAGE_PLACEHOLDER"));
      check("模型未收到本机保存的来源链接", !requests[0].includes(pageUrl));
      check("没有读取视频和字幕", calls.every(p => p === "/x/article/view" || p === "/x/v2/reply/main"));
      check("无脚本异常", errors.length === 0);
      await waitFor("图文读取提示退出", () => panel.evaluate(inside('!d.body.innerText.includes("正在读取 B 站图文")')));
      await screenshot(panel, path.join(out, "article.png"));
      const other = await worker.evaluate('chrome.tabs.create({active:true,url:"about:blank"})');
      await waitFor("切页后通用对话收起", () => panel.evaluate("document.hidden"));
      const options = await worker.evaluate(`chrome.sidePanel.getOptions({tabId:${other.id}})`);
      check("默认仅在打开通用对话的标签页显示", !options.enabled);
      await worker.evaluate(`chrome.tabs.update(${tabId},{active:true})`);
      await waitFor("切回专栏恢复对话", () => panel.evaluate("!document.hidden"));
      check("切页后保留原会话", await panel.evaluate(inside('d.body.innerText.includes("已核对勘误")')));
      const targets = async () => (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
      const background = (await targets()).find(t => t.type === "service_worker" && t.url === worker.handle.url);
      worker.handle.cdp.close();
      await cdp.send("Target.closeTarget", { targetId: background.id });
      await waitFor("通用对话后台退出", async () => !(await targets()).some(t => t.id === background.id));
      await panel.evaluate('chrome.storage.sync.set({generalChatMode:"off"})');
      await waitFor("关闭通用对话后撤下已打开的侧栏", () =>
        worker.evaluate(`chrome.sidePanel.getOptions({tabId:${tabId}}).then(o=>!o.enabled)`), { timeoutMs: 5000 });
      const disabled = await openGeneral();
      check("关闭后无法通过网页入口重新打开", disabled.result.value?.ok === false && disabled.result.value.error.includes("已关闭"));
      await worker.evaluate('chrome.storage.sync.set({generalChatMode:"window"})');
      await waitFor("启用窗口级通用对话", () => worker.evaluate('chrome.sidePanel.getOptions({}).then(o=>o.enabled)'));
      check("同一标签页重新开启通用对话", (await openGeneral()).result.value?.ok);
      const shared = await attach(ctx, `chrome-extension://${id}/side-panel.html?general=1`);
      await waitFor("重新加载原标签页对话", () => shared.evaluate("!document.hidden && !!window.biliscriptGeneralPanel"));
      await worker.evaluate(`chrome.tabs.update(${other.id},{active:true})`);
      await waitFor("切换到普通标签页后窗口级侧栏保持显示", () => shared.evaluate(`
        chrome.extension.getViews().some(view => !view.document.hidden &&
          (view.biliscriptGeneralPanel?.currentTab() === ${other.id} || !!view.document.querySelector(".general-chat-start")))
      `), { timeoutMs: 5000 });
    } catch (error) {
      await screenshot(panel, path.join(out, "failure.png")).catch(() => {});
      throw error;
    }
  });
} finally {
  await writeEvidence(out, { checks, calls, errors, modelRequests: requests.length });
}
