import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages } from "../../apps/extension/src/ai/context.js";
import { normalizeConversations } from "../../apps/extension/src/ai/conversation.js";
import {
  buildQuoteInjectedOutgoingPrompt,
  CHAT_QUOTE_MAX_CHARS,
  formatChatQuoteSingleLine,
  normalizeChatMessageQuote,
  type ChatMessageQuote
} from "../../apps/extension/src/chat/message-quote.js";
import { createChatStreamRenderer } from "../../apps/extension/src/chat/chat-stream-render.js";
import { createUserMessageEditController } from "../../apps/extension/src/chat/user-message-edit.js";
import { createChatRuntime, type CreateChatRuntimeDeps } from "../../apps/extension/src/chat/chat-runtime.js";
import {
  applyContextToMain,
  applyLiveContextSnapshot,
  chatSessionState
} from "../../apps/extension/src/chat/chat-state.js";
import {
  createChatQuoteUi,
  resolveChatSelectionTarget
} from "../../apps/extension/src/reader/chat-quote-ui.js";
import {
  createReaderChatComposer,
  QUOTE_TEXT_REQUIRED_NOTICE
} from "../../apps/extension/src/reader/chat-tab-composer.js";
import { buildChatTabBodyHtml } from "../../apps/extension/src/reader/chat-template.js";
import { ids } from "../../apps/extension/src/shared/dom-ids.js";
import { resetModuleState } from "../setup.js";

function selectNodeRange(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
  const selection = window.getSelection();
  if (!selection) {
    throw new Error("missing selection");
  }
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function createFinishedAssistantMessage(html: string): HTMLDivElement {
  const msg = document.createElement("div");
  msg.className = "chat-msg chat-msg-assistant";
  const body = document.createElement("div");
  body.className = "chat-msg-assistant-body markdown-body";
  body.innerHTML = html;
  const actions = document.createElement("div");
  actions.className = "chat-msg-actions";
  actions.textContent = "复制";
  msg.append(body, actions);
  return msg;
}

function createFinishedUserMessage(text: string, quoteText?: string): HTMLDivElement {
  const msg = document.createElement("div");
  msg.className = "chat-msg chat-msg-user";
  const body = document.createElement("div");
  body.className = quoteText ? "chat-msg-user-body has-quote" : "chat-msg-user-body";
  if (quoteText) {
    const quote = document.createElement("div");
    quote.className = "chat-msg-user-quote";
    quote.textContent = quoteText;
    const followUp = document.createElement("div");
    followUp.className = "chat-msg-user-text";
    followUp.textContent = text;
    body.append(quote, followUp);
  } else {
    body.textContent = text;
  }
  const actions = document.createElement("div");
  actions.className = "chat-msg-actions";
  actions.textContent = "编辑";
  msg.append(body, actions);
  return msg;
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("对话页划词引用领域逻辑与多轮上下文持久化", () => {
  it("规范化引用文本保留换行并按 4000 字符截断，拒绝非法角色或空白内容", () => {
    expect(normalizeChatMessageQuote({ text: "  第一行\r\n第二行  ", sourceRole: "assistant" })).toEqual({
      text: "第一行\n第二行",
      sourceRole: "assistant"
    });
    expect(normalizeChatMessageQuote({ text: "   ", sourceRole: "assistant" })).toBeUndefined();
    expect(normalizeChatMessageQuote({ text: "hello", sourceRole: "system" })).toBeUndefined();

    const longText = "a".repeat(CHAT_QUOTE_MAX_CHARS + 50);
    const normalized = normalizeChatMessageQuote({ text: longText, sourceRole: "user" });
    expect(normalized?.text.length).toBe(CHAT_QUOTE_MAX_CHARS);
    expect(normalized?.text.endsWith("…")).toBe(true);
    expect(formatChatQuoteSingleLine("第一行\n  第二行\t第三行")).toBe("第一行 第二行 第三行");
  });

  it("发送提示词与多轮历史回放均保留引用来源角色与完整引用内容", () => {
    const quote: ChatMessageQuote = {
      text: "第一段关键结论\n第二段依据",
      sourceRole: "assistant"
    };
    const prompt = buildQuoteInjectedOutgoingPrompt("展开讲讲第二段", quote);
    expect(prompt).toContain('<quoted_message source="AI 回复">');
    expect(prompt).toContain("> 第一段关键结论\n> 第二段依据");
    expect(prompt).toContain("展开讲讲第二段");

    const messages = buildMessages({
      context: { title: "测试视频", isVideoContext: true },
      userPrompt: "下一轮问题",
      history: [
        { role: "user", content: "第一轮追问", quote },
        { role: "assistant", content: "第一轮回答" }
      ]
    });
    const historicalUser = messages.find(
      (item) => item.role === "user" && item.content.includes("第一轮追问")
    );
    expect(historicalUser?.content).toContain('<quoted_message source="AI 回复">');
    expect(historicalUser?.content).toContain("> 第一段关键结论\n> 第二段依据");
  });

  it("会话历史持久化规范化保留合法 quote 并丢弃非法值", () => {
    const normalized = normalizeConversations([
      {
        id: "conv_quote_1",
        kind: "chat",
        title: "引用历史",
        contextKey: "bilibili:BV1test000000:1",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test000000",
        createdAt: 100,
        updatedAt: 200,
        messages: [
          {
            role: "user",
            content: "为什么这里这样设计？",
            quote: { text: "核心架构结论", sourceRole: "assistant" }
          },
          {
            role: "user",
            content: "无效引用应被清理",
            quote: { text: "   ", sourceRole: "invalid" }
          }
        ]
      }
    ]);
    expect(normalized).toHaveLength(1);
    const firstConv = normalized[0];
    expect(firstConv?.kind).toBe("chat");
    if (firstConv?.kind === "chat") {
      const msg0 = firstConv.messages[0];
      const msg1 = firstConv.messages[1];
      expect(msg0?.role === "user" ? msg0.quote : undefined).toEqual({
        text: "核心架构结论",
        sourceRole: "assistant"
      });
      expect(msg1?.role === "user" ? msg1.quote : undefined).toBeUndefined();
    }
  });
});

describe("对话页划词选区判定与悬浮胶囊交互", () => {
  it("仅允许单条已完成 AI/用户消息正文划选，排除思考链、流式态、操作栏、既有引用块与跨消息选区", () => {
    const messages = document.createElement("main");
    messages.className = "chat-messages";

    const assistantMsg = createFinishedAssistantMessage("<p>GitHub Actions <code>verify</code> 流水线</p>");
    const thought = document.createElement("div");
    thought.className = "chat-thought-chain";
    thought.textContent = "内部思考内容";
    assistantMsg.prepend(thought);

    const streamingMsg = document.createElement("div");
    streamingMsg.className = "chat-msg chat-msg-assistant chat-msg-streaming";
    const streamStable = document.createElement("div");
    streamStable.className = "chat-stream-stable markdown-body";
    streamStable.textContent = "正在流式输出的正文";
    const cursor = document.createElement("span");
    cursor.className = "chat-msg-cursor";
    streamingMsg.append(streamStable, cursor);

    const userMsg = createFinishedUserMessage("这是我的追问正文", "上一轮引用的内容");
    const editingUserMsg = createFinishedUserMessage("编辑中的文本");
    editingUserMsg.classList.add("is-editing");

    messages.append(assistantMsg, streamingMsg, userMsg, editingUserMsg);
    document.body.appendChild(messages);

    const assistantP = assistantMsg.querySelector("p");
    const assistantTextNode = assistantP?.firstChild;
    expect(assistantTextNode).toBeTruthy();
    if (assistantTextNode) {
      const target = resolveChatSelectionTarget(messages, selectNodeRange(assistantTextNode, 0, assistantTextNode, 14));
      expect(target?.quote).toEqual({ text: "GitHub Actions", sourceRole: "assistant" });
    }

    const thoughtText = thought.firstChild;
    if (thoughtText) {
      expect(resolveChatSelectionTarget(messages, selectNodeRange(thoughtText, 0, thoughtText, 4))).toBeNull();
    }

    const streamText = streamStable.firstChild;
    if (streamText) {
      expect(resolveChatSelectionTarget(messages, selectNodeRange(streamText, 0, streamText, 6))).toBeNull();
    }

    const userFollowUp = userMsg.querySelector(".chat-msg-user-text")?.firstChild;
    if (userFollowUp) {
      const target = resolveChatSelectionTarget(messages, selectNodeRange(userFollowUp, 0, userFollowUp, 6));
      expect(target?.quote).toEqual({ text: "这是我的追问", sourceRole: "user" });
    }

    const userQuoteNode = userMsg.querySelector(".chat-msg-user-quote")?.firstChild;
    if (userQuoteNode) {
      expect(resolveChatSelectionTarget(messages, selectNodeRange(userQuoteNode, 0, userQuoteNode, 4))).toBeNull();
    }

    const editingText = editingUserMsg.querySelector(".chat-msg-user-body")?.firstChild;
    if (editingText) {
      expect(resolveChatSelectionTarget(messages, selectNodeRange(editingText, 0, editingText, 4))).toBeNull();
    }

    if (assistantTextNode && userFollowUp) {
      expect(resolveChatSelectionTarget(messages, selectNodeRange(assistantTextNode, 0, userFollowUp, 4))).toBeNull();
    }
  });

  it("划词弹出单按钮「引用追问」，点击填入单条覆盖引用条并聚焦输入框，支持 × / Backspace / Esc 清除与滚动收起", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });

    document.body.innerHTML = buildChatTabBodyHtml("bilibili");
    const root = document.getElementById(ids.readingChatRoot);
    const messages = document.getElementById(ids.readingChatMessages);
    const selectionPop = document.getElementById(ids.readingChatSelectionPop);
    const quoteBar = document.getElementById(ids.readingChatQuoteBar);
    const inputEl = document.getElementById(ids.readingChatInput);
    if (!root || !messages || !selectionPop || !quoteBar || !(inputEl instanceof HTMLTextAreaElement)) {
      throw new Error("chat template nodes missing");
    }

    const msg1 = createFinishedAssistantMessage("<p>第一条 AI 回复内容\n带换行</p>");
    const msg2 = createFinishedUserMessage("第二条用户历史消息");
    messages.append(msg1, msg2);

    const onQuoteChange = vi.fn();
    const quoteUi = createChatQuoteUi({
      root,
      messages,
      selectionPop,
      quoteBar,
      input: inputEl,
      onQuoteChange
    });
    quoteUi.bind();

    inputEl.value = "已有草稿";
    const text1 = msg1.querySelector("p")?.firstChild;
    if (!text1) throw new Error("missing text1");
    selectNodeRange(text1, 0, text1, text1.textContent?.length ?? 0);
    document.dispatchEvent(new Event("selectionchange"));

    expect(selectionPop.hidden).toBe(false);
    expect(selectionPop.textContent?.trim()).toBe("引用追问");

    const quoteBtn = selectionPop.querySelector<HTMLButtonElement>('[data-chat-quote-action="quote"]');
    quoteBtn?.click();

    expect(selectionPop.hidden).toBe(true);
    expect(quoteBar.hidden).toBe(false);
    expect(quoteBar.querySelector(".chat-quote-bar-text")?.textContent).toBe("第一条 AI 回复内容 带换行");
    expect(quoteUi.getQuote()).toEqual({ text: "第一条 AI 回复内容\n带换行", sourceRole: "assistant" });
    expect(inputEl.value).toBe("已有草稿");
    expect(document.activeElement).toBe(inputEl);

    const text2 = msg2.querySelector(".chat-msg-user-body")?.firstChild;
    if (!text2) throw new Error("missing text2");
    selectNodeRange(text2, 0, text2, text2.textContent?.length ?? 0);
    document.dispatchEvent(new Event("selectionchange"));
    expect(selectionPop.hidden).toBe(false);

    messages.dispatchEvent(new Event("scroll"));
    expect(selectionPop.hidden).toBe(true);

    selectNodeRange(text2, 0, text2, text2.textContent?.length ?? 0);
    document.dispatchEvent(new Event("selectionchange"));
    quoteBtn?.click();
    expect(quoteUi.getQuote()).toEqual({ text: "第二条用户历史消息", sourceRole: "user" });

    inputEl.value = "";
    inputEl.setSelectionRange(0, 0);
    const backspaceEvent = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    expect(quoteUi.handleInputKeyDown(backspaceEvent)).toBe(true);
    expect(quoteUi.hasQuote()).toBe(false);
    expect(quoteBar.hidden).toBe(true);

    quoteUi.setQuote({ text: "Esc 清除测试", sourceRole: "assistant" });
    expect(quoteUi.hasQuote()).toBe(true);
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    expect(quoteUi.handleInputKeyDown(escEvent)).toBe(true);
    expect(quoteUi.hasQuote()).toBe(false);

    quoteUi.setQuote({ text: "按钮清除测试", sourceRole: "assistant" });
    quoteBar.querySelector<HTMLButtonElement>(".chat-quote-bar-remove")?.click();
    expect(quoteUi.hasQuote()).toBe(false);
    expect(onQuoteChange).toHaveBeenCalled();

    quoteUi.unbind();
  });
});

describe("发送门控、已发气泡展示、复制、编辑与重新生成", () => {
  it("挂有引用且正文为空时禁用发送且不切实时伴看，配合 /技能 可直接发送", async () => {
    const input = document.createElement("textarea");
    const sendBtn = document.createElement("button");
    const sendTurn = vi.fn(async () => "accepted" as const);
    const onNotice = vi.fn();
    let hasQuote = true;
    let hasSkill = false;

    const composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn,
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      },
      getLiveState: () => "idle",
      onStartLive: vi.fn(),
      canStartLive: () => true,
      hasInputQuote: () => hasQuote,
      hasAttachedSkill: () => hasSkill,
      onNotice
    });
    composer.bind();
    composer.updateSendBtnState();

    expect(sendBtn.classList.contains("is-live")).toBe(false);
    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.getAttribute("title")).toBe(QUOTE_TEXT_REQUIRED_NOTICE);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(QUOTE_TEXT_REQUIRED_NOTICE, 3000);

    hasSkill = true;
    composer.updateSendBtnState();
    expect(sendBtn.disabled).toBe(false);

    hasSkill = false;
    hasQuote = false;
    composer.updateSendBtnState();
    expect(sendBtn.classList.contains("is-live")).toBe(true);
  });

  it("用户消息渲染独立结构化引用块，复制仅复制追问正文，编辑保留引用且支持移除", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });

    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });

    const quote: ChatMessageQuote = { text: "引用的原句\n第二行", sourceRole: "assistant" };
    const userNode = renderer.messageArea.appendUserMessage("请解释原因", {
      source: "replay",
      historyIndex: 0,
      quote
    });
    expect(userNode).toBeTruthy();
    if (!userNode) return;

    expect(userNode.querySelector(".chat-msg-user-quote-text")?.textContent).toBe("引用的原句 第二行");
    expect(userNode.querySelector(".chat-msg-user-text")?.textContent).toBe("请解释原因");

    const copyBtn = userNode.querySelector<HTMLButtonElement>(".chat-msg-copy-btn");
    copyBtn?.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("请解释原因");

    const submitted: Array<{ text: string; quote: ChatMessageQuote | null }> = [];
    const editCtrl = createUserMessageEditController({
      getHistoryMessage: (historyIndex) => ({
        role: "user",
        content: historyIndex === 1 ? "另一条" : "请解释原因",
        quote
      }),
      onSubmit: (payload) => {
        submitted.push({ text: payload.text, quote: payload.quote });
        return true;
      }
    });

    expect(editCtrl.open(0, userNode)).toBe(true);
    expect(userNode.querySelector(".chat-msg-edit-quote-text")?.textContent).toBe("引用的原句 第二行");

    const editTextarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea");
    expect(editTextarea?.value).toBe("请解释原因");
    if (editTextarea) {
      editTextarea.value = "请详细解释原因";
      editTextarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    userNode.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")?.click();
    await Promise.resolve();
    expect(submitted[0]).toEqual({ text: "请详细解释原因", quote });

    const userNode2 = renderer.messageArea.appendUserMessage("另一条", {
      source: "replay",
      historyIndex: 1,
      quote
    });
    expect(userNode2).toBeTruthy();
    if (!userNode2) return;
    expect(editCtrl.open(1, userNode2)).toBe(true);
    userNode2.querySelector<HTMLButtonElement>(".chat-msg-edit-quote-remove")?.click();
    expect(userNode2.querySelector<HTMLElement>(".chat-msg-edit-quote")?.hidden).toBe(true);
    userNode2.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")?.click();
    await Promise.resolve();
    expect(submitted[1]).toEqual({ text: "另一条", quote: null });
  });

  it("runtime 提交时把 quote 写入历史记录，且重新生成时向模型注入引用上下文", async () => {
    const messages = document.createElement("div");
    const input = document.createElement("textarea");
    document.body.append(messages, input);

    const posted: unknown[] = [];
    const portListeners: Array<(msg: unknown) => void> = [];
    const deps: CreateChatRuntimeDeps = {
      messages,
      input,
      store: {
        persistCurrent: vi.fn(async () => {}),
        isCurrent: () => true
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn()
      },
      ensureCurrentContextForSend: vi.fn(async () => ({ pass: true }) as const),
      getProviderId: () => "test-provider",
      getSelectedModel: () => "test-model",
      getTimestampNavDeps: () => ({}),
      connectPort: vi.fn(() => ({
        name: "offscreen-chat",
        onMessage: {
          addListener: (listener: (msg: unknown) => void) => {
            portListeners.push(listener);
          }
        },
        onDisconnect: { addListener: () => {} },
        postMessage: (msg: unknown) => {
          posted.push(msg);
        },
        disconnect: vi.fn()
      }))
    };

    const readPostedPrompt = (entry: unknown): string => {
      if (entry && typeof entry === "object" && "prompt" in entry && typeof entry.prompt === "string") {
        return entry.prompt;
      }
      return "";
    };

    const sampleContext = {
      title: "测试视频",
      url: "https://www.bilibili.com/video/BV1test000000/",
      bvid: "BV1test000000",
      cid: "1",
      isVideoContext: true
    };
    applyContextToMain(sampleContext);
    applyLiveContextSnapshot(sampleContext);

    const runtime = createChatRuntime(deps);
    const quote: ChatMessageQuote = { text: "上文关键句", sourceRole: "assistant" };
    const verdict = await runtime.sendTurn("这句话指什么？", {
      quote,
      outgoingPrompt: buildQuoteInjectedOutgoingPrompt("这句话指什么？", quote)
    });
    expect(verdict).toBe("accepted");
    expect(posted).toHaveLength(1);
    expect(readPostedPrompt(posted[0])).toContain('<quoted_message source="AI 回复">');

    const activeListener = portListeners.at(-1);
    activeListener?.({ type: "token", token: "回答内容" });
    activeListener?.({ type: "done" });

    const committedUser = chatSessionState.chatHistory[0];
    expect(committedUser?.role).toBe("user");
    if (committedUser?.role === "user") {
      expect(committedUser.content).toBe("这句话指什么？");
      expect(committedUser.quote).toEqual(quote);
    }

    const regenBtn = messages.querySelector<HTMLButtonElement>(".chat-msg-regenerate-btn");
    regenBtn?.click();
    await vi.waitFor(() => {
      expect(posted).toHaveLength(2);
    });
    expect(readPostedPrompt(posted[1])).toContain('<quoted_message source="AI 回复">');
    expect(readPostedPrompt(posted[1])).toContain("> 上文关键句");
  });
});
