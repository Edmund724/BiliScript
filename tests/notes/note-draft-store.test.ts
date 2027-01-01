import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import {
  AI_ARTIFACTS_IDB_STORE,
  NOTE_DRAFTS_IDB_STORE,
  STORE_META_IDB_STORE,
  SUBTITLE_IDB_STORE,
  SUBTITLE_IDB_VERSION,
  SUBTITLE_TRACKS_IDB_STORE,
  VIDEO_CACHE_LEDGER_META_KEY,
  createSubtitleIdbStore
} from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import {
  VIDEO_NOTE_DRAFT_FAMILY,
  appendToVideoNoteDraft,
  clearVideoNoteDraft,
  countVideoNoteDraftChars,
  listMarkdownSectionHeadings,
  loadVideoNoteDraft,
  replaceVideoNoteDraftSection,
  resolveVideoNoteDraftKey,
  saveVideoNoteDraft,
  subscribeVideoNoteDraftChange,
  upsertDraftMarkdownSection,
  type VideoNoteDraftChangeEvent
} from "../../apps/extension/src/notes/note-draft-store.js";
import { isOverviewShape } from "../../apps/extension/src/ai/l1-chapter-index.js";

describe("单视频合成笔记草稿存储（独立永久资产表与幂等迁移）", () => {
  beforeEach(() => {
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-note-draft-test-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
  });

  afterEach(() => {
    resetSubtitleStoreClientForTests();
    vi.restoreAllMocks();
  });

  it("草稿持久化至独立 note_drafts 资产表，不进入 ai_artifacts 且零占用视频缓存字节账本", async () => {
    expect(SUBTITLE_IDB_VERSION).toBe(10);
    const fakeIdb = createFakeIdbEnvironment();
    const dbName = "biliscript-note-draft-ledger-test";
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName
    });
    configureSubtitleCacheStoreForTests(store);

    const target = {
      site: "bilibili" as const,
      bvid: "BV1draft0001",
      cid: "1001",
      url: "https://www.bilibili.com/video/BV1draft0001?p=1"
    };
    const resolved = resolveVideoNoteDraftKey(target);
    expect(resolved?.key).toBe("BV1draft0001:1001");
    expect(resolved?.family).toBe(VIDEO_NOTE_DRAFT_FAMILY);

    const usageBefore = await store.getVideoCacheUsage();
    const saved = await saveVideoNoteDraft(target, "## 核心观点\n\n第一条结论 [01:20]");
    expect(saved.ok).toBe(true);
    expect(saved.charCount).toBe(countVideoNoteDraftChars("## 核心观点\n\n第一条结论 [01:20]"));

    expect(await store.getAiArtifact(resolved!.legacyKey)).toBeNull();
    const storedDraft = await store.getNoteDraft(resolved!.key);
    expect(storedDraft?.markdown).toBe("## 核心观点\n\n第一条结论 [01:20]");
    expect(isOverviewShape(storedDraft)).toBe(false);
    expect(fakeIdb.databases.get(dbName)?.stores.has(NOTE_DRAFTS_IDB_STORE)).toBe(true);

    const usageAfter = await store.getVideoCacheUsage();
    expect(usageAfter.totalBytes).toBe(usageBefore.totalBytes);
    expect(usageAfter.artifactCount).toBe(usageBefore.artifactCount);
    expect(usageAfter.artifactBytes).toBe(usageBefore.artifactBytes);

    const loaded = await loadVideoNoteDraft(target);
    expect(loaded?.markdown).toBe("## 核心观点\n\n第一条结论 [01:20]");
  });

  it("草稿免疫缓存配额调小立即回收、视频页数上限级联淘汰与单视频字幕缓存清理", async () => {
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: "biliscript-note-draft-immune-test",
      maxEntries: 2,
      maxBytes: 1024 * 1024
    });
    configureSubtitleCacheStoreForTests(store);

    const protectedTarget = { site: "bilibili" as const, bvid: "BV1keep0001", cid: "101" };
    await saveVideoNoteDraft(protectedTarget, "## 未导出珍贵笔记\n\n不要被缓存淘汰");

    await store.putRawTrack({
      bvid: "BV1keep0001",
      cid: "101",
      trackKey: "id_zh",
      items: [{ from: 0, to: 4, content: "字幕 A".repeat(50) }]
    });
    await store.putAiArtifact({
      key: "biliscript_lvs_analysis_final_BV1keep0001_101_overview",
      family: "biliscript_lvs_analysis_final_",
      bvid: "BV1keep0001",
      cid: "101",
      payload: { summary: "概览 A" }
    });
    await store.putRawTrack({
      bvid: "BV1next0002",
      cid: "202",
      trackKey: "id_zh",
      items: [{ from: 0, to: 4, content: "字幕 B".repeat(50) }]
    });
    await store.putRawTrack({
      bvid: "BV1next0003",
      cid: "303",
      trackKey: "id_zh",
      items: [{ from: 0, to: 4, content: "字幕 C".repeat(50) }]
    });

    expect(await store.getPageRecord("BV1keep0001", "101")).toBeNull();
    expect(await store.getAiArtifact("biliscript_lvs_analysis_final_BV1keep0001_101_overview")).toBeNull();
    expect((await loadVideoNoteDraft(protectedTarget))?.markdown).toBe("## 未导出珍贵笔记\n\n不要被缓存淘汰");

    await store.setVideoCacheMaxBytes(1);
    expect((await store.getVideoCacheUsage()).totalBytes).toBe(0);
    expect((await loadVideoNoteDraft(protectedTarget))?.markdown).toBe("## 未导出珍贵笔记\n\n不要被缓存淘汰");

    await store.putRawTrack({
      bvid: "BV1keep0001",
      cid: "101",
      trackKey: "id_zh",
      items: [{ from: 0, to: 4, content: "重新拉取字幕" }]
    });
    await store.clearVideo("BV1keep0001", "101", "bilibili");
    expect(await store.getPageRecord("BV1keep0001", "101")).toBeNull();
    expect((await loadVideoNoteDraft(protectedTarget))?.markdown).toBe("## 未导出珍贵笔记\n\n不要被缓存淘汰");
  });

  it("升级 v4 时保留既有字幕轨，首次清理前迁移旧 ai_artifacts 草稿并扣减缓存字节", async () => {
    const fakeIdb = createFakeIdbEnvironment();
    const dbName = "biliscript-note-draft-v4-migrate-test";
    const target = { site: "bilibili" as const, bvid: "BV1leg0001", cid: "77" };
    const resolved = resolveVideoNoteDraftKey(target)!;
    const legacyRecord = {
      key: resolved.legacyKey,
      family: VIDEO_NOTE_DRAFT_FAMILY,
      bvid: "BV1leg0001",
      cid: "77",
      payload: {
        kind: "video-note-draft",
        version: 1,
        contextKey: resolved.contextKey,
        markdown: "## 旧表存量草稿\n\n升级后应无损迁移",
        updatedAt: 1700000001000
      },
      estimatedBytes: 320,
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
      lastUsedAt: 1700000001000
    };

    fakeIdb.databases.set(dbName, {
      version: 4,
      stores: new Map([
        [
          SUBTITLE_IDB_STORE,
          {
            keyPath: "id",
            indexes: new Map([["by_lastUsed", "lastUsed"], ["by_bvid", "bvid"]]),
            records: new Map([
              [
                "BV1leg0001:77",
                {
                  id: "BV1leg0001:77",
                  bvid: "BV1leg0001",
                  cid: "77",
                  trackIndex: { "BV1leg0001:77::raw::id_zh": 128 },
                  estimatedBytes: 256,
                  createdAt: 1000,
                  updatedAt: 1000,
                  lastUsed: 1000
                }
              ]
            ])
          }
        ],
        [
          SUBTITLE_TRACKS_IDB_STORE,
          {
            keyPath: "trackId",
            indexes: new Map([["by_pageId", "pageId"]]),
            records: new Map([
              [
                "BV1leg0001:77::raw::id_zh",
                {
                  trackId: "BV1leg0001:77::raw::id_zh",
                  pageId: "BV1leg0001:77",
                  tier: "raw",
                  key: "id_zh",
                  estimatedBytes: 128,
                  updatedAt: 1000,
                  data: {
                    trackKey: "id_zh",
                    items: [{ from: 0, to: 2, content: "v4 保留字幕" }],
                    updatedAt: 1000
                  }
                }
              ]
            ])
          }
        ],
        [
          AI_ARTIFACTS_IDB_STORE,
          {
            keyPath: "key",
            indexes: new Map<string, string | string[]>([
              ["by_family_bvid", ["family", "bvid"]],
              ["by_bvid", "bvid"],
              ["by_lastUsedAt", "lastUsedAt"]
            ]),
            records: new Map([[resolved.legacyKey, legacyRecord]])
          }
        ],
        [
          STORE_META_IDB_STORE,
          {
            keyPath: "key",
            indexes: new Map(),
            records: new Map([
              [
                VIDEO_CACHE_LEDGER_META_KEY,
                {
                  key: VIDEO_CACHE_LEDGER_META_KEY,
                  totalBytes: 576,
                  subtitleBytes: 256,
                  artifactBytes: 320,
                  pageCount: 1,
                  artifactCount: 1,
                  updatedAt: 1000
                }
              ]
            ])
          }
        ]
      ])
    });

    const store = createSubtitleIdbStore({ indexedDB: fakeIdb.factory, dbName });
    configureSubtitleCacheStoreForTests(store);

    expect(await store.getRawTrack("BV1leg0001", "77", "id_zh")).toEqual([
      { from: 0, to: 2, content: "v4 保留字幕" }
    ]);
    expect(fakeIdb.databases.get(dbName)?.version).toBe(SUBTITLE_IDB_VERSION);
    expect(fakeIdb.databases.get(dbName)?.stores.has(NOTE_DRAFTS_IDB_STORE)).toBe(true);

    const usageBefore = await store.getVideoCacheUsage();
    expect(usageBefore.artifactBytes).toBe(0);
    expect(usageBefore.artifactCount).toBe(0);
    expect(usageBefore.subtitleBytes).toBe(256);
    await store.clearVideoCache();

    const firstLoad = await loadVideoNoteDraft(target);
    expect(firstLoad?.markdown).toBe("## 旧表存量草稿\n\n升级后应无损迁移");
    expect((await store.getNoteDraft(resolved.key))?.markdown).toBe("## 旧表存量草稿\n\n升级后应无损迁移");
    expect(await store.getAiArtifact(resolved.legacyKey)).toBeNull();

    const usageAfter = await store.getVideoCacheUsage();
    expect(usageAfter.artifactBytes).toBe(0);
    expect(usageAfter.artifactCount).toBe(0);
    expect(usageAfter.subtitleBytes).toBe(0);

    const secondLoad = await loadVideoNoteDraft(target);
    expect(secondLoad?.markdown).toBe("## 旧表存量草稿\n\n升级后应无损迁移");
  });

  it("懒迁移写入新表失败时绝不删除旧表记录且仍无损返回草稿", async () => {
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: "biliscript-note-draft-migrate-fail-test"
    });
    configureSubtitleCacheStoreForTests(store);

    const target = { site: "bilibili" as const, bvid: "BV1fail0001", cid: "88" };
    const resolved = resolveVideoNoteDraftKey(target)!;
    await store.putAiArtifact({
      key: resolved.legacyKey,
      family: VIDEO_NOTE_DRAFT_FAMILY,
      bvid: "BV1fail0001",
      cid: "88",
      payload: {
        kind: "video-note-draft",
        version: 1,
        contextKey: resolved.contextKey,
        markdown: "写入失败也不可丢失的旧草稿",
        updatedAt: 1700000002000
      }
    });

    const putSpy = vi.spyOn(store, "putNoteDraft").mockRejectedValueOnce(new Error("idb write error"));
    const deleteSpy = vi.spyOn(store, "deleteAiArtifact");

    const loaded = await loadVideoNoteDraft(target);
    expect(loaded?.markdown).toBe("写入失败也不可丢失的旧草稿");
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await store.getAiArtifact(resolved.legacyKey)).not.toBeNull();
  });

  it("按 B 站分 P 与 YouTube 视频 ID 严格隔离不串片，并支持页面重进无损恢复", async () => {
    const biliP1 = { site: "bilibili" as const, bvid: "BV1multi0001", cid: "101" };
    const biliP2 = { site: "bilibili" as const, bvid: "BV1multi0001", cid: "102" };
    const ytA = {
      site: "youtube" as const,
      bvid: "dQw4w9WgXcQ",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    };
    const ytB = {
      site: "youtube" as const,
      url: "https://www.youtube.com/watch?v=9bZkp7q19f0"
    };

    await saveVideoNoteDraft(biliP1, "分 P1 草稿");
    await saveVideoNoteDraft(biliP2, "分 P2 草稿");
    await saveVideoNoteDraft(ytA, "YouTube A 草稿");
    await saveVideoNoteDraft(ytB, "YouTube B 草稿");

    expect((await loadVideoNoteDraft(biliP1))?.markdown).toBe("分 P1 草稿");
    expect((await loadVideoNoteDraft(biliP2))?.markdown).toBe("分 P2 草稿");
    expect((await loadVideoNoteDraft(ytA))?.markdown).toBe("YouTube A 草稿");
    expect((await loadVideoNoteDraft(ytB))?.markdown).toBe("YouTube B 草稿");
    expect(resolveVideoNoteDraftKey(biliP1)?.key).not.toBe(resolveVideoNoteDraftKey(biliP2)?.key);
    expect(resolveVideoNoteDraftKey(ytA)?.key).not.toBe(resolveVideoNoteDraftKey(ytB)?.key);
  });

  it("支持增量追加（剔除 think 块）、按小节替换（忽略代码块内 # 注释）与清空并实时派发变更事件", async () => {
    const target = { site: "bilibili" as const, bvid: "BV1sec00001", cid: "200" };
    const events: VideoNoteDraftChangeEvent[] = [];
    const unsubscribe = subscribeVideoNoteDraftChange((ev) => events.push(ev));

    const appended1 = await appendToVideoNoteDraft(
      target,
      "<think>内部推理</think>\n```python\n# 对比表格\nprint(1)\n```\n原始结论",
      { heading: "核心代码" }
    );
    expect(appended1.ok).toBe(true);
    expect(appended1.record?.markdown).toBe(
      "## 核心代码\n\n```python\n# 对比表格\nprint(1)\n```\n原始结论"
    );

    const appended2 = await appendToVideoNoteDraft(target, "| 方案 | 延迟 |\n| --- | --- |\n| A | 10ms |", {
      heading: "对比表格"
    });
    expect(appended2.ok).toBe(true);
    expect(listMarkdownSectionHeadings(appended2.record!.markdown)).toEqual(["核心代码", "对比表格"]);

    const replaced = await replaceVideoNoteDraftSection(target, "对比表格", "修正后的表格结论");
    expect(replaced.ok).toBe(true);
    expect(replaced.replaced).toBe(true);
    expect(replaced.record?.markdown).toContain("# 对比表格\nprint(1)");
    expect(replaced.record?.markdown).toContain("## 对比表格\n\n修正后的表格结论");
    expect(replaced.record?.markdown).not.toContain("| A | 10ms |");

    const inserted = await replaceVideoNoteDraftSection(target, "勘误补充", "口播 03:15 处参数应为 4096");
    expect(inserted.ok).toBe(true);
    expect(inserted.replaced).toBe(false);
    expect(listMarkdownSectionHeadings(inserted.record!.markdown)).toEqual([
      "核心代码",
      "对比表格",
      "勘误补充"
    ]);

    const cleared = await clearVideoNoteDraft(target);
    expect(cleared).toBe(true);
    expect(await loadVideoNoteDraft(target)).toBeNull();
    expect(events).toHaveLength(5);
    expect(events[4]?.record).toBeNull();

    unsubscribe();
  });

  it("小节边界解析与定点替换准确", () => {
    const updated = upsertDraftMarkdownSection(
      "## 总览\n第一段\n### 子节\n子节内容\n## 总结\n结尾",
      "总览",
      "新总览内容"
    );
    expect(updated.replaced).toBe(true);
    expect(updated.markdown).toBe("## 总览\n\n新总览内容\n\n## 总结\n结尾");
  });
});
