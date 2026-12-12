// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import type { ChatPortMessage } from "../../apps/extension/src/chat/chat-runtime.js";
import { collectHistorySearchTurns } from "../../apps/extension/src/chat/search-sources.js";
import { wrapUntrustedExternalContent } from "../../apps/extension/src/shared/external-content.js";

let createChatRuntime: typeof import("../../apps/extension/src/chat/chat-runtime.js").createChatRuntime;
let chatSessionState: typeof import("../../apps/extension/src/chat/chat-state.js").chatSessionState;
let resetChatSessionStateForTests: typeof import("../../apps/extension/src/chat/chat-state.js").resetChatSessionStateForTests;
let appendChatHistory: typeof import("../../apps/extension/src/chat/chat-state.js").appendChatHistory;
let createConversationReplay: typeof import("../../apps/extension/src/chat/replay.js").createConversationReplay;
let createChatStreamRenderer: typeof import("../../apps/extension/src/chat/chat-stream-render.js").createChatStreamRenderer;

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

async function flushTurn(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 0));
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  ({ createChatRuntime } = await import("../../apps/extension/src/chat/chat-runtime.js"));
  ({ chatSessionState, resetChatSessionStateForTests, appendChatHistory } = await import(
    "../../apps/extension/src/chat/chat-state.js"
  ));
  ({ createConversationReplay } = await import("../../apps/extension/src/chat/replay.js"));
  ({ createChatStreamRenderer } = await import("../../apps/extension/src/chat/chat-stream-render.js"));
  resetChatSessionStateForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("思考链收起态来源图标堆叠胶囊与单层展开联动 (#167)", () => {
  it("汇总联网检索与读取外链有效来源，按域名首现去重最多叠放 3 枚圆标并左高右低叠压，收起态省去重复条数、展开态恢复完整摘要", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(5_000_000);
      const { messages, ports, runtime } = makeRuntimeHarness();
      await runtime.sendTurn("核对多个外部来源");
      const port = ports[0];
      expect(port).toBeTruthy();

      port?.emitMessage({ type: "reasoning", data: "先搜索并读取外链核对。" });
      nowSpy.mockReturnValue(5_002_000);
      port?.emitMessage({ type: "tool-status", status: "searching", tool: "web_search", query: "moe", callId: "ws-1" });
      port?.emitMessage({
        type: "tool-status",
        status: "done",
        tool: "web_search",
        query: "moe",
        callId: "ws-1",
        resultCount: 4,
        platform: "Tavily",
        sources: [
          { title: "GitHub Docs", url: "https://docs.github.com/en/actions", snippet: "a" },
          { title: "GitHub Repo", url: "https://github.com/org/repo", snippet: "b" },
          { title: "Invalid URL", url: "javascript:alert(1)", snippet: "bad" },
          { title: "Custom Blog", url: "https://www.unknown-lab.org/post-1", snippet: "c" }
        ]
      });
      port?.emitMessage({
        type: "tool-status",
        status: "searching",
        tool: "read_external_url",
        query: "en.wikipedia.org",
        callId: "ext-1",
        url: "https://en.wikipedia.org/wiki/Test",
        domain: "en.wikipedia.org"
      });
      port?.emitMessage({
        type: "tool-status",
        status: "done",
        tool: "read_external_url",
        query: "en.wikipedia.org",
        callId: "ext-1",
        url: "https://en.wikipedia.org/wiki/Test",
        domain: "en.wikipedia.org",
        title: "Wikipedia Test",
        sources: [
          { title: "Wikipedia Test", url: "https://en.wikipedia.org/wiki/Test", snippet: "d" },
          { title: "Fourth Site", url: "https://arxiv.org/abs/2401.1", snippet: "e" }
        ]
      });

      const chain = messages.querySelector<HTMLElement>(".chat-thought-chain");
      expect(chain).toBeTruthy();
      const headBtn = chain?.querySelector<HTMLButtonElement>(".chat-thought-chain-head");
      const capsule = chain?.querySelector<HTMLElement>(".chat-thought-source-capsule");
      expect(headBtn).toBeTruthy();
      expect(capsule).toBeTruthy();
      expect(headBtn?.querySelector("button")).toBeNull();
      expect(capsule?.classList.contains("is-visible")).toBe(false);
      expect(capsule?.getAttribute("aria-hidden")).toBe("true");

      port?.emitMessage({ type: "token", data: "结论见 [1]。" });
      port?.emitMessage({ type: "done" });

      expect(chain?.classList.contains("chat-thought-chain-collapsed")).toBe(true);
      expect(capsule?.classList.contains("is-visible")).toBe(true);
      expect(capsule?.getAttribute("aria-hidden")).toBe("false");
      expect(capsule?.dataset.sourceCount).toBe("5");
      expect(capsule?.querySelector(".chat-thought-source-count")?.textContent).toBe("5");
      expect(capsule?.getAttribute("aria-label")).toBe("5 个来源");
      expect(chain?.querySelector(".chat-thought-chain-summary")?.textContent).toBe("已思考 2.0s");

      const badges = [...(capsule?.querySelectorAll<HTMLElement>(".chat-thought-source-badge") ?? [])];
      expect(badges).toHaveLength(3);
      expect(badges[0]?.dataset.kind).toBe("icon");
      expect(badges[0]?.dataset.site).toBe("github");
      expect(badges[0]?.querySelector("svg")).toBeTruthy();
      expect(badges[0]?.querySelector("img")).toBeNull();
      expect(badges[1]?.dataset.kind).toBe("monogram");
      expect(badges[1]?.dataset.host).toBe("unknown-lab.org");
      expect(badges[1]?.textContent).toBe("U");
      expect(["0", "1", "2"]).toContain(badges[1]?.dataset.tone);
      expect(badges[2]?.dataset.kind).toBe("icon");
      expect(badges[2]?.dataset.site).toBe("wikipedia");
      expect(Number(badges[0]?.style.zIndex)).toBeGreaterThan(Number(badges[1]?.style.zIndex));
      expect(Number(badges[1]?.style.zIndex)).toBeGreaterThan(Number(badges[2]?.style.zIndex));

      capsule?.click();

      expect(chain?.classList.contains("chat-thought-chain-collapsed")).toBe(false);
      expect(capsule?.classList.contains("is-visible")).toBe(false);
      expect(capsule?.getAttribute("aria-hidden")).toBe("true");
      expect(chain?.querySelector(".chat-thought-chain-summary")?.textContent).toBe(
        "已思考 2.0s · 联网检索 4 条 · 已读外链 · Wikipedia Test"
      );

      const steps = [...(chain?.querySelectorAll<HTMLElement>(".chat-thought-step") ?? [])];
      expect(steps.map((s) => s.dataset.stepKind)).toEqual(["thinking", "web_search", "read_external_url"]);
      expect(steps[0]?.classList.contains("is-step-collapsed")).toBe(true);
      expect(steps[1]?.classList.contains("is-step-collapsed")).toBe(false);
      expect(steps[2]?.classList.contains("is-step-collapsed")).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("仅含读取外链步骤时，点击收起态顶栏自动展开首个外链步骤列表", async () => {
    const { messages, ports, runtime } = makeRuntimeHarness();
    await runtime.sendTurn("读这篇仓库");
    const port = ports[0];

    port?.emitMessage({ type: "reasoning", data: "需要读取仓库。" });
    port?.emitMessage({
      type: "tool-status",
      status: "searching",
      tool: "read_external_url",
      query: "github.com/vercel/next.js",
      callId: "ext-only",
      url: "https://github.com/vercel/next.js",
      domain: "github.com"
    });
    port?.emitMessage({
      type: "tool-status",
      status: "done",
      tool: "read_external_url",
      query: "vercel/next.js",
      callId: "ext-only",
      url: "https://github.com/vercel/next.js",
      domain: "github.com",
      title: "Next.js",
      sources: [{ title: "Next.js", url: "https://github.com/vercel/next.js", snippet: "framework" }]
    });
    port?.emitMessage({ type: "token", data: "摘要完成 [1]。" });
    port?.emitMessage({ type: "done" });

    const chain = messages.querySelector<HTMLElement>(".chat-thought-chain");
    const capsule = chain?.querySelector<HTMLElement>(".chat-thought-source-capsule");
    expect(chain?.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(capsule?.classList.contains("is-visible")).toBe(true);
    expect(capsule?.querySelector(".chat-thought-source-count")?.textContent).toBe("1");

    chain?.querySelector<HTMLButtonElement>(".chat-thought-chain-head")?.click();
    const steps = [...(chain?.querySelectorAll<HTMLElement>(".chat-thought-step") ?? [])];
    expect(steps[0]?.dataset.stepKind).toBe("thinking");
    expect(steps[0]?.classList.contains("is-step-collapsed")).toBe(true);
    expect(steps[1]?.dataset.stepKind).toBe("read_external_url");
    expect(steps[1]?.classList.contains("is-step-collapsed")).toBe(false);
  });

  it("无有效外部来源时不展示来源胶囊", async () => {
    const { messages, ports, runtime } = makeRuntimeHarness();
    await runtime.sendTurn("直接思考");
    const port = ports[0];
    port?.emitMessage({ type: "reasoning", data: "纯推理分析" });
    port?.emitMessage({ type: "token", data: "结论" });
    port?.emitMessage({ type: "done" });

    const capsule = messages.querySelector<HTMLElement>(".chat-thought-source-capsule");
    expect(capsule?.dataset.sourceCount).toBe("0");
    expect(capsule?.classList.contains("is-visible")).toBe(false);
    expect(capsule?.getAttribute("aria-hidden")).toBe("true");
  });

  it("历史会话回放一致呈现收起态堆叠胶囊、摘要去重与单层展开联动", async () => {
    const receipt = wrapUntrustedExternalContent(
      "https://arxiv.org/abs/2401.12345",
      [
        "标题：Scaling Laws",
        "来源地址：https://arxiv.org/abs/2401.12345",
        "来源方式：arXiv",
        "",
        "论文摘要内容。"
      ].join("\n")
    );
    appendChatHistory(
      { role: "user", content: "对比搜索和论文" },
      {
        role: "assistant",
        content: "",
        thinking: "先查资料再读论文。",
        tool_calls: [
          { id: "ws-h1", type: "function", function: { name: "web_search", arguments: '{"query":"scaling"}' } },
          {
            id: "ext-h1",
            type: "function",
            function: { name: "read_external_url", arguments: '{"url":"https://arxiv.org/abs/2401.12345"}' }
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "ws-h1",
        content: JSON.stringify([
          { title: "MDN Guide", url: "https://developer.mozilla.org/en-US/docs/Web", snippet: "s1" },
          { title: "Unknown Blog", url: "https://notes.custom-site.dev/a", snippet: "s2" }
        ])
      },
      { role: "tool", tool_call_id: "ext-h1", content: receipt },
      { role: "assistant", content: "综合结论 [1][3]。", thinking: "整理结论。" }
    );

    const turns = collectHistorySearchTurns(chatSessionState.chatHistory);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.sources).toHaveLength(3);

    const messages = document.createElement("div");
    const renderer = createChatStreamRenderer({
      messages,
      getTimestampNavDeps: () => ({})
    });
    const replay = createConversationReplay({
      renderer: {
        messageArea: renderer.messageArea,
        setAutoScroll: renderer.setAutoScroll,
        scrollToBottom: renderer.scrollToBottom
      },
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await flushTurn();

    const chain = messages.querySelector<HTMLElement>(".chat-thought-chain");
    const capsule = chain?.querySelector<HTMLElement>(".chat-thought-source-capsule");
    expect(chain?.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(capsule?.classList.contains("is-visible")).toBe(true);
    expect(capsule?.querySelector(".chat-thought-source-count")?.textContent).toBe("3");
    expect(chain?.querySelector(".chat-thought-chain-summary")?.textContent).toBe("思考过程");

    const badges = [...(capsule?.querySelectorAll<HTMLElement>(".chat-thought-source-badge") ?? [])];
    expect(badges).toHaveLength(3);
    expect(badges[0]?.dataset.site).toBe("mdn");
    expect(badges[1]?.dataset.kind).toBe("monogram");
    expect(badges[1]?.textContent).toBe("N");
    expect(badges[2]?.dataset.site).toBe("arxiv");

    chain?.querySelector<HTMLButtonElement>(".chat-thought-chain-head")?.click();
    expect(chain?.classList.contains("chat-thought-chain-collapsed")).toBe(false);
    expect(capsule?.classList.contains("is-visible")).toBe(false);
    expect(chain?.querySelector(".chat-thought-chain-summary")?.textContent).toBe(
      "思考过程 · 联网检索 2 条 · 已读外链 · Scaling Laws"
    );

    const steps = [...(chain?.querySelectorAll<HTMLElement>(".chat-thought-step") ?? [])];
    expect(steps.map((s) => s.dataset.stepKind)).toEqual(["thinking", "web_search", "read_external_url", "thinking"]);
    expect(steps[0]?.classList.contains("is-step-collapsed")).toBe(true);
    expect(steps[1]?.classList.contains("is-step-collapsed")).toBe(false);
    expect(steps[2]?.classList.contains("is-step-collapsed")).toBe(true);
    expect(steps[3]?.classList.contains("is-step-collapsed")).toBe(true);
  });
});
