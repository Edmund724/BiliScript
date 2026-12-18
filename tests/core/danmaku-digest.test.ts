import { describe, expect, it, vi, onTestFinished } from "vitest";
import {
  buildDanmakuDigestCacheKey,
  compactDanmakuDigest,
  createDanmakuDigestCache,
  DANMAKU_DIGEST_CACHE_PREFIX,
  findDanmakuPreviewAtTime
} from "@biliscript/core/shared/danmaku-digest";
import { normalizeConversations } from "@biliscript/core/ai/conversation";
import type { DanmakuDigest } from "@biliscript/core/shared/video-dto";
import { createTestCacheStorage } from "../helpers/android-cache-storage.js";

const SAMPLE_DIGEST: DanmakuDigest = {
  upItems: [
    { timeSec: 58, content: "UP 补充：这里漏写了一个参数", count: 1, likes: 8, isUp: true },
    { timeSec: 120, content: "远处的 UP 弹幕", count: 2, likes: 10, isUp: true }
  ],
  featuredItems: [
    { timeSec: 50, content: "恰好左边界 -10s 的弹幕", count: 2, likes: 7, isUp: false },
    { timeSec: 49, content: "超出左边界 -11s 不应命中", count: 9, likes: 10, isUp: false },
    { timeSec: 62, content: "高赞纠错弹幕", count: 5, likes: 10, isUp: false },
    { timeSec: 65, content: "同赞远处弹幕", count: 12, likes: 10, isUp: false },
    { timeSec: 70, content: "恰好右边界 +10s 的弹幕", count: 3, likes: 9, isUp: false },
    { timeSec: 71, content: "超出右边界 +11s 不应命中", count: 12, likes: 10, isUp: false }
  ],
  sampledSegments: 2,
  totalSegments: 2,
  totalRawCount: 320
};

describe("danmaku-digest 精简、悬停匹配与 StoragePort 持久化契约", () => {
  it("compactDanmakuDigest 按配额与字长精简并过滤非法项，空摘要返回 null", () => {
    const compacted = compactDanmakuDigest(
      {
        upItems: [
          { timeSec: 12.8, content: "  UP   补充   说明  ", count: 2, likes: 9, isUp: false },
          { timeSec: -3, content: "无效负时间", count: 1 },
          { timeSec: 20, content: "   ", count: 1 },
          { timeSec: 30, content: "超出配额的第二条 UP 弹幕", count: 1, likes: 8 }
        ],
        featuredItems: [
          { timeSec: 45, content: "这是一条非常非常长的精选弹幕内容用于验证截断逻辑生效", count: 4, likes: 7 }
        ],
        sampledSegments: 3,
        totalSegments: 4,
        totalRawCount: 500
      },
      { maxUpItems: 1, maxFeaturedItems: 1, maxItemChars: 20 }
    );

    expect(compacted).toEqual({
      upItems: [{ timeSec: 12, content: "UP 补充 说明", count: 2, likes: 9, isUp: true }],
      featuredItems: [
        { timeSec: 45, content: "这是一条非常非常长的精选弹幕内容用于验证", count: 4, likes: 7, isUp: false }
      ],
      sampledSegments: 3,
      totalSegments: 4,
      totalRawCount: 500
    });
    expect(compactDanmakuDigest({ upItems: [], featuredItems: [] })).toBeNull();
    expect(compactDanmakuDigest(null)).toBeNull();
  });

  it("findDanmakuPreviewAtTime 在 ±10s 内最多返回 3 条，UP 主优先、同赞时距离优先于频次", () => {
    const hits = findDanmakuPreviewAtTime(SAMPLE_DIGEST, 60);

    expect(hits).toEqual([
      {
        timeSec: 58,
        time: "0:58",
        content: "UP 补充：这里漏写了一个参数",
        count: 1,
        likes: 8,
        isUp: true
      },
      {
        timeSec: 62,
        time: "1:02",
        content: "高赞纠错弹幕",
        count: 5,
        likes: 10,
        isUp: false
      },
      {
        timeSec: 65,
        time: "1:05",
        content: "同赞远处弹幕",
        count: 12,
        likes: 10,
        isUp: false
      }
    ]);

    const boundaryHits = findDanmakuPreviewAtTime(
      {
        upItems: [],
        featuredItems: [
          { timeSec: 50, content: "左边界命中", count: 1, likes: 6, isUp: false },
          { timeSec: 70, content: "右边界命中", count: 1, likes: 6, isUp: false },
          { timeSec: 49, content: "左越界", count: 1, likes: 10, isUp: false },
          { timeSec: 71, content: "右越界", count: 1, likes: 10, isUp: false }
        ],
        sampledSegments: 1,
        totalSegments: 1,
        totalRawCount: 4
      },
      60
    );
    expect(boundaryHits.map((item) => item.content)).toEqual(["左边界命中", "右边界命中"]);
    expect(findDanmakuPreviewAtTime(SAMPLE_DIGEST, 200)).toEqual([]);
    expect(findDanmakuPreviewAtTime(SAMPLE_DIGEST, -1)).toEqual([]);
  });

  it("findDanmakuPreviewAtTime 同秒同内容的 UP 和观众弹幕保留各自赞数", () => {
    const duplicated: DanmakuDigest = {
      upItems: [{ timeSec: 30, content: "关键勘误", count: 1, likes: 8, isUp: true }],
      featuredItems: [{ timeSec: 30, content: "关键勘误", count: 6, likes: 10, isUp: false }],
      sampledSegments: 1,
      totalSegments: 1,
      totalRawCount: 7
    };

    expect(findDanmakuPreviewAtTime(duplicated, 32)).toEqual([
      {
        timeSec: 30,
        time: "0:30",
        content: "关键勘误",
        count: 1,
        likes: 8,
        isUp: true
      },
      {
        timeSec: 30,
        time: "0:30",
        content: "关键勘误",
        count: 6,
        likes: 10,
        isUp: false
      }
    ]);
  });

  it("历史会话保留原文且不虚构赞数，旧摘要和部分结果均不能成为新请求的缓存", async () => {
    const storage = createTestCacheStorage();
    const cache = createDanmakuDigestCache(storage);
    const clipKey = "bilibili:BV1history:23";
    const legacy = {
      ...SAMPLE_DIGEST, upItems: [],
      featuredItems: [{ timeSec: 5, content: "旧记录原文", weight: 1, count: 2, isUp: false }]
    };
    await storage.writeCacheEntry(buildDanmakuDigestCacheKey(clipKey), legacy, {
      family: DANMAKU_DIGEST_CACHE_PREFIX, clipKey
    });
    expect(await cache.load(clipKey)).toBeNull();
    const hits = findDanmakuPreviewAtTime(compactDanmakuDigest(legacy), 5);
    expect(hits[0]?.content).toBe("旧记录原文");
    expect(hits[0]?.likes).toBeUndefined();
    await cache.save(clipKey, { ...SAMPLE_DIGEST, sampledSegments: 1 });
    expect(await cache.load(clipKey)).toBeNull();
  });

  it("createDanmakuDigestCache 遵循 StoragePort 缓存预算与只读不刷新 LRU 语义", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    onTestFinished(() => { clock.mockRestore(); });
    const storage = createTestCacheStorage();
    const cache = createDanmakuDigestCache(storage);
    const clipKey = "bilibili:BV1cache0001:10086";

    await cache.save(clipKey, SAMPLE_DIGEST);

    const metaAfterSave = await storage.listCacheEntries(DANMAKU_DIGEST_CACHE_PREFIX);
    expect(metaAfterSave).toHaveLength(1);
    expect(metaAfterSave[0]?.key).toBe(buildDanmakuDigestCacheKey(clipKey));
    expect(metaAfterSave[0]?.clipKey).toBe(clipKey);
    expect(metaAfterSave[0]?.lastUsedAtMs).toBe(1_000);
    expect(await storage.getCacheTotalBytes()).toBeGreaterThan(0);

    clock.mockReturnValue(9_999);
    const loaded = await cache.load(clipKey);
    expect(loaded).toEqual(SAMPLE_DIGEST);

    const metaAfterRead = await storage.listCacheEntries(DANMAKU_DIGEST_CACHE_PREFIX);
    expect(metaAfterRead[0]?.lastUsedAtMs).toBe(1_000);

    await cache.remove(clipKey);
    expect(await cache.load(clipKey)).toBeNull();
  });

  it("normalizeConversations 保留并精简会话级 danmakuDigest，过滤空摘要", () => {
    const normalized = normalizeConversations([
      {
        id: "conv_dm_keep",
        kind: "chat",
        title: "含弹幕总结",
        contextKey: "video:BV1dm00000001|101",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1dm00000001/",
        createdAt: 1000,
        updatedAt: 2000,
        contextRef: { site: "bilibili", bvid: "BV1dm00000001", cid: "101", title: "测试视频" },
        messages: [{ role: "assistant", content: "见 [01:00]" }],
        danmakuDigest: SAMPLE_DIGEST
      },
      {
        id: "conv_dm_empty",
        kind: "chat",
        title: "无弹幕总结",
        contextKey: "video:BV1dm00000002|102",
        contextTitle: "测试视频2",
        contextUrl: "https://www.bilibili.com/video/BV1dm00000002/",
        createdAt: 1000,
        updatedAt: 1500,
        contextRef: { site: "bilibili", bvid: "BV1dm00000002", cid: "102", title: "测试视频2" },
        messages: [{ role: "assistant", content: "见 [00:10]" }],
        danmakuDigest: { upItems: [], featuredItems: [], sampledSegments: 0, totalSegments: 0, totalRawCount: 0 }
      }
    ]);

    expect(normalized).toHaveLength(2);
    expect("danmakuDigest" in normalized[0]! ? normalized[0].danmakuDigest : undefined).toEqual(SAMPLE_DIGEST);
    expect("danmakuDigest" in normalized[1]! ? normalized[1].danmakuDigest : undefined).toBeUndefined();
  });
});
