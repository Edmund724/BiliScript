import { assert, describe, expect, it } from "vitest";
import {
  appendGeneralTurnMessages,
  buildGeneralSegmentCards,
  extractSegmentMessages,
  filterGeneralSegmentCards,
  GENERAL_SEGMENT_TIMEOUT_MS,
  groupGeneralSegmentCardsByDate,
  isGeneralNewSegmentCommand,
  mergeLegacyGeneralConversations,
  normalizeGeneralPageAnchor,
  removeGeneralSegmentMessages,
  resolveGeneralSegmentDecision,
  shouldAutoStartNewGeneralSegmentOnOpen
} from "@biliscript/core/ai/general-stream";
import {
  createGeneralHistoryTools,
  createPersonalMemoryTool,
  precheckGeneralHistory,
  readGeneralHistoryContext,
  searchGeneralHistory
} from "@biliscript/core/ai/general-recall";
import { buildMessages } from "@biliscript/core/ai/context";
import { GENERAL_MAIN_STREAM_ID, normalizeConversations } from "@biliscript/core/ai/conversation";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import {
  applyPersonalMemoryMutation,
  MAX_PERSONAL_MEMORY_ITEMS,
  normalizePersonalMemories,
  type PersonalMemoryItem
} from "@biliscript/core/settings/personal-memory";

describe("general-stream implicit topic slicing", () => {
  const baseTs = 1_700_000_000_000;
  function pageAnchor(url: string, title: string) {
    const anchor = normalizeGeneralPageAnchor({ url, title });
    assert.isDefined(anchor);
    return anchor;
  }
  const xAnchorA = pageAnchor("https://x.com/alice/status/111?s=20", "Post A");
  const xAnchorB = pageAnchor("https://x.com/bob/status/222#top", "Post B");

  it("strips query and hash when normalizing page anchors", () => {
    expect(xAnchorA).toEqual({
      origin: "https://x.com",
      url: "https://x.com/alice/status/111",
      title: "Post A"
    });
  });

  it("starts a new logical segment when page URL changes without continuation cue", () => {
    const prev: ChatSessionMessage[] = [
      { id: "u1", role: "user", content: "解释这条推文", segmentId: "seg-1", createdAt: baseTs, pageAnchor: xAnchorA },
      { id: "a1", role: "assistant", content: "这是关于 Rust 的推文", segmentId: "seg-1", createdAt: baseTs + 1000 }
    ];
    const decision = resolveGeneralSegmentDecision({
      currentSegmentMessages: prev,
      activeSegmentId: "seg-1",
      nextPageAnchor: xAnchorB,
      userText: "这条新闻讲了什么",
      nowMs: baseTs + 15_000,
      createSegmentId: () => "seg-2"
    });
    expect(decision.isNewSegment).toBe(true);
    expect(decision.segmentId).toBe("seg-2");
    expect(decision.boundary?.reason).toBe("url-change");
    expect(decision.activeHistory).toEqual([]);
  });

  it("keeps current segment when user uses continuation cue or explicit quote across URL switch", () => {
    const prev: ChatSessionMessage[] = [
      { id: "u1", role: "user", content: "解释这条推文", segmentId: "seg-1", createdAt: baseTs, pageAnchor: xAnchorA },
      { id: "a1", role: "assistant", content: "这是关于 Rust 的推文", segmentId: "seg-1", createdAt: baseTs + 1000 }
    ];
    const decision = resolveGeneralSegmentDecision({
      currentSegmentMessages: prev,
      activeSegmentId: "seg-1",
      nextPageAnchor: xAnchorB,
      userText: "对比一下刚才那条推文的观点",
      nowMs: baseTs + 60_000
    });
    expect(decision.isNewSegment).toBe(false);
    expect(decision.segmentId).toBe("seg-1");
    expect(decision.activeHistory).toHaveLength(2);
  });

  it("starts a new segment after idle timeout when no continuation cue is present", () => {
    const prev: ChatSessionMessage[] = [
      { id: "u1", role: "user", content: "你好", segmentId: "seg-1", createdAt: baseTs },
      { id: "a1", role: "assistant", content: "你好，有什么可以帮你？", segmentId: "seg-1", createdAt: baseTs + 1000 }
    ];
    const decision = resolveGeneralSegmentDecision({
      currentSegmentMessages: prev,
      activeSegmentId: "seg-1",
      userText: "推荐一本经济学书",
      nowMs: baseTs + GENERAL_SEGMENT_TIMEOUT_MS + 5000,
      createSegmentId: () => "seg-timeout"
    });
    expect(decision.isNewSegment).toBe(true);
    expect(decision.segmentId).toBe("seg-timeout");
    expect(decision.boundary?.reason).toBe("timeout");
  });

  it("merges parallel window turns without overwriting other segments", () => {
    const existing: ChatSessionMessage[] = [
      { id: "u1", role: "user", content: "窗口1问题", segmentId: "seg-w1", createdAt: baseTs },
      { id: "a1", role: "assistant", content: "窗口1回答", segmentId: "seg-w1", createdAt: baseTs + 500 },
      { id: "u2", role: "user", content: "窗口2问题", segmentId: "seg-w2", createdAt: baseTs + 600 },
      { id: "a2", role: "assistant", content: "窗口2回答", segmentId: "seg-w2", createdAt: baseTs + 900 }
    ];
    const merged = appendGeneralTurnMessages(existing, [
      { id: "u3", role: "user", content: "窗口1追问", segmentId: "seg-w1", createdAt: baseTs + 1200 },
      { id: "a3", role: "assistant", content: "窗口1追答", segmentId: "seg-w1", createdAt: baseTs + 1500 }
    ]);
    expect(merged).toHaveLength(6);
    expect(extractSegmentMessages(merged, "seg-w1")).toHaveLength(4);
    expect(extractSegmentMessages(merged, "seg-w2")).toHaveLength(2);
  });

  it("preserves general-main-stream when maxCount prunes conversations", () => {
    const normalized = normalizeConversations(
      [
        {
          id: GENERAL_MAIN_STREAM_ID,
          kind: "chat",
          isVideoContext: false,
          contextKey: "general",
          createdAt: 100,
          updatedAt: 100,
          messages: [{ id: "u0", role: "user", content: "主流", segmentId: "seg-1", createdAt: 100 }]
        },
        {
          id: "conv-new-1",
          kind: "chat",
          isVideoContext: true,
          contextKey: "video:BV1xx411c7mD|1",
          createdAt: 200,
          updatedAt: 200,
          messages: [{ role: "user", content: "视频1" }]
        },
        {
          id: "conv-new-2",
          kind: "chat",
          isVideoContext: true,
          contextKey: "video:BV1xx411c7mE|1",
          createdAt: 300,
          updatedAt: 300,
          messages: [{ role: "user", content: "视频2" }]
        }
      ],
      { maxCount: 2 }
    );
    expect(normalized.map((item) => item.id)).toContain(GENERAL_MAIN_STREAM_ID);
    expect(normalized).toHaveLength(2);
  });
});

describe("general-recall precheck, tools, and personal memory", () => {
  const baseTs = 1_700_000_000_000;
  const stream: ChatSessionMessage[] = [
    {
      id: "m_rust_u",
      role: "user",
      content: "介绍一下 Rust Tokio 异步运行时的调度器",
      segmentId: "seg-old-1",
      createdAt: baseTs,
      pageAnchor: { origin: "https://x.com", url: "https://x.com/rust/status/1", title: "Tokio Thread" }
    },
    {
      id: "m_rust_a",
      role: "assistant",
      content: "Tokio 默认采用多线程 work-stealing 调度器，每个 worker 线程维护本地队列。",
      segmentId: "seg-old-1",
      createdAt: baseTs + 1000
    },
    {
      id: "m_food_u",
      role: "user",
      content: "晚饭吃什么好",
      segmentId: "seg-old-2",
      createdAt: baseTs + 100_000
    },
    {
      id: "m_active_u",
      role: "user",
      content: "今天天气如何",
      segmentId: "seg-active",
      createdAt: baseTs + 200_000
    }
  ];

  it("returns archived pointers via zero-model precheck without touching active segment", () => {
    const res = precheckGeneralHistory(stream, {
      activeSegmentId: "seg-active",
      userText: "之前聊的 Tokio 调度器是什么机制？"
    });
    expect(res.pointers.length).toBeGreaterThan(0);
    expect(res.pointers.some((p) => p.msgId === "m_rust_u" || p.msgId === "m_rust_a")).toBe(true);
    expect(res.pointers.every((p) => p.segmentId !== "seg-active")).toBe(true);
    expect(res.promptBlock).toContain("conversation_read");
  });

  it("searches and reads archived history and enforces per-turn search soft cap", async () => {
    const hits = searchGeneralHistory(stream, { query: "work-stealing", domain: "x.com" });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.msgId).toBe("m_rust_a");

    const readRes = readGeneralHistoryContext(stream, { msgId: "m_rust_a", around: 1 });
    expect(readRes.ok).toBe(true);
    expect(readRes.text).toContain("Tokio 默认采用多线程 work-stealing 调度器");

    const tools = createGeneralHistoryTools({ getMessages: () => stream });
    const searchTool = tools.find((t) => t.name === "conversation_search")!;
    const exec = async (q: string) =>
      searchTool.execute({
        call: { id: "c1", type: "function", function: { name: "conversation_search", arguments: "{}" } },
        rawArguments: JSON.stringify({ query: q }),
        parsedArgs: { query: q },
        hopIndex: 0,
        emitStatus: () => {},
        emitNotice: () => {}
      });
    expect((await exec("Tokio")).content).toContain("m_rust_");
    await exec("Tokio");
    await exec("Tokio");
    const fourth = await exec("Tokio");
    expect(fourth.content).toContain("已达上限");
  });

  it("mutates personal memory via tool and injects static memory + dynamic pointers into buildMessages", async () => {
    let stored: PersonalMemoryItem[] = [];
    const notices: string[] = [];
    const memTool = createPersonalMemoryTool({
      getMemories: () => stored,
      saveMemories: (next) => {
        stored = next;
      },
      nowMs: () => 1000,
      createId: () => "mem_1"
    });
    const addOut = await memTool.execute({
      call: { id: "c_mem", type: "function", function: { name: "remember_memory", arguments: "{}" } },
      rawArguments: JSON.stringify({ action: "add", text: "回答保持中文简短" }),
      parsedArgs: { action: "add", text: "回答保持中文简短" },
      hopIndex: 0,
      emitStatus: () => {},
      emitNotice: (text) => notices.push(text)
    });
    expect(addOut.content).toContain("已记住");
    expect(notices).toHaveLength(1);
    expect(stored).toHaveLength(1);

    const messages = buildMessages({
      context: {
        isVideoContext: false,
        personalMemories: stored,
        generalRecallNote: "- [m_rust_a] Tokio 调度器摘要"
      },
      userPrompt: "对比一下 Go 调度器"
    });
    expect(messages[0]?.role).toBe("system");
    expect(messages[0]?.content).toContain("# 用户长期记忆");
    expect(messages[0]?.content).toContain("回答保持中文简短");
    expect(messages.at(-1)?.role).toBe("user");
    expect(messages.at(-1)?.content).toContain("<earlier_conversation_pointers>");
    expect(messages.at(-1)?.content).toContain("Tokio 调度器摘要");

    const overflow = Array.from({ length: MAX_PERSONAL_MEMORY_ITEMS + 5 }, (_, i) => ({
      id: `m_${i}`,
      text: `偏好条目 ${i}`,
      createdAt: 100 + i,
      updatedAt: 100 + i
    }));
    expect(normalizePersonalMemories(overflow)).toHaveLength(MAX_PERSONAL_MEMORY_ITEMS);

    const removed = applyPersonalMemoryMutation(stored, { action: "remove", id: "mem_1" });
    expect(removed.ok).toBe(true);
    expect(removed.items).toHaveLength(0);
  });
});

describe("general-stream cards, deletion, reopen slicing, and legacy migration", () => {
  const day1 = new Date(2026, 10, 24, 15, 9, 0).getTime();
  const day2 = new Date(2026, 11, 11, 10, 0, 0).getTime();
  const nowMs = new Date(2026, 11, 11, 12, 0, 0).getTime();

  it("builds date-grouped cards sorted by createdAt and filters by keywords", () => {
    const messages: ChatSessionMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "# 低AGEs健康烹饪法\n请总结一下",
        segmentId: "seg-1",
        createdAt: day1,
        images: [{ mime: "image/png", data: "AAAA" }]
      },
      {
        id: "a1",
        role: "assistant",
        content: "### 核心观点\n高温久煎烤AGEs激增，推荐湿热快烹与酸性腌制。",
        segmentId: "seg-1",
        createdAt: day1 + 2000
      },
      {
        id: "u2",
        role: "user",
        content: "企业落地AI避坑与切入点",
        segmentId: "seg-2",
        createdAt: day2
      },
      {
        id: "a2",
        role: "assistant",
        content: "五类冤枉钱与四类可交给AI的工作。",
        segmentId: "seg-2",
        createdAt: day2 + 2000
      },
      {
        id: "u3",
        role: "user",
        content: "当前活跃段问题",
        segmentId: "seg-active",
        createdAt: nowMs - 1000
      }
    ];

    const cards = buildGeneralSegmentCards(messages, {
      excludeSegmentIds: new Set(["seg-active"]),
      nowMs
    });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.segmentId).toBe("seg-1");
    expect(cards[0]?.title).toBe("低AGEs健康烹饪法");
    expect(cards[0]?.summary).toContain("高温久煎烤AGEs激增");
    expect(cards[0]?.thumbnailDataUrl).toBe("data:image/png;base64,AAAA");
    expect(cards[0]?.dateLabel).toBe("11月24日");
    expect(cards[1]?.dateLabel).toBe("今天");
    expect(cards[1]?.thumbnailDataUrl).toBeUndefined();

    const groups = groupGeneralSegmentCardsByDate(cards);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.cards).toHaveLength(1);
    expect(filterGeneralSegmentCards(cards, "湿热快烹").map((c) => c.segmentId)).toEqual(["seg-1"]);
    expect(filterGeneralSegmentCards(cards, "企业 冤枉钱").map((c) => c.segmentId)).toEqual(["seg-2"]);
  });

  it("detects /new command and auto-starts new segment on reopen or timeout", () => {
    expect(isGeneralNewSegmentCommand("/new")).toBe(true);
    expect(isGeneralNewSegmentCommand("  /NEW  ")).toBe(true);
    expect(isGeneralNewSegmentCommand("/new topic")).toBe(false);

    const finished: ChatSessionMessage[] = [
      { id: "u1", role: "user", content: "hi", segmentId: "seg-1", createdAt: nowMs - 60_000 },
      { id: "a1", role: "assistant", content: "hello", segmentId: "seg-1", createdAt: nowMs - 55_000 }
    ];
    expect(shouldAutoStartNewGeneralSegmentOnOpen(finished, "seg-1", nowMs, { reopened: false })).toBe(false);
    expect(shouldAutoStartNewGeneralSegmentOnOpen(finished, "seg-1", nowMs, { reopened: true })).toBe(true);
    expect(
      shouldAutoStartNewGeneralSegmentOnOpen(finished, "seg-1", nowMs + GENERAL_SEGMENT_TIMEOUT_MS, { reopened: false })
    ).toBe(true);
  });

  it("removes a segment cleanly and merges legacy general conversations idempotently", () => {
    const main: ChatSessionMessage[] = [
      { id: "u2", role: "user", content: "主流提问", segmentId: "seg-main", createdAt: day2 }
    ];
    const migrated = mergeLegacyGeneralConversations(main, [
      {
        id: "legacy-conv-1",
        createdAt: day1,
        messages: [
          { role: "user", content: "旧通用提问" },
          { role: "assistant", content: "旧通用回答" }
        ]
      }
    ]);
    expect(migrated.migratedIds).toEqual(["legacy-conv-1"]);
    expect(migrated.messages).toHaveLength(3);
    expect(migrated.messages[0]?.segmentId).toBe("legacy-conv-1");

    const again = mergeLegacyGeneralConversations(migrated.messages, [
      {
        id: "legacy-conv-1",
        createdAt: day1,
        messages: [{ role: "user", content: "旧通用提问" }]
      }
    ]);
    expect(again.messages).toHaveLength(3);

    const removed = removeGeneralSegmentMessages(migrated.messages, "legacy-conv-1");
    expect(removed.messages.map((m) => m.id)).toEqual(["u2"]);
    expect(removed.removedIds).toHaveLength(2);
  });
});
