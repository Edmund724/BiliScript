// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import {
  createPendingApprovalManager,
  createSessionToolApprovalStore
} from "../../packages/reader/src/chat/tool-approval-state.js";
import { createToolApprovalCard } from "../../packages/reader/src/chat/render/tool-approval-card.js";
import { collectHistorySearchTurns } from "../../packages/reader/src/chat/search-sources.js";
import {
  createChatRuntime,
  type ChatPortMessage,
  type CreateChatRuntimeDeps
} from "../../apps/extension/src/chat/chat-runtime.js";
import {
  applyConversationIdentity,
  chatSessionState,
  detachConversationIdentity,
  resetChatSessionStateForTests
} from "../../packages/reader/src/chat/chat-state.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../apps/extension/src/chat/protocol.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import type { RunLadderChatArgs } from "../../apps/extension/src/ai/ladder.js";
import type { ConversationId } from "@biliscript/core/shared/brand";

function makeApprovalRequest(overrides: Partial<ToolApprovalRequest> = {}): ToolApprovalRequest {
  return {
    requestId: "req_1",
    callId: "call_1",
    toolName: "export_markdown_file",
    approvalKey: "export_markdown_file",
    title: "覆盖导出本地笔记",
    summary: "将合成笔记写入本地磁盘文件",
    argsPreview: '{"path": "notes/video.md"}',
    riskLevel: "high",
    ...overrides
  };
}

function makeFakePort() {
  const listeners = {
    message: [] as Array<(msg: unknown) => void>,
    disconnect: [] as Array<() => void>
  };
  const port = {
    name: OFFSCREEN_CHAT_PORT_NAME,
    onMessage: { addListener: (fn: (msg: unknown) => void) => listeners.message.push(fn) },
    onDisconnect: { addListener: (fn: () => void) => listeners.disconnect.push(fn) },
    postMessage: vi.fn(),
    disconnect: vi.fn()
  };
  return {
    port,
    listeners,
    emit: (msg: ChatPortMessage) => {
      listeners.message.forEach((fn) => fn(msg));
    },
    fireDisconnect: () => {
      listeners.disconnect.forEach((fn) => fn());
    }
  };
}

function createRuntimeHarness() {
  const host = document.createElement("div");
  host.id = "biliscript-reading-view";
  const messages = document.createElement("div");
  const input = document.createElement("textarea");
  host.append(messages, input);
  document.body.appendChild(host);

  const ports: Array<ReturnType<typeof makeFakePort>> = [];
  const deps: CreateChatRuntimeDeps = {
    messages,
    input,
    store: {
      persistCurrent: vi.fn(async () => {}),
      isCurrent: vi.fn((id: string) => id === chatSessionState.currentConversationId)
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
    ensureCurrentContextForSend: vi.fn(async () => ({ pass: true as const })),
    getProviderId: () => "p1",
    getSelectedModel: () => "m1",
    getTimestampNavDeps: () => ({}),
    connectPort: vi.fn(async () => {
      const fake = makeFakePort();
      ports.push(fake);
      return fake.port;
    })
  };
  const runtime = createChatRuntime(deps);
  return { host, messages, input, ports, deps, runtime };
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  resetChatSessionStateForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SessionToolApprovalStore 与 PendingApprovalManager 状态机", () => {
  it("按会话隔离本会话始终允许记录，切换会话或清空后自动失效", () => {
    const store = createSessionToolApprovalStore();
    store.allowForSession("conv_a", "mcp:write");

    expect(store.isAllowed("conv_a", "mcp:write")).toBe(true);
    expect(store.isAllowed("conv_b", "mcp:write")).toBe(false);
    expect(store.getAllowedKeys("conv_a")).toEqual(["mcp:write"]);

    store.syncConversation("conv_b");
    expect(store.isAllowed("conv_a", "mcp:write")).toBe(false);
    expect(store.getAllowedKeys("conv_a")).toEqual([]);

    store.allowForSession("conv_b", "mcp:write");
    expect(store.isAllowed("conv_b", "mcp:write")).toBe(true);
    store.clear();
    expect(store.isAllowed("conv_b", "mcp:write")).toBe(false);
  });

  it("PendingApprovalManager 干净决议与批量取消不留悬空 Promise", async () => {
    const manager = createPendingApprovalManager();
    const onCancel = vi.fn();
    const entryA = manager.create(makeApprovalRequest({ requestId: "r_a" }));
    const entryB = manager.create(makeApprovalRequest({ requestId: "r_b" }), onCancel);

    expect(manager.pendingCount()).toBe(2);
    expect(manager.resolve("r_a", "allow")).toBe(true);
    await expect(entryA.promise).resolves.toBe("allow");

    manager.cancelAll(new Error("stopped"));
    await expect(entryB.promise).rejects.toThrow("stopped");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(manager.hasPending()).toBe(false);
  });
});

describe("内联审批卡 UI 组件与独立窗口文档兼容", () => {
  it("在独立 Document 中渲染无障碍三按钮审批卡，支持点击决议、方向键与 Escape 拒绝", () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const detachedDoc = iframe.contentDocument!;
    const container = detachedDoc.createElement("div");
    detachedDoc.body.appendChild(container);

    const decisions: ToolApprovalDecision[] = [];
    const card = createToolApprovalCard({
      doc: detachedDoc,
      request: makeApprovalRequest(),
      onDecision: (d) => decisions.push(d)
    });
    container.appendChild(card.root);

    expect(detachedDoc).not.toBe(document);
    expect(card.root.ownerDocument).toBe(detachedDoc);
    expect(card.root.getAttribute("role")).toBe("region");
    expect(card.root.getAttribute("aria-label")).toContain("覆盖导出本地笔记");
    expect(card.root.querySelectorAll("button").length).toBe(3);

    const allowBtn = card.root.querySelector<HTMLButtonElement>('[data-approval-action="allow"]')!;
    const sessionBtn = card.root.querySelector<HTMLButtonElement>('[data-approval-action="allow-session"]')!;
    const denyBtn = card.root.querySelector<HTMLButtonElement>('[data-approval-action="deny"]')!;

    card.focusPrimary();
    expect(detachedDoc.activeElement).toBe(allowBtn);
    allowBtn.dispatchEvent(new detachedDoc.defaultView!.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(detachedDoc.activeElement).toBe(sessionBtn);

    sessionBtn.click();
    denyBtn.click();
    expect(decisions).toEqual(["allow-session"]);
    expect(card.getState()).toBe("allowed-session");
    expect(card.root.dataset.approvalState).toBe("allowed-session");
    expect(allowBtn.disabled).toBe(true);
    expect(card.root.querySelector<HTMLElement>(".chat-tool-approval-actions")?.hidden).toBe(true);

    const escapeDecisions: ToolApprovalDecision[] = [];
    const parentKeydown = vi.fn();
    detachedDoc.body.addEventListener("keydown", parentKeydown);
    const escapeCard = createToolApprovalCard({
      doc: detachedDoc,
      request: makeApprovalRequest({ requestId: "req_esc" }),
      onDecision: (d) => escapeDecisions.push(d)
    });
    container.appendChild(escapeCard.root);
    escapeCard.root.dispatchEvent(new detachedDoc.defaultView!.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(escapeDecisions).toEqual(["deny"]);
    expect(escapeCard.getState()).toBe("denied");
    expect(parentKeydown).not.toHaveBeenCalled();
  });
});

describe("chat-runtime 流式气泡内联审批与逐字稿精读状态条", () => {
  it("收到 tool-approval-request 在气泡思维链内渲染审批卡，暂停慢响应提示；本会话始终允许在同会话后续轮次透传，换会话后失效", async () => {
    vi.useFakeTimers();
    const { messages, ports, deps, runtime } = createRuntimeHarness();

    await runtime.sendTurn("请帮我导出笔记");
    const port1 = ports[0]!;
    port1.emit({
      type: "tool-approval-request",
      ...makeApprovalRequest({ requestId: "ap_1", approvalKey: "export_markdown_file" })
    });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(deps.ui.messagesNotice.show).not.toHaveBeenCalled();

    const chainSummary = messages.querySelector(".chat-thought-chain-summary")?.textContent;
    expect(chainSummary).toBe("已用 20 秒");
    expect(messages.querySelector(".chat-thought-chain-head")?.getAttribute("aria-expanded")).toBe("false");
    const approval = messages.querySelector(".chat-tool-approval-card")!;
    expect(approval.closest(".chat-thought-chain-body")).toBeNull();
    expect(approval.textContent).toContain("覆盖导出本地笔记");

    const sessionBtn = messages.querySelector<HTMLButtonElement>('[data-approval-action="allow-session"]')!;
    sessionBtn.click();

    expect(port1.port.postMessage).toHaveBeenCalledWith({
      action: "tool-approval-result",
      requestId: "ap_1",
      decision: "allow-session"
    });
    expect(messages.querySelector<HTMLElement>(".chat-tool-approval-card")?.dataset.approvalState).toBe("allowed-session");
    expect(approval.closest(".chat-thought-chain-body")).not.toBeNull();
    port1.emit({ type: "token", data: "已导出完成" });
    port1.emit({ type: "done" });

    await runtime.sendTurn("再导出一份");
    const port2 = ports[1]!;
    expect(port2.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "chat",
        sessionApprovedTools: ["export_markdown_file"]
      })
    );
    port2.emit({ type: "done" });

    detachConversationIdentity();
    await runtime.sendTurn("新会话里导出");
    const port3 = ports[2]!;
    const thirdChatPayload = port3.port.postMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(thirdChatPayload.sessionApprovedTools).toBeUndefined();
    port3.emit({ type: "done" });

    applyConversationIdentity({ id: "conv_next_1" as ConversationId, meta: null, history: [] });
    await runtime.sendTurn("另一会话");
    const port4 = ports[3]!;
    const fourthChatPayload = port4.port.postMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(fourthChatPayload.sessionApprovedTools).toBeUndefined();
  });

  it("等待审批期间点击停止或切换会话重置流时，立即取消审批卡并禁用操作按钮", async () => {
    const { messages, ports, runtime } = createRuntimeHarness();

    await runtime.sendTurn("执行危险操作");
    const port1 = ports[0]!;
    port1.emit({
      type: "tool-approval-request",
      ...makeApprovalRequest({ requestId: "ap_stop" })
    });

    runtime.stopActiveStream();

    const card = messages.querySelector<HTMLElement>('[data-approval-request-id="ap_stop"]')!;
    expect(card.dataset.approvalState).toBe("cancelled");
    expect(port1.port.postMessage).toHaveBeenCalledWith({ action: "stop" });
    card.querySelector<HTMLButtonElement>('[data-approval-action="allow"]')!.click();
    expect(port1.port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tool-approval-result" })
    );

    port1.emit({ type: "stopped", reason: "已停止生成" });

    await runtime.sendTurn("第二轮等待审批时切走会话");
    const port2 = ports[1]!;
    port2.emit({
      type: "tool-approval-request",
      ...makeApprovalRequest({ requestId: "ap_reset" })
    });

    runtime.resetStreamState();
    const card2 = messages.querySelector<HTMLElement>('[data-approval-request-id="ap_reset"]')!;
    expect(card2.dataset.approvalState).toBe("cancelled");
    expect(port2.port.disconnect).toHaveBeenCalledTimes(1);
  });

  it("read_transcript_range 在展开的步骤中准确回显精读时间段，并支持历史回放恢复", async () => {
    const { messages, ports, runtime } = createRuntimeHarness();

    await runtime.sendTurn("核对第 2 分钟原话");
    const port1 = ports[0]!;
    port1.emit({
      type: "tool-status",
      tool: "read_transcript_range",
      status: "searching",
      query: "02:00–04:00",
      callId: "tr_1",
      from: 120,
      to: 240,
      generation: 0
    });

    expect(messages.querySelector(".chat-thought-chain-summary")?.textContent).toMatch(/^已用 \d+ 秒$/);
    expect(messages.querySelector('[data-step-kind="read_transcript_range"] .chat-thought-step-detail')?.textContent).toBe("02:00–04:00");

    port1.emit({
      type: "tool-status",
      tool: "read_transcript_range",
      status: "done",
      query: "02:00–04:00",
      callId: "tr_1",
      from: 120,
      to: 240,
      resultCount: 18,
      truncated: true,
      generation: 0
    });

    expect(messages.querySelector('[data-step-kind="read_transcript_range"] .chat-thought-step-meta')?.textContent).toBe("18 条（已截断）");

    port1.emit({ type: "token", data: "原话是..." });
    port1.emit({ type: "done" });

    const turns = collectHistorySearchTurns([
      { role: "user", content: "核对原话" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tr_1",
            type: "function",
            function: { name: "read_transcript_range", arguments: '{"from":"02:00","to":"04:00"}' }
          }
        ]
      },
      { role: "tool", tool_call_id: "tr_1", content: "逐字稿" },
      { role: "assistant", content: "原话是..." }
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]?.timeline).toEqual([{ kind: "read_transcript_range", detail: "02:00–04:00" }]);
  });
});

describe("attachOffscreenChatPort 审批挂起暂停超时与断连清理", () => {
  function setupOffscreenApproval(
    loadLadder: () => Promise<typeof import("../../apps/extension/src/ai/ladder.js").runLadderChat>,
    streamIdleTimeoutMs = 5_000
  ) {
    installMinimalChromeHost({
      preserveExisting: true,
      offscreen: true,
      replies: {
        "check-provider-origin": { granted: true, status: "granted" },
        "resolve-ai-provider": {
          ok: true,
          provider: {
            id: "p1",
            name: "测试",
            baseUrl: "https://api.example.com/v1",
            model: "m1",
            enabled: true,
            requiresKey: false,
            hasSavedKey: true
          },
          apiKey: "sk-test"
        }
      }
    });
    const fake = makeFakePort();
    attachOffscreenChatPort(fake.port as unknown as chrome.runtime.Port, {
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder,
      streamIdleTimeoutMs
    });
    return fake;
  }

  it("等待用户审批期间暂停空闲超时计时器，收到决议后恢复并正常收尾", async () => {
    vi.useFakeTimers();
    let capturedDecision: ToolApprovalDecision | null = null;
    const fake = setupOffscreenApproval(async () => async (args: RunLadderChatArgs) => {
      capturedDecision = await args.requestApproval!(makeApprovalRequest({ requestId: "off_req_1" }), args.signal);
      args.port.postMessage({ type: "token", data: "ok" });
      args.port.postMessage({ type: "done" });
      return {};
    });

    fake.listeners.message[0]!({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BV1|1",
      context: { subtitleBody: [{ from: 0, to: 5, content: "字幕" }] },
      prompt: "写文件"
    });

    await vi.waitFor(() =>
      expect(fake.port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "tool-approval-request", requestId: "off_req_1" })
      )
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" })
    );

    fake.listeners.message[0]!({
      action: "tool-approval-result",
      requestId: "off_req_1",
      decision: "allow"
    });

    await vi.waitFor(() =>
      expect(fake.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "done" }))
    );
    expect(capturedDecision).toBe("allow");
  });

  it("等待审批期间收到 stop 或断连时立即取消审批并中止挂起 Promise 无泄漏", async () => {
    let approvalError: unknown = null;
    const fake = setupOffscreenApproval(async () => async (args: RunLadderChatArgs) => {
      try {
        await args.requestApproval!(makeApprovalRequest({ requestId: "off_abort_1" }), args.signal);
      } catch (err) {
        approvalError = err;
        args.port.postMessage({ type: "stopped", reason: "已停止生成" });
      }
      return {};
    });

    fake.listeners.message[0]!({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BV1|1",
      context: { subtitleBody: [{ from: 0, to: 5, content: "字幕" }] },
      prompt: "写文件"
    });

    await vi.waitFor(() =>
      expect(fake.port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "tool-approval-request", requestId: "off_abort_1" })
      )
    );

    fake.listeners.message[0]!({ action: "stop" });

    await vi.waitFor(() => expect(approvalError).not.toBeNull());
    expect(fake.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "tool-approval-cancel", requestId: "off_abort_1" })
    );
    expect(fake.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stopped" })
    );
  });
});
