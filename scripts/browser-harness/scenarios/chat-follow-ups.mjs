import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, waitFor, withBrowser, writeEvidence
} from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "chat-follow-ups"));
const css = ["tokens-primitive", "reader", "reader-gate", "reader-chat"]
  .map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8")).join("\n");
const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      export { buildChatTabBodyHtml } from "./apps/extension/src/reader/chat/template.ts";
      export { createReaderChatComposer } from "./packages/reader/src/views/chat-tab-composer.ts";
      export { applyProviderPrefs, applyContextToMain } from "./packages/reader/src/chat/chat-state.ts";
      export { createChatSuggestionsSlot } from "./apps/extension/src/reader/chat/suggestions-slot.ts";
      export { filterVideoAnswer } from "./packages/core/src/ai/video-questions.ts";
      export { createChatRuntime } from "./apps/extension/src/chat/chat-runtime.ts";`
  },
  bundle: true, write: false, globalName: "Chat", platform: "browser"
});

await withBrowser({ loadExtension: false }, async ctx => {
  const viewport = { width: 360, height: 720, deviceScaleFactor: 1, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  const checks = [];
  const run = expression => cdp.evaluate(expression);
  const check = async (name, condition) => {
    const ok = Boolean(await run(condition));
    checks.push({ name, ok });
    log((ok ? "PASS " : "FAIL ") + name);
    if (!ok) process.exitCode = 1;
  };
  async function click(selector) {
    const point = await waitFor(selector, () => run(`(() => {
      const el = find(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return box.width && box.height && el.contains(document.elementFromPoint(x, y)) && { x, y };
    })()`));
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }
  async function type(text) {
    await click("#biliscript-reading-chat-input");
    await cdp.send("Input.insertText", { text });
  }
  try {
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body data-biliscript-reader-mode="1" style="margin:0">
          <div id="biliscript-reading-view" class="open" data-palette="flyme" data-theme="light"
            style="--biliscript-script-left:0px;--biliscript-script-top:0px;--biliscript-script-width:100vw;--biliscript-script-height:100vh;width:100vw;height:100vh">
            <div class="biliscript-reading-script-panel"><div class="biliscript-reading-tab-body is-active"></div></div>
          </div>
        </body></html>`
    });
    await run(outputFiles[0].text);
    await run(`
      const find = selector => document.querySelector(selector);
      find(".biliscript-reading-tab-body").innerHTML = Chat.buildChatTabBodyHtml();
      const input = find("#biliscript-reading-chat-input");
      const sendBtn = find(".chat-send-btn");
      const posted = [];
      let receive;
      const noop = () => {};
      const notice = { clear: noop, show: noop };
      Chat.applyContextToMain({ isVideoContext: true, title: "视频" });
      Chat.applyProviderPrefs({
        providers: [{ id: "local", name: "本地", enabled: true }],
        aiPrefs: { aiSystemPrompt: "" }, webSearchEnabled: false, chatThinkingLevel: null
      });
      const suggestions = Chat.createChatSuggestionsSlot({
        messages: find(".chat-messages"), id: "questions", onPick: text => composer.sendViaInputBox(text)
      });
      const chatRuntime = Chat.createChatRuntime({
        input, messages: find(".chat-messages"),
        shouldSuggestQuestions: () => true,
        getProviderId: () => "local", getSelectedModel: () => "test",
        getTimestampNavDeps: () => ({}),
        store: { isCurrent: () => true, persistCurrent: async () => {} },
        ensureCurrentContextForSend: async () => ({ pass: true }),
        ui: {
          setStreamingUiState: active => composer.setStreamingUiState(active),
          messagesNotice: notice, inputNotice: notice, hideHistoryPopover: noop,
          removeCenteredState: noop, removeSuggestions: suggestions.clear, resetSuggestions: suggestions.reset,
          autosizeInput: () => composer.autosizeInput()
        },
        connectPort: () => ({
          onMessage: { addListener: fn => { receive = fn; } }, onDisconnect: { addListener: noop },
          postMessage: msg => posted.push(msg), disconnect: noop
        })
      });
      const composer = Chat.createReaderChatComposer({ input, sendBtn, chatRuntime });
      composer.bind();
      const fits = () => [".chat-input-card", ".chat-input-bar", ".chat-follow-ups"].every(selector => {
        const el = find(selector);
        return el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth;
      });
    `);
    await type("梳理视频里的主要观点");
    await click(".chat-send-btn");
    await type("请按时间顺序列出每个观点的论据和对应的原文");
    await click(".chat-follow-up-actions button:last-child");
    await type("补充一条要求");
    await check("窄栏同时容纳队列和发送操作", "fits() && posted.length === 1");
    await screenshot(cdp, path.join(out, "queue.png"));
    await click(".chat-follow-up-actions button:first-child");
    await click('.chat-follow-ups button[aria-label="编辑待发消息"]');
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, width: 320 });
    await check("原位编辑时保留停止按钮", "fits() && !!find('.chat-send-btn.is-stop')");
    await screenshot(cdp, path.join(out, "edit.png"));
    await click(".chat-follow-ups li:first-child button:last-child");
    await run(`receive({ type: "steer-request", requestId: "batch", expiresAt: Date.now() + 5000 })`);
    await check("临时切换只追加指定消息", "posted[1]?.prompts.join('') === '补充一条要求'");
    await run(`receive({ type: "steer-accepted", requestId: "batch",
      messages: [{ id: "follow-up", content: posted[1].prompts[0], createdAt: Date.now() }] })`);
    await run('receive({ type: "done" })');
    await check("回答完成后自动发送并收起队列",
      "posted[2]?.prompt.startsWith('请按时间顺序') && find('.chat-follow-ups').hidden");
    await run(`
      const answer = Chat.filterVideoAnswer({ postMessage: receive });
      answer.postMessage({ type: "token-batch", data: ["第一段引用了实测数据。", "<bs-que"] });
      answer.postMessage({ type: "token", data: 'stions>["实测数据来自哪里？","如何复现测试？","还有哪些局限？"]' });
      answer.postMessage({ type: "done" });
    `);
    await check("窄栏在回答后显示三条追问，正文不含推荐标记", `
      find("#questions").querySelectorAll(".chat-chip").length === 3 &&
      !find(".chat-messages").textContent.includes("bs-que") &&
      !find(".chat-hero") && find("#questions").scrollWidth <= find(".chat-messages").clientWidth + 1`);
    await screenshot(cdp, path.join(out, "questions.png"));
    await click("#questions .chat-chip");
    await check("点击追问只发送选中的问题", "posted.length === 4 && posted[3].prompt === '实测数据来自哪里？'");
  } catch (error) {
    checks.push({ name: error.message, ok: false });
    await screenshot(cdp, path.join(out, "failure.png"));
    throw error;
  } finally {
    await writeEvidence(out, { checks });
  }
});
