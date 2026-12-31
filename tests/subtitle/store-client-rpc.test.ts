// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { createFakeChromePort, type FakeChromePort } from "../helpers/fake-chrome-port.js";
import type { SubtitleBodyItem } from "@biliscript/core/ai/types";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { loadAiArtifactsBatch } from "../../apps/extension/src/subtitle/ai-artifact-cache.js";
import {
  clearVideoCache,
  loadRawSubtitleTrack,
  saveRawSubtitleTrack
} from "../../apps/extension/src/subtitle/cache.js";
import {
  getRegisteredDefaultDirectSubtitleStore,
  registerDefaultDirectSubtitleStore,
  type SubtitleIdbStore
} from "../../apps/extension/src/subtitle/idb-leaf.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  resolveActiveSubtitleStore,
  resolveDirectSubtitleStore,
  resolveOffscreenLibraryStore,
  shouldRouteViaBackground
} from "../../apps/extension/src/subtitle/store-client.js";
import { attachSubtitleLibraryPort, createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import type {
  SubtitleCacheMessage,
  SubtitleCacheResponse
} from "../../apps/extension/src/shared/messaging-protocol.js";

const BVID = "BV1rpcerr0001";
const CID = "77001";
const TRACK_KEY = "id_en_1";
const SEG_SIG = "seg_rpc_test";
const TR_SIG = "tr_rpc_test";
const AI_FAMILY = "biliscript_lvs_summary_" as const;
const AI_KEY = `${AI_FAMILY}${BVID}_${CID}_id_en_1_v1`;

const READONLY_RAW_ITEMS: readonly SubtitleBodyItem[] = Object.freeze([
  { from: 0, to: 2, content: "Hello world" },
  { from: 2.1, to: 4.5, content: "Testing RPC store client" }
]);

const READONLY_TRANSLATED_ITEMS: readonly SubtitleBodyItem[] = Object.freeze([
  { from: 0, to: 2, content: "你好世界" },
  { from: 2.1, to: 4.5, content: "测试 RPC 存储客户端" }
]);

function installFailingRuntimeSendMessage(errorMessage: string) {
  const sendMessage = vi.fn((_message: unknown, callback?: (response: unknown) => void) => {
    const runtime = globalThis.chrome.runtime as unknown as {
      lastError: { message: string } | null;
    };
    runtime.lastError = { message: errorMessage };
    try {
      callback?.(undefined);
    } finally {
      runtime.lastError = null;
    }
  });
  (globalThis.chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage =
    sendMessage;
  return sendMessage;
}

function installLibraryPort(
  store: SubtitleIdbStore,
  sender: chrome.runtime.MessageSender,
  onChunk?: (client: FakeChromePort, server: FakeChromePort) => void
) {
  const replies: unknown[] = [];
  Object.assign(chrome.runtime, {
    connect({ name }: { name: string }) {
      const client = createFakeChromePort({ name, onPostMessage: msg => queueMicrotask(() => server.emitMessage(msg)) });
      const server = createFakeChromePort({ name, sender, onPostMessage: msg => {
        replies.push(msg);
        queueMicrotask(() => { client.emitMessage(msg); onChunk?.(client, server); });
      } });
      client.disconnect.mockImplementation(() => server.emitDisconnect());
      server.disconnect.mockImplementation(() => client.emitDisconnect());
      queueMicrotask(() => attachSubtitleLibraryPort(server, store));
      return client;
    }
  });
  return replies;
}

describe("subtitle store-client SW RPC 错误语义与类型对齐", () => {
  beforeEach(() => {
    resetModuleState();
    expect(shouldRouteViaBackground()).toBe(true);
  });

  afterEach(() => {
    resetModuleState();
  });

  it("离屏跨视频检索分块读取字幕和 AI 产物，保留原有 LRU 与容量", async () => {
    let now = 1000;
    const store = createSubtitleIdbStore({ indexedDB: null, now: () => now });
    const replies = installLibraryPort(store, { url: chrome.runtime.getURL("entry/offscreen.html") });
    const text = "字幕\n😀".repeat(300_000);
    await store.putRawTrack({ bvid: BVID, cid: CID, trackKey: TRACK_KEY, items: [{ from: 0, to: 5, content: text }] });
    await store.putAiArtifact({ key: AI_KEY, family: AI_FAMILY, bvid: BVID, cid: CID, payload: { text: "summary" } });
    const pages = await store.listPageRecords();
    const artifacts = await store.listAllAiArtifacts();
    expect(pages).toHaveLength(1);
    expect(artifacts).toHaveLength(1);
    const usage = await store.getVideoCacheUsage();
    now++;
    const reader = resolveOffscreenLibraryStore();
    await expect(reader.listPageRecords()).resolves.toEqual(pages);
    expect(replies.length).toBeGreaterThan(2);
    await expect(reader.listAllAiArtifacts()).resolves.toEqual(artifacts);
    await expect(store.listPageRecords()).resolves.toEqual(pages);
    await expect(store.listAllAiArtifacts()).resolves.toEqual(artifacts);
    await expect(store.getVideoCacheUsage()).resolves.toEqual(usage);
  });

  it("页面不能通过离屏端口枚举 AI 产物", async () => {
    const store = createSubtitleIdbStore({ indexedDB: null });
    const replies = installLibraryPort(store, { tab: { id: 1 }, url: chrome.runtime.getURL("entry/offscreen.html") });
    await expect(resolveOffscreenLibraryStore().listAllAiArtifacts()).rejects.toThrow("断开");
    expect(replies).toEqual([]);
  });

  it("离屏端口中断时拒绝返回部分检索结果", async () => {
    const store = createSubtitleIdbStore({ indexedDB: null });
    await store.putRawTrack({ bvid: BVID, cid: CID, trackKey: TRACK_KEY, items: READONLY_RAW_ITEMS });
    const replies = installLibraryPort(store, { url: chrome.runtime.getURL("entry/offscreen.html") }, (client, server) => {
      client.emitDisconnect();
      server.emitDisconnect();
    });
    await expect(resolveOffscreenLibraryStore().listPageRecords()).rejects.toThrow("断开");
    expect(replies).toHaveLength(1);
  });

  it("RPC 通信错误时字幕读写删方法显式暴露失败，不再静默回落 fallbackStore", async () => {
    const fallbackStore = resolveDirectSubtitleStore();
    await fallbackStore.putRawTrack({
      bvid: BVID,
      cid: CID,
      trackKey: TRACK_KEY,
      lang: "en-US",
      kind: "manual-cc",
      items: READONLY_RAW_ITEMS
    });
    await fallbackStore.putSegmentedTrack({
      bvid: BVID,
      cid: CID,
      trackKey: TRACK_KEY,
      segmentationSig: SEG_SIG,
      items: READONLY_RAW_ITEMS
    });
    await fallbackStore.upsertTranslatedTrack({
      bvid: BVID,
      cid: CID,
      sourceTrackKey: TRACK_KEY,
      targetLang: "zh-CN",
      translationSig: TR_SIG,
      items: READONLY_TRANSLATED_ITEMS
    });

    installFailingRuntimeSendMessage("Extension context invalidated");
    const rpcStore = resolveActiveSubtitleStore();

    await expect(rpcStore.getPageRecord(BVID, CID)).rejects.toThrow("Extension context invalidated");
    await expect(rpcStore.getRawTrack(BVID, CID, TRACK_KEY)).rejects.toThrow(
      "Extension context invalidated"
    );
    await expect(rpcStore.getSegmentedTrack(BVID, CID, TRACK_KEY, SEG_SIG)).rejects.toThrow(
      "Extension context invalidated"
    );
    await expect(
      rpcStore.getTranslatedTrack(BVID, CID, TRACK_KEY, "zh-CN", TR_SIG)
    ).rejects.toThrow("Extension context invalidated");

    const rawWrite = await rpcStore.putRawTrack({
      bvid: BVID,
      cid: "new-cid",
      trackKey: "new-track",
      items: READONLY_RAW_ITEMS
    });
    expect(rawWrite).toMatchObject({
      ok: false,
      evictedIds: [],
      error: expect.objectContaining({ message: "Extension context invalidated" })
    });
    await expect(fallbackStore.getRawTrack(BVID, "new-cid", "new-track")).resolves.toBeNull();

    const segWrite = await rpcStore.putSegmentedTrack({
      bvid: BVID,
      cid: "new-cid",
      trackKey: "new-track",
      segmentationSig: SEG_SIG,
      items: READONLY_RAW_ITEMS
    });
    expect(segWrite).toMatchObject({
      ok: false,
      evictedIds: [],
      error: expect.objectContaining({ message: "Extension context invalidated" })
    });
    await expect(
      fallbackStore.getSegmentedTrack(BVID, "new-cid", "new-track", SEG_SIG)
    ).resolves.toBeNull();

    const trWrite = await rpcStore.upsertTranslatedTrack({
      bvid: BVID,
      cid: "new-cid",
      sourceTrackKey: "new-track",
      targetLang: "zh-CN",
      translationSig: TR_SIG,
      items: READONLY_TRANSLATED_ITEMS
    });
    expect(trWrite).toMatchObject({
      ok: false,
      evictedIds: [],
      error: expect.objectContaining({ message: "Extension context invalidated" })
    });
    await expect(
      fallbackStore.getTranslatedTrack(BVID, "new-cid", "new-track", "zh-CN", TR_SIG)
    ).resolves.toBeNull();

    await expect(
      rpcStore.deleteTrackEntry({ bvid: BVID, cid: CID, tier: "rawTracks", key: TRACK_KEY })
    ).rejects.toThrow("Extension context invalidated");
    await expect(
      rpcStore.pruneAsrVariants({ bvid: BVID, cid: CID })
    ).rejects.toThrow("Extension context invalidated");
    await expect(
      rpcStore.clearTranslatedTracksForPage({ bvid: BVID, cid: CID, sourceTrackKey: TRACK_KEY })
    ).rejects.toThrow("Extension context invalidated");
    await expect(rpcStore.clearVideo(BVID, CID)).rejects.toThrow("Extension context invalidated");

    await expect(fallbackStore.getRawTrack(BVID, CID, TRACK_KEY)).resolves.toEqual(
      READONLY_RAW_ITEMS
    );
    await expect(
      fallbackStore.getTranslatedTrack(BVID, CID, TRACK_KEY, "zh-CN", TR_SIG)
    ).resolves.toEqual(READONLY_TRANSLATED_ITEMS);
  });

  it("RPC 通信错误时 AI 产物方法显式暴露失败，不再静默回落 fallbackStore", async () => {
    const fallbackStore = resolveDirectSubtitleStore();
    await fallbackStore.putAiArtifact({
      key: AI_KEY,
      family: AI_FAMILY,
      bvid: BVID,
      cid: CID,
      payload: { text: "fallback summary" }
    });

    installFailingRuntimeSendMessage("Could not establish connection");
    const rpcStore = resolveActiveSubtitleStore();

    await expect(rpcStore.getAiArtifact(AI_KEY)).rejects.toThrow("Could not establish connection");
    await expect(rpcStore.getAiArtifactsMany([AI_KEY])).rejects.toThrow(
      "Could not establish connection"
    );
    await expect(rpcStore.listAiArtifactsByFamilyBvid(AI_FAMILY, BVID)).rejects.toThrow(
      "Could not establish connection"
    );
    await expect(rpcStore.deleteAiArtifact(AI_KEY)).rejects.toThrow(
      "Could not establish connection"
    );

    const newKey = `${AI_FAMILY}${BVID}_${CID}_id_en_1_v2`;
    const aiWrite = await rpcStore.putAiArtifact({
      key: newKey,
      family: AI_FAMILY,
      bvid: BVID,
      cid: CID,
      payload: { text: "should not fall back" }
    });
    expect(aiWrite).toMatchObject({
      ok: false,
      evictedKeys: [],
      error: expect.objectContaining({ message: "Could not establish connection" })
    });
    await expect(fallbackStore.getAiArtifact(newKey)).resolves.toBeNull();
    await expect(fallbackStore.getAiArtifact(AI_KEY)).resolves.not.toBeNull();
  });

  it("SW 返回 handled 且 ok:false 时读删方法抛出远端错误、写方法返回失败结果", async () => {
    const fallbackStore = resolveDirectSubtitleStore();
    await fallbackStore.putRawTrack({
      bvid: BVID,
      cid: CID,
      trackKey: TRACK_KEY,
      items: READONLY_RAW_ITEMS
    });

    const sendMessage = vi.fn(
      (_message: unknown, callback?: (response: SubtitleCacheResponse) => void) => {
        callback?.({ ok: false, handled: true, error: "IDB transaction aborted" });
      }
    );
    (globalThis.chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage =
      sendMessage;

    const rpcStore = resolveActiveSubtitleStore();
    await expect(rpcStore.getRawTrack(BVID, CID, TRACK_KEY)).rejects.toThrow(
      "IDB transaction aborted"
    );
    await expect(rpcStore.getAiArtifact(AI_KEY)).rejects.toThrow("IDB transaction aborted");
    await expect(rpcStore.clearVideo(BVID, CID)).rejects.toThrow("IDB transaction aborted");

    const writeRes = await rpcStore.putRawTrack({
      bvid: BVID,
      cid: CID,
      trackKey: "t2",
      items: READONLY_RAW_ITEMS
    });
    expect(writeRes).toMatchObject({
      ok: false,
      evictedIds: [],
      error: expect.objectContaining({ message: "IDB transaction aborted" })
    });
  });

  it("仅在无 SW 托管（unhandled）时按既定策略回落 fallbackStore", async () => {
    const sendMessage = vi.fn((_message: unknown, callback?: (response: unknown) => void) => {
      callback?.({ ok: true });
    });
    (globalThis.chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage =
      sendMessage;

    const rpcStore = resolveActiveSubtitleStore();
    const fallbackStore = resolveDirectSubtitleStore();

    const writeRes = await rpcStore.putRawTrack({
      bvid: BVID,
      cid: CID,
      trackKey: TRACK_KEY,
      items: READONLY_RAW_ITEMS
    });
    expect(writeRes.ok).toBe(true);
    await expect(rpcStore.getRawTrack(BVID, CID, TRACK_KEY)).resolves.toEqual(READONLY_RAW_ITEMS);
    await expect(fallbackStore.getRawTrack(BVID, CID, TRACK_KEY)).resolves.toEqual(
      READONLY_RAW_ITEMS
    );
  });

  it("通用主流通过后台增量追加，按消息和分段读取原文", async () => {
    const store = createSubtitleIdbStore({ indexedDB: null });
    const handler = createSubtitleCacheHandler(store);
    Object.assign(chrome.runtime, {
      sendMessage(message: SubtitleCacheMessage, callback: (response: SubtitleCacheResponse) => void) {
        handler(message, {}, callback);
      }
    });
    const client = resolveActiveSubtitleStore();
    const conversation = {
      id: GENERAL_MAIN_STREAM_ID, kind: "chat" as const, contextKey: "general",
      isVideoContext: false, updatedAt: 1, messages: []
    };
    const first = { role: "user", id: "first", segmentId: "A", content: "上一段" };
    const second = { role: "user", id: "second", segmentId: "B", content: "另一段" };
    await client.upsertConversationAtomic({ conversation, appendTurn: { messages: [first] } });
    await client.upsertConversationAtomic({ conversation: { ...conversation, updatedAt: 2 }, appendTurn: { messages: [second] } });
    await expect(client.readGeneralMessages({ ids: [first.id] })).resolves.toMatchObject([{ message: first }]);
    await expect(client.readGeneralMessages({ segmentId: "B" })).resolves.toMatchObject([{ message: second }]);
    await expect(client.upsertConversationAtomic({ conversation, appendTurn: { messages: [] } })).rejects.toThrow("缺少本轮对话消息");
    await expect(client.repairGeneralIndex([-1])).rejects.toThrow("无效的通用对话索引序号");
    await expect(client.readGeneralMessages({ recent: -1 })).rejects.toThrow("无效的通用对话查询参数");
    await expect(store.getConversation(conversation.id)).resolves.toMatchObject({ messages: [first, second] });
  });

  it("对齐 readonly SubtitleBodyItem[] 后经 SW RPC 读写三层字幕与 AI 产物正常落盘", async () => {
    const remoteStore = createSubtitleIdbStore({ indexedDB: null });
    const handler = createSubtitleCacheHandler(remoteStore);
    const sendMessage = vi.fn(
      (message: unknown, callback?: (response: SubtitleCacheResponse) => void) => {
        handler(message as SubtitleCacheMessage, {}, (resp) => callback?.(resp));
      }
    );
    (globalThis.chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage =
      sendMessage;

    const rpcStore = resolveActiveSubtitleStore();
    const fallbackStore = resolveDirectSubtitleStore();

    await expect(
      rpcStore.putRawTrack({
        bvid: BVID,
        cid: CID,
        trackKey: TRACK_KEY,
        lang: "en-US",
        kind: "manual-cc",
        items: READONLY_RAW_ITEMS
      })
    ).resolves.toMatchObject({ ok: true });

    await expect(
      rpcStore.putSegmentedTrack({
        bvid: BVID,
        cid: CID,
        trackKey: TRACK_KEY,
        segmentationSig: SEG_SIG,
        items: READONLY_RAW_ITEMS
      })
    ).resolves.toMatchObject({ ok: true });

    await expect(
      rpcStore.upsertTranslatedTrack({
        bvid: BVID,
        cid: CID,
        sourceTrackKey: TRACK_KEY,
        targetLang: "zh-CN",
        translationSig: TR_SIG,
        items: READONLY_TRANSLATED_ITEMS
      })
    ).resolves.toMatchObject({ ok: true });

    await expect(rpcStore.getRawTrack(BVID, CID, TRACK_KEY)).resolves.toEqual(READONLY_RAW_ITEMS);
    await expect(rpcStore.getSegmentedTrack(BVID, CID, TRACK_KEY, SEG_SIG)).resolves.toEqual(
      READONLY_RAW_ITEMS
    );
    const headers = await rpcStore.listPageHeaders();
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "subtitle-cache", op: "list-page-headers" }, expect.any(Function));
    expect(headers).toMatchObject([{ bvid: BVID, cid: CID }]);
    expect(Object.keys(headers[0]!.trackIndex)).toHaveLength(3);
    expect(JSON.stringify(headers)).not.toMatch(/rawTracks|segmentedTracks|translatedTracks|Hello world/);
    await expect(
      rpcStore.getTranslatedTrack(BVID, CID, TRACK_KEY, "zh-CN", TR_SIG)
    ).resolves.toEqual(READONLY_TRANSLATED_ITEMS);
    await expect(fallbackStore.getPageRecord(BVID, CID)).resolves.toBeNull();
  });

  it("SW RPC 报错时上层 cache.ts 入口安全兜底而不引发未捕获异常", async () => {
    installFailingRuntimeSendMessage("SW terminated");

    await expect(
      loadRawSubtitleTrack({ bvid: BVID, cid: CID, trackKey: TRACK_KEY })
    ).resolves.toBeNull();

    const saveRes = await saveRawSubtitleTrack({
      bvid: BVID,
      cid: CID,
      trackKey: TRACK_KEY,
      items: READONLY_RAW_ITEMS
    });
    expect(saveRes).toMatchObject({
      ok: false,
      error: expect.objectContaining({
        message: expect.stringContaining("SW terminated")
      })
    });

    await expect(clearVideoCache(BVID, CID)).resolves.toEqual({
      removedPageIds: [],
      removedArtifactKeys: [],
      removedLegacyKeys: []
    });
  });

  it("upsert-live-text-tool-item-atomic 与 patch-conversation-summary-anchor 经 SW RPC 边界归一化与判别返回一致", async () => {
    const remoteStore = createSubtitleIdbStore({ indexedDB: null });
    const handler = createSubtitleCacheHandler(remoteStore);
    const sendMessage = vi.fn(
      (message: unknown, callback?: (response: SubtitleCacheResponse) => void) => {
        handler(message as SubtitleCacheMessage, {}, (resp) => callback?.(resp));
      }
    );
    (globalThis.chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage =
      sendMessage;

    const rpcStore = resolveActiveSubtitleStore();
    const liveRes = await rpcStore.upsertLiveTextToolItemAtomic({
      record: {
        callId: "call_rpc_1",
        source: "moss",
        status: "completed",
        objective: "总结视频",
        summary: "摘要",
        markdown: "# 摘要",
        startedAt: 1000,
        endedAt: 2000,
        video: {
          bvid: BVID,
          cid: CID,
          pageIndex: 1,
          title: "测试视频",
          url: `https://www.bilibili.com/video/${BVID}/`
        }
      }
    });
    expect(liveRes.summary).toMatchObject({
      id: `live:${BVID}:${CID}`,
      kind: "live-text-tool",
      recordCount: 1
    });

    const invalidResp = await new Promise<SubtitleCacheResponse>((resolve) => {
      handler(
        {
          type: "subtitle-cache",
          op: "upsert-live-text-tool-item-atomic",
          liveTextToolRecord: { status: "running", callId: "incomplete" }
        },
        {},
        resolve
      );
    });
    expect(invalidResp).toEqual({ ok: true, handled: true, summary: null });

    await remoteStore.putConversation({
      id: "conv_patch_rpc",
      kind: "chat",
      updatedAt: 2000,
      messages: [
        { id: "m1", role: "user", content: "问" },
        { id: "m2", role: "assistant", content: "答" }
      ]
    });
    const anchor = { coveredMessageCount: 2, text: "已压缩", updatedAt: 3000 };
    const patchOk = await rpcStore.patchConversationSummaryAnchor({
      id: "conv_patch_rpc",
      summaryAnchor: anchor
    });
    expect(patchOk).toEqual({ updated: true, summaryAnchor: anchor });

    const patchMissing = await rpcStore.patchConversationSummaryAnchor({
      id: "conv_not_exist",
      summaryAnchor: anchor
    });
    expect(patchMissing).toEqual({ updated: false });
  });

  it("内容脚本扩展上下文失效且无直连 IDB 时不再抛 Direct subtitle IDB store is unavailable", async () => {
    const prevDirectStore = getRegisteredDefaultDirectSubtitleStore();
    const runtime = globalThis.chrome.runtime as unknown as { sendMessage?: unknown };
    const prevSendMessage = runtime.sendMessage;
    vi.stubGlobal("__BILISCRIPT_TARGET__", "chrome");
    registerDefaultDirectSubtitleStore(null as unknown as SubtitleIdbStore);
    runtime.sendMessage = undefined;

    try {
      expect(shouldRouteViaBackground()).toBe(false);
      const store = resolveActiveSubtitleStore();
      await expect(store.getPageRecord(BVID, CID)).rejects.toThrow("Extension context invalidated");
      await expect(
        store.putRawTrack({
          bvid: BVID,
          cid: CID,
          trackKey: TRACK_KEY,
          items: READONLY_RAW_ITEMS
        })
      ).resolves.toMatchObject({
        ok: false,
        error: expect.objectContaining({ message: "Extension context invalidated." })
      });
      await expect(
        loadRawSubtitleTrack({ bvid: BVID, cid: CID, trackKey: TRACK_KEY })
      ).resolves.toBeNull();
      await expect(
        loadAiArtifactsBatch([
          {
            key: AI_KEY,
            family: AI_FAMILY,
            payloadField: "summary",
            validate: (v): v is { text: string } => typeof v === "object" && v !== null
          }
        ])
      ).resolves.toEqual([null]);
    } finally {
      runtime.sendMessage = prevSendMessage;
      if (prevDirectStore) {
        registerDefaultDirectSubtitleStore(prevDirectStore);
      }
      vi.unstubAllGlobals();
    }
  });

  it("侧边栏扩展页无直连 IDB 时经 background RPC 正常读写，有直连 IDB 的扩展页仍优先直连", async () => {
    const jsdomApi = (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom;
    const prevUrl = window.location.href;
    const prevDirectStore = getRegisteredDefaultDirectSubtitleStore();
    const backendStore = createSubtitleIdbStore({ indexedDB: null });
    const handler = createSubtitleCacheHandler(backendStore);
    const sendMessage = vi.fn((message: unknown, callback?: (response: unknown) => void) => {
      handler(message as SubtitleCacheMessage, {}, (response: SubtitleCacheResponse) => {
        callback?.(response);
      });
    });
    const runtime = globalThis.chrome.runtime as unknown as { sendMessage?: unknown };
    const prevSendMessage = runtime.sendMessage;

    vi.stubGlobal("__BILISCRIPT_TARGET__", "chrome");
    jsdomApi.reconfigure({ url: "chrome-extension://test-ext/side-panel.html" });
    runtime.sendMessage = sendMessage;

    try {
      expect(shouldRouteViaBackground()).toBe(false);
      expect(resolveActiveSubtitleStore()).toBe(prevDirectStore);

      registerDefaultDirectSubtitleStore(null as unknown as SubtitleIdbStore);
      expect(shouldRouteViaBackground()).toBe(true);

      const writeRes = await saveRawSubtitleTrack({
        bvid: BVID,
        cid: CID,
        trackKey: TRACK_KEY,
        lang: "en-US",
        kind: "manual-cc",
        items: READONLY_RAW_ITEMS
      });
      expect(writeRes.ok).toBe(true);
      expect(sendMessage).toHaveBeenCalled();

      const loaded = await loadRawSubtitleTrack({
        bvid: BVID,
        cid: CID,
        trackKey: TRACK_KEY
      });
      expect(loaded).toEqual(READONLY_RAW_ITEMS);
      expect(await backendStore.getRawTrack(BVID, CID, TRACK_KEY)).toEqual(READONLY_RAW_ITEMS);
    } finally {
      jsdomApi.reconfigure({ url: prevUrl });
      runtime.sendMessage = prevSendMessage;
      if (prevDirectStore) {
        registerDefaultDirectSubtitleStore(prevDirectStore);
      }
      vi.unstubAllGlobals();
    }
  });

  it("侧边栏扩展页上下文失效且无直连 IDB 时按 Extension context invalidated 收敛", async () => {
    const jsdomApi = (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom;
    const prevUrl = window.location.href;
    const prevDirectStore = getRegisteredDefaultDirectSubtitleStore();
    const runtime = globalThis.chrome.runtime as unknown as { sendMessage?: unknown };
    const prevSendMessage = runtime.sendMessage;

    vi.stubGlobal("__BILISCRIPT_TARGET__", "chrome");
    jsdomApi.reconfigure({ url: "chrome-extension://test-ext/side-panel.html" });
    registerDefaultDirectSubtitleStore(null as unknown as SubtitleIdbStore);
    runtime.sendMessage = undefined;

    try {
      expect(shouldRouteViaBackground()).toBe(false);
      const store = resolveActiveSubtitleStore();
      await expect(store.getPageRecord(BVID, CID)).rejects.toThrow("Extension context invalidated");
      await expect(
        loadRawSubtitleTrack({ bvid: BVID, cid: CID, trackKey: TRACK_KEY })
      ).resolves.toBeNull();
    } finally {
      jsdomApi.reconfigure({ url: prevUrl });
      runtime.sendMessage = prevSendMessage;
      if (prevDirectStore) {
        registerDefaultDirectSubtitleStore(prevDirectStore);
      }
      vi.unstubAllGlobals();
    }
  });
});
