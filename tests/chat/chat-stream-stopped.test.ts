// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { renderMarkdown } from "../../packages/reader/src/ui/markdown.js";
import type { CreateChatRuntimeDeps } from "../../apps/extension/src/chat/chat-runtime.js";

type ChatRuntime = ReturnType<typeof import("../../apps/extension/src/chat/chat-runtime.js").createChatRuntime>;

let createChatRuntime: typeof import("../../apps/extension/src/chat/chat-runtime.js").createChatRuntime;

function makeDeps(): CreateChatRuntimeDeps & {
  messages: HTMLElement;
  input: HTMLTextAreaElement;
  onContinue: ReturnType<typeof vi.fn>;
} {
  const messages = document.createElement("div");
  const input = document.createElement("textarea");
  const onContinue = vi.fn();
  return {
    messages,
    input,
    onContinue,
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
      onMessage: { addListener: () => {} },
      onDisconnect: { addListener: () => {} },
      postMessage: vi.fn(),
      disconnect: vi.fn()
    }))
  };
}

function areaOf(runtime: ChatRuntime) {
  return runtime.messageArea;
}

beforeEach(async () => {
  resetModuleState();
  const mod = await import("../../apps/extension/src/chat/chat-runtime.js");
  createChatRuntime = mod.createChatRuntime;
});

describe("Ticket 02: 中断时思考过程保留与操作栏改造", () => {
  it("仅有思考内容被中断：保留思考节点、标记已停止、默认折叠且支持展开、仅呈现重试与继续生成", () => {
    const deps = makeDeps();
    const runtime = createChatRuntime(deps);
    const area = areaOf(runtime);
    const turn = area.appendAssistantMessage({ source: "live" });

    turn.appendThinking("这里是正在生成的思考过程步骤1与步骤2...");

    const outcome = turn.stop("用户中断", { historyIndex: 0 });

    expect(outcome).toEqual({ raw: "", body: false });

    const node = deps.messages.querySelector(".chat-msg-assistant") as HTMLDivElement;
    expect(node).toBeTruthy();

    const thinkingEl = node.querySelector(".chat-thinking") as HTMLDivElement;
    expect(thinkingEl).toBeTruthy();
    expect(node.contains(thinkingEl)).toBe(true);

    const textEl = thinkingEl.querySelector(".chat-thinking-text");
    expect(textEl?.textContent).toBe("这里是正在生成的思考过程步骤1与步骤2...");

    const labelTextEl = thinkingEl.querySelector(".chat-thinking-label-text");
    expect(labelTextEl?.textContent).toMatch(/^用时 \d+(?:\.\d)? 秒$/);

    expect(thinkingEl.classList.contains("chat-thinking-collapsible")).toBe(true);
    expect(thinkingEl.classList.contains("chat-thinking-collapsed")).toBe(true);

    const thinkingBtn = thinkingEl.querySelector<HTMLButtonElement>(".chat-thinking-label")!;
    expect(thinkingBtn.disabled).toBe(false);
    expect(thinkingBtn.getAttribute("aria-expanded")).toBe("false");
    thinkingBtn.click();
    expect(thinkingEl.classList.contains("chat-thinking-collapsed")).toBe(false);
    expect(thinkingBtn.getAttribute("aria-expanded")).toBe("true");
    expect(thinkingEl.querySelector(".chat-thinking-label-text")?.textContent).toMatch(/^用时 \d+(?:\.\d)? 秒$/);

    thinkingBtn.click();
    expect(thinkingEl.classList.contains("chat-thinking-collapsed")).toBe(true);
    expect(thinkingBtn.getAttribute("aria-expanded")).toBe("false");

    const stoppedBadge = node.querySelector(".chat-msg-stopped");
    expect(stoppedBadge?.textContent).toBe("用户中断");

    const actionBtns = node.querySelectorAll<HTMLButtonElement>(".chat-msg-action-btn");
    expect(actionBtns).toHaveLength(2);
    expect(actionBtns[0].getAttribute("aria-label")).toBe("重新生成");
    expect(actionBtns[0].classList.contains("chat-msg-regenerate-btn")).toBe(true);
    expect(actionBtns[1].getAttribute("aria-label")).toBe("继续生成");
    expect(actionBtns[1].classList.contains("chat-msg-continue-btn")).toBe(true);

    expect(node.querySelector(".chat-msg-copy-btn")).toBeNull();
    expect(node.querySelector(".chat-msg-save-note-btn")).toBeNull();
    expect(node.querySelector(".chat-msg-speak-btn")).toBeNull();

    actionBtns[1].click();
    expect(deps.onContinue).toHaveBeenCalledTimes(1);
    expect(deps.onContinue).toHaveBeenCalledWith(0, node);
  });

  it("有部分正文时中断：正文渲染，思考折叠，保留复制、存为笔记、朗读、重试与继续", () => {
    const deps = makeDeps();
    const runtime = createChatRuntime(deps);
    const area = areaOf(runtime);
    const turn = area.appendAssistantMessage({ source: "live" });

    turn.appendThinking("前置思考");
    turn.appendToken("这是已输出的部分正文回答");

    const outcome = turn.stop("网络异常", { historyIndex: 0 });
    expect(outcome).toEqual({ raw: "这是已输出的部分正文回答", body: true });

    const node = deps.messages.querySelector(".chat-msg-assistant") as HTMLDivElement;
    expect(node).toBeTruthy();

    const bodyEl = node.querySelector(".chat-msg-assistant-body");
    expect(bodyEl?.innerHTML).toBe(renderMarkdown("这是已输出的部分正文回答"));

    const thinkingEl = node.querySelector(".chat-thinking");
    expect(thinkingEl?.classList.contains("chat-thinking-collapsed")).toBe(true);

    expect(node.querySelector(".chat-msg-stopped")?.textContent).toBe("网络异常");

    const actionBtns = node.querySelectorAll<HTMLButtonElement>(".chat-msg-action-btn");
    expect([...actionBtns].map((button) => button.getAttribute("aria-label"))).toEqual([
      "复制回复", "导出视频笔记（.md）", "朗读回答", "重新生成", "继续生成"
    ]);
    expect(actionBtns[0].disabled).toBe(false);
    expect(actionBtns[1].disabled).toBe(false);
    expect(actionBtns[4].disabled).toBe(false);
  });
});
