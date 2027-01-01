#!/usr/bin/env node
import path from "node:path";
import { readFileSync } from "node:fs";
import { checkBrowserOperations } from "../browser-operations.mjs";
import {
  CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, watchPage, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "general-chat"));
const segmentsOnly = process.argv.includes("--segments");
const checks = [];
const errors = [];
const requests = [];
let browserRequests = 0;
const compactionRequests = { calls: [], summaries: [] };
const source = "https://api.deepseek.com/reading?private=page-secret#part";
const html = `<!doctype html><meta charset="utf-8"><title>海洋观察</title>
  <div>UNWANTED_SHORTCUTS</div>
  <div class="pb-[var(--x-cookie-banner-clearance)] xl:[--x-sidebar-wide:1]">
  <nav>UNWANTED_NAV</nav><article><h1>海水盐度</h1>
  <p id="article">LATEST_SAMPLE_01 海水中的盐分来自岩石风化，也随洋流、海水蒸发量和降水变化。</p>
  <div class="site-sidebar">UNWANTED_SIDEBAR</div><div class="cookie-banner">UNWANTED_BANNER</div>
  <div class="advertisement">UNWANTED_AD</div><form><textarea>PRIVATE_DRAFT</textarea></form>
  <div contenteditable="true">UNSENT_POST</div>
  <p style="margin-top:120vh">ARTICLE_END</p></article></div>`;

function check(name, ok) {
  checks.push({ name, ok: Boolean(ok) });
  log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) throw new Error(name);
}

async function attach(ctx, suffix) {
  const target = await waitFor(suffix, async () => {
    const all = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
    return all.find(t => t.url.endsWith(suffix));
  });
  const cdp = await CDP.connect(target.webSocketDebuggerUrl);
  ctx.cdps.push(cdp);
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
    errors.push(exceptionDetails.exception?.description || exceptionDetails.text);
  });
  await cdp.send("Runtime.enable");
  return cdp;
}

const child = expression => `(() => {
  const d = document.querySelector("iframe")?.contentDocument;
  if (!d) return null;
  const input = d.querySelector("#biliscript-reading-chat-input");
  return (${expression});
})()`;

async function click(cdp, selector, label = "") {
  const point = await waitFor("命中 " + (label || selector), () => cdp.evaluate(child(`(() => {
    if (d.body?.dataset.biliscriptReaderMode !== "1") return null;
    const el = [...d.querySelectorAll(${JSON.stringify(selector)})].find(node =>
      !node.disabled && node.textContent.includes(${JSON.stringify(label)}));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const frame = document.querySelector("iframe");
    const offset = frame.getBoundingClientRect();
    const px = x + offset.x, py = y + offset.y;
    return r.width && r.height && el.contains(d.elementFromPoint(x,y)) &&
      document.elementFromPoint(px,py) === frame ? {x: px, y: py} : null;
  })()`)), { timeoutMs: 8000 });
  await clickPoint(cdp, point);
}

async function clickPoint(cdp, point) {
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

async function checkMicrophone(ctx, panel) {
  const mic = ".chat-dictate";
  const grantPath = "/entry/permission-grant.html?microphone=1";
  const origin = await panel.evaluate("location.origin");
  const idle = () => panel.evaluate(child('!input.readOnly && !d.querySelector("[data-dictating]")'));
  const closed = () => panel.evaluate(`chrome.tabs.query({}).then(tabs => !tabs.some(tab => tab.url?.endsWith("${grantPath}")))`);
  const setPermission = (origin, setting) => panel.send("Browser.setPermission", { permission: { name: "microphone" }, origin, setting });
  async function grantWindow() {
    await waitFor("为扩展单独申请麦克风", async () => !await closed(), { timeoutMs: 5000 });
    const grant = await attach(ctx, grantPath);
    await grant.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 144, deviceScaleFactor: 1, mobile: false });
    await waitFor("拒绝后提供设置入口", () => grant.evaluate('document.getElementById("permissionGrantAllowBtn")?.textContent === "打开设置"'), { timeoutMs: 4000 });
    return grant;
  }
  async function clickGrant(grant, id) {
    const point = await waitFor("命中授权窗口按钮", () => grant.evaluate(`(() => {
      const button = document.getElementById("${id}");
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return r.width && r.height && !button.disabled && button.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
    })()`));
    await clickPoint(grant, point);
  }
  await setPermission(new URL(source).origin, "granted");
  await setPermission(origin, "denied");
  await click(panel, "#biliscript-reading-chat-input");
  await panel.send("Input.insertText", { text: "录音前的草稿" });
  await click(panel, mic);
  await click(panel, ".confirm-dialog-confirm");
  const first = await grantWindow();
  check("授权窗口完整显示，按钮下方没有大块留白", await first.evaluate(`(() => {
    const action = document.querySelector(".grant-actions").getBoundingClientRect();
    return action.bottom <= innerHeight && innerHeight - action.bottom <= 24 && document.body.scrollWidth === innerWidth;
  })()`));
  await screenshot(first, path.join(out, "microphone-blocked.png"));
  await clickGrant(first, "permissionGrantCancelBtn");
  await waitFor("取消授权", closed);
  await waitFor("关闭弹窗后恢复编辑", idle);
  check("网页获准后仍需单独授权，取消保留草稿", await panel.evaluate(child('input.value === "录音前的草稿" && !input.readOnly')));

  await click(panel, mic);
  await grantWindow();
  await click(panel, ".chat-dictation-cancel");
  await waitFor("从侧栏取消时关闭授权窗口", closed);
  check("拒绝授权后保持待机", await idle());

  await click(panel, mic);
  await grantWindow();
  const otherTab = await panel.evaluate('chrome.tabs.create({windowId: window.biliscriptGeneralPanel.windowId, url:"about:blank", active:true}).then(tab => tab.id)');
  await waitFor("切换标签后取消待授权的录音", closed, { timeoutMs: 5000 });
  await panel.evaluate(`chrome.tabs.remove(${otherTab})`);
  await waitFor("原对话恢复草稿且未录音", () => panel.evaluate(child('input?.value === "录音前的草稿" && !input.readOnly')));

  await setPermission(origin, "prompt");
  await click(panel, mic);
  const recording = () => panel.evaluate(child('!!d.querySelector("[data-dictating=recording]")'));
  await waitFor("只点一次麦克风，允许后自动开始录音", recording, { timeoutMs: 5000 });
  await waitFor("授权完成后关闭窗口", closed);
  check("无需再点申请权限或麦克风", await recording());
  await click(panel, ".chat-dictation-cancel");
  await waitFor("取消首次录音", idle);
  await setPermission(origin, "granted");
  await click(panel, mic);
  await waitFor("再次点击后开始录音", recording);
  check("已授权时不再打开窗口", await closed());
  await click(panel, ".chat-dictation-cancel");
  await waitFor("取消录音后恢复编辑", idle);
  check("取消录音保留原草稿", await panel.evaluate(child('input.value === "录音前的草稿"')));
  await panel.evaluate(child("input.select()"));
  await panel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await panel.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await panel.send("Browser.resetPermissions");
}

async function submit(cdp, text) {
  await click(cdp, "#biliscript-reading-chat-input");
  await cdp.send("Input.insertText", { text });
  await click(cdp, ".chat-send-btn");
}

async function waitForAnswer(cdp, n) {
  await waitFor("收到回复 " + n, () => cdp.evaluate(child(`d.body.innerText.includes("已收到问题 ${n}")`)), { timeoutMs: 12000 });
}

async function send(cdp, text, n) {
  await submit(cdp, text);
  await waitForAnswer(cdp, n);
}

function messagePosition(panel) {
  return panel.evaluate(child(`(() => {
    const list = d.querySelector(".chat-messages");
    return { top: list.scrollTop, gap: list.scrollHeight - list.clientHeight - list.scrollTop };
  })()`));
}

async function scrollUp(panel) {
  await panel.evaluate(child('d.querySelector(".chat-messages").scrollTo({ top: 90, behavior: "instant" })'));
  await waitFor("上翻暂停跟随", () => panel.evaluate(child('!d.querySelector(".chat-scroll-bottom").hidden')));
  return (await messagePosition(panel)).top;
}

async function checkFollowUpScroll(panel, followUp) {
  const before = await waitFor("首轮长回复滚到底部", async () => {
    const pos = await messagePosition(panel);
    return pos.top > 0 && pos.gap <= 1 && pos;
  });
  await submit(panel, "有什么变化？");
  await waitFor("追问已发送", () => requests.length === 2);
  await panel.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const after = await messagePosition(panel);
  await screenshot(panel, path.join(out, "follow-up-waiting.png"));
  check("长回复底部发送追问，等待回复时仍贴底", after.top >= before.top && after.gap <= 1);
  await scrollUp(panel);
  await openDrawer(panel);
  await clickHost(panel, "#chat");
  await waitFor("收起主对话抽屉", () => panel.evaluate('!document.querySelector("#sidebar-drawer").open'));
  check("再次点击主对话立即回到当前段底部", (await messagePosition(panel)).gap <= 1);
  followUp.resolve();
  await waitForAnswer(panel, 2);
  await waitFor("主对话恢复跟随新回复", async () => {
    const pos = await messagePosition(panel);
    return pos.top > after.top && pos.gap <= 1;
  });
  check("主对话跟随追问回复到底部", (await messagePosition(panel)).gap <= 1);
}

async function resizePanel(panel, width) {
  await panel.send("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false });
  await waitFor("侧栏布局更新", () => panel.evaluate(`document.documentElement.clientWidth === ${width} && !!document.querySelector("#conversation iframe")?.contentDocument?.querySelector("#biliscript-reading-chat-input")`));
}

async function checkLayout(panel, width) {
  await resizePanel(panel, width);
  const ok = await panel.evaluate(child(`(() => {
    const card = d.querySelector(".chat-input-card").getBoundingClientRect();
    const heading = d.querySelector(".chat-center-error").getBoundingClientRect();
    const width = d.documentElement.clientWidth;
    const buttons = [...d.querySelectorAll(".biliscript-reading-header button, #biliscript-reading-chat-more-btn, .general-close")]
      .filter(el => el.getClientRects().length);
    const tools = buttons.map(el => el.getBoundingClientRect());
    return card.width >= width - 48 && Math.abs(card.x * 2 + card.width - width) < 4 &&
      d.querySelector("#biliscript-reading-chat-more-btn").getAttribute("aria-label") === "更多" &&
      buttons.length === 3 && buttons[0].matches(".workspace-sidebar-toggle") &&
      buttons[1].matches("#biliscript-reading-chat-new-btn") && buttons[2].matches("#biliscript-reading-chat-more-btn") &&
      tools.every((r, i) => r.x >= 0 && r.right <= width && tools.slice(0,i).every(t =>
        r.x >= t.right || r.y >= t.bottom || r.bottom <= t.y)) &&
      input.clientWidth > width * .72 && Math.abs(heading.x * 2 + heading.width - width) < 4 &&
      d.documentElement.scrollWidth === width;
  })()`));
  check(`${width}px 顶栏动作可见且不重叠，输入区和欢迎语居中`, ok);
}

async function openChatMenu(panel, file) {
  await click(panel, "#biliscript-reading-chat-more-btn");
  await waitFor("更多菜单展开", () => panel.evaluate(child(`(() => {
    const menu = d.querySelector(".biliscript-reading-chat-more-menu");
    return menu?.offsetWidth && !menu.getAnimations().length;
  })()`)));
  await screenshot(panel, path.join(out, file));
  check("更多菜单保留工作台和显示设置，压缩仅在加号菜单", await panel.evaluate(child(`(() => {
    const menu = d.querySelector(".biliscript-reading-chat-more-menu");
    const r = menu.getBoundingClientRect();
    const actions = [...menu.querySelectorAll(".biliscript-reading-chat-more-actions button")];
    return r.left >= 0 && r.right <= d.documentElement.clientWidth && r.bottom <= d.documentElement.clientHeight &&
      actions.map(b => b.innerText.trim()).join() === "在标签页打开,切换主题,弹出独立窗口" && menu.innerText.includes("显示设置") &&
      d.querySelectorAll("#biliscript-reading-chat-compact-btn").length === 1 &&
      !!d.querySelector(".chat-tools-menu #biliscript-reading-chat-compact-btn");
  })()`)));
}

function compactionFixture(offscreen) {
  const { calls, summaries } = compactionRequests;
  const sizes = [0, 800, 7400, 600, 7000, 17000, 800, 0, 0, 0];
  let overflow = true;
  let turn = 0;
  function respond({ requestId, request }) {
    const payload = request.postData || "";
    const reply = (responseCode, type, text) => offscreen.send("Fetch.fulfillRequest", {
      requestId, responseCode, responseHeaders: [{ name: "Content-Type", value: type }],
      body: Buffer.from(text).toString("base64")
    });
    if (payload.includes("对话记忆归档助手")) {
      summaries.push(payload);
      const message = {role:"assistant", content:"归档结果" + summaries.length};
      return reply(200, "application/json", JSON.stringify({choices:[{message, finish_reason:"stop"}]}));
    }
    calls.push(payload);
    if (overflow && payload.includes("模拟超限")) {
      overflow = false;
      return reply(400, "application/json", JSON.stringify({error:{message:"maximum context length exceeded"}}));
    }
    const size = sizes[turn++];
    const content = "已收到问题 " + (turn + 4) + " " +
      Array.from({ length: size }, (_, i) => String.fromCodePoint(0x4e00 + i)).join("");
    const chunk = { choices: [{ index:0, delta:{ content }, finish_reason:"stop" }] };
    return reply(200, "text/event-stream", "data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
  }
  return { calls, summaries, respond };
}

async function clickHost(cdp, selector) {
  const point = await waitFor("命中宿主 " + selector, () => cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return null;
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return r.width && r.height && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`), { timeoutMs: 8000 });
  await clickPoint(cdp, point);
}

async function openDrawer(panel) {
  await click(panel, ".workspace-sidebar-toggle");
  await waitFor("抽屉展开", () => panel.evaluate(`(() => {
    const drawer = document.querySelector("#sidebar-drawer");
    return drawer?.matches(":modal") && !drawer.getAnimations().length;
  })()`));
}

async function startNewChat(panel) {
  const visible = await panel.evaluate(`(() => {
    const start = document.querySelector("#start");
    return Boolean(start && start.getBoundingClientRect().width > 0 && !start.disabled);
  })()`);
  if (!visible) await openDrawer(panel);
  await clickHost(panel, "#start");
}

async function checkPopup(ctx, panel, worker) {
  const segment = await panel.evaluate("window.biliscriptGeneralPanel.activeSegmentId");
  const suffix = "side-panel.html?general=1&popup=1&segment=" + encodeURIComponent(segment);
  await click(panel, ".general-popout");
  const popup = await attach(ctx, suffix);
  await resizePanel(popup, 1024);
  await waitFor("独立窗口打开当前段", () => popup.evaluate(`(() => {
    const d = document.querySelector("#conversation iframe")?.contentDocument;
    return document.querySelector("#recent [aria-current]")?.textContent === "这篇文章讲了什么？" &&
      d?.querySelector(".chat-messages")?.innerText.includes("已收到问题 2");
  })()`));
  await screenshot(popup, path.join(out, "popup.png"));
  await click(popup, "#biliscript-reading-chat-input");
  await popup.send("Input.insertText", { text: "跨窗口草稿" });
  await waitFor("主对话同段跨窗口同步草稿", () => panel.evaluate(child('input.value === "跨窗口草稿"')));
  await popup.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", modifiers: 2, windowsVirtualKeyCode: 65 });
  await popup.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
  await waitFor("清空草稿同步到原窗口", () => panel.evaluate(child('input.value === ""')));
  const popupWindowId = await popup.evaluate("window.biliscriptGeneralPanel.windowId");
  await worker.evaluate(`chrome.windows.remove(${popupWindowId})`);
  await waitFor("独立窗口关闭", () => worker.evaluate(`chrome.tabs.query({}).then(tabs => !tabs.some(tab => tab.url?.endsWith("${suffix}")))`));
  check("关闭独立窗口后侧栏仍显示原段", await panel.evaluate(child('d.querySelector(".chat-messages").innerText.includes("已收到问题 2")')));
}

async function clearMain(panel) {
  await resizePanel(panel, 1200);
  await waitFor("宽屏常驻侧栏", () => panel.evaluate('document.querySelector("#sidebar")?.getBoundingClientRect().width > 60 && !document.querySelector("#sidebar-drawer")?.open'));
  const rows = await panel.evaluate('[...document.querySelectorAll("#recent .chat-history-item[data-segment-id]")].map(row => row.dataset.segmentId)');
  for (const id of rows) {
    const row = `#recent .chat-history-item[data-segment-id="${id}"]`;
    await clickHost(panel, row + " .remove-segment");
    await waitFor("删除所选段", () => panel.evaluate(`!document.querySelector('${row}')`));
  }
  await waitFor("空主流就绪", () => panel.evaluate(child(
    '!!input && !!d.querySelector(".general-page-bar") && !!d.querySelector(".chat-center-error") && !d.querySelector(".chat-msg")'
  )));
  check("删除最后一段后清除持久记录", rows.length > 0 && await panel.evaluate(`chrome.runtime.sendMessage({
    type:"subtitle-cache",op:"get-conversation",id:window.biliscriptGeneralPanel.id
  }).then(r => r.ok && !r.conversation)`));
  const pages = await panel.evaluate(child('d.querySelectorAll(".general-page-remove").length'));
  for (let i = 0; i < pages; i++) await click(panel, ".general-page-remove");
  await resizePanel(panel, 420);
  await waitFor("窄屏收起侧栏", () => panel.evaluate('getComputedStyle(document.querySelector("#sidebar")).display === "none" && !document.querySelector("#sidebar-drawer")?.open'));
}

async function checkRegeneration(panel, page) {
  const question = "这个网页讲了什么？";
  const first = requests.length + 1;
  const waitForReply = n => waitFor("完成回复 " + n, () => panel.evaluate(child(
    `d.querySelector(".chat-msg-assistant")?.innerText.includes("已收到问题 ${n}") && !!d.querySelector(".chat-msg-regenerate-btn:enabled")`
  )));
  await resizePanel(panel, 420);
  await waitFor("窄屏收起侧栏", () => panel.evaluate('getComputedStyle(document.querySelector("#sidebar")).display === "none" && !document.querySelector("#sidebar-drawer")?.open'));
  await click(panel, ".chat-tools-btn");
  await waitFor("添加菜单展开完成", () => panel.evaluate(child('!d.querySelector(".chat-tools-menu").getAnimations().length')));
  await screenshot(panel, path.join(out, "page-menu.png"));
  await click(panel, ".chat-tools-menu .general-page-add");
  await click(panel, ".general-page-row", "海洋观察");
  await click(panel, ".general-page-dialog .confirm-dialog-confirm", "完成");
  await waitFor("共享原网页", () => panel.evaluate(child('!!d.querySelector(".general-page-chip")')));
  check("从 + 添加网页后菜单收起，输入框上方只显示已选网页", await panel.evaluate(child(
    'd.querySelector(".chat-tools-menu").hidden && d.querySelector(".general-page-bar").innerText.trim() === "海洋观察"'
  )));
  await send(panel, question, first);
  await page.evaluate('document.querySelector("#article").textContent = "UPDATED_SAMPLE 最新观测记录了盐度变化。"');
  await click(panel, ".chat-msg-regenerate-btn");
  await waitForReply(first + 1);
  const regenerated = requests.at(-1);
  check("通用对话重新生成沿用原问题并读取最新网页", regenerated.includes(question) &&
    regenerated.includes("UPDATED_SAMPLE") && !/LATEST_SAMPLE|已收到问题/.test(regenerated));
  await click(panel, ".chat-msg-edit-btn");
  await waitFor("编辑框聚焦", () => panel.evaluate(child('d.activeElement?.matches(".chat-msg-edit-textarea")')));
  await panel.send("Input.insertText", { text: "请分点说明。" });
  await click(panel, ".chat-msg-edit-submit-btn");
  await waitForReply(first + 2);
  const messages = await waitFor("编辑后的回复已写入主流", () => panel.evaluate(`chrome.runtime.sendMessage({
    type:"subtitle-cache",op:"get-conversation",id:window.biliscriptGeneralPanel.id
  }).then(r => r.conversation.messages.at(-1)?.content === "已收到问题 ${first + 2}" && r.conversation.messages)`));
  check("编辑重发仅保留修改后的问答", requests.at(-1).includes(question + "请分点说明。") &&
    messages.length === 2 && messages[0].content === question + "请分点说明。" && messages[1].content === "已收到问题 " + (first + 2));
}

function linkedVideoFixture(offscreen) {
  const audio = readFileSync(new URL("../../../tests/fixtures/asr/fmp4-audio-sample.bin", import.meta.url));
  const calls = [];
  function respond({ requestId, request }) {
    const { hostname, pathname } = new URL(request.url);
    const reply = (type, body) => offscreen.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [
        { name: "Content-Type", value: type }, { name: "Content-Length", value: String(body.length) }
      ], body: body.toString("base64")
    });
    const json = data => reply("application/json", Buffer.from(JSON.stringify(data)));
    calls.push(pathname);
    if (hostname === "audio.bilivideo.com") return reply("audio/mp4", audio);
    if (pathname.endsWith("/audio/transcriptions")) {
      return json({ text: "测试成稿先积累技能", segments: [{start: 0, end: 4, text: "测试成稿先积累技能"}] });
    }
    if (pathname === "/x/web-interface/view") return json({ code: 0, data: {
      bvid: "BV1tQCjz9EE8", title: "测试分集", aid: 999, cid: 100,
      pages: [{ cid: 100, page: 1, duration: 30 }, { cid: 200, page: 2, duration: 5 }]
    }});
    if (pathname.endsWith("/playurl")) return json({ code: 0, data: {
      dash: {audio: [{baseUrl: "https://audio.bilivideo.com/sample.m4s", bandwidth: 10000}]}
    }});
    if (pathname.startsWith("/x/player/")) return json({ code: 0, data: {
      login_mid: 1, subtitle: { subtitles: [] }
    }});
    return json({code: 0, data: []});
  }
  return { calls, respond };
}

async function checkLinkedVideo(panel, worker, fixture) {
  await worker.evaluate("chrome.storage.local.set({asrProviderKeys:{speech:'fixture'}})");
  await worker.evaluate('chrome.storage.sync.set({activeAsrProviderId:"speech",asrProviders:[{' +
    'id:"speech",name:"测试转写",type:"openai-transcriptions",presetId:"custom",baseUrl:"https://api.openai.com/v1",' +
    'model:"whisper-1",supportsTimestamps:true,enabled:true}]})');
  const first = requests.length + 1;
  await send(panel, "【视频分享 -哔哩哔哩】 https://www.bilibili.com/video/BV1tQCjz9EE8?p=2 具体计划是什么？", first);
  check("首个请求同时包含原问题与无字幕分 P 的转写", requests.at(-1).includes("测试成稿先积累技能") &&
    requests.at(-1).includes("具体计划是什么？") && !requests.at(-1).includes("【视频分享 -哔哩哔哩】"));
  await click(panel, ".chat-msg-assistant:not(:has(~ .chat-msg-assistant)) .chat-msg-regenerate-btn");
  await waitForAnswer(panel, first + 1);
  check("重新生成复用该分 P 的转写", requests.at(-1).includes("测试成稿先积累技能") &&
    fixture.calls.filter(path => path.endsWith("/audio/transcriptions")).length === 1);
}

async function observeGeneralReads(panel, action) {
  await panel.evaluate(`(() => {
    const reads = [];
    const listener = ({ type, op, query, id }) => {
      if (type === "subtitle-cache" && ["read-general-index", "read-general-messages", "get-conversation"].includes(op)) {
        reads.push({ op, query, id });
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    window.finishGeneralReads = () => {
      chrome.runtime.onMessage.removeListener(listener);
      delete window.finishGeneralReads;
      return reads;
    };
  })()`);
  let reads;
  try {
    await action();
  } finally {
    reads = await panel.evaluate("window.finishGeneralReads()");
  }
  return reads;
}

async function checkCompaction(panel, fixture, worker, sourceId, otherId) {
  const { calls, summaries } = fixture;
  const id = await panel.evaluate("window.biliscriptGeneralPanel.id");
  const record = () => panel.evaluate(`chrome.runtime.sendMessage({
    type:"subtitle-cache",op:"get-conversation",id:${JSON.stringify(id)}
  }).then(r => r.conversation)`);
  const nextAnchor = name => waitFor(name, () => panel.evaluate(`chrome.runtime.sendMessage({
    type:"subtitle-cache",op:"get-general-segment-anchor",segmentId:window.biliscriptGeneralPanel.activeSegmentId
  }).then(r => r.summaryAnchor?.text === ${JSON.stringify(name)} && r.summaryAnchor)`), { timeoutMs: 12000 });
  const menu = "#biliscript-reading-chat-tools-btn";
  const compact = "#biliscript-reading-chat-compact-btn";
  await resizePanel(panel, 1200);
  await waitFor("宽屏显示左栏", () => panel.evaluate('document.querySelector("#sidebar")?.getBoundingClientRect().width === 256 && !document.querySelector("#sidebar-drawer")?.open'));
  check("宽屏常驻侧栏和居中阅读列", await panel.evaluate(`(() => {
    const sidebar = document.querySelector("#sidebar");
    const frame = document.querySelector("#conversation iframe");
    const d = frame?.contentDocument;
    if (!d) return false;
    const rect = d.querySelector(".chat-input-card").getBoundingClientRect();
    const start = sidebar.querySelector("#start");
    return sidebar.offsetWidth === 256 && rect.width >= 640 && rect.width <= 800 &&
      Math.abs(rect.x * 2 + rect.width - frame.clientWidth) < 4 &&
      getComputedStyle(start).backgroundColor === "oklch(1 0 0)";
  })()`));
  await screenshot(panel, path.join(out, "wide.png"));
  await panel.evaluate('chrome.storage.sync.set({ readerContentWidth: "fill" })');
  await waitFor("侧边栏对话切换铺满", () => panel.evaluate(child(`
    d.querySelector("#biliscript-reading-view")?.dataset.biliscriptContentWidth === "fill"
  `)));
  check("侧边栏对话随内容宽度铺满且不受 800px 限制", await panel.evaluate(child(`(() => {
    const root = d.querySelector(".biliscript-reading-chat");
    const body = d.querySelector("#biliscript-reading-tabbody-chat");
    const card = d.querySelector(".chat-input-card");
    const bodyStyle = d.defaultView.getComputedStyle(body);
    const content = body.getBoundingClientRect();
    const left = content.left + parseFloat(bodyStyle.paddingLeft);
    const right = content.right - parseFloat(bodyStyle.paddingRight);
    const r = root.getBoundingClientRect(), c = card.getBoundingClientRect();
    return r.width > 800 && Math.abs(r.left - left) <= 1 && Math.abs(r.right - right) <= 1 &&
      Math.abs(c.left - r.left) <= 1 && Math.abs(c.right - r.right) <= 1;
  })()`)));
  await panel.evaluate('chrome.storage.sync.set({ readerContentWidth: "standard" })');
  await waitFor("侧边栏对话恢复标准", () => panel.evaluate(child(`
    d.querySelector("#biliscript-reading-view")?.dataset.biliscriptContentWidth === "standard"
  `)));
  await clickHost(panel, "#collapse");
  check("宽屏收起侧栏", await panel.evaluate('document.body.dataset.sidebarCollapsed === "1"'));
  await clickHost(panel, "#collapse");
  await resizePanel(panel, 420);
  await waitFor("窄屏收起侧栏", () => panel.evaluate('getComputedStyle(document.querySelector("#sidebar")).display === "none" && !document.querySelector("#sidebar-drawer")?.open'));
  await click(panel, menu);
  check("空白对话禁用压缩", await panel.evaluate(child('d.querySelector("#biliscript-reading-chat-compact-btn").disabled')));
  await click(panel, menu);
  await send(panel, "Tokio 调度器采用任务窃取策略", 5);
  const previousSegment = await panel.evaluate("window.biliscriptGeneralPanel.activeSegmentId");
  await startNewChat(panel);
  await waitFor("新聊天先显示欢迎态和分割线", () => panel.evaluate(child(`
    !d.querySelector(".chat-msg") && !!d.querySelector(".chat-center-error") &&
    d.querySelector("[data-pending-segment-divider]")?.innerText === "新话题 · 独立上下文"
  `)));
  check("待发送时不创建新段", (await record()).messages.length === 2 &&
    await panel.evaluate("window.biliscriptGeneralPanel.activeSegmentId") === previousSegment);
  await send(panel, "早期事实", 6);
  await send(panel, "保留问题甲", 7);
  await send(panel, "保留问题乙", 8);
  const initial = await record();
  check("新段仅沿用本段历史，同一轮问答归属一致", initial.messages.length === 8 &&
    initial.messages[0].segmentId === previousSegment && initial.messages[1].segmentId === previousSegment &&
    initial.messages[2].segmentId !== previousSegment && initial.messages.slice(2).every(m => m.segmentId === initial.messages[2].segmentId) &&
    !calls[1].includes("任务窃取策略") && calls[2].includes("已收到问题 6"));
  await click(panel, "#biliscript-reading-chat-input");
  await panel.send("Input.insertText", {text:"待发送草稿"});
  await click(panel, menu);
  await waitFor("当前段可压缩", () => panel.evaluate(child('d.querySelector("#biliscript-reading-chat-compact-btn")?.disabled === false')));
  await click(panel, compact);
  const manualAnchor = await nextAnchor("归档结果1");
  const manual = await record();
  check("手动压缩只摘要最早完整问答，原始历史与时间不变",
    summaries.length === 1 && summaries[0].includes("早期事实") && !summaries[0].includes("保留问题甲") &&
    !summaries[0].includes("任务窃取策略") && !summaries[0].includes("待发送草稿") && manualAnchor.coveredMessageCount === 2 &&
    manual.updatedAt === initial.updatedAt && JSON.stringify(manual.messages) === JSON.stringify(initial.messages));
  await waitFor("显示压缩完成反馈", () => panel.evaluate(child('d.body.innerText.includes("对话已压缩")')));
  check("手动压缩保留草稿", await panel.evaluate(child('input.value === "待发送草稿"')));
  await screenshot(panel, path.join(out, "compacted.png"));
  await worker.evaluate(`chrome.tabs.update(${otherId},{active:true})`);
  await waitFor("已切换标签", () => panel.evaluate(`window.biliscriptGeneralPanel?.currentTab() === ${otherId}`));
  await worker.evaluate(`chrome.tabs.update(${sourceId},{active:true})`);
  await waitFor("切回已压缩对话", () => panel.evaluate(child(
    `window.biliscriptGeneralPanel.currentTab() === ${sourceId} && input?.value === "待发送草稿" && d.body.innerText.includes("已收到问题 8")`
  )));
  await click(panel, ".chat-send-btn");
  await waitForAnswer(panel, 9);
  check("重开后模型收到摘要和近期原文", calls[4].includes("归档结果1") && !calls[4].includes("早期事实") &&
    calls[4].includes("保留问题甲") && calls[4].includes("保留问题乙"));
  const background = await nextAnchor("归档结果2");
  check("达到有效窗口六成后后台只合并本段摘要", background.coveredMessageCount === 4 &&
    summaries[1].includes("归档结果1") && summaries[1].includes("保留问题甲") && !summaries[1].includes("任务窃取策略"));
  const docs = initial.messages.map(message => "d:" + message.id);
  const indexed = await waitFor("两段原文均已写入检索索引", () => panel.evaluate(`chrome.runtime.sendMessage({
    type:"subtitle-cache",op:"read-general-index",keys:${JSON.stringify(["meta", ...docs])}
  }).then(r => r.entries?.meta && JSON.parse(r.entries.meta).count === 10 && r.entries)`));
  check("后台摘要保留旧段和已归档消息的检索索引", docs.every(key => indexed[key]));
  const reads = await observeGeneralReads(panel, () => send(panel, "之前说过的 Tokio 调度器是什么？", 10));
  check("跨段追问先查索引，按候选 ID 取回旧段原文", reads.some(r => r.op === "read-general-index") &&
    reads.some(r => r.query?.ids?.includes(initial.messages[0].id) && r.query.ids.length < initial.messages.length) &&
    !reads.some(r => r.op === "get-conversation" && r.id === id));
  check("下一轮复用增量摘要，携带旧段命中指针和本段最近回复", calls[5].includes("归档结果2") &&
    !calls[5].includes("保留问题甲") && calls[5].includes("已收到问题 9") &&
    calls[5].includes(initial.messages[0].id) && calls[5].includes("任务窃取策略") && !calls[5].includes("已收到问题 5"));
  await nextAnchor("归档结果3");
  await send(panel, "预算检查", 11);
  check("请求前继续压缩仍超预算的历史", calls[6].includes("归档结果4") &&
    !calls[6].includes("待发送草稿") && summaries[3].includes("归档结果3"));
  await send(panel, "模拟超限", 12);
  await nextAnchor("归档结果5");
  const recovered = await record();
  check("超限后只重试一次并保存摘要，原始问答没有丢失或重复",
    calls.length === 9 && calls[7].includes("模拟超限") && calls[8].includes("模拟超限") &&
    calls[8].includes("归档结果5") && summaries[4].includes("归档结果4") &&
    recovered.messages.length === 16 && recovered.messages[2].content === "早期事实");
  await startNewChat(panel);
  await send(panel, "独立段的内容", 13);
  await openDrawer(panel);
  await clickHost(panel, `#recent .chat-history-item[data-segment-id="${initial.messages[2].segmentId}"] button:first-child`);
  await waitFor("切回历史段只显示本段", () => panel.evaluate(child(
    'd.querySelector(".chat-messages").innerText.includes("模拟超限") && !d.querySelector(".chat-messages").innerText.includes("独立段的内容")'
  )));
  await click(panel, '.chat-msg-user[data-history-index="14"] .chat-msg-edit-btn');
  await waitFor("编辑旧段问题", () => panel.evaluate(child('d.activeElement?.matches(".chat-msg-edit-textarea")')));
  await panel.send("Input.insertText", { text: "，继续核对" });
  await click(panel, ".chat-msg-edit-submit-btn");
  await waitForAnswer(panel, 14);
  const edited = await record();
  check("编辑旧段保留后续独立段，追问沿用编辑段摘要",
    calls.at(-1).includes("归档结果5") && !calls.at(-1).includes("独立段的内容") &&
    edited.messages[14]?.content === "独立段的内容" && edited.messages[16]?.content === "模拟超限，继续核对" &&
    await panel.evaluate('document.body.textContent.includes("独立段的内容") && window.biliscriptGeneralPanel.activeSegmentId === ' +
      JSON.stringify(initial.messages[2].segmentId)));
}

async function checkCrop(panel, page) {
  await click(panel, ".chat-tools-btn");
  await click(panel, ".chat-screenshot-btn");
  const dialog = 'document.querySelector(\'dialog[aria-label*="框选截图"]\')';
  await waitFor("框选遮罩", () => page.evaluate(`${dialog}?.contains(document.elementFromPoint(50, 120))`), {timeoutMs: 5000});
  await page.send("Input.dispatchMouseEvent", { type:"mousePressed", button:"left", x:50, y:120, clickCount:1 });
  await page.send("Input.dispatchMouseEvent", { type:"mouseMoved", buttons:1, x:340, y:250 });
  await page.send("Input.dispatchMouseEvent", { type:"mouseReleased", button:"left", x:340, y:250, clickCount:1 });
  await waitFor("框选完成", () => page.evaluate(`${dialog}?.innerText.includes("确认截图")`), {timeoutMs: 5000});
  check("框选区域与拖拽位置一致", await page.evaluate(`(() => {
    const r = ${dialog}.firstElementChild.getBoundingClientRect();
    return r.x === 50 && r.y === 120 && r.width === 290 && r.height === 130;
  })()`));
  await page.send("Input.dispatchKeyEvent", { type:"keyDown", key:"Escape", code:"Escape", windowsVirtualKeyCode:27 });
  await page.send("Input.dispatchKeyEvent", { type:"keyUp", key:"Escape", code:"Escape", windowsVirtualKeyCode:27 });
  await waitFor("退出框选", () => page.evaluate(`!${dialog}`), {timeoutMs: 5000});
  check("取消截图后不添加附件", !await panel.evaluate(child('!!d.querySelector(".chat-image-item")')));
}

async function checkMultiplePages(ctx, panel, worker) {
  const win = await worker.evaluate('chrome.windows.create({url:"about:blank#general-extra",focused:false})');
  const extra = await attach(ctx, "#general-extra");
  await extra.send("Fetch.enable", {patterns:[{urlPattern:"https://api.deepseek.com/*"}]});
  extra.on("Fetch.requestPaused", ({requestId}) => extra.send("Fetch.fulfillRequest", {
    requestId, responseCode:200, responseHeaders:[{name:"Content-Type",value:"text/html; charset=utf-8"}],
    body:Buffer.from('<title>海洋生物</title><main>SECOND_PAGE 海水盐度会影响鱼类的渗透压。</main>').toString("base64")
  }));
  await extra.send("Page.navigate", {url:"https://api.deepseek.com/biology"});
  await waitFor("第二个窗口", () => extra.evaluate('document.title === "海洋生物" && document.readyState === "complete"'));
  await click(panel, "#biliscript-reading-chat-input");
  await panel.send("Input.insertText", { text: "@" });
  await click(panel, ".general-page-row", "海洋生物");
  await click(panel, ".general-page-dialog .confirm-dialog-confirm", "完成");
  await waitFor("两页共享", () => panel.evaluate(child('d.querySelectorAll(".general-page-chip").length === 2')));
  check("键入 @ 追加网页后清除触发符", await panel.evaluate(child('input.value === ""')));
  await send(panel, "结合两页解释", 3);
  check("跨窗口共享两页，按编号区分来源", requests[2].includes("[1] 海洋观察") && requests[2].includes("[2] 海洋生物")
    && requests[2].includes("LATEST_SAMPLE_02") && requests[2].includes("SECOND_PAGE"));
  await click(panel, '.general-page-remove[aria-label*="海洋生物"]');
  await worker.evaluate(`chrome.windows.remove(${win.id})`);
}

try {
  await withBrowser({ muted: true, extraArgs: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }, async ctx => {
    const { cdp: initial } = await attachPage(ctx.browser);
    const worker = createWorkerSession({ pageCdp: initial, browser: ctx.browser });
    await worker.ensureAlive();
    ctx.cdps = [initial, worker.handle.cdp];
    await worker.evaluate('chrome.tabs.create({active:true,url:"about:blank#general-source"})');
    const cdp = await attach(ctx, "#general-source");
    const contexts = [];
    cdp.on("Runtime.executionContextCreated", ({ context }) => contexts.push(context));
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.deepseek.com/*" }, { urlPattern: "https://api.openai.com/*" }] });
    cdp.on("Fetch.requestPaused", ({ requestId }) => cdp.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
      body: Buffer.from(html).toString("base64")
    }));
    await cdp.send("Page.navigate", { url: source });
    await waitFor("载入普通网页", () => cdp.evaluate("!!document.querySelector('#article')"));
    await worker.evaluate(`chrome.storage.sync.set({ generalChatMode:"window", webSearchEnabled:false, aiProviders: [{
      id: "page-test", presetId: "custom", name: "本地测试", baseUrl: "https://api.openai.com/v1",
      enabled: true, requiresKey: false, protocol: "openai", models: ["article-test"]
    }], defaultAiModel:"page-test::article-test" })`);
    const panelPath = "/side-panel.html?general=1";
    const {id: sourceId} = await worker.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(tabs => tabs[0])");
    const extensionId = await worker.evaluate("chrome.runtime.id");
    await worker.evaluate(`chrome.scripting.executeScript({target:{tabId:${sourceId}},func:()=>true})`);
    const context = await waitFor("扩展隔离环境", () => contexts.find(c => c.origin.includes(extensionId)));
    const {result, exceptionDetails} = await cdp.send("Runtime.evaluate", {
      expression: 'chrome.runtime.sendMessage({type:"open-general-chat"})',
      userGesture: true, contextId: context.id, awaitPromise: true, returnByValue: true
    });
    if (!result?.value?.ok) throw new Error(result?.value?.error || exceptionDetails?.text || "打开失败");
    check("由网页入口打开浏览器侧栏", result.value.ok);
    await waitFor("原生侧栏上下文", async () =>
      await worker.evaluate('chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}).then(t=>t.some(c=>c.documentUrl.endsWith("/side-panel.html?general=1")))'),
      { timeoutMs: 6000 });
    const panel = await attach(ctx, panelPath);
    const watched = watchPage(panel);
    await panel.send("Page.enable");
    await panel.send("Log.enable");
    try {
      await waitFor("共享授权提示", () => panel.evaluate(child('!!d.querySelector(".general-page-dialog[open]")')));
      await checkLayout(panel, 216);
      await screenshot(panel, path.join(out, "compact.png"));
      await checkLayout(panel, 320);
      await checkLayout(panel, 420);
      await screenshot(panel, path.join(out, "sharing.png"));
      check("首次授权默认勾选自动共享，确认前未附上网页", await panel.evaluate(child(
        'd.querySelector(".general-page-option input")?.checked && !d.querySelector(".general-page-chip")'
      )));
      await click(panel, ".general-page-option", "新对话自动共享当前页");
      await click(panel, ".general-page-dialog button", "允许共享");
      await waitFor("网页共享", () => panel.evaluate(child('d.querySelector(".general-page-chip")?.textContent.includes("海洋观察")')));
      check("原生侧栏宿主直接打开通用对话", await panel.evaluate(child('input && !d.querySelector(".biliscript-reading-tabs")?.getClientRects().length')));
      await screenshot(panel, path.join(out, "ready.png"));
      if (!segmentsOnly) {
        await checkMicrophone(ctx, panel);
        await checkCrop(panel, cdp);
      }
      const offscreen = await attach(ctx, "/entry/offscreen.html");
      if (segmentsOnly) {
        await click(panel, ".general-page-remove");
        const other = await worker.evaluate('chrome.tabs.create({active:false,url:"about:blank"})');
        const fixture = compactionFixture(offscreen);
        await offscreen.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.openai.com/*" }] });
        offscreen.on("Fetch.requestPaused", fixture.respond);
        await checkCompaction(panel, fixture, worker, sourceId, other.id);
        check("无脚本异常", errors.length === 0);
        return;
      }
      const video = linkedVideoFixture(offscreen);
      await offscreen.send("Fetch.enable", { patterns: [
        { urlPattern: "https://api.openai.com/*" }, { urlPattern: "https://api.bilibili.com/*" },
        { urlPattern: "https://audio.bilivideo.com/*" }
      ] });
      const followUp = Promise.withResolvers();
      const release = Promise.withResolvers();
      let compaction;
      let browse;
      offscreen.on("Fetch.requestPaused", ({ requestId, request }) => {
        if (!request.url.startsWith("https://api.openai.com/") || request.url.endsWith("/audio/transcriptions")) {
          return video.respond({requestId, request});
        }
        if (compaction && (!browse || request.postData?.includes("对话记忆归档助手"))) {
          return compaction.respond({ requestId, request });
        }
        if (browse) {
          browserRequests++;
          return browse({ requestId, request });
        }
        requests.push(request.postData || "");
        const content = "已收到问题 " + requests.length +
          (requests.length <= 2 ? Array.from({ length: 20 }, (_, i) =>
            "\n\n第 " + (i + 1) + " 号观测站的海水盐度为 " + (32 + i / 10) + "，水深 " + (i * 40 + 50) + " 米。").join("") : "");
        const data = { choices: [{ index: 0, delta: { content }, finish_reason: "stop" }] };
        const respond = () => offscreen.send("Fetch.fulfillRequest", {
          requestId, responseCode: 200, responseHeaders: [{name:"Content-Type",value:"text/event-stream"}],
          body: Buffer.from("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n").toString("base64")
        });
        if (requests.length === 2) void followUp.promise.then(respond);
        else if (requests.length === 4) void release.promise.then(respond);
        else void respond();
      });
      await send(panel, "这篇文章讲了什么？", 1);
      check("关闭浏览器操作时，共享网页无需滚动即可读取屏外末段", requests[0].includes("ARTICLE_END") &&
        !JSON.parse(requests[0]).tools?.some(tool => tool.function.name.startsWith("browser_")) &&
        await cdp.evaluate('scrollY === 0 && document.querySelector("article p:last-child").getBoundingClientRect().top > innerHeight'));
      check("发送正文且排除广告、导航、表单和网址", requests[0].includes("LATEST_SAMPLE_01")
        && !/UNWANTED_|PRIVATE_DRAFT|UNSENT_POST|page-secret|api\.deepseek\.com/.test(requests[0]));
      await cdp.evaluate('document.querySelector("#article").textContent = "LATEST_SAMPLE_02 新观测数据表明，海冰形成也会影响周围水体的盐度。"');
      await checkFollowUpScroll(panel, followUp);
      check("追问重新取正文且不重发历史版本", requests.length === 2 && requests[1].includes("LATEST_SAMPLE_02")
        && !/LATEST_SAMPLE_01|page-secret|api\.deepseek\.com/.test(requests[1]));
      await click(panel, ".chat-msg-assistant:not(:has(~ .chat-msg-assistant)) .chat-msg-actions .chat-sources-button");
      check("共享网页只在来源面板显示，链接不含查询和片段", await panel.evaluate(child(`!d.querySelector(".chat-messages").innerText.includes("海洋观察") &&
        d.querySelector(".chat-sources-sheet a")?.href === "https://api.deepseek.com/reading" &&
        d.querySelector(".chat-source-indices")?.textContent === "1" &&
        d.querySelector(".chat-search-source-title")?.textContent === "海洋观察"`)));
      await click(panel, '.chat-sources-sheet [aria-label="关闭来源"]');
      await waitFor("关闭共享来源", () => panel.evaluate(child('!d.querySelector(".chat-sources-sheet")')));
      await screenshot(panel, path.join(out, "conversation.png"));
      await openChatMenu(panel, "menu.png");
      await checkPopup(ctx, panel, worker);
      const beforeSettings = await scrollUp(panel);
      await openDrawer(panel);
      check("抽屉图标和控件高度受限", await panel.evaluate(`(() => {
        const sidebar = document.querySelector("#sidebar-drawer #sidebar");
        if (!sidebar) return false;
        const small = [...sidebar.querySelectorAll("svg")].filter(icon => !icon.closest("[hidden]")).every(icon => {
          const r = icon.getBoundingClientRect();
          return r.width >= 14 && r.width <= 28 && r.height >= 14 && r.height <= 28;
        });
        const start = sidebar.querySelector("#start");
        const openWorkbench = sidebar.querySelector("#open-workbench");
        const settings = sidebar.querySelector("#settings");
        return small && Boolean(sidebar.querySelector("#collapse")) &&
          Boolean(openWorkbench && !openWorkbench.hidden && openWorkbench.textContent?.trim() === "在标签页打开") &&
          start.offsetHeight <= 52 && openWorkbench.offsetHeight <= 52 && settings.offsetHeight <= 52;
      })()`));
      check("抽屉列出最近段标题，流内不重复显示", await panel.evaluate(`(() => {
        const d = document.querySelector("#conversation iframe")?.contentDocument;
        return document.querySelector("#sidebar-drawer #settings").getBoundingClientRect().bottom > document.documentElement.clientHeight - 32 &&
          document.querySelector("#recent [aria-current]")?.textContent === "这篇文章讲了什么？" &&
          !d?.querySelector(".chat-messages :is(input[type=search], .chat-segment-divider, .chat-general-card)");
      })()`));
      const saved = await panel.evaluate(`(async () => {
        const id = window.biliscriptGeneralPanel.id;
        const {conversation} = await chrome.runtime.sendMessage({type:"subtitle-cache",op:"get-conversation",id});
        const raw = JSON.stringify(conversation);
        return conversation?.messages?.length === 4 && raw.includes("海洋观察") &&
          !/LATEST_SAMPLE|page-secret|UNSENT_POST/.test(raw);
      })()`);
      check("历史只保存来源与对话", saved);
      check("主对话与视频共享消息时间线", await panel.evaluate(child('!!d.querySelector(".chat-turns")')));
      await clickHost(panel, "#search");
      await waitFor("历史搜索聚焦输入框", () => panel.evaluate('document.activeElement === document.querySelector("#history-search-input")'));
      await panel.send("Input.insertText", { text: "已收到问题 2" });
      await waitFor("按回复正文搜索最近对话", () => panel.evaluate('document.querySelector("#recent .chat-history-excerpt")?.innerText.includes("已收到问题 2")'));
      await clickHost(panel, "#library");
      await waitFor("打开我的资料并聚焦输入框", () => panel.evaluate('!document.querySelector("#materials").hidden && document.activeElement === document.querySelector("#query")'));
      await panel.send("Input.insertText", { text: "已收到问题 2" });
      await waitFor("按回复正文搜索我的资料", () => panel.evaluate('document.querySelectorAll("#entries li").length === 1'));
      await screenshot(panel, path.join(out, "history-search.png"));
      await clickHost(panel, "#query");
      await panel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await panel.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await panel.send("Input.insertText", { text: "不存在的词" });
      await waitFor("无匹配项", () => panel.evaluate('document.querySelectorAll("#entries li").length === 0'));
      await clickHost(panel, "#materials .workspace-drawer-btn");
      await waitFor("抽屉展开", () => panel.evaluate(`(() => {
        const drawer = document.querySelector("#sidebar-drawer");
        return drawer?.matches(":modal") && !drawer.getAnimations().length;
      })()`));
      await clickHost(panel, "#settings");
      await waitFor("抽屉设置打开后允许返回", () => panel.evaluate(`(() => {
        const d = document.querySelector("#conversation iframe")?.contentDocument;
        return !document.querySelector("#sidebar-drawer").open &&
          d?.querySelector(".biliscript-reading-script-panel")?.dataset.biliscriptSettingsOpen === "1";
      })()`));
      await click(panel, ".biliscript-reading-settings-back-btn");
      await waitFor("关闭侧栏设置", () => panel.evaluate(child('d.querySelector(".biliscript-reading-script-panel").dataset.biliscriptSettingsOpen !== "1"')));
      check("通过设置返回主对话保留阅读位置", (await messagePosition(panel)).top === beforeSettings);
      await openDrawer(panel);
      await clickHost(panel, "#tasks");
      await waitFor("任务页显示", () => panel.evaluate('!document.querySelector("#jobs").hidden'));
      await cdp.send("Runtime.evaluate", {
        expression: 'chrome.runtime.sendMessage({type:"open-general-chat",target:{mainChat:true}})',
        userGesture: true, contextId: context.id, awaitPromise: true
      });
      await waitFor("文摘主对话请求切回聊天页", () => panel.evaluate('!document.querySelector("#conversation").hidden'));
      check("从任务页返回主对话定位当前段底部", (await messagePosition(panel)).gap <= 1 &&
        await panel.evaluate(child('d.querySelector(".chat-messages").innerText.includes("已收到问题 2")')));
      await checkMultiplePages(ctx, panel, worker);
      await click(panel, "#biliscript-reading-chat-input");
      await panel.send("Input.insertText", { text: "保留草稿" });
      const beforeSwitch = await scrollUp(panel);
      const id = await panel.evaluate("window.biliscriptGeneralPanel.id");
      const other = await worker.evaluate('chrome.tabs.create({active:true,url:"about:blank"})');
      await waitFor("切到未共享标签", () => panel.evaluate(`window.biliscriptGeneralPanel.currentTab() === ${other.id}`));
      check("切换浏览器标签保留阅读位置", (await messagePosition(panel)).top === beforeSwitch);
      check("同一窗口切页保留草稿与对话", await panel.evaluate(child('d.body.innerText.includes("已收到问题 2") && input?.value === "保留草稿"')));
      await worker.evaluate(`chrome.tabs.update(${sourceId},{active:true})`);
      await waitFor("恢复草稿与历史", () => panel.evaluate(child('input?.value === "保留草稿" && d.body.innerText.includes("已收到问题 3") && !!d.querySelector(".general-page-chip")')));
      check("切回后恢复草稿、记录与共享", await panel.evaluate(`window.biliscriptGeneralPanel.id === "${id}"`));
      await cdp.send("Page.navigate", { url: "https://api.openai.com/other" });
      await waitFor("暂停", () => panel.evaluate(child('d.querySelector(".general-page-chip")?.textContent.includes("已暂停")')));
      await cdp.send("Page.navigate", { url: source });
      await waitFor("回到原站", () => cdp.evaluate('location.host === "api.deepseek.com" && !!document.querySelector("#article")'));
      await click(panel, ".chat-send-btn");
      await waitFor("提示缺失", () => panel.evaluate(child('d.querySelector(".general-page-dialog")?.textContent.includes("无法附上")')));
      await click(panel, ".general-page-dialog .confirm-dialog-cancel");
      check("跨站后不会自行恢复共享，取消后保留草稿", requests.length === 3 && await panel.evaluate(child('input.value === "保留草稿"')));
      await click(panel, ".chat-send-btn");
      await click(panel, ".general-page-dialog button", "本次跳过");
      await waitFor("第四轮开始", () => requests.length === 4);
      check("跳过时不使用上次正文", !/LATEST_SAMPLE|SECOND_PAGE/.test(requests[3]));
      await worker.evaluate(`chrome.tabs.update(${other.id},{active:true})`);
      await waitFor("切换中", () => panel.evaluate(`window.biliscriptGeneralPanel.currentTab() === ${other.id}`));
      release.resolve();
      await waitFor("在后台完成回复", () => panel.evaluate(`chrome.runtime.sendMessage({
        type:"subtitle-cache",op:"get-conversation",id:"${id}"
      }).then(r=>r.conversation?.messages.at(-1)?.content === "已收到问题 4")`));
      await worker.evaluate(`chrome.tabs.update(${sourceId},{active:true})`);
      await waitFor("切回后显示已完成回复", () => panel.evaluate(child('d.body?.textContent.includes("已收到问题 4")')), { timeoutMs: 8000 });
      await waitFor("定位到最后一轮", () => panel.evaluate(child(`(() => {
        const answer = [...d.querySelectorAll(".chat-msg-assistant")].at(-1);
        return answer?.textContent.includes("已收到问题 4") && answer.getBoundingClientRect().top < input.getBoundingClientRect().top;
      })()`)), {timeoutMs: 5000});
      check("离开期间生成完成，返回不重复请求", requests.length === 4);
      await screenshot(panel, path.join(out, "restored.png"));
      await resizePanel(panel, 216);
      await openChatMenu(panel, "compact-menu.png");
      await click(panel, "#biliscript-reading-chat-more-btn");
      await click(panel, "#biliscript-reading-chat-new-btn");
      await waitFor("顶栏新聊天显示空白欢迎态", () => panel.evaluate(child('!d.querySelector(".chat-msg") && !!d.querySelector(".chat-center-error")')));
      await clearMain(panel);
      check("未选网页时不占用输入框上方空间", await panel.evaluate(child('d.querySelector(".general-page-bar").offsetHeight === 0')));
      await screenshot(panel, path.join(out, "new-chat.png"));
      await checkRegeneration(panel, cdp);
      await checkLinkedVideo(panel, worker, video);
      await clearMain(panel);
      compaction = compactionFixture(offscreen);
      await checkCompaction(panel, compaction, worker, sourceId, other.id);
      await clearMain(panel);
      await checkBrowserOperations({
        ctx, panel, cdp, worker, offscreen, listen: handler => { browse = handler; }, out, check, child, click, send, startNewChat
      });
      const winId = await panel.evaluate("window.biliscriptGeneralPanel.windowId");
      await worker.evaluate(`chrome.sidePanel.close({windowId:${winId}})`);
      await waitFor("关闭最后一个视图后解除关联", () => worker.evaluate(`chrome.storage.session.get("generalChatSessions")
        .then(v=>!v.generalChatSessions?.some(s=>s.id==="${id}"))`), { timeoutMs: 5000 });
      check("主动关闭后不保留共享页面", await worker.evaluate('chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}).then(v=>!v.length)'));
      check("无脚本异常", errors.length === 0);
    } catch (error) {
      await screenshot(panel, path.join(out, "failure.png")).catch(() => {});
      log(JSON.stringify({ errors, log: watched.consoleLog.slice(-10), text: await panel.evaluate(child("d.body.innerText.slice(0,350)")).catch(() => null) }));
      throw error;
    }
  });
} finally {
  await writeEvidence(out, { checks, errors, requestCount: requests.length + compactionRequests.calls.length + browserRequests,
    summaryCount: compactionRequests.summaries.length });
}
