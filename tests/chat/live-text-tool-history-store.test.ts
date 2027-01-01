// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyConversationIdentity,
  chatSessionState,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import {
  createConversationStore,
  type CreateConversationStoreDeps
} from "../../apps/extension/src/chat/conversation-store.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { isLiveTextToolSummary, toConversationSummaryItem } from "@biliscript/reader/chat/conversation-types";
import {
  persistLiveTextToolRecord,
  type CompletedLiveTextToolRecord
} from "../../apps/extension/src/live/live-text-tool-records.js";

const KEY = "biliscript_ai_conversations_v1";
const URL = "https://www.bilibili.com/video/BV1test000000/";
const VIDEO = {
  bvid: "BV1test000000",
  cid: "123",
  pageIndex: 1,
  title: "测试视频",
  url: URL
};

function makeStorage(firstGet?: Promise<void>) {
  const data = new Map<string, unknown>();
  let gets = 0;
  return {
    data,
    get: vi.fn(async (keys: string[]) => {
      gets += 1;
      if (gets === 1 && firstGet) await firstGet;
      return Object.fromEntries(keys.filter((key) => data.has(key)).map((key) => [key, data.get(key)]));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    })
  };
}

function makeRecord(overrides: Partial<CompletedLiveTextToolRecord> = {}): CompletedLiveTextToolRecord {
  return {
    callId: "call-1",
    source: "moss",
    status: "completed",
    objective: "总结全片",
    summary: "摘要",
    markdown: "# 全文",
    startedAt: 100,
    endedAt: 200,
    video: { ...VIDEO },
    ...overrides
  };
}

function makeStore(storage: StorageArea) {
  const deps: CreateConversationStoreDeps = {
    loadContextState: vi.fn(async () => true),
    resolveAiConversationRef: vi.fn(async () => ({})),
    onConversationChanged: vi.fn(),
    onStreamInterrupted: vi.fn(),
    onContextNotice: vi.fn(),
    storage,
    getMaxCount: () => 0,
    confirmClearAll: () => true
  };
  return { store: createConversationStore(deps), deps };
}

function seedCurrentConversation() {
  chatSessionStateForTests.contextData = { ...VIDEO, isVideoContext: true };
  chatSessionStateForTests.currentContextKey = `video:${VIDEO.bvid}|${VIDEO.cid}`;
  applyConversationIdentity({
    history: [
      { role: "user", content: "普通问题" },
      { role: "assistant", content: "普通回答" }
    ]
  });
}

import { resolveActiveSubtitleStore } from "../../apps/extension/src/subtitle/store-client.js";

async function stored() {
  return resolveActiveSubtitleStore().listConversations();
}

beforeEach(async () => {
  resetChatSessionStateForTests();
  await resolveActiveSubtitleStore().clearAll();
  document.body.innerHTML = "";
});

describe("伴看记录与普通会话共享历史事务", () => {
  it("无面板时也能落盘，刷新只恢复普通对话，单删与清空均无残留", async () => {
    const storage = makeStorage();
    const { store, deps } = makeStore(storage);
    seedCurrentConversation();
    await store.persistCurrent();
    const currentId = chatSessionState.currentConversationId;
    const currentHistory = chatSessionState.chatHistory;
    vi.mocked(deps.onConversationChanged).mockClear();

    await persistLiveTextToolRecord(makeRecord(), storage);

    expect(deps.onConversationChanged).not.toHaveBeenCalled();
    expect(chatSessionState.currentConversationId).toBe(currentId);
    expect(chatSessionState.chatHistory).toEqual(currentHistory);
    expect(await stored()).toHaveLength(2);

    const restoredHistory = currentHistory.map(message => ({ ...message, segmentId: "video:" + currentId }));
    const reopened = makeStore(storage);
    await reopened.store.loadAll();
    expect(chatSessionState.savedConversations).toHaveLength(2);
    chatSessionStateForTests.liveContextData = { ...VIDEO, isVideoContext: true };
    chatSessionStateForTests.liveContextKey = `video:${VIDEO.bvid}|${VIDEO.cid}`;
    await expect(reopened.store.restoreLatest()).resolves.toBe(true);
    expect(chatSessionState.currentConversationId).toBe(currentId);
    expect(chatSessionState.chatHistory).toEqual(restoredHistory);

    const liveEntry = chatSessionState.savedConversations.find(isLiveTextToolSummary);
    expect(liveEntry).toBeDefined();
    reopened.store.applyById(liveEntry!.id);
    expect(chatSessionState.currentConversationId).toBe(currentId);
    expect(chatSessionState.chatHistory).toEqual(restoredHistory);

    await reopened.store.deleteById(liveEntry!.id);
    expect(await stored()).toHaveLength(1);
    expect(chatSessionState.currentConversationId).toBe(currentId);
    expect(reopened.deps.onStreamInterrupted).not.toHaveBeenCalled();

    await persistLiveTextToolRecord(makeRecord(), storage);
    await reopened.store.loadAll();
    await reopened.store.clearAll();
    expect(await stored()).toEqual([]);
    expect(chatSessionState.savedConversations).toEqual([]);
    expect(chatSessionState.chatHistory).toEqual([]);
  });

  it.each(["normal-first", "live-first"])("%s：并发写不覆盖另一类别", async (order) => {
    let releaseFirstGet!: () => void;
    const firstGet = new Promise<void>((resolve) => {
      releaseFirstGet = resolve;
    });
    const storage = makeStorage(firstGet);
    const { store } = makeStore(storage);
    seedCurrentConversation();

    const normalWrite = () => store.persistCurrent();
    const liveWrite = () => persistLiveTextToolRecord(makeRecord(), storage);
    const first = order === "normal-first" ? normalWrite() : liveWrite();
    const second = order === "normal-first" ? liveWrite() : normalWrite();
    releaseFirstGet();
    await Promise.all([first, second]);

    const entries = await stored();
    expect(entries).toHaveLength(2);
    expect(entries.some((entry) => entry.kind === "live-text-tool")).toBe(true);
    expect(entries.some((entry) => entry.kind !== "live-text-tool")).toBe(true);
    expect(chatSessionState.savedConversations).toHaveLength(2);
  });

  it("isLiveTextToolSummary 拒绝仅带 kind 标记的残缺对象，接受规范化后的摘要对象", () => {
    expect(isLiveTextToolSummary(null)).toBe(false);
    expect(isLiveTextToolSummary({ kind: "live-text-tool" })).toBe(false);
    expect(
      isLiveTextToolSummary({
        id: "live:BV1test:1",
        kind: "live-text-tool",
        title: "t",
        contextKey: "k",
        contextTitle: "t",
        contextUrl: "",
        isVideoContext: true,
        createdAt: 1,
        updatedAt: 2,
        messageCount: 0,
        recordCount: 1,
        hasImages: false,
        contextRef: null
      })
    ).toBe(false);

    const normalized = toConversationSummaryItem({
      id: "live:BV1test:1",
      kind: "live-text-tool",
      title: "伴看会话",
      messages: [],
      records: []
    });
    expect(isLiveTextToolSummary(normalized)).toBe(true);
  });
});
