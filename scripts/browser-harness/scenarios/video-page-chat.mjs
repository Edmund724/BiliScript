import { CDP, artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser } from "../harness.mjs";
import { clickReader } from "../reader-actions.mjs";
import { startMockBilibiliProxy, TEST_VIDEO_URL } from "../../firefox-smoke/detached-reader-smoke.mjs";

async function click(cdp, selector, frame = "") {
  const point = await waitFor(selector, () => cdp.evaluate(`(() => {
    const frame = ${frame ? `document.querySelector("#${frame}:not([hidden]) iframe")` : "null"};
    const doc = frame?.contentDocument ?? document;
    const target = doc.querySelector(${JSON.stringify(selector)});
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
    if (question) sent.set(question, JSON.stringify(messages).includes("冒烟字幕第一句"));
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
    const send = async (index, withSubtitle) => {
      const question = "PERF_QUESTION_" + index;
      await click(panel, input, "page-reader");
      await panel.send("Input.insertText", { text: question });
      await click(panel, "#biliscript-reading-chat-send-btn", "page-reader");
      await check("收到模拟回复 " + index, "page-reader", `d.body.innerText.includes("测试回复 ${index}")`);
      if (sent.get(question) !== withSubtitle) throw new Error("模型请求中的字幕状态不符 " + index);
    };
    try {
      await check("视频页主对话显示阅读入口", "conversation", tabs);
      await click(panel, input, "conversation");
      await panel.send("Input.insertText", { text: "保留这段草稿" });
      await click(panel, "#biliscript-reading-tab-subtitle", "conversation");
      await check("读取当前视频的字幕正文", "page-reader", 'd.body.innerText.includes("冒烟字幕第一句")');
      await click(panel, "#biliscript-reading-tab-overview", "page-reader");
      await check("打开概览", "page-reader", 'd.querySelector("#biliscript-reading-tabbody-overview")?.offsetHeight > 0');
      await click(panel, "#biliscript-reading-tab-chat", "page-reader");
      await check("返回原对话保留草稿", "conversation", `d.querySelector("${input}")?.value === "保留这段草稿"`);
      await click(panel, "#biliscript-reading-chat-new-btn", "conversation");
      await check("视频页新聊天附上字幕", "page-reader", tabs + " && " + attached);
      await send(1, true);
      await click(panel, ".chat-video-context", "page-reader");
      await check("移除字幕保留阅读入口", "page-reader", tabs + " && !(" + attached + ")");
      await send(2, false);
      await click(panel, ".chat-video-context", "page-reader");
      await send(3, true);
      await click(panel, "#biliscript-reading-chat-history-btn", "page-reader");
      await click(panel, "#biliscript-reading-chat-history-new-btn", "page-reader");
      await check("抽屉新聊天重新附上字幕", "page-reader", attached +
        ' && d.querySelector(".chat-history-popover").hidden && !d.querySelector(".chat-msg")');
      await click(panel, ".chat-video-context", "page-reader");
      await click(panel, input, "page-reader");
      await panel.send("Input.insertText", { text: "/new" });
      await click(panel, "#biliscript-reading-chat-send-btn", "page-reader");
      await check("命令新聊天恢复字幕引用", "page-reader", attached);
      await screenshot(panel, artifactDir("scenarios/video-page-chat/chat.png"));
      await click(panel, ".chat-video-context", "page-reader");
      await check("换片前移除引用", "page-reader", "!(" + attached + ")");
      await cdp.evaluate('history.pushState({}, "", "/video/BV1test000001/")');
      await check("同一标签页切视频后绑定新视频", "page-reader", attached + " && " + tabs);
      await cdp.send("Page.navigate", { url: "https://www.bilibili.com/" });
      await check("普通页收起阅读入口", "conversation", "!(" + tabs + ")");
      await cdp.send("Page.navigate", { url: TEST_VIDEO_URL });
      await check("回到视频页恢复入口和通用草稿", "conversation", tabs +
        ` && d.querySelector("${input}")?.value === "保留这段草稿"`);
    } catch (error) {
      await screenshot(panel, artifactDir("scenarios/video-page-chat/failure.png"));
      throw error;
    }
  });
} finally {
  await proxy.close();
}
