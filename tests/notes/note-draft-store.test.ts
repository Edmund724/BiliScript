import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import {
  SUBTITLE_IDB_VERSION,
  createSubtitleIdbStore
} from "../../extension/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../extension/subtitle/store-client.js";
import {
  VIDEO_NOTE_DRAFT_FAMILY,
  appendToVideoNoteDraft,
  clearVideoNoteDraft,
  countVideoNoteDraftChars,
  formatVideoNoteDraftBadge,
  listMarkdownSectionHeadings,
  loadVideoNoteDraft,
  replaceVideoNoteDraftSection,
  resolveVideoNoteDraftKey,
  saveVideoNoteDraft,
  subscribeVideoNoteDraftChange,
  upsertDraftMarkdownSection,
  type VideoNoteDraftChangeEvent
} from "../../extension/notes/note-draft-store.js";
import { isOverviewShape } from "../../extension/ai/l1-chapter-index.js";

describe("单视频合成笔记草稿存储（IDB v4 零升库与上下文隔离）", () => {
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
  });

  it("保持 IDB v4 零升库，草稿持久化至 ai_artifacts 计入视频缓存字节账本且不与概览分析冲突", async () => {
    expect(SUBTITLE_IDB_VERSION).toBe(4);
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: "biliscript-note-draft-ledger-test"
    });
    configureSubtitleCacheStoreForTests(store);

    const target = {
      site: "bilibili" as const,
      bvid: "BV1draft0001",
      cid: "1001",
      url: "https://www.bilibili.com/video/BV1draft0001?p=1"
    };
    const resolved = resolveVideoNoteDraftKey(target);
    expect(resolved?.family).toBe(VIDEO_NOTE_DRAFT_FAMILY);

    const usageBefore = await store.getVideoCacheUsage();
    const saved = await saveVideoNoteDraft(target, "## 核心观点\n\n第一条结论 [01:20]");
    expect(saved.ok).toBe(true);
    expect(saved.charCount).toBe(countVideoNoteDraftChars("## 核心观点\n\n第一条结论 [01:20]"));

    const rawArtifact = await store.getAiArtifact(resolved!.key);
    expect(rawArtifact?.family).toBe(VIDEO_NOTE_DRAFT_FAMILY);
    expect(isOverviewShape(rawArtifact?.payload)).toBe(false);

    const usageAfter = await store.getVideoCacheUsage();
    expect(usageAfter.artifactCount).toBe(usageBefore.artifactCount + 1);
    expect(usageAfter.artifactBytes).toBeGreaterThan(usageBefore.artifactBytes);

    const loaded = await loadVideoNoteDraft(target);
    expect(loaded?.markdown).toBe("## 核心观点\n\n第一条结论 [01:20]");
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

  it("纯函数格式化徽标与小节边界解析准确", () => {
    expect(formatVideoNoteDraftBadge(0)).toBe("");
    expect(formatVideoNoteDraftBadge(428)).toBe("428");
    expect(formatVideoNoteDraftBadge(1250)).toBe("1.3k");
    expect(formatVideoNoteDraftBadge(12400)).toBe("12k");

    const updated = upsertDraftMarkdownSection(
      "## 总览\n第一段\n### 子节\n子节内容\n## 总结\n结尾",
      "总览",
      "新总览内容"
    );
    expect(updated.replaced).toBe(true);
    expect(updated.markdown).toBe("## 总览\n\n新总览内容\n\n## 总结\n结尾");
  });
});
