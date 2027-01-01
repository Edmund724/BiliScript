import assert from "node:assert/strict";
import path from "node:path";
import { CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const dir = artifactDir("scenarios/workbench");
const checks = [];
const errors = [];
const appearance = {};

async function captureLibrary(cdp, name) {
  appearance[name] = await cdp.evaluate(`(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations().filter(a =>
      Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished));
    const selectors = ["body", "#sidebar", "#library", "#query", "#kind + button", "#entries .item",
      "#entries [aria-pressed=true]", "#create", "#summary", "#ask"];
    return Object.fromEntries(selectors.map(selector => {
      const node = document.querySelector(selector);
      const style = getComputedStyle(node);
      return [selector, [node.getBoundingClientRect().toJSON(), style.color, style.backgroundColor,
        style.borderColor, style.borderRadius, style.font, style.padding, style.gap, style.boxShadow]];
    }));
  })()`);
  await screenshot(cdp, path.join(dir, name + ".png"));
}

async function click(cdp, selector, inChat = false) {
  const p = await waitFor(selector, () => cdp.evaluate(`(() => {
    const frame = ${inChat} && document.querySelector("#conversation iframe");
    const doc = frame ? frame.contentDocument : document;
    if (frame && doc?.body?.dataset.biliscriptReaderMode !== "1") return;
    const node = doc.querySelector(${JSON.stringify(selector)});
    if (!node || node.disabled) return;
    node.scrollIntoView({block:"nearest"});
    const r = node.getBoundingClientRect(), x = r.x+r.width/2, y = r.y+r.height/2;
    if (!r.width || !r.height || !node.contains(doc.elementFromPoint(x,y))) return;
    if (!frame) return {x,y};
    const offset = frame.getBoundingClientRect(), point = { x:x+offset.x, y:y+offset.y };
    return document.elementFromPoint(point.x,point.y) === frame ? point : null;
  })()`));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 });
}

async function checkSidebarMotion(cdp) {
  await cdp.evaluate(`(() => {
    const frame = document.querySelector("#conversation iframe");
    const recent = document.querySelector("#recent");
    const widths = new Set([frame.offsetWidth]);
    const listWidths = new Set([recent.offsetWidth]);
    const observer = new ResizeObserver(() => {
      widths.add(frame.offsetWidth);
      listWidths.add(recent.offsetWidth);
    });
    observer.observe(frame);
    observer.observe(recent);
    window.finishSidebarMotion = () => {
      observer.disconnect();
      delete window.finishSidebarMotion;
      listWidths.delete(0);
      return { widths: [...widths], listWidths: [...listWidths] };
    };
  })()`);
  const settled = `(async () => {
    await Promise.all(document.body.getAnimations().map(a => a.finished));
    await new Promise(requestAnimationFrame);
    return document.querySelector("main").offsetWidth;
  })()`;
  await click(cdp, "#collapse");
  const collapsed = await cdp.evaluate(settled);
  await click(cdp, "#collapse");
  const expanded = await cdp.evaluate(settled);
  const { widths, listWidths } = await cdp.evaluate("window.finishSidebarMotion()");
  assert.ok(collapsed > expanded);
  assert.deepEqual(widths, [expanded, collapsed], "侧栏开合期间对话不应按中间宽度重排");
  assert.equal(listWidths.length, 1, "侧栏开合期间最近列表应保持展开宽度");
  checks.push("侧栏开合只按目标宽度排版对话和最近列表");
}

async function interceptChat(ctx) {
  const target = await waitFor("离屏请求执行页", async () => {
    const all = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
    return all.find(t => t.url.endsWith("/entry/offscreen.html"));
  });
  const offscreen = await CDP.connect(target.webSocketDebuggerUrl);
  ctx.cdps.push(offscreen);
  const highlights = await offscreen.evaluate(`new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: "subtitle-library-highlights" });
    let data = "";
    port.onDisconnect.addListener(() => reject(new Error(chrome.runtime.lastError?.message || "离屏检索端口断开")));
    port.onMessage.addListener(part => {
      if (part === null) {
        port.disconnect();
        resolve(data);
        return;
      }
      data += part;
      port.postMessage(null);
    });
  })`);
  assert.equal(JSON.parse(highlights.trim()).items[0].text, "地址空间");
  checks.push("离屏跨视频检索读到工作台高亮");
  const requests = [];
  await offscreen.send("Fetch.enable", { patterns: [{urlPattern:"https://api.openai.com/*"}] });
  offscreen.on("Fetch.requestPaused", ({requestId, request}) => {
    requests.push(request.postData || "");
    const body = { choices: [{ index: 0, delta: { content: "已对照两份课程资料" }, finish_reason: "stop" }] };
    void offscreen.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [{ name:"Content-Type", value:"text/event-stream" }],
      body: Buffer.from("data: " + JSON.stringify(body) + "\n\ndata: [DONE]\n\n").toString("base64")
    });
  });
  return requests;
}

async function run(ctx) {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const worker = createWorkerSession({
    pageCdp: cdp, browser: ctx.browser, onReconnect: handle => { ctx.cdps.push(handle.cdp); }
  });
  await worker.ensureAlive();
  const url = await worker.evaluate('chrome.runtime.getURL("workbench.html")');
  await worker.evaluate(`chrome.storage.sync.set({webSearchEnabled:false,showReaderThemeButton:false,showReaderDetachButton:false,aiProviders:[{
    id:"workbench-test",presetId:"custom",name:"本地测试",baseUrl:"https://api.openai.com/v1",
    enabled:true,requiresKey:false,protocol:"openai",models:["library-test"]
  }],defaultAiModel:"workbench-test::library-test"})`);
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => errors.push(e.exception?.description || e.text));
  const expect = async (name, expression) => {
    await waitFor(name, () => cdp.evaluate(expression));
    log("PASS " + name);
    checks.push(name);
  };
  try {
    await cdp.send("Page.navigate", { url });
    await expect("工作台通用对话连接", 'document.querySelector("#settings:enabled") && document.querySelector("#open-workbench")?.hidden');
    await expect("重复打开复用当前窗口的工作台", `(async () => {
      const result = await chrome.runtime.sendMessage({ type: "open-workbench" });
      const tabs = await chrome.tabs.query({ currentWindow: true });
      return result?.ok && tabs.filter(tab => tab.url === location.href).length === 1;
    })()`);
    const saved = await cdp.evaluate(`Promise.all([
      chrome.runtime.sendMessage({type:"subtitle-cache", op:"put-note-draft",noteDraft:{
        draftKey:"BV1draft0001:702",site:"bilibili",bvid:"BV1draft0001",cid:"702",contextKey:"lesson",
        markdown:"# 课程摘录\\n页表记录虚拟地址映射",updatedAt:Date.now()}}),
      chrome.runtime.sendMessage({type:"subtitle-cache",op:"put-note-highlights",noteHighlights:{
        videoKey:"BV1draft0001",site:"bilibili",bvid:"BV1draft0001",updatedAt:Date.now(),
        items:[{id:"h",text:"地址空间",from:30,source:"subtitle",createdAt:Date.now()}]}})
    ]).then(results=>results.every(r=>r?.ok))`);
    assert.equal(saved, true);
    await click(cdp, "#library");
    await expect("导航和页面标题显示我的资料", 'document.querySelector("#library .label").textContent==="我的资料" && document.querySelector("#materials h1").textContent==="我的资料"');
    await expect("笔记和高亮聚合", 'document.querySelectorAll("#entries li").length===2');
    await click(cdp, "#scope + .custom-select-trigger");
    await expect("资料范围菜单与触发器等宽且选项留白一致", `(() => {
      const trigger = document.querySelector("#scope + .custom-select-trigger");
      const dropdown = trigger.closest(".custom-select-wrapper").querySelector(".custom-select-dropdown");
      const option = dropdown.querySelector(".custom-select-option");
      const t = trigger.getBoundingClientRect(), d = dropdown.getBoundingClientRect(), o = option.getBoundingClientRect();
      const style = getComputedStyle(option);
      return !dropdown.hidden && Math.abs(d.left - t.left) <= 1 && d.width >= t.width - 1 &&
        o.height >= 36 && parseFloat(style.paddingTop) >= 4 && parseFloat(style.paddingLeft) >= 8;
    })()`);
    await screenshot(cdp, path.join(dir, "scope-menu.png"));
    await click(cdp, "#scope + .custom-select-trigger");
    await click(cdp, "#kind + .custom-select-trigger");
    await click(cdp, ".custom-select-option[data-value=note]");
    await expect("按类型筛选笔记", 'document.querySelectorAll("#entries li").length===1 && document.querySelector("#entries .item-text > span").textContent.startsWith("笔记")');
    await click(cdp, "#kind + .custom-select-trigger");
    await click(cdp, '.custom-select-wrapper:has(#kind) .custom-select-option[data-value=""]');
    await expect("切回所有类型", 'document.querySelectorAll("#entries li").length===2');
    await click(cdp, "#query");
    await cdp.send("Input.insertText", { text: "页表" });
    await expect("全文查找", 'document.querySelectorAll("#entries li").length===1');
    await click(cdp, "#entries .item");
    await expect("查看笔记正文并渲染 Markdown、使用实色背景和非原生滚动条", `(() => {
      const dialog = document.querySelector("#detail");
      const text = document.querySelector("#text");
      const bg = getComputedStyle(dialog).backgroundColor;
      return Boolean(
        dialog?.open &&
        text?.textContent.includes("虚拟地址映射") &&
        text.querySelector("h2")?.textContent === "课程摘录" &&
        !text.textContent.includes("# 课程摘录") &&
        !bg.startsWith("rgba(") &&
        !bg.includes("/") &&
        text.hasAttribute("data-biliscript-scrollarea")
      );
    })()`);
    await screenshot(cdp, path.join(dir, "detail-note.png"));
    await click(cdp, "#detail [data-close]");
    await click(cdp, "#entries [aria-pressed=false]");
    await expect("收藏成功", 'document.querySelector("#entries [aria-pressed=true]")');
    await cdp.send("Page.reload");
    await expect("重载后恢复会话", 'document.readyState==="complete" && document.querySelector("#settings:enabled")');
    await click(cdp, "#library");
    await expect("重载保留收藏", 'document.querySelector("#entries [aria-pressed=true]")');
    const requests = await interceptChat(ctx);
    await click(cdp, "#entries li:first-child input");
    await click(cdp, "#entries li:last-child input");
    await click(cdp, "#group");
    await click(cdp, "#topic-name");
    await cdp.send("Input.insertText", { text: "操作系统" });
    await click(cdp, "#topic-dialog [type=submit]");
    await expect("专题包含两份资料", 'document.querySelector("#scope").selectedOptions[0]?.textContent==="操作系统" && document.querySelectorAll("#entries li").length===2');
    await captureLibrary(cdp, "topic");
    await cdp.evaluate('chrome.storage.sync.set({readerTheme:"dark",readerThemeUserSet:true})');
    await expect("工作台深色主题", 'document.documentElement.dataset.theme==="dark"');
    await captureLibrary(cdp, "dark");
    await cdp.evaluate('chrome.storage.sync.set({readerTheme:"light",readerThemeUserSet:true})');
    await expect("恢复浅色主题", 'document.documentElement.dataset.theme==="light"');
    await expect("归入专题保留选择", 'document.querySelectorAll("#entries input:checked").length===2');
    await click(cdp, "#ask");
    const attached = 'document.querySelector("iframe")?.contentDocument?.querySelector(".chat-file-chip")?.textContent.includes("2 份资料")';
    await expect("多选引用进入对话附件", attached);
    await screenshot(cdp, path.join(dir, "chat.png"));
    await click(cdp, "#tasks");
    await expect("任务列表加载", 'document.querySelector("#task-list")?.innerText.trim()');
    await screenshot(cdp, path.join(dir, "tasks.png"));
    await click(cdp, "#chat");
    await expect("切换任务保留对话附件", attached);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 680, deviceScaleFactor: 1, mobile: false });
    await click(cdp, ".workspace-sidebar-toggle", true);
    await expect("窄屏工作台显示侧栏抽屉", `(async () => {
      const drawer = document.querySelector("#sidebar-drawer");
      await Promise.allSettled(drawer.getAnimations().map(a => a.finished));
      const side = drawer.querySelector("#sidebar");
      return drawer.matches(":modal") && side.getBoundingClientRect().left === 0 &&
        side.scrollWidth <= side.clientWidth + 1 && document.elementFromPoint(innerWidth-1, innerHeight/2) === drawer;
    })()`);
    await screenshot(cdp, path.join(dir, "compact-sidebar.png"));
    await click(cdp, "#library");
    await expect("进入我的资料后收起抽屉", '!document.querySelector("#sidebar-drawer").open && !document.querySelector("#materials").hidden');
    await expect("窄屏资料无横向溢出", '["body","#materials","#results"].every(s=>{const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth+1})');
    await captureLibrary(cdp, "compact");
    await click(cdp, "#remove-topic");
    await click(cdp, "#topic-dialog [type=submit]");
    await expect("删除专题保留原资料和收藏", 'document.querySelector("#scope").options.length===2 && document.querySelectorAll("#entries li").length===2 && document.querySelector("#entries [aria-pressed=true]")');
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await click(cdp, "#chat");
    await click(cdp, "#biliscript-reading-chat-input", true);
    await cdp.send("Input.insertText", { text: "这两份资料有什么联系？" });
    assert.equal(requests.length, 0, "浏览、整理和预填引用不请求模型");
    await click(cdp, ".chat-send-btn", true);
    await expect("发送后收到模拟回复", 'document.querySelector("iframe").contentDocument.body.innerText.includes("已对照两份课程资料")');
    assert.equal(requests.length, 1);
    assert.ok(requests[0].includes("地址空间") && requests[0].includes("页表记录虚拟地址映射") && requests[0].includes("这两份资料有什么联系？"));
    checks.push("仅在发送后提交选定的两份正文和问题");
    await screenshot(cdp, path.join(dir, "answer.png"));
    const chat = expression => `(() => {
      const doc = document.querySelector("#conversation iframe").contentDocument;
      return (${expression});
    })()`;
    await cdp.evaluate('chrome.storage.sync.set({ readerContentWidth: "fill" })');
    await expect("工作台对话随内容宽度铺满且不受 800px 限制", chat(`(() => {
      const view = doc.querySelector("#biliscript-reading-view");
      const body = doc.querySelector("#biliscript-reading-tabbody-chat");
      const root = doc.querySelector(".biliscript-reading-chat");
      const card = doc.querySelector(".chat-input-card");
      const cs = doc.defaultView.getComputedStyle(body);
      const b = body.getBoundingClientRect();
      const left = b.left + parseFloat(cs.paddingLeft);
      const right = b.right - parseFloat(cs.paddingRight);
      const r = root.getBoundingClientRect(), c = card.getBoundingClientRect();
      return view?.dataset.biliscriptContentWidth === "fill" && r.width > 800 &&
        Math.abs(r.left - left) <= 1 && Math.abs(r.right - right) <= 1 &&
        Math.abs(c.left - r.left) <= 1 && Math.abs(c.right - r.right) <= 1;
    })()`));
    await cdp.evaluate('chrome.storage.sync.set({ readerContentWidth: "standard" })');
    await expect("工作台对话恢复标准内容宽度", chat(`
      doc.querySelector("#biliscript-reading-view")?.dataset.biliscriptContentWidth === "standard"
    `));
    const firstTitle = "这两份资料有什么联系？";
    await click(cdp, "#biliscript-reading-chat-more-btn", true);
    await expect("上方操作全部隐藏时菜单从行高开始，仅保留下方分隔线", chat(`(() => {
      const menu = doc.querySelector(".biliscript-reading-chat-more-menu");
      const sliders = menu.querySelector(".biliscript-reading-chat-more-typography");
      return menu.offsetWidth && !menu.getAnimations().length &&
        !menu.querySelector(".biliscript-reading-chat-more-actions").getClientRects().length &&
        getComputedStyle(sliders).borderTopWidth === "0px" && getComputedStyle(sliders).borderBottomWidth === "1px";
    })()`));
    await screenshot(cdp, path.join(dir, "display-only.png"));
    await click(cdp, "#biliscript-reading-chat-more-btn", true);
    await expect("主对话同步最近标题和当前段，内嵌页只使用工作台侧栏", chat(`
      document.querySelector("#recent [aria-current]")?.textContent === "${firstTitle}" &&
      doc.querySelector(".general-chat-title")?.textContent === "${firstTitle}" &&
      !doc.querySelector(".general-sidebar")
    `));
    await click(cdp, "#tasks");
    await click(cdp, "#start");
    const blank = chat(`!document.querySelector("#conversation").hidden &&
      doc.querySelector(".general-chat-title")?.textContent === "新聊天" &&
      !doc.querySelector(".chat-msg") && !document.querySelector("#recent [aria-current]") &&
      document.querySelector("#recent").childElementCount === 1`);
    await expect("工作台新聊天返回空白主区，不产生空历史", blank);
    await click(cdp, "#recent button:first-child");
    await expect("选择最近段还原原文与高亮", chat(`doc.body.innerText.includes("已对照两份课程资料") &&
      document.querySelector("#recent [aria-current]")?.textContent === "${firstTitle}"`));
    await click(cdp, "#start");
    await expect("工作台新聊天清除侧栏当前项", blank);
    await click(cdp, "#biliscript-reading-chat-input", true);
    await cdp.send("Input.insertText", { text: "另一个问题" });
    await click(cdp, ".chat-send-btn", true);
    await expect("首条发送后最近增加一段", chat(`doc.body.innerText.includes("已对照两份课程资料") &&
      document.querySelector("#recent").childElementCount === 2 &&
      document.querySelector("#recent > :first-child [aria-current]")?.textContent === "另一个问题"`));
    assert.equal(requests.length, 2);
    assert.ok(!requests[1].includes(firstTitle));
    await click(cdp, "#search");
    await expect("侧栏搜索保持当前对话并聚焦输入框", '!document.querySelector("#conversation").hidden && document.activeElement === document.querySelector("#history-search-input")');
    await cdp.send("Input.insertText", { text: firstTitle });
    await expect("侧栏按分段正文显示命中片段", `document.querySelectorAll("#recent .chat-history-item").length === 1 &&
      document.querySelector("#recent .chat-history-excerpt")?.textContent.includes("${firstTitle}")`);
    await click(cdp, "#history-search-clear");
    await expect("清空搜索后恢复历史", 'document.querySelectorAll("#recent .chat-history-item").length === 2');
    await click(cdp, "#library");
    await click(cdp, "#query");
    await cdp.send("Input.insertText", { text: firstTitle });
    await expect("搜索命中通用对话旧段", `document.querySelectorAll("#entries li").length === 1 &&
      document.querySelector("#entries strong")?.textContent === "${firstTitle}"`);
    await click(cdp, '#entries [aria-label^="查看详情"]');
    await expect("通用对话详情可查看和引用原文", `document.querySelector("#detail").open &&
      document.querySelector("#text .detail-message-plain")?.textContent.includes("${firstTitle}") &&
      document.querySelector("#text .markdown-body")?.textContent.includes("已对照两份课程资料") &&
      !document.querySelector("#cite").disabled`);
    await click(cdp, "#detail [data-close]");
    await click(cdp, "#entries .item");
    await expect("点击搜索结果直接回到对应话题", chat(`
      !document.querySelector("#conversation").hidden && !document.querySelector("#detail").open &&
      document.querySelector("#recent [aria-current]")?.textContent === "${firstTitle}" &&
      doc.body.innerText.includes("${firstTitle}") && !doc.body.innerText.includes("另一个问题")
    `));
    await click(cdp, "#biliscript-reading-chat-input", true);
    await cdp.send("Input.insertText", { text: "接着对照课程内容" });
    await click(cdp, ".chat-send-btn", true);
    await expect("旧话题续聊后排到最近首位", chat(`
      document.querySelector("#recent").childElementCount === 2 &&
      document.querySelector("#recent > :first-child [aria-current]")?.textContent === "${firstTitle}" &&
      doc.querySelectorAll(".chat-msg-assistant").length === 2 &&
      doc.querySelectorAll(".chat-msg-assistant")[1].innerText.includes("已对照两份课程资料")
    `));
    assert.equal(requests.length, 3);
    assert.ok(requests[2].includes(firstTitle) && !requests[2].includes("另一个问题"));
    const longAssistant = [
      "## 核心结论",
      "",
      "页表负责维护**虚拟地址到物理地址**的映射，详见 [参考资料](https://example.com/page-table)。",
      "",
      "## 核心脉络",
      "",
      ...Array.from({ length: 18 }, (_, i) => `### 第 ${i + 1} 节\n\n- 要点 ${i + 1}：记录页框号、权限位与存在位，配合 TLB 加速查询。`)
    ].join("\n");
    const video = await cdp.evaluate(`chrome.runtime.sendMessage({ type: "subtitle-cache", op: "put-conversation", conversation: {
      id: "video-chat", kind: "chat", site: "bilibili", bvid: "BV1draft0001", isVideoContext: true,
      contextRef: { bvid: "BV1draft0001", cid: "702", pageIndex: 2 }, contextTitle: "操作系统", updatedAt: 1000,
      title: "课程回顾：虚拟内存与多级页表的完整工作原理与常见性能瓶颈分析", messages: [
        { role: "user", content: "页表有哪些作用？\\n请按结构化总结输出。" },
        { role: "assistant", content: ${JSON.stringify(longAssistant)} }
      ]
    } })`);
    assert.equal(video.ok, true);
    await click(cdp, "#library");
    await expect("视频会话与通用话题按时间混排在最近列表", `
      document.querySelectorAll("#recent > div").length === 3 &&
      document.querySelector('#recent > :last-child button[data-conversation-id="video-chat"]')?.textContent.includes("课程回顾") &&
      !document.querySelector("#video-section")`);
    await click(cdp, "#search");
    await cdp.send("Input.insertText", { text: "页表负责维护" });
    await expect("侧栏按视频回答筛选且保留资料页", `!document.querySelector("#materials").hidden &&
      document.querySelectorAll("#recent .chat-history-item").length === 1 &&
      document.querySelector("#recent .chat-history-excerpt")?.textContent.includes("页表负责维护")`);
    await click(cdp, "#recent button[data-conversation-id]");
    await expect("视频会话在右侧主区打开并复用聊天界面渲染 Markdown", `(() => {
      const section = document.querySelector("#video-chat");
      const frame = section?.querySelector("iframe");
      const doc = frame?.contentDocument;
      if (!section || section.hidden || !document.querySelector("#conversation")?.hidden) return false;
      if (!doc || doc.body?.dataset.biliscriptReaderMode !== "1") return false;
      if (doc.documentElement.dataset.workbenchVideo !== "1") return false;
      const sideBtn = document.querySelector("#recent button[data-conversation-id]");
      const title = doc.querySelector(".general-chat-title");
      const sourceLink = doc.querySelector(".workbench-video-source-link");
      const messages = doc.querySelector("#biliscript-reading-chat-messages");
      const h3 = messages?.querySelector(".markdown-body h3");
      const strong = messages?.querySelector(".markdown-body strong");
      const rail = doc.querySelector('span[data-biliscript-rail="y"]');
      const historyBtn = doc.querySelector("#biliscript-reading-chat-history-btn");
      const settingsBtn = doc.querySelector("#biliscript-reading-settings-btn");
      return Boolean(
        sideBtn?.getAttribute("aria-current") === "true" &&
        document.querySelectorAll("#recent [aria-current]").length === 1 &&
        !document.querySelector("#library")?.hasAttribute("aria-current") &&
        title?.textContent?.includes("操作系统") &&
        sourceLink && !sourceLink.hidden && sourceLink.getAttribute("href")?.includes("BV1draft0001") &&
        messages?.textContent.includes("页表有哪些作用？") &&
        h3?.textContent === "核心结论" &&
        strong?.textContent === "虚拟地址到物理地址" &&
        !messages.textContent.includes("## 核心结论") &&
        getComputedStyle(messages).scrollbarWidth === "none" &&
        rail && rail.getBoundingClientRect().height > 0 &&
        (!historyBtn || getComputedStyle(historyBtn).display === "none") &&
        !settingsBtn?.getClientRects().length &&
        !doc.querySelector(".biliscript-reading-tabs")?.getClientRects().length &&
        !document.querySelector("#detail")?.open
      );
    })()`);
    await screenshot(cdp, path.join(dir, "video-chat.png"));
    await click(cdp, "#recent .chat-history-item[data-segment-id] button:first-child");
    await expect("切回主对话时保留原有段并清除视频会话高亮", chat(`
      !document.querySelector("#conversation").hidden &&
      document.querySelector("#video-chat").hidden &&
      !document.querySelector("#recent button[data-conversation-id][aria-current]") &&
      doc.querySelector(".general-chat-title")?.textContent === "${firstTitle}" &&
      document.querySelector("#recent [aria-current]")?.textContent === "${firstTitle}"
    `));
    async function sample(palette, theme) {
      const name = palette + "-" + theme;
      await cdp.evaluate(`chrome.storage.sync.set({ readerTheme: "${theme}", readerPalette: "${palette}", readerThemeUserSet: true })`);
      await expect(name + " 工作台和内嵌页主题一致，当前段高亮", chat(`
        document.documentElement.matches('[data-palette="${palette}"][data-theme="${theme}"]') &&
        doc.querySelector('#biliscript-reading-view[data-palette="${palette}"][data-theme="${theme}"]') &&
        getComputedStyle(document.querySelector("#sidebar")).backgroundColor === doc.defaultView.getComputedStyle(doc.body).backgroundColor &&
        ("${theme}" !== "light" || getComputedStyle(document.querySelector("#start")).backgroundColor === "oklch(1 0 0)") &&
        doc.querySelector(".chat-input-card").getBoundingClientRect().width >= 640 &&
        getComputedStyle(document.querySelector("#recent .chat-history-item.is-active")).backgroundColor !== "rgba(0, 0, 0, 0)" &&
        getComputedStyle(document.querySelector("#recent [aria-current]")).backgroundColor === "rgba(0, 0, 0, 0)" &&
        document.querySelector("#settings").getBoundingClientRect().bottom >= innerHeight - 32
      `));
      await screenshot(cdp, path.join(dir, "chat-" + name + ".png"));
    }
    await sample("flyme", "dark");
    await sample("editorial", "dark");
    await sample("editorial", "light");
    await sample("flyme", "light");
    await click(cdp, "#recent .chat-history-item[data-segment-id]:not(:has([aria-current])) .remove-segment");
    await click(cdp, ".confirm-dialog-confirm-danger", true);
    await expect("删除另一段后保留当前段和视频会话", chat(`document.querySelector("#recent").childElementCount === 2 &&
      document.querySelector("#recent [aria-current]")?.textContent === "${firstTitle}" &&
      document.querySelector("#recent button[data-conversation-id]")?.textContent.includes("课程回顾") && doc.body.innerText.includes("已对照两份课程资料")`));
    const sidebarWidth = await cdp.evaluate('document.querySelector("#sidebar").getBoundingClientRect().width');
    const handle = await cdp.evaluate(`(() => {
      const rect = document.querySelector("#sidebar-resizer").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...handle });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...handle, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handle.x + 48, y: handle.y, button: "left", buttons: 1 });
    const resizeLine = await cdp.evaluate('getComputedStyle(document.querySelector("#sidebar-resizer"), "::after").backgroundColor');
    assert.ok(resizeLine === "rgba(0, 0, 0, 0)" || resizeLine === "transparent", `拖动时出现分隔线高亮: ${resizeLine}`);
    checks.push("拖动侧栏时不显示蓝色分隔线");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: handle.x + 48, y: handle.y, button: "left", buttons: 0, clickCount: 1 });
    await expect("拖动侧栏分隔条调整宽度", `Math.abs(document.querySelector("#sidebar").getBoundingClientRect().width - (${sidebarWidth} + 48)) < 2 && Boolean(localStorage.getItem("biliscript.workbench.sidebarWidth"))`);
    await checkSidebarMotion(cdp);
    await click(cdp, "#library");
    await expect("我的资料打开并聚焦资料搜索框", '!document.querySelector("#materials").hidden && document.activeElement === document.querySelector("#query")');
    await expect("工作台浅色统一柔和底色", `(() => {
      const probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      const ctx = probe.getContext("2d");
      const rgb = (raw) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = raw;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).join(",");
      };
      const sidebar = rgb(getComputedStyle(document.querySelector("#sidebar")).backgroundColor);
      const body = rgb(getComputedStyle(document.body).backgroundColor);
      const doc = document.querySelector("#conversation iframe").contentDocument;
      const frame = rgb(doc.defaultView.getComputedStyle(doc.body).backgroundColor);
      return sidebar === "249,250,251" && body === sidebar && frame === sidebar;
    })()`);
    await click(cdp, "#collapse");
    await expect("折叠侧栏只保留图标栏", 'document.body.dataset.sidebarCollapsed === "1" && Math.round(document.querySelector("#sidebar").getBoundingClientRect().width) === 60 && getComputedStyle(document.querySelector(".shortcuts")).display === "none" && document.querySelector("#collapse").getAttribute("aria-label") === "展开侧栏"');
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 800, y: 400 });
    await expect("折叠后静止时显示 logo", 'getComputedStyle(document.querySelector("#collapse")).opacity === "0" && getComputedStyle(document.querySelector(".brand-logo")).visibility === "visible"');
    const logo = await cdp.evaluate(`(() => {
      const rect = document.querySelector("#sidebar").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + 18 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...logo });
    await expect("折叠后悬停 logo 显示展开按钮", 'getComputedStyle(document.querySelector("#collapse")).opacity === "1" && getComputedStyle(document.querySelector(".brand-logo")).visibility === "hidden"');
    await screenshot(cdp, path.join(dir, "collapsed.png"));
    await click(cdp, "#collapse");
    await expect("展开侧栏恢复拖动宽度", `!document.body.dataset.sidebarCollapsed && Math.abs(document.querySelector("#sidebar").getBoundingClientRect().width - (${sidebarWidth} + 48)) < 2 && document.querySelector("#collapse").getAttribute("aria-expanded") === "true"`);
    await click(cdp, "#settings");
    await expect("左下角设置打开通用对话设置面板并隐藏顶栏齿轮", `(() => {
      const doc = document.querySelector("#conversation iframe").contentDocument;
      return !document.querySelector("#conversation").hidden &&
        doc.querySelector("#biliscript-reading-settings-panel")?.hidden === false &&
        !doc.querySelector("#biliscript-reading-settings-btn")?.getClientRects().length;
    })()`);
    await expect("工作台内嵌对话由外层侧栏提供历史列表", `(() => {
      const doc = document.querySelector("#conversation iframe").contentDocument;
      return !doc.querySelector("#biliscript-reading-chat-history-btn")?.getClientRects().length;
    })()`);
    await screenshot(cdp, path.join(dir, "settings.png"));
    assert.deepEqual(errors, []);
  } catch (error) {
    await screenshot(cdp, path.join(dir, "failure.png")).catch(() => {});
    throw error;
  }
}

try {
  await withBrowser({ muted: true }, run);
} finally {
  await writeEvidence(dir, { checks, errors, appearance });
}
