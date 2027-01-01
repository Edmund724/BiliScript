// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { createGeneralStreamView } from "@biliscript/reader/chat/general-stream-view";
import { appendChatHistory, ensureConversationId, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import type { ChatSessionMessage } from "@biliscript/reader/chat/chat-state";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import type { CreateConversationReplayDeps } from "@biliscript/reader/chat/replay";
import type { ChatAssistantTurn } from "@biliscript/reader/chat/chat-stream-render";

function seedHistory(...messages: ChatSessionMessage[]): void {
  appendChatHistory(...messages);
}

function makeFakeTurn(log: string[], slug: string) {
  const ops: string[] = [];
  const record = (op: string) => {
    ops.push(op);
    log.push(`${slug}:${op}`);
  };
  const finish = vi.fn<ChatAssistantTurn["finish"]>(() => {
    record("finish");
    return "";
  });
  const attachSearchTimelineCard = vi.fn<ChatAssistantTurn["attachSearchTimelineCard"]>(() => {
    record("card");
  });
  const turn: ChatAssistantTurn = {
    appendToken: vi.fn(),
    appendThinking: vi.fn(),
    reset: vi.fn(),
    discard: vi.fn(),
    finish,
    fail: vi.fn(),
    stop: vi.fn(() => ({ raw: "", body: false })),
    markTruncated: vi.fn(),
    applySearchStatus: vi.fn(),
    attachSearchTimelineCard
  };
  return {
    turn,
    ops,
    finish,
    attachSearchTimelineCard
  };
}

function makeDeps() {
  const messages = document.createElement("div");
  const log: string[] = [];
  const turns: ReturnType<typeof makeFakeTurn>[] = [];
  const messageArea = {
    getContainer: () => messages,
    clear: vi.fn(() => {
      log.push("clear");
      messages.innerHTML = "";
    }),
    appendUserMessage: vi.fn((text: string, opts?: { source?: string }) => {
      log.push(`user:${opts?.source}:${text}`);
    }),
    appendAssistantMessage: vi.fn((opts?: { source?: string }) => {
      const fake = makeFakeTurn(log, `assistant${turns.length}`);
      turns.push(fake);
      log.push(`assistant:${opts?.source}`);
      return fake.turn;
    }),
    beginInPlaceTurn: vi.fn(),
    setRegenerationDisabled: vi.fn()
  };
  const setAutoScroll = vi.fn();
  const scrollToBottom = vi.fn();
  const deps: CreateConversationReplayDeps = {
    renderer: {
      messageArea,
      setAutoScroll,
      scrollToBottom
    },
    updateLayout: vi.fn(),
    clearSuggestions: vi.fn()
  };
  return { deps, messages, messageArea, turns, log, setAutoScroll, scrollToBottom };
}

async function flushTurn(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
}

describe("createConversationReplay（历史回放事务）", () => {
  beforeEach(() => {
    resetChatSessionStateForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("重开续接最近段，手选旧段只回放该段并保留原始索引，未发新聊天不写窗口段", async () => {
    const { deps, messages, messageArea } = makeDeps();
    ensureConversationId(GENERAL_MAIN_STREAM_ID);
    seedHistory(
      { role: "user", content: "旧问题", segmentId: "A", createdAt: 100 },
      { role: "user", content: "另一段", segmentId: "B", createdAt: 200 },
      { role: "user", content: "旧段追问", segmentId: "A", createdAt: 300 },
      { role: "assistant", content: "收到", segmentId: "A", createdAt: 400 }
    );
    const changed: string[] = [];
    const view = createGeneralStreamView({
      activeSegmentId: "",
      parallel: false,
      onRequestReplay: () => replay.render(),
      onSegmentChanged: id => changed.push(id),
      onHistoryChanged: (cards, current) => {
        messages.dataset.titles = cards.map(card => card.title).join(",");
        messages.dataset.current = current ?? "";
      }
    });
    const replay = createConversationReplay({ ...deps, generalStreamView: view });
    replay.render();
    await replay.inFlight;
    expect(messages.dataset.titles).toBe("旧问题,另一段");
    expect(messages.dataset.current).toBe("A");
    expect(view.selectedId).toBeNull();
    expect(messageArea.appendUserMessage.mock.calls).toEqual([
      ["旧问题", { source: "replay", historyIndex: 0 }],
      ["旧段追问", { source: "replay", historyIndex: 2 }]
    ]);
    view.newSegment();
    await replay.inFlight;
    expect(messages.textContent).toBe("有什么想聊的？");
    expect(messages.dataset.current).toBe("");
    expect(changed).toEqual(["A"]);
    view.selectSegment("B");
    await replay.inFlight;
    expect(view.pending).toBe(false);
    expect(view.selectedId).toBe("B");
    expect(messageArea.appendUserMessage.mock.calls.at(-1)).toEqual(["另一段", { source: "replay", historyIndex: 1 }]);
    expect(changed).toEqual(["A", "B"]);
  });

  it("user/assistant 顺序回放：来源=replay、userPrompt 取前一条用户消息，收尾滚底恰一次", async () => {
    const { deps, messageArea, turns, log, setAutoScroll, scrollToBottom } = makeDeps();
    seedHistory(
      { role: "user", content: "问一" },
      { role: "assistant", content: "答一" },
      { role: "user", content: "问二" },
      { role: "assistant", content: "答二" }
    );
    const replay = createConversationReplay(deps);

    replay.render();
    expect(setAutoScroll).not.toHaveBeenCalled();
    expect(scrollToBottom).not.toHaveBeenCalled();
    await flushTurn();

    expect(log).toEqual([
      "clear",
      "user:replay:问一",
      "assistant:replay",
      "assistant0:finish",
      "user:replay:问二",
      "assistant:replay",
      "assistant1:finish"
    ]);
    expect(messageArea.appendUserMessage).toHaveBeenNthCalledWith(1, "问一", { source: "replay", historyIndex: 0 });
    expect(messageArea.appendUserMessage).toHaveBeenNthCalledWith(2, "问二", { source: "replay", historyIndex: 2 });
    expect(messageArea.appendAssistantMessage).toHaveBeenNthCalledWith(1, { source: "replay" });
    expect(turns[0].finish).toHaveBeenCalledWith({ raw: "答一", userPrompt: "问一", sources: [], historyIndex: 1 });
    expect(turns[1].finish).toHaveBeenCalledWith({ raw: "答二", userPrompt: "问二", sources: [], historyIndex: 3 });
    expect(turns[0].attachSearchTimelineCard).not.toHaveBeenCalled();
    expect(setAutoScroll).toHaveBeenCalledTimes(1);
    expect(setAutoScroll).toHaveBeenCalledWith(true);
    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    expect(scrollToBottom).toHaveBeenCalledWith(true, { instant: true });
  });

  it("末次让出期间作废：不重置自动滚动，也不执行过期滚底", async () => {
    const { deps, setAutoScroll, scrollToBottom } = makeDeps();
    seedHistory({ role: "user", content: "问" }, { role: "assistant", content: "答" });
    const replay = createConversationReplay(deps);

    replay.render();
    replay.invalidate();
    await flushTurn();

    expect(setAutoScroll).not.toHaveBeenCalled();
    expect(scrollToBottom).not.toHaveBeenCalled();
  });

  it("用户消息图片随历史回放交给消息区句柄", async () => {
    const { deps, messageArea } = makeDeps();
    const images = [{ mime: "image/webp", data: "QUJD" }];
    seedHistory({ role: "user", content: "看图", images });
    const replay = createConversationReplay(deps);

    replay.render();
    await flushTurn();

    expect(messageArea.appendUserMessage).toHaveBeenCalledWith("看图", { source: "replay", historyIndex: 0, images });
  });

  it("搜索回合对位：tool 消息本体不渲染，时间线卡经回合句柄插在回答之前（finish 先于挂卡）", async () => {
    const { deps, turns } = makeDeps();
    const sources = [{ title: "A", url: "https://a.com", snippet: "sa" }];
    seedHistory(
      { role: "user", content: "搜一下" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"第一问"}' } }]
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        content: JSON.stringify(sources)
      },
      { role: "assistant", content: "答 [1]。" }
    );
    const replay = createConversationReplay(deps);

    replay.render();
    await flushTurn();

    expect(turns).toHaveLength(1);
    expect(turns[0].finish).toHaveBeenCalledWith({ raw: "答 [1]。", userPrompt: "搜一下", sources, historyIndex: 3 });
    expect(turns[0].attachSearchTimelineCard).toHaveBeenCalledTimes(1);
    expect(turns[0].attachSearchTimelineCard).toHaveBeenCalledWith({
      assistantIndex: 3,
      queries: ["第一问"],
      resultCounts: [1],
      sources,
      timeline: [
        {
          kind: "web_search",
          queries: ["第一问"],
          resultCounts: [1],
          sources
        }
      ]
    });
    expect(turns[0].ops).toEqual(["finish", "card"]);
  });

  it("世代作废丢分片：让出期间清场（invalidate）后，过期分片不再经句柄表达", async () => {
    const { deps, messages, messageArea, setAutoScroll } = makeDeps();
    seedHistory(
      { role: "user", content: "问一" },
      { role: "assistant", content: "答一" },
      { role: "user", content: "问二" },
      { role: "assistant", content: "答二" }
    );
    const replay = createConversationReplay(deps);
    let nowCalls = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 1000 : 2000;
    });

    replay.render();
    expect(messageArea.appendUserMessage).toHaveBeenCalledTimes(1);
    expect(replay.inFlight).not.toBeNull();

    replay.invalidate();
    await flushTurn();

    expect(messageArea.appendUserMessage).toHaveBeenCalledTimes(1);
    expect(messageArea.appendAssistantMessage).not.toHaveBeenCalled();
    expect(setAutoScroll).not.toHaveBeenCalled();
    expect(messages.querySelectorAll(".chat-msg")).toHaveLength(0);
  });

  it("预算让出后续跑完整：不丢尾、顺序不变、滚底一次", async () => {
    const { deps, messageArea, setAutoScroll } = makeDeps();
    seedHistory(
      { role: "user", content: "问一" },
      { role: "assistant", content: "答一" },
      { role: "user", content: "问二" },
      { role: "assistant", content: "答二" }
    );
    const replay = createConversationReplay(deps);
    let nowCalls = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 1000 : 2000;
    });

    replay.render();
    expect(messageArea.appendUserMessage).toHaveBeenCalledTimes(1);

    await flushTurn();
    await flushTurn();

    expect(messageArea.appendUserMessage).toHaveBeenCalledTimes(2);
    expect(messageArea.appendAssistantMessage).toHaveBeenCalledTimes(2);
    expect(setAutoScroll).toHaveBeenCalledTimes(1);
  });

  it("inFlight 生命周期：在途非 null，落定归 null", async () => {
    const { deps } = makeDeps();
    seedHistory({ role: "user", content: "问" }, { role: "assistant", content: "答" });
    const replay = createConversationReplay(deps);
    let nowCalls = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      nowCalls += 1;
      return nowCalls === 1 ? 1000 : 2000;
    });

    replay.render();
    expect(replay.inFlight).not.toBeNull();

    await flushTurn();
    await flushTurn();

    expect(replay.inFlight).toBeNull();
  });

  it("助手消息带有 thinking 与 stopped：回放时将思考过程与中断标志透传给 finish", async () => {
    const { deps, turns } = makeDeps();
    seedHistory(
      { role: "user", content: "第一问" },
      { role: "assistant", content: "", thinking: "深度思考过程1", stopped: true },
      { role: "user", content: "第二问" },
      { role: "assistant", content: "第二答", thinking: "深度思考过程2" }
    );
    const replay = createConversationReplay(deps);

    replay.render();
    await flushTurn();

    expect(turns[0].finish).toHaveBeenCalledWith({
      raw: "",
      userPrompt: "第一问",
      sources: [],
      historyIndex: 1,
      thinking: "深度思考过程1",
      stopped: true
    });
    expect(turns[1].finish).toHaveBeenCalledWith({
      raw: "第二答",
      userPrompt: "第二问",
      sources: [],
      historyIndex: 3,
      thinking: "深度思考过程2"
    });
  });
});
