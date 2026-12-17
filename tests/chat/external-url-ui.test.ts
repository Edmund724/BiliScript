// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import type { ChatPortMessage } from "../../apps/extension/src/chat/chat-runtime.js";
import { collectHistorySearchTurns } from "../../packages/reader/src/chat/search-sources.js";
import { wrapUntrustedExternalContent } from "@biliscript/core/shared/external-content";

let createChatRuntime: typeof import("../../apps/extension/src/chat/chat-runtime.js").createChatRuntime;
let chatSessionState: typeof import("../../packages/reader/src/chat/chat-state.js").chatSessionState;
let resetChatSessionStateForTests: typeof import("../../packages/reader/src/chat/chat-state.js").resetChatSessionStateForTests;
let createChatStreamRenderer: typeof import("../../packages/reader/src/chat/chat-stream-render.js").createChatStreamRenderer;

interface FakePortSession {
  emitMessage: (msg: ChatPortMessage) => void;
}

function makeRuntimeHarness() {
  const messages = document.createElement("div");
  const input = document.createElement("textarea");
  const ports: FakePortSession[] = [];
  const runtime = createChatRuntime({
    messages,
    input,
    store: {
      persistCurrent: vi.fn(async () => {}),
      isCurrent: vi.fn((id) => id === chatSessionState.currentConversationId)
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
    connectPort: vi.fn(() => {
      const listeners: Array<(msg: unknown) => void> = [];
      ports.push({
        emitMessage: (msg) => {
          for (const listener of [...listeners]) {
            listener(msg);
          }
        }
      });
      return {
        name: "offscreen-chat",
        onMessage: { addListener: (fn: (msg: unknown) => void) => { listeners.push(fn); } },
        onDisconnect: { addListener: () => {} },
        postMessage: vi.fn(),
        disconnect: vi.fn()
      };
    })
  });
  return { messages, ports, runtime };
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  ({ createChatRuntime } = await import("../../apps/extension/src/chat/chat-runtime.js"));
  ({ chatSessionState, resetChatSessionStateForTests } = await import("../../packages/reader/src/chat/chat-state.js"));
  ({ createChatStreamRenderer } = await import("../../packages/reader/src/chat/chat-stream-render.js"));
  resetChatSessionStateForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("read_external_url 思维链状态条与消息引用区渲染", () => {
  it("实时流式展示外链读取状态、域名/标题、来源方式标记、可点击来源行与正文上标引用", async () => {
    const { messages, ports, runtime } = makeRuntimeHarness();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);

    await runtime.sendTurn("核对简介里的 GitHub 仓库");
    const port = ports[0]!;

    port.emitMessage({
      type: "tool-status",
      tool: "read_external_url",
      status: "searching",
      query: "github.com/vercel/next.js",
      callId: "ext_1",
      url: "https://github.com/vercel/next.js",
      domain: "github.com",
      generation: 0
    });

    const chain = messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.querySelector(".chat-thought-chain-summary")?.textContent).toMatch(/^已用 \d+ 秒$/);
    chain.querySelector<HTMLButtonElement>(".chat-thought-chain-head")?.click();
    expect(chain.querySelector(".chat-thought-step-detail")?.textContent).toBe("github.com/vercel/next.js");
    const step = chain.querySelector<HTMLElement>('[data-step-kind="read_external_url"]')!;
    expect(step.querySelector(".chat-thought-step-title")?.textContent).toBe("读取外链");
    expect(step.querySelector(".chat-thought-step-meta")?.textContent).toBe("读取中…");

    port.emitMessage({
      type: "tool-status",
      tool: "read_external_url",
      status: "done",
      query: "vercel/next.js",
      callId: "ext_1",
      url: "https://github.com/vercel/next.js",
      domain: "github.com",
      title: "vercel/next.js - The React Framework",
      via: "github",
      truncated: true,
      sources: [
        {
          title: "vercel/next.js - The React Framework",
          url: "https://github.com/vercel/next.js",
          snippet: "App Router 与 React Server Components 实现。"
        }
      ],
      generation: 0
    });

    expect(step.querySelector(".chat-thought-step-detail")?.textContent).toBe(
      "vercel/next.js - The React Framework"
    );
    expect(step.querySelector(".chat-thought-step-meta")?.textContent).toBe("GitHub · 已截断");

    messages.querySelector<HTMLButtonElement>(".chat-sources-button")!.click();
    const sourceRow = messages.querySelector<HTMLElement>(".chat-search-source-row")!;
    expect(sourceRow.querySelector(".chat-search-source-title")?.textContent).toBe(
      "vercel/next.js - The React Framework"
    );
    expect(sourceRow.querySelector(".chat-search-source-host")?.textContent).toBe("github.com");
    sourceRow.click();
    expect(opened).toHaveBeenCalledWith("https://github.com/vercel/next.js", "_blank", "noopener");

    port.emitMessage({ type: "token", data: "核心架构详见官方仓库 [1]。" });
    port.emitMessage({ type: "done" });

    const cite = messages.querySelector<HTMLElement>("sup.chat-cite")!;
    expect(cite).toBeTruthy();
    expect(cite.getAttribute("data-cite-url")).toBe("https://github.com/vercel/next.js");
  });

  it("外链读取失败时标记步骤失败并展示明确摘要", async () => {
    const { messages, ports, runtime } = makeRuntimeHarness();
    await runtime.sendTurn("读一下这个链接");
    const port = ports[0]!;

    port.emitMessage({
      type: "tool-status",
      tool: "read_external_url",
      status: "searching",
      query: "private.example.com/doc",
      callId: "ext_fail",
      url: "https://private.example.com/doc",
      domain: "private.example.com",
      generation: 0
    });
    port.emitMessage({
      type: "tool-status",
      tool: "read_external_url",
      status: "failed",
      query: "private.example.com/doc",
      callId: "ext_fail",
      url: "https://private.example.com/doc",
      domain: "private.example.com",
      generation: 0
    });

    const step = messages.querySelector<HTMLElement>('[data-step-kind="read_external_url"]')!;
    expect(step.classList.contains("is-failed")).toBe(true);
    expect(step.querySelector(".chat-thought-step-meta")?.textContent).toBe("外链读取失败");
    expect(messages.querySelector(".chat-thought-chain-summary")?.textContent).toMatch(/^已用 \d+ 秒$/);
  });

  it("同轮共存 web_search 与 read_external_url：摘要各自准确计数且正文上标编号顺延对齐", async () => {
    const { messages, ports, runtime } = makeRuntimeHarness();
    await runtime.sendTurn("结合搜索与外链核对细节");
    const port = ports[0]!;

    port.emitMessage({ type: "tool-status", status: "searching", tool: "web_search", query: "kv cache", callId: "ws_1", generation: 0 });
    port.emitMessage({
      type: "tool-status",
      status: "done",
      tool: "web_search",
      query: "kv cache",
      callId: "ws_1",
      resultCount: 1,
      platform: "Tavily",
      sources: [{ title: "KV Cache 综述", url: "https://search.example.com/kv", snippet: "摘要一" }],
      generation: 0
    });
    port.emitMessage({
      type: "tool-status",
      status: "searching",
      tool: "read_external_url",
      query: "github.com/org/kv",
      callId: "ext_2",
      url: "https://github.com/org/kv",
      domain: "github.com",
      generation: 0
    });
    port.emitMessage({
      type: "tool-status",
      status: "done",
      tool: "read_external_url",
      query: "org/kv",
      callId: "ext_2",
      url: "https://github.com/org/kv",
      domain: "github.com",
      title: "org/kv",
      via: "github",
      sources: [{ title: "org/kv", url: "https://github.com/org/kv", snippet: "仓库实现" }],
      generation: 0
    });
    port.emitMessage({ type: "token", data: "背景见 [1]，实现见 [2]。" });
    port.emitMessage({ type: "done" });

    expect(messages.querySelector(".chat-thought-chain-summary")?.textContent).toMatch(/^用时 \d+(?:\.\d)? 秒$/);
    expect(messages.querySelectorAll(".chat-msg-actions .chat-source-badge")).toHaveLength(2);
    messages.querySelector<HTMLButtonElement>(".chat-thought-chain-head")?.click();
    expect(messages.querySelector('[data-step-kind="read_external_url"] .chat-thought-step-detail')?.textContent).toBe("org/kv");
    const cites = messages.querySelectorAll<HTMLElement>("sup.chat-cite");
    expect(cites).toHaveLength(2);
    expect(cites[0]?.getAttribute("data-cite-url")).toBe("https://search.example.com/kv");
    expect(cites[1]?.getAttribute("data-cite-url")).toBe("https://github.com/org/kv");
  });

  it("历史回放从持久化工具回执恢复外链时间线步骤与正文引用", () => {
    const receipt = wrapUntrustedExternalContent(
      "https://arxiv.org/abs/2401.12345",
      [
        "标题：arXiv:2401.12345 Scaling Laws",
        "来源地址：https://arxiv.org/abs/2401.12345",
        "来源方式：arXiv",
        "",
        "论文探讨了参数规模与推理算力的最优配比。"
      ].join("\n")
    );
    const turns = collectHistorySearchTurns([
      { role: "user", content: "看看这篇论文" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "ext_hist_1",
            type: "function",
            function: {
              name: "read_external_url",
              arguments: '{"url":"https://arxiv.org/abs/2401.12345"}'
            }
          }
        ]
      },
      { role: "tool", tool_call_id: "ext_hist_1", content: receipt },
      { role: "assistant", content: "结论见论文原文 [1]。" }
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]?.sources).toEqual([
      {
        title: "arXiv:2401.12345 Scaling Laws",
        url: "https://arxiv.org/abs/2401.12345",
        snippet: "论文探讨了参数规模与推理算力的最优配比。"
      }
    ]);
    expect(turns[0]?.timeline).toEqual([
      {
        kind: "read_external_url",
        detail: "arXiv:2401.12345 Scaling Laws",
        url: "https://arxiv.org/abs/2401.12345",
        domain: "arxiv.org",
        title: "arXiv:2401.12345 Scaling Laws",
        via: "arxiv",
        sources: turns[0]!.sources
      }
    ]);

    const messages = document.createElement("div");
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });
    const turnHandle = renderer.messageArea.appendAssistantMessage({ source: "replay" });
    turnHandle.finish({
      raw: "结论见论文原文 [1]。",
      sources: turns[0]!.sources
    });
    turnHandle.attachSearchTimelineCard(turns[0]!);

    const step = messages.querySelector<HTMLElement>('[data-step-kind="read_external_url"]')!;
    expect(step.querySelector(".chat-thought-step-detail")?.textContent).toBe(
      "arXiv:2401.12345 Scaling Laws"
    );
    expect(step.querySelector(".chat-thought-step-meta")?.textContent).toBe("arXiv");
    expect(messages.querySelector("sup.chat-cite")?.getAttribute("data-cite-url")).toBe(
      "https://arxiv.org/abs/2401.12345"
    );
  });
});
