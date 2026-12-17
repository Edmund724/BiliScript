// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import type { ChatPortMessage } from "../../apps/extension/src/chat/chat-runtime.js";

let createChatRuntime: typeof import("../../apps/extension/src/chat/chat-runtime.js").createChatRuntime;
let chatSessionState: typeof import("../../packages/reader/src/chat/chat-state.js").chatSessionState;
let resetChatSessionStateForTests: typeof import("../../packages/reader/src/chat/chat-state.js").resetChatSessionStateForTests;

type ChatRuntime = ReturnType<typeof createChatRuntime>;

interface FakePortSession {
  emitMessage: (msg: ChatPortMessage) => void;
}

const runtimePorts = new WeakMap<ChatRuntime, FakePortSession[]>();

function makeDeps() {
  const messages = document.createElement("div");
  const input = document.createElement("textarea");
  const ports: FakePortSession[] = [];
  return {
    messages,
    input,
    ports,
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
  };
}

async function makeRuntime(text = "这个视频里提到的 MoE 有什么新进展？") {
  const deps = makeDeps();
  deps.input.value = text;
  const runtime = createChatRuntime(deps);
  await runtime.sendTurn(deps.input.value);
  return { deps, runtime };
}

function openSources(messages: HTMLElement) {
  messages.querySelector<HTMLButtonElement>(".chat-sources-button")!.click();
  return messages.querySelectorAll<HTMLButtonElement>(".chat-sources-sheet .chat-search-source-row");
}

function feed(runtime: ChatRuntime, msg: ChatPortMessage) {
  const session = runtimePorts.get(runtime)?.at(-1);
  if (!session) {
    throw new Error("no fake ChatPort connected for runtime");
  }
  session.emitMessage(msg);
}

async function startNextTurn(deps: ReturnType<typeof makeDeps>, runtime: ChatRuntime, text = "") {
  runtime.resetStreamState();
  deps.input.value = text || "下一问";
  await runtime.sendTurn(deps.input.value);
}

const SOURCES = [
  { title: "DeepSeek-V3 技术报告", url: "https://arxiv.org/a", snippet: "专家并行与 FP8 训练……" },
  { title: "MoE 推理优化实践", url: "https://juejin.cn/b", snippet: "专家按热度分级驻留显存……" }
];

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  const rawCreateChatRuntime = (await import("../../apps/extension/src/chat/chat-runtime.js")).createChatRuntime;
  createChatRuntime = ((deps) => {
    const runtime = rawCreateChatRuntime(deps);
    if ("ports" in deps && Array.isArray((deps as { ports?: unknown }).ports)) {
      runtimePorts.set(runtime, (deps as unknown as { ports: FakePortSession[] }).ports);
    }
    return runtime;
  }) as typeof rawCreateChatRuntime;
  ({ chatSessionState, resetChatSessionStateForTests } = await import("../../packages/reader/src/chat/chat-state.js"));
  resetChatSessionStateForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("统一思维链状态条（联网检索与步骤时间线）", () => {
  it("tool-status searching：挂载在 assistant 节点顶部，流式默认展开，头部动态状态 + 步骤行「搜索中…」", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "MoE 新进展" });

    const assistant = deps.messages.querySelector(".chat-msg-assistant")!;
    const chain = assistant.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain).toBeTruthy();
    expect(assistant.firstElementChild).toBe(chain);
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(false);
    expect(chain.querySelector(".chat-thought-chain-head")!.getAttribute("aria-expanded")).toBe("true");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("联网检索 · MoE 新进展…");
    const step = chain.querySelector(".chat-thought-step")!;
    expect(step.classList.contains("is-running")).toBe(true);
    expect(step.querySelector(".chat-thought-step-detail")!.textContent).toBe("MoE 新进展");
    expect(step.querySelector(".chat-thought-step-meta")!.textContent).toBe("搜索中…");
  });

  it("搜索步骤展示数量和平台，生成中可从独立入口打开来源面板", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, {
      type: "tool-status",
      status: "done",
      query: "q1",
      resultCount: 2,
      platform: "Tavily",
      sources: SOURCES
    });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const step = chain.querySelector(".chat-thought-step")!;
    expect(step.classList.contains("is-running")).toBe(false);
    expect(step.querySelector(".chat-thought-step-title")!.textContent).toBe("搜索 2 个网页");
    expect(step.querySelector(".chat-thought-step-meta")!.textContent).toBe("Tavily");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("联网检索 2 条");
    expect(chain.querySelector(".chat-sources-button")).toBeNull();
    const rows = openSources(deps.messages);
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector(".chat-search-source-title")!.textContent).toBe("DeepSeek-V3 技术报告");
    expect(rows[0].querySelector(".chat-search-source-host")!.textContent).toBe("arxiv.org");
    expect(rows[1].querySelector(".chat-search-source-host")!.textContent).toBe("juejin.cn");
    expect(rows[0].textContent).not.toContain(SOURCES[0].snippet);
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
    expect(deps.messages.querySelector(".chat-sources-sheet")).toBeNull();
  });

  it("同轮连续搜索合并为一步，面板按搜索顺序显示来源", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 2, platform: "Tavily", sources: SOURCES });
    feed(runtime, { type: "tool-status", status: "searching", query: "q2" });
    feed(runtime, { type: "tool-status", status: "done", query: "q2", resultCount: 1, platform: "Tavily", sources: [{ title: "第三条", url: "https://c.example.com", snippet: "s3" }] });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const steps = chain.querySelectorAll(".chat-thought-step");
    expect(steps).toHaveLength(1);
    expect(steps[0].querySelector(".chat-thought-step-title")!.textContent).toBe("搜索 3 个网页");
    expect(steps[0].querySelector(".chat-thought-step-detail")!.textContent).toBe("q1 · q2");
    expect(steps[0].querySelector(".chat-thought-step-meta")!.textContent).toBe("Tavily");
    const rows = openSources(deps.messages);
    expect(rows).toHaveLength(3);
    expect(rows[2].querySelector(".chat-search-source-title")!.textContent).toBe("第三条");
    expect(rows[2].querySelector(".chat-search-source-host")!.textContent).toBe("c.example.com");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("联网检索 3 条");
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
  });

  it("tool-status failed：步骤行标记失败，不产生来源列表", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "failed", query: "q1" });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const step = chain.querySelector(".chat-thought-step")!;
    expect(step.classList.contains("is-failed")).toBe(true);
    expect(step.querySelector(".chat-thought-step-meta")!.textContent).toBe("搜索失败");
    expect(deps.messages.querySelector(".chat-sources-button")).toBeNull();
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("搜索失败");
  });

  it("来源行点击：新标签打开来源 URL", async () => {
    const { deps, runtime } = await makeRuntime();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 1, platform: "Tavily", sources: [SOURCES[0]] });
    openSources(deps.messages)[0].click();
    expect(opened).toHaveBeenCalledWith("https://arxiv.org/a", "_blank", "noopener");
  });

  it("来源行悬停：出预览卡（标题 + 域名 + 摘录），移出移除", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 1, platform: "Tavily", sources: [SOURCES[0]] });

    const row = openSources(deps.messages)[0];
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
    row.dispatchEvent(new window.Event("mousemove"));
    const preview = deps.messages.querySelector(".chat-search-preview")!;
    expect(preview).toBeTruthy();
    expect(preview.querySelector(".chat-search-preview-title")!.textContent).toBe("DeepSeek-V3 技术报告");
    expect(preview.querySelector(".chat-search-preview-host")!.textContent).toBe("arxiv.org");
    expect(preview.querySelector(".chat-search-preview-excerpt")!.textContent).toBe("专家并行与 FP8 训练……");
    row.dispatchEvent(new window.Event("mouseleave"));
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
  });

  it("流式期默认展开可随时点击收起，完成后自动折叠为单行摘要", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 2, platform: "Tavily", sources: SOURCES });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const head = chain.querySelector<HTMLElement>(".chat-thought-chain-head")!;
    expect(head.tagName).toBe("BUTTON");
    expect(head.getAttribute("type")).toBe("button");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(false);

    head.click();
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    feed(runtime, { type: "tool-status", status: "searching", query: "q2" });
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);

    head.click();
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(false);
    feed(runtime, { type: "tool-status", status: "done", query: "q2", resultCount: 1, sources: [SOURCES[0]] });
    feed(runtime, { type: "token", data: "总结回答" });
    feed(runtime, { type: "done" });
    expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(head.getAttribute("aria-expanded")).toBe("false");
  });

  it("新回合不继承上一回合的手动折叠态：默认回到流式展开态", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    deps.messages.querySelector<HTMLElement>(".chat-thought-chain-head")!.click();
    await startNextTurn(deps, runtime);
    feed(runtime, { type: "tool-status", status: "searching", query: "q2" });

    const chains = deps.messages.querySelectorAll<HTMLElement>(".chat-thought-chain");
    expect(chains).toHaveLength(2);
    expect(chains[0].classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(chains[1].classList.contains("chat-thought-chain-collapsed")).toBe(false);
  });

  it("stream-reset：清空本回合思维链状态条（整体重放含重新搜索）", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    expect(deps.messages.querySelector(".chat-thought-chain")).toBeTruthy();
    feed(runtime, { type: "stream-reset" });
    expect(deps.messages.querySelector(".chat-thought-chain")).toBeNull();
  });

  it("跨消息隔离：新回合的首条 searching 不带上一回合的步骤与来源", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 1, platform: "Tavily", sources: [SOURCES[0]] });
    await startNextTurn(deps, runtime);
    feed(runtime, { type: "tool-status", status: "searching", query: "q2" });

    const chains = deps.messages.querySelectorAll(".chat-thought-chain");
    expect(chains).toHaveLength(2);
    expect(chains[1].querySelectorAll(".chat-thought-step")).toHaveLength(1);
  });
});

describe("完整思维链全流程（读取字幕 → 采样关键帧 → 联网检索 → 深度思考 → 单行摘要）", () => {
  it("按时间线顺序收口四个阶段，完成后自动折叠为包含耗时与参考字幕数的单行摘要", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(2_000_000);
      const { deps, runtime } = await makeRuntime("详细解释 04:12 的原理");

      feed(runtime, { type: "tool-status", status: "searching", tool: "read_subtitles", query: "检索相关字幕", callId: "sub-1" });
      const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
      expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("读取字幕 · 检索相关字幕…");

      feed(runtime, { type: "tool-status", status: "done", tool: "read_subtitles", query: "检索相关字幕", callId: "sub-1", resultCount: 4 });
      feed(runtime, { type: "tool-status", status: "searching", tool: "capture_video_frame_at_time", query: "04:12", callId: "frame-1", targetTime: 252 });
      feed(runtime, {
        type: "tool-status",
        status: "done",
        tool: "capture_video_frame_at_time",
        query: "04:12",
        callId: "frame-1",
        targetTime: 252,
        resultCount: 1,
        expectedCount: 1,
        frames: [{ image: { mime: "image/jpeg", data: "Rk9S" }, currentTime: 252 }]
      });
      feed(runtime, { type: "tool-status", status: "searching", tool: "web_search", query: "MoE 原理", callId: "search-1" });
      feed(runtime, { type: "tool-status", status: "done", tool: "web_search", query: "MoE 原理", callId: "search-1", resultCount: 2, platform: "Tavily", sources: SOURCES });
      feed(runtime, { type: "reasoning", data: "结合字幕、画面与资料推导…" });

      nowSpy.mockReturnValue(2_004_200);
      feed(runtime, { type: "token", data: "核心推导见 [04:12]、[05:30] 与 [08:15]，参考 [1]。" });
      feed(runtime, { type: "done" });

      const steps = [...chain.querySelectorAll<HTMLElement>(".chat-thought-step")];
      expect(steps.map((s) => s.dataset.stepKind)).toEqual([
        "read_subtitles",
        "capture_video_frame_at_time",
        "web_search",
        "thinking"
      ]);
      expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
      expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe(
        "已思考 4.2s · 采样 1 张画面 · 已联网检索 · 参考 3 处字幕"
      );
      expect(deps.messages.querySelectorAll(".chat-msg-actions .chat-source-badge")).toHaveLength(2);
      expect(deps.messages.querySelectorAll(".chat-timestamp-link")).toHaveLength(3);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("正文内联引用（[n] → 上标引用）", () => {
  async function finalizeWithCitations() {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", resultCount: 2, platform: "Tavily", sources: SOURCES });
    feed(runtime, { type: "token", data: "进展见 [1]；调度见 [2]；编造见 [9]。" });
    feed(runtime, { type: "done" });
    return { deps, runtime };
  }

  it("done 终态：[n] 转上标引用，越界编号保留原文，无来源区块", async () => {
    const { deps } = await finalizeWithCitations();
    const body = deps.messages.querySelector(".chat-msg-assistant-body")!;
    expect(body).toBeTruthy();
    const cites = body.querySelectorAll("sup.chat-cite");
    expect(cites).toHaveLength(2);
    expect(cites[0].getAttribute("data-cite-url")).toBe("https://arxiv.org/a");
    expect(cites[1].getAttribute("data-cite-url")).toBe("https://juejin.cn/b");
    expect(body.textContent).toContain("[9]");
    expect(body.querySelectorAll("sup.chat-cite")).toHaveLength(2);
  });

  it("面板合并重复网址并保留付费标记，正文编号仍指向原始搜索结果", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q" });
    feed(runtime, {
      type: "tool-status", status: "done", query: "q", resultCount: 3,
      sources: [SOURCES[0], { ...SOURCES[0], paid: true }, SOURCES[1]]
    });
    feed(runtime, { type: "token", data: "第一篇 [2]，第二篇 [3]。" });
    feed(runtime, { type: "done" });
    const cites = deps.messages.querySelectorAll<HTMLElement>(".chat-cite");
    expect(cites[0].dataset.citeUrl).toBe(SOURCES[0].url);
    expect(cites[1].dataset.citeUrl).toBe(SOURCES[1].url);
    const rows = openSources(deps.messages);
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector(".chat-search-source-paid")?.textContent).toBe("付费");
    expect(rows[1].querySelector(".chat-search-source-title")?.textContent).toBe(SOURCES[1].title);
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
  });

  it("引用悬停出预览卡（标题 + 域名 + 摘录），移出移除；点击新标签打开 URL", async () => {
    const { deps } = await finalizeWithCitations();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    const cite = deps.messages.querySelector("sup.chat-cite")!;
    cite.dispatchEvent(new window.Event("mouseenter"));
    const preview = deps.messages.querySelector(".chat-search-preview")!;
    expect(preview).toBeTruthy();
    expect(preview.querySelector(".chat-search-preview-title")!.textContent).toBe("DeepSeek-V3 技术报告");
    expect(preview.querySelector(".chat-search-preview-host")!.textContent).toBe("arxiv.org");
    expect(preview.querySelector(".chat-search-preview-excerpt")!.textContent).toBe("专家并行与 FP8 训练……");
    cite.dispatchEvent(new window.Event("mouseleave"));
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
    (cite as HTMLElement).click();
    expect(opened).toHaveBeenCalledWith("https://arxiv.org/a", "_blank", "noopener");
  });

  it("预览摘录取 snippet 前 200 字符（spec §5）", async () => {
    const { deps, runtime } = await makeRuntime();
    const longSnippet = "长".repeat(500);
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, {
      type: "tool-status",
      status: "done",
      query: "q1",
      resultCount: 1,
      platform: "Tavily",
      sources: [{ title: "t", url: "https://x.example.com", snippet: longSnippet }]
    });
    feed(runtime, { type: "token", data: "见 [1]。" });
    feed(runtime, { type: "done" });
    deps.messages.querySelector("sup.chat-cite")!.dispatchEvent(new window.Event("mouseenter"));
    const preview = deps.messages.querySelector(".chat-search-preview")!;
    expect(preview).toBeTruthy();
    expect(preview.querySelector(".chat-search-preview-excerpt")!.textContent).toHaveLength(200);
  });
});

describe("统一思维链内工具与思考共存", () => {
  it("工具与思考收口在同一思维链容器内，分步骤呈现", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1" });
    feed(runtime, { type: "reasoning", data: "思考" });
    const assistant = deps.messages.querySelector(".chat-msg-assistant")!;
    const chains = assistant.querySelectorAll(".chat-thought-chain");
    expect(chains).toHaveLength(1);
    expect(chains[0].querySelector(".chat-thought-step[data-step-kind='web_search']")).toBeTruthy();
    expect(chains[0].querySelector(".chat-thought-step[data-step-kind='thinking']")).toBeTruthy();
  });

  it("思考 → 搜索 → 继续思考：触发搜索即结算并自动收起上一段思考，搜后思考在搜索下方新开一段且仅计入思考耗时", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(1_000_000);
      const { deps, runtime } = await makeRuntime();

      feed(runtime, { type: "reasoning", data: "第一段思考：先搜财报" });
      const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
      let steps = [...chain.querySelectorAll<HTMLElement>(".chat-thought-step")];
      expect(steps).toHaveLength(1);
      expect(steps[0].dataset.stepKind).toBe("thinking");
      expect(steps[0].classList.contains("is-step-collapsed")).toBe(false);
      expect(steps[0].querySelector(".chat-thought-step-title")!.textContent).toBe("思考中…");

      nowSpy.mockReturnValue(1_002_500);
      feed(runtime, { type: "tool-status", status: "searching", query: "SAP Q3", callId: "s1" });
      steps = [...chain.querySelectorAll<HTMLElement>(".chat-thought-step")];
      expect(steps.map((s) => s.dataset.stepKind)).toEqual(["thinking", "web_search"]);
      expect(steps[0].classList.contains("is-done")).toBe(true);
      expect(steps[0].classList.contains("is-step-collapsed")).toBe(true);
      expect(steps[0].querySelector(".chat-thought-step-title")!.textContent).toBe("思考已完成");
      expect(steps[0].querySelector(".chat-thought-step-meta")!.textContent).toBe("2.5s");
      expect(steps[0].querySelector(".chat-thinking-text")!.textContent).toBe("第一段思考：先搜财报");

      nowSpy.mockReturnValue(1_012_500);
      feed(runtime, { type: "tool-status", status: "done", query: "SAP Q3", callId: "s1", resultCount: 2, platform: "Tavily", sources: SOURCES });
      feed(runtime, { type: "reasoning", data: "第二段思考：整合结果" });

      steps = [...chain.querySelectorAll<HTMLElement>(".chat-thought-step")];
      expect(steps.map((s) => s.dataset.stepKind)).toEqual(["thinking", "web_search", "thinking"]);
      expect(steps[2].classList.contains("is-running")).toBe(true);
      expect(steps[2].classList.contains("is-step-collapsed")).toBe(false);
      expect(steps[2].querySelector(".chat-thought-step-title")!.textContent).toBe("思考中…");

      nowSpy.mockReturnValue(1_016_000);
      feed(runtime, { type: "token", data: "结论见 [1]。" });
      feed(runtime, { type: "done" });

      expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(true);
      expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("已思考 6.0s · 已联网检索");
      expect(steps[0].querySelector(".chat-thinking-text")!.textContent).toBe("第一段思考：先搜财报");
      expect(steps[2].querySelector(".chat-thinking-text")!.textContent).toBe("第二段思考：整合结果");
      expect(steps[2].querySelector(".chat-thought-step-meta")!.textContent).toBe("3.5s");

      chain.querySelector<HTMLButtonElement>(".chat-thought-chain-head")!.click();
      expect(chain.classList.contains("chat-thought-chain-collapsed")).toBe(false);
      expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("已思考 6.0s · 联网检索 2 条");
      expect(deps.messages.querySelector(".chat-msg-actions .chat-sources-button")).toBeTruthy();
      expect(steps[0].classList.contains("is-step-collapsed")).toBe(true);
      expect(steps[1].querySelector(".chat-search-source-row")).toBeNull();
      expect(steps[2].classList.contains("is-step-collapsed")).toBe(true);

      expect(steps[1].querySelector(".chat-thought-step-icon")).toBeTruthy();

      const t2Head = steps[2].querySelector<HTMLButtonElement>(".chat-thought-step-head")!;
      t2Head.click();
      expect(steps[2].classList.contains("is-step-collapsed")).toBe(false);
      expect(t2Head.getAttribute("aria-expanded")).toBe("true");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("跨轮搜索由思考隔开时分别成步，且全局来源编号连续递增；截帧工具同样触发思考分段", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "reasoning", data: "思考1" });
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "c1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "c1", resultCount: 2, platform: "Tavily", sources: SOURCES });
    feed(runtime, { type: "reasoning", data: "思考2" });
    feed(runtime, { type: "tool-status", status: "searching", query: "q2", callId: "c2" });
    feed(runtime, {
      type: "tool-status",
      status: "done",
      query: "q2",
      callId: "c2",
      resultCount: 1,
      platform: "Tavily",
      sources: [{ title: "第三条", url: "https://third.example.com", snippet: "s3" }]
    });
    feed(runtime, { type: "reasoning", data: "思考3" });
    feed(runtime, { type: "tool-status", status: "searching", tool: "capture_video_frame_at_time", query: "0:12", callId: "f1", targetTime: 12 });
    feed(runtime, {
      type: "tool-status",
      status: "done",
      tool: "capture_video_frame_at_time",
      query: "0:12",
      callId: "f1",
      targetTime: 12,
      resultCount: 1,
      expectedCount: 1,
      frames: [{ image: { mime: "image/jpeg", data: "Rk9S" }, currentTime: 12 }]
    });
    feed(runtime, { type: "reasoning", data: "思考4" });
    feed(runtime, { type: "token", data: "完成 [1][3]。" });
    feed(runtime, { type: "done" });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const steps = [...chain.querySelectorAll<HTMLElement>(".chat-thought-step")];
    expect(steps.map((s) => s.dataset.stepKind)).toEqual([
      "thinking",
      "web_search",
      "thinking",
      "web_search",
      "thinking",
      "capture_video_frame_at_time",
      "thinking"
    ]);
    const rows = openSources(deps.messages);
    expect(rows).toHaveLength(3);
    expect(rows[2].querySelector(".chat-search-source-host")!.textContent).toBe("third.example.com");
  });
});

describe("搜索终态、播报与键盘可用性", () => {
  it("done：头部累计数与步骤本次数各自计量，独立状态区只播报一次，重复事件不重复累计", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 2, sources: SOURCES });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const announcer = chain.querySelector<HTMLElement>(".chat-search-announcer")!;
    expect(chain.dataset.status).toBe("done");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("联网检索 2 条");
    expect(chain.querySelector(".chat-thought-step-title")!.textContent).toBe("搜索 2 个网页");
    expect(chain.querySelector(".chat-thought-step-meta")!.textContent).toBe("");
    expect(announcer.getAttribute("role")).toBe("status");
    expect(announcer.getAttribute("aria-live")).toBe("polite");
    expect(announcer.textContent).toBe("搜索完成，共 2 条来源");
    expect(deps.messages.getAttribute("aria-live")).toBeNull();
    expect(deps.messages.getAttribute("role")).toBeNull();

    const observer = new MutationObserver(() => {});
    observer.observe(announcer, { childList: true, characterData: true, subtree: true });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 2, sources: SOURCES });
    expect(observer.takeRecords()).toHaveLength(0);
    expect(openSources(deps.messages)).toHaveLength(2);
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
    observer.disconnect();
  });

  it("cancelled：只收口对应调用并播报一次，不残留进行中样式", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "cancelled", query: "q1", callId: "call-1" });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.dataset.status).toBe("cancelled");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("已取消");
    expect(chain.querySelector(".chat-thought-step")!.classList.contains("is-cancelled")).toBe(true);
    expect(chain.querySelector(".is-running")).toBeNull();
    expect(chain.textContent).not.toContain("搜索中…");
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe("搜索已取消");
  });

  it("callId 乱序终态不误收口其他子调用；全部结束后合并步骤与头部才离开搜索中", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "searching", query: "q2", callId: "call-2" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 1, sources: [SOURCES[0]] });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const steps = chain.querySelectorAll<HTMLElement>(".chat-thought-step");
    expect(steps).toHaveLength(1);
    expect(steps[0].classList.contains("is-running")).toBe(true);
    expect(steps[0].querySelector(".chat-thought-step-meta")!.textContent).toBe("搜索中…");
    expect(chain.dataset.status).toBe("searching");

    feed(runtime, { type: "tool-status", status: "cancelled", query: "q2", callId: "call-2" });
    expect(steps[0].classList.contains("is-cancelled")).toBe(true);
    expect(steps[0].querySelector(".chat-thought-step-title")!.textContent).toBe("搜索 1 个网页");
    expect(chain.dataset.status).toBe("cancelled");
    expect(openSources(deps.messages)).toHaveLength(1);
    deps.messages.querySelector<HTMLElement>(".chat-sources-mask")!.click();
  });

  it("failed：错误使用 alert，保留诊断通知并继续主任务", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "failed", query: "q1", callId: "call-1" });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const announcer = chain.querySelector<HTMLElement>(".chat-search-announcer")!;
    expect(chain.dataset.status).toBe("failed");
    expect(announcer.getAttribute("role")).toBe("alert");
    expect(announcer.getAttribute("aria-live")).toBe("assertive");
    expect(announcer.textContent).toBe("搜索失败");
    expect(runtime.isStreaming()).toBe(true);

    feed(runtime, { type: "notice", data: "联网搜索失败：HTTP 503" });
    feed(runtime, { type: "token", data: "基于已有信息继续回答" });
    feed(runtime, { type: "done" });
    expect(deps.ui.messagesNotice.show).toHaveBeenCalledWith("联网搜索失败：HTTP 503", 4000);
    expect(deps.messages.querySelector(".chat-msg-assistant-body")!.textContent).toContain("基于已有信息继续回答");
    expect(chain.dataset.status).toBe("failed");
  });

  it.each([
    ["finish", "cancelled", "已取消"],
    ["stop", "cancelled", "已停止"],
    ["fail", "failed", "搜索失败"],
    ["discard", "cancelled", "已取消"]
  ] as const)("%s 统一收口在途搜索，终态后迟到事件不重开", async (terminal, status, summaryText) => {
    const deps = makeDeps();
    const runtime = createChatRuntime(deps);
    const turn = runtime.messageArea.appendAssistantMessage({ source: "live" });
    turn.applySearchStatus({ type: "tool-status", status: "searching", query: "q1", callId: "call-1" });

    if (terminal === "finish") turn.finish();
    else if (terminal === "stop") turn.stop("用户停止");
    else if (terminal === "fail") turn.fail("错误：网络中断");
    else turn.discard();

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.dataset.status).toBe(status);
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe(summaryText);
    expect(chain.querySelector(".is-running")).toBeNull();
    expect(chain.textContent).not.toContain("搜索中…");
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe(status === "failed" ? "搜索失败" : "搜索已取消");

    turn.applySearchStatus({ type: "tool-status", status: "searching", query: "late", callId: "call-2" });
    expect(chain.querySelectorAll(".chat-thought-step")).toHaveLength(1);
    expect(chain.dataset.status).toBe(status);
  });

  it("来源行聚焦出预览，Esc 与 blur 收起；按钮保留原生键盘激活", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 1, sources: [SOURCES[0]] });
    document.body.appendChild(deps.messages);
    const row = openSources(deps.messages)[0];

    expect(row.tagName).toBe("BUTTON");
    row.dispatchEvent(new FocusEvent("focus"));
    expect(deps.messages.querySelector(".chat-search-preview")).not.toBeNull();
    row.dispatchEvent(new FocusEvent("blur"));
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(deps.messages.querySelector(".chat-sources-sheet")).toBeNull();
    expect(document.activeElement).toBe(deps.messages.querySelector(".chat-sources-button"));
  });

  it("正文引用可聚焦，Enter/Space 打开来源，Esc 与 blur 管理预览", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 2, sources: SOURCES });
    feed(runtime, { type: "token", data: "进展见 [1]；调度见 [2]。" });
    feed(runtime, { type: "done" });
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    const cite = deps.messages.querySelector<HTMLElement>("sup.chat-cite")!;

    expect(cite.tabIndex).toBe(0);
    expect(cite.getAttribute("role")).toBe("button");
    cite.dispatchEvent(new FocusEvent("focus"));
    expect(deps.messages.querySelector(".chat-search-preview")).not.toBeNull();
    cite.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    cite.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenCalledWith("https://arxiv.org/a", "_blank", "noopener");
    cite.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
    cite.dispatchEvent(new FocusEvent("focus"));
    cite.dispatchEvent(new FocusEvent("blur"));
    expect(deps.messages.querySelector(".chat-search-preview")).toBeNull();
  });

  it("已滚动消息区中的预览计入 scrollTop，底部不足时翻到锚点上方且不被裁切", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", query: "q1", callId: "call-1" });
    feed(runtime, { type: "tool-status", status: "done", query: "q1", callId: "call-1", resultCount: 1, sources: [SOURCES[0]] });
    feed(runtime, { type: "token", data: "结论见 [1]。" });
    feed(runtime, { type: "done" });
    const row = deps.messages.querySelector<HTMLElement>(".chat-cite")!;
    let anchorTop = 200;
    deps.messages.scrollTop = 500;
    Object.defineProperty(deps.messages, "clientHeight", { configurable: true, value: 300 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this === deps.messages) return new DOMRect(0, 100, 400, 300);
      if (this === row) return new DOMRect(20, anchorTop, 300, 20);
      if (this.hasAttribute("data-chat-search-preview")) return new DOMRect(0, 0, 320, 100);
      return new DOMRect();
    });

    row.dispatchEvent(new FocusEvent("focus"));
    const preview = deps.messages.querySelector<HTMLElement>(".chat-search-preview")!;
    expect(preview.style.top).toBe("626px");
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    anchorTop = 350;
    row.dispatchEvent(new FocusEvent("focus"));
    const flipped = deps.messages.querySelector<HTMLElement>(".chat-search-preview")!;
    expect(flipped.style.top).toBe("644px");
  });
});

describe("历史视频帧工具可见闭环", () => {
  const TOOL = "capture_video_frame_at_time" as const;
  const FRAMES = [10, 12, 14].map((currentTime, index) => ({
    image: { mime: "image/jpeg", data: ["Rk9S", "Q0VO", "QUZU"][index] },
    currentTime
  }));

  function searching(callId = "frame-1") {
    return { type: "tool-status", status: "searching", tool: TOOL, query: "0:12", callId, targetTime: 12 } satisfies ChatPortMessage;
  }

  it("进行中显示目标时间；成功显示数量、实际帧时间并可打开画面", async () => {
    const { deps, runtime } = await makeRuntime("看看 12 秒附近");
    feed(runtime, searching());
    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("采样关键帧 · 00:12 附近…");
    expect(chain.querySelector(".chat-thought-step-detail")!.textContent).toBe("00:12 附近");
    expect(chain.querySelector(".is-running")).not.toBeNull();

    feed(runtime, {
      type: "tool-status",
      status: "done",
      tool: TOOL,
      query: "0:12",
      callId: "frame-1",
      targetTime: 12,
      resultCount: 3,
      expectedCount: 3,
      frames: FRAMES
    });
    expect(chain.dataset.status).toBe("done");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("采样 3 张画面");
    expect(chain.querySelector(".chat-thought-step-meta")!.textContent).toBe("3 张");
    expect([...chain.querySelectorAll(".chat-video-frame-time")].map((el) => el.textContent)).toEqual(["00:10", "00:12", "00:14"]);
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe("已获取 3 张画面");

    const firstFrame = chain.querySelector<HTMLButtonElement>(".chat-video-frame-item .chat-image-open")!;
    expect(firstFrame.getAttribute("aria-label")).toBe("查看 00:10 的实际画面");
    firstFrame.click();
    expect(document.querySelector<HTMLImageElement>(".chat-image-viewer-image")?.src).toBe("data:image/jpeg;base64,Rk9S");
  });

  it("部分成功明确缺失数量，只展示实际取到的帧", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, searching());
    feed(runtime, {
      type: "tool-status",
      status: "done",
      tool: TOOL,
      query: "0:12",
      callId: "frame-1",
      targetTime: 12,
      resultCount: 2,
      expectedCount: 3,
      frames: [FRAMES[0], FRAMES[2]]
    });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.querySelector(".chat-thought-step-meta")!.textContent).toBe("2 张，缺失 1 张");
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe("已获取 2 张画面，缺失 1 张");
    expect([...chain.querySelectorAll(".chat-video-frame-time")].map((el) => el.textContent)).toEqual(["00:10", "00:14"]);
  });

  it("全部失败显示文字降级，后续文字回答与终态思维链共存", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, searching());
    feed(runtime, { type: "tool-status", status: "failed", tool: TOOL, query: "0:12", callId: "frame-1", targetTime: 12 });
    feed(runtime, { type: "token", data: "依据字幕继续回答" });
    feed(runtime, { type: "done" });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.dataset.status).toBe("failed");
    expect(chain.querySelector(".chat-thought-step-meta")!.textContent).toBe("未取到画面，已按文字继续");
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe("未取到画面，已按文字继续");
    expect(chain.querySelector(".chat-search-announcer")!.getAttribute("role")).toBe("alert");
    expect(deps.messages.querySelector(".chat-msg-assistant-body")!.textContent).toContain("依据字幕继续回答");
  });

  it.each(["finish", "stop", "fail", "discard"] as const)("%s 统一收口并锁定旧回合，迟到回包不更新", async (terminal) => {
    const deps = makeDeps();
    const runtime = createChatRuntime(deps);
    const turn = runtime.messageArea.appendAssistantMessage({ source: "live" });
    turn.applySearchStatus(searching());

    if (terminal === "finish") turn.finish();
    else if (terminal === "stop") turn.stop("用户停止");
    else if (terminal === "fail") turn.fail("错误：端口断开");
    else turn.discard();
    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const expectedStatus = terminal === "fail" ? "failed" : "cancelled";
    const expectedSummary = terminal === "fail" ? "未取到画面" : terminal === "stop" ? "已停止" : "已取消";
    expect(chain.dataset.status).toBe(expectedStatus);
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe(expectedSummary);
    expect(chain.querySelector(".is-running")).toBeNull();

    turn.applySearchStatus({
      type: "tool-status",
      status: "done",
      tool: TOOL,
      query: "0:12",
      callId: "frame-1",
      targetTime: 12,
      resultCount: 3,
      expectedCount: 3,
      frames: FRAMES
    });
    expect(chain.dataset.status).toBe(expectedStatus);
    expect(chain.querySelectorAll(".chat-video-frame-item")).toHaveLength(0);
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe(expectedSummary);
  });

  it("关闭会话或换片的 reset 显示已取消，迟到事件不重开旧回合", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, searching());
    runtime.resetStreamState();

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.dataset.status).toBe("cancelled");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("已取消");
    feed(runtime, { type: "tool-status", status: "done", tool: TOOL, query: "0:12", callId: "frame-1", targetTime: 12, frames: FRAMES });
    expect(chain.querySelectorAll(".chat-video-frame-item")).toHaveLength(0);
    expect(chain.dataset.status).toBe("cancelled");
  });

  it("同思维链内搜索与多次截帧按调用隔离计数和实际帧列表", async () => {
    const { deps, runtime } = await makeRuntime();
    feed(runtime, { type: "tool-status", status: "searching", tool: "web_search", query: "背景资料", callId: "search-1" });
    feed(runtime, { type: "tool-status", status: "done", tool: "web_search", query: "背景资料", callId: "search-1", resultCount: 1, sources: [SOURCES[0]] });
    feed(runtime, searching("frame-1"));
    feed(runtime, { type: "tool-status", status: "done", tool: TOOL, query: "0:12", callId: "frame-1", targetTime: 12, resultCount: 1, expectedCount: 3, frames: [FRAMES[0]] });
    feed(runtime, { type: "tool-status", status: "searching", tool: TOOL, query: "0:30", callId: "frame-2", targetTime: 30 });
    feed(runtime, { type: "tool-status", status: "done", tool: TOOL, query: "0:30", callId: "frame-2", targetTime: 30, resultCount: 2, expectedCount: 3, frames: [FRAMES[1], FRAMES[2]] });

    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    const steps = chain.querySelectorAll<HTMLElement>(".chat-thought-step");
    expect(steps).toHaveLength(3);
    expect(steps[0].querySelector(".chat-thought-step-title")!.textContent).toBe("搜索 1 个网页");
    expect(steps[0].querySelector(".chat-thought-step-meta")!.textContent).toBe("");
    expect(steps[0].querySelector(".chat-video-frame-results")).toBeNull();
    expect(steps[1].querySelector(".chat-thought-step-meta")!.textContent).toBe("1 张，缺失 2 张");
    expect([...steps[1].querySelectorAll(".chat-video-frame-time")].map((el) => el.textContent)).toEqual(["00:10"]);
    expect(steps[2].querySelector(".chat-thought-step-meta")!.textContent).toBe("2 张，缺失 1 张");
    expect([...steps[2].querySelectorAll(".chat-video-frame-time")].map((el) => el.textContent)).toEqual(["00:12", "00:14"]);
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("采样 3 张画面 · 联网检索 1 条");
    expect(chain.querySelector(".chat-search-announcer")!.textContent).toBe("已获取 2 张画面，缺失 1 张");
  });

  it("多时间点状态文案：<=3 处列举、>3 处折叠为前两处等 N 处且渲染超过 3 张缩略图、正数 spanSeconds 单点展示 (±Ns)", async () => {
    const { deps, runtime } = await makeRuntime("对比多个时间点画面");
    feed(runtime, {
      type: "tool-status",
      status: "searching",
      tool: TOOL,
      query: "2:10、8:45、15:40",
      callId: "multi-3",
      targetTime: 130,
      targetTimes: [130, 525, 940]
    });
    const chain = deps.messages.querySelector<HTMLElement>(".chat-thought-chain")!;
    expect(chain.querySelector(".chat-thought-step-detail")!.textContent).toBe("02:10、08:45、15:40");
    expect(chain.querySelector(".chat-thought-chain-summary")!.textContent).toBe("采样关键帧 · 02:10、08:45、15:40…");
    feed(runtime, {
      type: "tool-status",
      status: "done",
      tool: TOOL,
      query: "2:10、8:45、15:40",
      callId: "multi-3",
      targetTime: 130,
      targetTimes: [130, 525, 940],
      resultCount: 3,
      expectedCount: 3,
      frames: [130, 525, 940].map((currentTime) => ({ image: { mime: "image/jpeg", data: "Rk9S" }, currentTime }))
    });

    feed(runtime, {
      type: "tool-status",
      status: "searching",
      tool: TOOL,
      query: "2:10、8:45 等 4 处",
      callId: "multi-4",
      targetTime: 130,
      targetTimes: [130, 525, 940, 1200]
    });
    const stepsAfter4 = chain.querySelectorAll<HTMLElement>(".chat-thought-step");
    expect(stepsAfter4[1].querySelector(".chat-thought-step-detail")!.textContent).toBe("02:10、08:45 等 4 处");
    feed(runtime, {
      type: "tool-status",
      status: "done",
      tool: TOOL,
      query: "2:10、8:45 等 4 处",
      callId: "multi-4",
      targetTime: 130,
      targetTimes: [130, 525, 940, 1200],
      resultCount: 4,
      expectedCount: 4,
      frames: [130, 525, 940, 1200].map((currentTime) => ({ image: { mime: "image/jpeg", data: "Q0VO" }, currentTime }))
    });
    expect([...stepsAfter4[1].querySelectorAll(".chat-video-frame-time")].map((el) => el.textContent)).toEqual([
      "02:10",
      "08:45",
      "15:40",
      "20:00"
    ]);

    feed(runtime, {
      type: "tool-status",
      status: "searching",
      tool: TOOL,
      query: "4:12 (±2s)",
      callId: "span-1",
      targetTime: 252,
      targetTimes: [252],
      spanSeconds: 2
    });
    const stepsAfterSpan = chain.querySelectorAll<HTMLElement>(".chat-thought-step");
    expect(stepsAfterSpan[2].querySelector(".chat-thought-step-detail")!.textContent).toBe("04:12 (±2s)");
  });
});
