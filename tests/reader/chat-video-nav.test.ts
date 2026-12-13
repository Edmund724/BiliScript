import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatStreamRenderer } from "../../packages/reader/src/chat/chat-stream-render.js";
import { createChatRuntime, type ChatRuntimePort } from "../../apps/extension/src/chat/chat-runtime.js";
import {
  chatSessionState,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "../../packages/reader/src/chat/chat-state.js";
import type { ChatPortMessage } from "../../packages/reader/src/chat/protocol.js";

function createRendererFixture() {
  document.body.innerHTML = `<div class="chat-messages"></div>`;
  const messages = document.querySelector<HTMLDivElement>(".chat-messages")!;
  const renderer = createChatStreamRenderer({
    messages,
    smoothStream: false,
    getTimestampNavDeps: () => ({
      seek: () => null,
      getSubtitlePreview: () => null
    })
  });
  return { messages, renderer };
}

afterEach(() => {
  resetChatSessionStateForTests();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Agentic video navigation progress card UI", () => {
  it("renders live navigation steps, integrates with thinking, and auto-completes + collapses on body start and finish", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { messages, renderer } = createRendererFixture();
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.appendThinking("先定位相关字幕段落");
    turn.applySearchStatus({
      type: "tool-status",
      tool: "video_navigation",
      status: "searching",
      callId: "nav_1",
      phase: "transcript",
      label: "正在检视字幕",
      query: "核心架构",
      detail: "核心架构"
    });

    const chain = messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain).not.toBeNull();
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(false);
    expect(chain.dataset.status).toBe("searching");
    expect(chain.querySelector(".chat-thought-chain-summary")?.textContent).toBe("正在检视字幕 · 核心架构…");

    const navStep1 = chain.querySelector<HTMLElement>('.chat-thought-step[data-step-kind="video_navigation"]')!;
    expect(navStep1.dataset.navPhase).toBe("transcript");
    expect(navStep1.classList.contains("is-running")).toBe(true);
    expect(navStep1.querySelector(".chat-thought-step-title")?.textContent).toBe("正在检视字幕");
    expect(navStep1.querySelector(".chat-thought-step-detail")?.textContent).toBe("核心架构");
    expect(navStep1.querySelector(".chat-thought-step-meta")?.textContent).toBe("进行中…");
    expect(navStep1.querySelector(".chat-thought-step-icon svg")).not.toBeNull();

    turn.applySearchStatus({
      type: "tool-status",
      tool: "video_navigation",
      status: "done",
      callId: "nav_1",
      phase: "transcript",
      label: "已检视字幕",
      query: "核心架构",
      detail: "核心架构"
    });
    expect(navStep1.classList.contains("is-done")).toBe(true);
    expect(navStep1.querySelector(".chat-thought-step-title")?.textContent).toBe("已检视字幕");
    expect(navStep1.querySelector(".chat-thought-step-meta")?.textContent).toBe("已完成");

    turn.applySearchStatus({
      type: "tool-status",
      tool: "video_navigation",
      status: "searching",
      callId: "nav_2",
      phase: "frames",
      label: "正在加载画面片段",
      query: "05:10–05:45",
      detail: "05:10–05:45"
    });
    expect(chain.querySelector(".chat-thought-chain-summary")?.textContent).toBe("正在加载画面片段 · 05:10–05:45…");

    turn.appendToken("## 架构结论\n\n在 05:10–05:45 展示了**分层架构**。");
    rafQueue.splice(0).forEach((cb) => cb(16));

    const navSteps = chain.querySelectorAll<HTMLElement>('.chat-thought-step[data-step-kind="video_navigation"]');
    expect(navSteps).toHaveLength(2);
    expect(navSteps[1]?.dataset.navPhase).toBe("frames");
    expect(navSteps[1]?.classList.contains("is-done")).toBe(true);
    expect(navSteps[1]?.querySelector(".chat-thought-step-title")?.textContent).toBe("已加载画面片段");
    expect(navSteps[1]?.querySelector(".chat-thought-step-detail")?.textContent).toBe("05:10–05:45");
    expect(navSteps[1]?.querySelector(".chat-thought-step-meta")?.textContent).toBe("已完成");
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);

    turn.finish();

    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(chain.dataset.status).toBe("done");
    expect(chain.querySelector(".chat-thought-chain-summary")?.textContent).toContain("已浏览视频 2 步");
    expect(turn.node?.querySelector(".chat-msg-assistant-body strong")?.textContent).toBe("分层架构");
    expect(turn.node?.querySelector(".chat-msg-assistant-body")?.textContent).toContain("架构结论");
    expect(turn.node?.querySelector(".chat-msg-assistant-body")?.textContent).not.toContain("正在加载画面片段");
  });

  it("auto-completes an unfinished video navigation step on normal finish without explicit toolResponse", () => {
    const { messages, renderer } = createRendererFixture();
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.applySearchStatus({
      type: "tool-status",
      tool: "video_navigation",
      status: "searching",
      callId: "nav_auto",
      phase: "general",
      label: "正在浏览视频内容",
      query: "正在浏览视频内容"
    });

    turn.finish({ raw: "直接给出最终答案。" });

    const chain = messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const navStep = chain.querySelector<HTMLElement>('.chat-thought-step[data-step-kind="video_navigation"]')!;
    expect(navStep.classList.contains("is-done")).toBe(true);
    expect(navStep.querySelector(".chat-thought-step-title")?.textContent).toBe("已浏览视频内容");
    expect(navStep.querySelector(".chat-thought-step-meta")?.textContent).toBe("已完成");
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(chain.querySelector(".chat-thought-chain-summary")?.textContent).toBe("已浏览视频内容");
    expect(turn.node?.querySelector(".chat-msg-assistant-body")?.textContent).toContain("直接给出最终答案。");
  });

  it("marks running video navigation step as cancelled when user stops generation", () => {
    const { messages, renderer } = createRendererFixture();
    const turn = renderer.messageArea.appendAssistantMessage();

    turn.applySearchStatus({
      type: "tool-status",
      tool: "video_navigation",
      status: "searching",
      callId: "nav_stop",
      phase: "frames",
      label: "正在加载画面片段",
      query: "01:00–01:30",
      detail: "01:00–01:30"
    });

    turn.stop("已停止生成");

    const navStep = messages.querySelector<HTMLElement>('.chat-thought-step[data-step-kind="video_navigation"]')!;
    expect(navStep.classList.contains("is-cancelled")).toBe(true);
    expect(navStep.querySelector(".chat-thought-step-meta")?.textContent).toBe("已取消");
  });

  it("keeps persisted chat history free of transient video navigation labels when streaming via ChatRuntime", async () => {
    document.body.innerHTML = `<div id="messages"></div><textarea id="input"></textarea>`;
    const messagesEl = document.getElementById("messages") as HTMLElement;
    const inputEl = document.getElementById("input") as HTMLTextAreaElement;

    chatSessionStateForTests.contextData = {
      site: "youtube",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      title: "原生导航持久化测试"
    };
    chatSessionStateForTests.currentContextKey = "youtube:dQw4w9WgXcQ";
    chatSessionStateForTests.liveContextKey = "youtube:dQw4w9WgXcQ";
    chatSessionStateForTests.webSearchEnabled = false;

    const listeners: Array<(msg: unknown) => void> = [];
    const emitPortMessage = (msg: ChatPortMessage) => {
      listeners.forEach((fn) => fn(msg));
    };

    const runtime = createChatRuntime({
      messages: messagesEl,
      input: inputEl,
      store: {
        isCurrent: () => true,
        persistCurrent: vi.fn(async () => {})
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn(),
        onTurnFailedRestoreDraft: vi.fn()
      },
      ensureCurrentContextForSend: async () => ({ pass: true }),
      getProviderId: () => "gemini_official",
      getSelectedModel: () => "gemini-3.6-flash",
      getInputImages: () => [],
      takeInputImages: () => [],
      canUseVideoFrameTool: async () => false,
      getNativeVideoPayload: () => ({
        enabled: true,
        videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        durationSeconds: 1200,
        mode: "STATIC",
        mediaResolution: "MEDIA_RESOLUTION_LOW"
      }),
      getTimestampNavDeps: () => ({
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort: vi.fn(async (): Promise<ChatRuntimePort> => ({
        name: "offscreen-chat",
        postMessage: vi.fn(),
        disconnect: vi.fn(),
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onDisconnect: { addListener: vi.fn() }
      })),
      confirmCostGuard: vi.fn(async () => true),
      confirmRegenerationContext: vi.fn(async () => true),
      smoothStream: false
    });

    const verdict = await runtime.sendTurn("第 5 分钟发生了什么？");
    expect(verdict).toBe("accepted");

    emitPortMessage({
      type: "tool-status",
      tool: "video_navigation",
      status: "searching",
      callId: "rt_nav_1",
      phase: "frames",
      label: "正在加载画面片段",
      query: "05:00–05:30",
      detail: "05:00–05:30",
      generation: 0
    });
    expect(messagesEl.querySelector(".chat-thought-chain-summary")?.textContent).toBe("正在加载画面片段 · 05:00–05:30…");

    emitPortMessage({ type: "reasoning", data: "结合画面确认内容" });
    emitPortMessage({ type: "token", data: "第 5 分钟展示了核心演示。" });
    emitPortMessage({ type: "done" });
    await runtime.settleTurn();

    const assistantEntry = chatSessionState.chatHistory.find((item) => item.role === "assistant");
    expect(assistantEntry?.content).toBe("第 5 分钟展示了核心演示。");
    expect(assistantEntry?.thinking).toBe("结合画面确认内容");
    expect(assistantEntry?.content).not.toContain("加载画面片段");
    expect(messagesEl.querySelector(".chat-thought-chain")?.classList.contains("chat-thought-chain-collapsed")).toBe(true);
  });
});
