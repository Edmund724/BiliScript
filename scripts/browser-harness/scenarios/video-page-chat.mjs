import { CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser } from "../harness.mjs";
import { clickReader } from "../reader-actions.mjs";
import { startMockBilibiliProxy, TEST_VIDEO_URL } from "../../firefox-smoke/detached-reader-smoke.mjs";

async function click(cdp, selector, frame = "") {
  const point = await waitFor(selector, () => cdp.evaluate(`(() => {
    const frame = ${frame ? `document.querySelector("#${frame}:not([hidden]) iframe")` : "null"};
    const doc = frame?.contentDocument ?? document;
    const target = [...doc.querySelectorAll(${JSON.stringify(selector)})].find(node => node.getClientRects().length);
    if (!target || target.disabled || target.closest("[inert]")) return;
    const box = target.getBoundingClientRect(), offset = frame?.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (!box.width || !box.height || !target.contains(doc.elementFromPoint(x,y))) return;
    const pos = { x: x + (offset?.x ?? 0), y: y + (offset?.y ?? 0) };
    if (!frame || document.elementFromPoint(pos.x,pos.y) === frame) return pos;
  })()`), { timeoutMs: 8000 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
}

const sent = new Map();
const proxy = await startMockBilibiliProxy({
  onChatRequest({ messages }) {
    const question = JSON.stringify(messages.at(-1)).match(/PERF_QUESTION_\d+/)?.[0];
    if (question) sent.set(question, {
      subtitles: JSON.stringify(messages).includes("冒烟字幕第一句"),
      page: JSON.stringify(messages.at(-1)).includes("PAGE_REFERENCE_SAMPLE")
    });
  }
});
try {
  await withBrowser({
    extraArgs: ["--proxy-server=http://127.0.0.1:" + proxy.port, "--ignore-certificate-errors-spki-list=" + proxy.spki]
  }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
    await worker.ensureAlive();
    ctx.cdps.push(worker.handle.cdp);
    await worker.evaluate('chrome.storage.local.set({generalPageSharing:"manual"})');
    await worker.evaluate(`chrome.storage.sync.set({
      readerSplitLayout:false, generalChatMode:"window", webSearchEnabled:false,
      aiProviders: [{ id:"fixture", presetId:"custom", name:"本地测试", baseUrl:"https://api.deepseek.com",
        enabled:true, requiresKey:false, protocol:"openai", models:["test"] }],
      defaultAiModel:"fixture::test"
    })`);
    await cdp.send("Page.navigate", { url: TEST_VIDEO_URL });
    await click(cdp, "#biliscript-script-button");
    await cdp.evaluate(`(() => {
      const article = document.createElement("article");
      article.textContent = "PAGE_REFERENCE_SAMPLE " + "网页正文".repeat(100);
      document.body.append(article);
    })()`);
    await clickReader(cdp, "#biliscript-reading-chat-history-btn");
    await clickReader(cdp, "#biliscript-reading-chat-history-main-btn");
    const target = await waitFor("主对话侧栏", async () => {
      const targets = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
      return targets.find(item => item.url.includes("/side-panel.html?general=1"));
    });
    const panel = await CDP.connect(target.webSocketDebuggerUrl);
    ctx.cdps.push(panel);
    const check = async (label, frame, assertion) => {
      await waitFor(label, () => panel.evaluate(`(() => {
        const d = document.querySelector("#${frame}:not([hidden]) iframe")?.contentDocument;
        return d?.body?.dataset.biliscriptReaderMode === "1" && (${assertion});
      })()`), { timeoutMs: 9000 });
      log("PASS " + label);
    };
    const input = "#biliscript-reading-chat-input";
    const tabs = 'd.querySelector(".biliscript-reading-tabs")?.offsetWidth > 0';
    const attached = 'd.querySelector(".chat-video-context")?.getAttribute("aria-pressed") === "true"';
    const send = async (index, withSubtitle, withPage) => {
      const question = "PERF_QUESTION_" + index;
      await click(panel, input, "video-chat");
      await panel.send("Input.insertText", { text: question });
      await click(panel, "#biliscript-reading-chat-send-btn", "video-chat");
      await check("收到模拟回复 " + index, "video-chat", `d.body.innerText.includes("测试回复 ${index}")`);
      if (sent.get(question)?.subtitles !== withSubtitle) throw new Error("模型请求中的字幕状态不符 " + index);
      if (sent.get(question)?.page !== withPage) throw new Error("模型请求中的网页引用不符 " + index);
    };
    try {
      await check("视频页主对话显示阅读入口", "conversation", tabs);
      await click(panel, input, "conversation");
      await panel.send("Input.insertText", { text: "保留这段草稿" });
      await click(panel, "#biliscript-reading-tab-subtitle", "conversation");
      await check("读取当前视频的字幕正文", "video-chat", 'd.body.innerText.includes("冒烟字幕第一句")');
      await click(panel, "#biliscript-reading-tab-overview", "video-chat");
      await check("打开概览", "video-chat", 'd.querySelector("#biliscript-reading-tabbody-overview")?.offsetHeight > 0');
      await click(panel, "#biliscript-reading-tab-chat", "video-chat");
      await check("返回原对话保留草稿", "conversation", `d.querySelector("${input}")?.value === "保留这段草稿"`);
      await click(panel, "#biliscript-reading-chat-new-btn", "conversation");
      await check("视频页新聊天附上字幕", "video-chat", tabs + " && " + attached);
      await check("视频会话使用共用时间线和网页入口", "video-chat",
        '!!d.querySelector(".chat-turns") && !!d.querySelector(".general-page-add") && !d.querySelector(".general-page-chip")');
      await click(panel, ".chat-tools-btn", "video-chat");
      await check("工具菜单就绪", "video-chat", '!d.querySelector(".chat-tools-menu").getAnimations().length');
      await click(panel, ".general-page-add", "video-chat");
      await check("视频按需共享网页", "video-chat",
        '!!d.querySelector(".general-page-dialog[open] .general-page-row") && !d.querySelector(".general-page-option")');
      await click(panel, ".general-page-row", "video-chat");
      await click(panel, ".general-page-dialog .confirm-dialog-confirm", "video-chat");
      await check("手动选择后同时保留字幕和网页引用", "video-chat",
        attached + ' && !!d.querySelector(".general-page-chip")');
      await send(1, true, true);
      await click(panel, ".general-page-remove", "video-chat");
      await click(panel, ".chat-video-context", "video-chat");
      await check("移除字幕保留阅读入口", "video-chat", tabs + " && !(" + attached + ")");
      await click(panel, input, "video-chat");
      await panel.send("Input.insertText", { text: "/" });
      await check("移除字幕仍可调用通用技能", "video-chat",
        `!!d.querySelector('[data-slash-command="generative_ui"]') && !d.querySelector('[data-slash-command="note"]')`);
      await panel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
      await send(2, false, false);
      await click(panel, ".chat-video-context", "video-chat");
      await send(3, true, false);
      await click(panel, "#biliscript-reading-chat-more-btn", "video-chat");
      await click(panel, ".general-popout", "video-chat");
      const detached = await waitFor("弹出视频话题", async () => {
        const targets = await (await fetch(`http://127.0.0.1:${ctx.browser.port}/json/list`)).json();
        return targets.find(item => item.url.includes("side-panel.html?general=1&popup=1&conversation="));
      });
      const popup = await CDP.connect(detached.webSocketDebuggerUrl);
      ctx.cdps.push(popup);
      await waitFor("独立窗口续接原视频话题", () => popup.evaluate(`
        document.querySelector("#video-chat:not([hidden]) iframe")?.contentDocument?.body.innerText.includes("测试回复 3")
      `));
      log("PASS 独立窗口续接视频话题");
      await click(panel, input, "video-chat");
      await panel.send("Input.insertText", { text: "PERF_QUESTION_4" });
      await waitFor("视频草稿跨窗口同步", () => popup.evaluate(`
        document.querySelector("#video-chat iframe")?.contentDocument?.querySelector("${input}")?.value === "PERF_QUESTION_4"
      `));
      await click(popup, ".chat-video-context", "video-chat");
      await check("独立窗口移除字幕同步到侧栏", "video-chat", "!(" + attached + ")");
      await click(popup, "#biliscript-reading-chat-send-btn", "video-chat");
      await check("侧栏同步视频回复并清空已发草稿", "video-chat",
        `d.querySelector("${input}").value === "" && d.body.innerText.split("测试回复 4").length === 2`);
      if (sent.get("PERF_QUESTION_4")?.subtitles !== false) throw new Error("独立窗口仍发送了已移除的字幕");
      await popup.send("Page.close");
      await click(panel, ".workspace-sidebar-toggle", "video-chat");
      await click(panel, "#start");
      await check("抽屉新聊天重新附上字幕", "video-chat", attached +
        ' && !d.querySelector(".chat-history-popover") && !d.querySelector(".chat-msg")');
      await click(panel, ".chat-video-context", "video-chat");
      await click(panel, input, "video-chat");
      await panel.send("Input.insertText", { text: "/new" });
      await click(panel, "#biliscript-reading-chat-send-btn", "video-chat");
      await check("命令新聊天恢复字幕引用", "video-chat", attached);
      await screenshot(panel, artifactDir("scenarios/video-page-chat/chat.png"));
      await click(panel, ".chat-video-context", "video-chat");
      await check("换片前移除引用", "video-chat", "!(" + attached + ")");
      await click(panel, input, "video-chat");
      await panel.send("Input.insertText", { text: "视频草稿" });
      async function visitPage(button, section) {
        await click(panel, ".workspace-sidebar-toggle", "video-chat");
        await click(panel, button);
        await waitFor(button + " 页面不显示返回箭头", () => panel.evaluate('!document.querySelector("[data-workspace-back]")'));
        await click(panel, section + " .workspace-drawer-btn");
        await click(panel, "#chat");
        await check(button + " 返回视频会话保留草稿和移除状态", "video-chat",
          `d.querySelector("${input}")?.value === "视频草稿" && !(${attached})`);
      }
      await visitPage("#library", "#materials");
      await visitPage("#tasks", "#jobs");
      await click(panel, input, "video-chat");
      await panel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", modifiers: 2, windowsVirtualKeyCode: 65 });
      await panel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
      await cdp.evaluate('history.pushState({}, "", "/video/BV1test000001/")');
      await check("同一标签页切视频后绑定新视频", "video-chat", attached + " && " + tabs);
      await cdp.send("Page.navigate", { url: "https://www.bilibili.com/" });
      await check("普通页收起阅读入口", "conversation", "!(" + tabs + ")");
      await cdp.send("Page.navigate", { url: TEST_VIDEO_URL });
      await check("回到视频页恢复入口和通用草稿", "conversation", tabs +
        ` && d.querySelector("${input}")?.value === "保留这段草稿"`);
      await click(panel, input, "conversation");
      await panel.send("Input.insertText", { text: "PERF_QUESTION_5" });
      await click(panel, "#biliscript-reading-chat-send-btn", "conversation");
      await check("普通话题收到回复", "conversation", 'd.body.innerText.includes("测试回复 5")');
      await click(panel, ".workspace-sidebar-toggle", "conversation");
      await click(panel, "#recent .chat-history-open[data-id]");
      await check("从历史返回视频", "video-chat", 'd.body.innerText.includes("测试回复 3")');
      await click(panel, ".workspace-sidebar-toggle", "video-chat");
      await click(panel, "#recent .chat-history-remove[data-segment-id]");
      await check("删除普通话题保留视频问答", "video-chat",
        'd.body.innerText.includes("测试回复 3") && !document.querySelector("#recent [data-segment-id]")');
      await click(panel, ".bs-undo-btn", "video-chat");
      await check("原位撤销恢复普通话题", "video-chat",
        'd.body.innerText.includes("测试回复 3") && !!document.querySelector("#recent [data-segment-id]")');
    } catch (error) {
      await screenshot(panel, artifactDir("scenarios/video-page-chat/failure.png"));
      throw error;
    }
  });
} finally {
  await proxy.close();
}
