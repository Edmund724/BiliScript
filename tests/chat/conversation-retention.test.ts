// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONVERSATIONS_SYNC_SIGNAL_KEY,
  HISTORY_STORAGE_KEY,
  countConversationHistory,
  listConversationSummaries,
  pruneConversationHistoryToLimit,
  saveConversationEntry,
  saveLiveTextToolRecordEntry
} from "../../apps/extension/src/chat/conversation-storage.js";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import { LIVE_TEXT_TOOL_HISTORY_KIND } from "@biliscript/core/settings/live-text-tool-history";
import { createConversationStore } from "../../apps/extension/src/chat/conversation-store.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import {
  chatSessionState,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/store-client.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { formatCacheBytes } from "../../apps/extension/src/ui/settings/data-retention-settings.js";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

function makeMemoryStorage(initial: Record<string, unknown> = {}): StorageArea & {
  data: Map<string, unknown>;
} {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    get: vi.fn(async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (data.has(key)) out[key] = data.get(key);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) {
        data.set(k, v);
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) data.delete(k);
    })
  };
}

function makeConversation(id: string, updatedAt: number) {
  return {
    id: mustConversationId(id),
    kind: "chat" as const,
    title: `对话 ${id}`,
    contextKey: `video:BV1${id}|100`,
    contextTitle: `视频 ${id}`,
    contextUrl: `https://www.bilibili.com/video/BV1${id}/`,
    isVideoContext: true,
    createdAt: updatedAt - 1000,
    updatedAt,
    contextRef: {
      bvid: `BV1${id}`,
      cid: "100",
      url: `https://www.bilibili.com/video/BV1${id}/`,
      title: `视频 ${id}`
    },
    messages: [
      { role: "user" as const, content: `问题 ${id}` },
      { role: "assistant" as const, content: `回答 ${id}` }
    ]
  };
}

beforeEach(() => {
  resetChatSessionStateForTests();
  resetSettingsPanelState();
  configureSubtitleCacheStoreForTests(createSubtitleIdbStore({ indexedDB: null }));
});

describe("聊天记录 IndexedDB 持久化、迁移与条数限制", () => {
  it("首次读取时自动将旧 storage.local 历史迁入 IndexedDB 并清理旧键，且默认支持超过 60 条无限制保留", async () => {
    const legacyList = Array.from({ length: 75 }, (_, i) =>
      makeConversation(`c${i + 1}`, 10_000 + i * 100)
    );
    const local = makeMemoryStorage({ [HISTORY_STORAGE_KEY]: legacyList });

    const loaded = await listConversationSummaries(local);
    expect(loaded).toHaveLength(75);
    expect(loaded[0].id).toBe("c75");
    expect(loaded[74].id).toBe("c1");
    expect(local.data.has(HISTORY_STORAGE_KEY)).toBe(false);
    expect(await countConversationHistory(local)).toBe(75);
  });

  it("按上限裁剪时保留最新 N 条、回收被删会话，并广播轻量同步信号", async () => {
    const local = makeMemoryStorage();
    for (let i = 1; i <= 5; i += 1) {
      await saveConversationEntry(makeConversation(`c${i}`, i * 1000), { storage: local, maxCount: 0 });
    }
    expect(await countConversationHistory(local)).toBe(5);
    expect(local.data.has(HISTORY_STORAGE_KEY)).toBe(false);
    expect(local.data.get(CONVERSATIONS_SYNC_SIGNAL_KEY)).toMatchObject({
      op: "upsert",
      summary: expect.objectContaining({ id: "c5" })
    });

    const pruned = await pruneConversationHistoryToLimit(2, { storage: local });
    expect(pruned.keptCount).toBe(2);
    expect(pruned.removedIds.sort()).toEqual(["c1", "c2", "c3"]);
    const remaining = await listConversationSummaries(local);
    expect(remaining.map((c) => c.id)).toEqual(["c5", "c4"]);
    expect(local.data.get(CONVERSATIONS_SYNC_SIGNAL_KEY)).toMatchObject({
      op: "delete",
      deletedIds: expect.arrayContaining(["c1", "c2", "c3"])
    });
  });

  it("createConversationStore 写入时遵守 getMaxCount 上限", async () => {
    const local = makeMemoryStorage();
    for (let i = 1; i <= 3; i += 1) {
      await saveConversationEntry(makeConversation(`old${i}`, i * 1000), { storage: local });
    }
    const store = createConversationStore({
      loadContextState: vi.fn(async () => true),
      resolveAiConversationRef: vi.fn(async () => ({})),
      onConversationChanged: vi.fn(),
      onStreamInterrupted: vi.fn(),
      onContextNotice: vi.fn(),
      storage: local,
      getMaxCount: () => 2
    });
    await store.loadAll();
    expect(chatSessionState.savedConversations).toHaveLength(3);

    await saveConversationEntry(makeConversation("new4", 999_999), { storage: local, maxCount: 2 });
    const after = await listConversationSummaries(local);
    expect(after.map((c) => c.id)).toEqual(["new4", "old3"]);
  });
});

describe("高级设置页：聊天保留条数、视频缓存合并上限与占用显示", () => {
  it("调小聊天条数会弹确认框；取消回退选项，确认后立即保存并裁剪", async () => {
    const idb = createSubtitleIdbStore({ indexedDB: null });
    configureSubtitleCacheStoreForTests(idb);
    for (let i = 1; i <= 25; i += 1) {
      await saveConversationEntry(makeConversation(`conv_${i}`, i * 1000));
    }

    const savedPatches: Array<Record<string, unknown>> = [];
    document.body.innerHTML = `<div id="${ids.readingView}"><div id="${ids.readingSettingsPanel}"><div id="${ids.readingSettingsHost}"></div></div></div>`;
    installSettingsPanelBus({
      "get-settings": () => ({
        ok: true,
        settings: { chatHistoryMaxCount: 0, videoCacheMaxMb: 150, enableDebugLogs: false }
      }),
      "save-settings": (msg: { settings?: Record<string, unknown> }) => {
        if (msg?.settings) savedPatches.push(msg.settings);
        return { ok: true };
      }
    });

    await renderReaderSettingsPanel();
    document.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    const chatSelect = document.querySelector<HTMLSelectElement>("#chatHistoryMaxCount")!;
    expect(chatSelect.value).toBe("0");

    chatSelect.value = "20";
    chatSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-cancel")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await vi.waitFor(() => {
      expect(chatSelect.value).toBe("0");
    });
    expect(savedPatches).toEqual([]);
    expect(await countConversationHistory()).toBe(25);

    chatSelect.value = "20";
    chatSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(async () => {
      expect(await countConversationHistory()).toBe(20);
    });
    expect(savedPatches).toContainEqual({ chatHistoryMaxCount: 20 });
  });

  it("字幕与概览共享字节上限，设置页展示当前占用并在切换上限后立即淘汰刷新", async () => {
    let clock = 1000;
    const idb = createSubtitleIdbStore({
      indexedDB: null,
      maxBytes: 150 * 1024 * 1024,
      now: () => (clock += 10)
    });
    configureSubtitleCacheStoreForTests(idb);

    await idb.putRawTrack({
      bvid: "BV1old",
      cid: "1",
      trackKey: "id_cc1",
      items: [{ from: 0, to: 10, content: "a".repeat(20_000) }]
    });
    await idb.putAiArtifact({
      key: "biliscript_lvs_analysis_final_BV1new_2",
      family: "biliscript_lvs_analysis_final_",
      bvid: "BV1new",
      cid: "2",
      payload: { overview: "b".repeat(20_000) }
    });

    const initialUsage = await idb.getVideoCacheUsage();
    expect(initialUsage.subtitleBytes).toBeGreaterThan(20_000);
    expect(initialUsage.artifactBytes).toBeGreaterThan(20_000);
    expect(initialUsage.totalBytes).toBe(initialUsage.subtitleBytes + initialUsage.artifactBytes);

    const narrowed = await idb.setVideoCacheMaxBytes(initialUsage.artifactBytes + 1024);
    expect(narrowed.evictedPageIds).toContain("BV1old:1");
    expect(narrowed.usage.totalBytes).toBeLessThanOrEqual(initialUsage.artifactBytes + 1024);

    document.body.innerHTML = `<div id="${ids.readingView}"><div id="${ids.readingSettingsPanel}"><div id="${ids.readingSettingsHost}"></div></div></div>`;
    const savedPatches: Array<Record<string, unknown>> = [];
    installSettingsPanelBus({
      "get-settings": () => ({
        ok: true,
        settings: { chatHistoryMaxCount: 0, videoCacheMaxMb: 150, enableDebugLogs: false }
      }),
      "save-settings": (msg: { settings?: Record<string, unknown> }) => {
        if (msg?.settings) savedPatches.push(msg.settings);
        return { ok: true };
      }
    });

    await renderReaderSettingsPanel();
    document.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    const usageEl = document.querySelector<HTMLElement>("#videoCacheUsage")!;
    const cacheSelect = document.querySelector<HTMLSelectElement>("#videoCacheMaxMb")!;
    await vi.waitFor(() => {
      expect(usageEl.textContent).toBe(`${formatCacheBytes(narrowed.usage.totalBytes)} / 150 MB`);
    });

    cacheSelect.value = "500";
    cacheSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(savedPatches).toContainEqual({ videoCacheMaxMb: 500 });
      expect(usageEl.textContent).toBe(`${formatCacheBytes(narrowed.usage.totalBytes)} / 500 MB`);
    });
  });

  it("设置页分别展示历史与附件，取消后保留缓存，确认后只回收视频缓存", async () => {
    const store = createSubtitleIdbStore({ indexedDB: null });
    configureSubtitleCacheStoreForTests(store);
    await store.putConversation(makeConversation("keep", 1000));
    await store.putChatImage({
      id: "img_keep", conversationId: "keep", mime: "image/png", blob: new Blob([new Uint8Array(2048)])
    });
    await store.putRawTrack({
      bvid: "BV1keep", cid: "100", trackKey: "id_zh", kind: "manual-cc",
      items: [{ from: 0, to: 1, content: "站点字幕" }]
    });
    await store.putAiArtifact({ key: "biliscript_lvs_summary_BV1keep_100_id_zh_0", payload: "小结" });
    const before = await store.getVideoCacheUsage();
    const historyBytes = await store.getConversationBytes();
    expect(historyBytes).toBeGreaterThan(0);
    expect(before.artifactCount).toBe(1);

    document.body.innerHTML = `<div id="${ids.readingView}"><div id="${ids.readingSettingsPanel}"><div id="${ids.readingSettingsHost}"></div></div></div>`;
    installSettingsPanelBus({
      "get-settings": () => ({ ok: true, settings: { chatHistoryMaxCount: 0, videoCacheMaxMb: 150 } })
    });
    await renderReaderSettingsPanel();
    document.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    const clear = document.querySelector<HTMLButtonElement>("#clearVideoCacheBtn")!;
    const usage = document.querySelector<HTMLElement>("#videoCacheUsage")!;
    await vi.waitFor(() => {
      expect(document.querySelector("#conversationUsage")?.textContent).toBe(formatCacheBytes(historyBytes));
      expect(document.querySelector("#chatAttachmentsUsage")?.textContent).toBe("2.0 KB");
      expect(usage.textContent).toBe(`${formatCacheBytes(before.totalBytes)} / 150 MB`);
    });
    clear.click();
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("手动校对");
    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    expect(await store.getVideoCacheUsage()).toEqual(before);
    clear.click();
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(usage.textContent).toBe("0 MB / 150 MB"));
    expect(await store.getPageRecord("BV1keep", "100")).toBeNull();
    expect(await store.listAllAiArtifacts()).toEqual([]);
    expect(await store.getConversation("keep")).toMatchObject({ messages: makeConversation("keep", 1000).messages });
    expect(await store.getConversationBytes()).toBe(historyBytes);
    expect((await store.getChatAttachmentsUsage()).totalBytes).toBe(2048);
    expect(clear.disabled).toBe(false);
  });

  it("伴看记录与普通对话混存时，预检计数、确认弹窗与 keptCount 均严格排除伴看记录且保留伴看完好", async () => {
    const idb = createSubtitleIdbStore({ indexedDB: null });
    configureSubtitleCacheStoreForTests(idb);
    for (let i = 1; i <= 25; i += 1) {
      await saveConversationEntry(makeConversation(`chat_${i}`, i * 1000));
    }
    for (let i = 1; i <= 4; i += 1) {
      await saveLiveTextToolRecordEntry({
        callId: `live_rec_${i}`,
        source: "gemini",
        status: "completed",
        objective: `术语 ${i}`,
        summary: `解释 ${i}`,
        markdown: `解释 ${i}`,
        startedAt: 50_000 + i * 1000,
        endedAt: 50_500 + i * 1000,
        video: {
          bvid: `BV1live${i}`,
          cid: "100",
          pageIndex: 1,
          title: `视频 ${i}`,
          url: `https://www.bilibili.com/video/BV1live${i}/`
        }
      });
    }

    expect(await countConversationHistory()).toBe(25);
    const allBefore = await listConversationSummaries();
    expect(allBefore.filter((item) => item.kind === LIVE_TEXT_TOOL_HISTORY_KIND)).toHaveLength(4);

    const prunedEvents: Array<{ removedIds: readonly string[]; detachedCurrent: boolean }> = [];
    const unsubscribe = contentEventBus.on("chat:history-pruned", (event) => {
      prunedEvents.push(event);
    });

    try {
      document.body.innerHTML = `<div id="${ids.readingView}"><div id="${ids.readingSettingsPanel}"><div id="${ids.readingSettingsHost}"></div></div></div>`;
      installSettingsPanelBus({
        "get-settings": () => ({
          ok: true,
          settings: { chatHistoryMaxCount: 0, videoCacheMaxMb: 150, enableDebugLogs: false }
        }),
        "save-settings": () => ({ ok: true })
      });

      await renderReaderSettingsPanel();
      document.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
      const chatSelect = document.querySelector<HTMLSelectElement>("#chatHistoryMaxCount")!;
      chatSelect.value = "20";
      chatSelect.dispatchEvent(new Event("change", { bubbles: true }));

      await vi.waitFor(() => {
        expect(document.querySelector(".confirm-dialog-message")).not.toBeNull();
      });
      const dialogText = document.querySelector(".confirm-dialog-message")?.textContent ?? "";
      expect(dialogText).toContain("当前共有 25 条历史记录");
      expect(dialogText).toContain("将立即删除最早的 5 条记录");

      document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
      await vi.waitFor(async () => {
        expect(await countConversationHistory()).toBe(20);
      });

      const allAfter = await listConversationSummaries();
      expect(allAfter.filter((item) => item.kind === LIVE_TEXT_TOOL_HISTORY_KIND)).toHaveLength(4);
      expect(allAfter.filter((item) => item.kind !== LIVE_TEXT_TOOL_HISTORY_KIND)).toHaveLength(20);
      expect(prunedEvents).toHaveLength(1);
      expect(prunedEvents[0]?.removedIds).toHaveLength(5);

      const secondPrune = await pruneConversationHistoryToLimit(20);
      expect(secondPrune.removedIds).toEqual([]);
      expect(secondPrune.keptCount).toBe(20);
    } finally {
      unsubscribe();
    }
  });
});
