// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HotComment, HotCommentsResult, HotCommentsStatus } from "../../apps/extension/src/bilibili/gateway.js";
import type { DanmakuDigest, DanmakuResult, DanmakuStatus } from "@biliscript/core/shared/video-dto";
import {
  ensureSiteCommunitySignals,
  fetchSiteDanmakuWithLedger,
  fetchSiteHotCommentsWithLedger,
  readSitePageMetadata,
  type SiteCommunityLedgerPort
} from "../../apps/extension/src/subtitle/site-content-gateway.js";

function createFakeLedger(initial: {
  hotComments?: HotComment[];
  hotCommentsStatus?: HotCommentsStatus;
  hotCommentsNotice?: string;
  danmakuDigest?: DanmakuDigest | null;
  danmakuStatus?: DanmakuStatus;
  danmakuNotice?: string;
} = {}): SiteCommunityLedgerPort {
  const state = {
    hotComments: initial.hotComments ?? [],
    hotCommentsStatus: initial.hotCommentsStatus ?? ("empty" as HotCommentsStatus),
    hotCommentsNotice: initial.hotCommentsNotice ?? "",
    danmakuDigest: initial.danmakuDigest ?? null,
    danmakuStatus: initial.danmakuStatus ?? ("empty" as DanmakuStatus),
    danmakuNotice: initial.danmakuNotice ?? ""
  };
  return {
    get hotComments() {
      return state.hotComments;
    },
    get hotCommentsStatus() {
      return state.hotCommentsStatus;
    },
    get hotCommentsNotice() {
      return state.hotCommentsNotice;
    },
    setHotComments(comments) {
      state.hotComments = comments;
    },
    setHotCommentsStatus(status) {
      state.hotCommentsStatus = status;
    },
    setHotCommentsNotice(notice) {
      state.hotCommentsNotice = notice;
    },
    get danmakuDigest() {
      return state.danmakuDigest;
    },
    get danmakuStatus() {
      return state.danmakuStatus;
    },
    get danmakuNotice() {
      return state.danmakuNotice;
    },
    setDanmakuDigest(digest) {
      state.danmakuDigest = digest;
    },
    setDanmakuStatus(status) {
      state.danmakuStatus = status;
    },
    setDanmakuNotice(notice) {
      state.danmakuNotice = notice;
    }
  };
}

const SAMPLE_DANMAKU_DIGEST: DanmakuDigest = {
  upItems: [{ timeSec: 12, content: "UP 补充说明", count: 1, likes: 10, isUp: true }],
  featuredItems: [{ timeSec: 45, content: "这里有勘误", count: 5, likes: 9, isUp: false }],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 20
};

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  document.title = "";
});

describe("site-content-gateway：双站社区信号账本与 DOM 元数据收口", () => {
  it("fetchSiteHotCommentsWithLedger 统一 B 站/YouTube 三态（present / empty / fetch_failed / disabled）与短路刷新", async () => {
    const biliComments: HotComment[] = [{ uname: "UP 粉", like: 42, message: "干货满满" }];
    const ytComments: HotComment[] = [{ uname: "@viewer", like: 99, message: "Great breakdown!" }];
    const ledger = createFakeLedger();
    const notifyPresenter = vi.fn();

    const fetchBiliHotComments = vi.fn(
      async (): Promise<HotCommentsResult> => ({
        comments: biliComments,
        status: "present"
      })
    );
    const fetchYoutubeHotComments = vi.fn(
      async (): Promise<HotCommentsResult> => ({
        comments: ytComments,
        status: "present"
      })
    );

    const biliRes = await fetchSiteHotCommentsWithLedger(
      { site: "bilibili", videoId: "BV1site001", refresh: false, notifyPresenter: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(biliRes).toEqual({ comments: biliComments, status: "present" });
    expect(fetchBiliHotComments).toHaveBeenCalledWith(20);
    expect(fetchYoutubeHotComments).not.toHaveBeenCalled();
    expect(ledger.hotComments).toEqual(biliComments);
    expect(ledger.hotCommentsStatus).toBe("present");
    expect(ledger.hotCommentsNotice).toBe("");
    expect(notifyPresenter).toHaveBeenCalledTimes(1);

    fetchBiliHotComments.mockClear();
    const shortCircuit = await fetchSiteHotCommentsWithLedger(
      { site: "bilibili", videoId: "BV1site001", refresh: false, notifyPresenter: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(shortCircuit).toEqual({ comments: biliComments, status: "present" });
    expect(fetchBiliHotComments).not.toHaveBeenCalled();

    fetchBiliHotComments.mockResolvedValueOnce({
      comments: [],
      status: "empty",
      disabled: true
    });
    const biliDisabled = await fetchSiteHotCommentsWithLedger(
      { site: "bilibili", videoId: "BV1disabled", refresh: true, notifyPresenter: true, includeComments: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(biliDisabled).toEqual({ comments: [], status: "empty", disabled: true });
    expect(ledger.hotCommentsNotice).toBe("评论区已关闭，未纳入评论区。");

    const ytPresent = await fetchSiteHotCommentsWithLedger(
      { site: "youtube", videoId: "dQw4w9WgXcQ", limit: 15, refresh: true, notifyPresenter: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(ytPresent).toEqual({ comments: ytComments, status: "present" });
    expect(fetchYoutubeHotComments).toHaveBeenCalledWith(15, { videoId: "dQw4w9WgXcQ" });
    expect(ledger.hotComments).toEqual(ytComments);
    expect(ledger.hotCommentsStatus).toBe("present");

    fetchYoutubeHotComments.mockResolvedValueOnce({ comments: [], status: "empty" });
    const ytEmpty = await fetchSiteHotCommentsWithLedger(
      { site: "youtube", videoId: "dQw4w9WgXcQ", refresh: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(ytEmpty).toEqual({ comments: [], status: "empty" });
    expect(ledger.hotComments).toEqual([]);
    expect(ledger.hotCommentsStatus).toBe("empty");

    fetchYoutubeHotComments.mockResolvedValueOnce({
      comments: [],
      status: "fetch_failed",
      error: "HTTP 429"
    });
    const ytFailed = await fetchSiteHotCommentsWithLedger(
      { site: "youtube", videoId: "dQw4w9WgXcQ", refresh: true, notifyPresenter: true },
      { clipState: ledger, fetchBiliHotComments, fetchYoutubeHotComments, notifyPresenter }
    );
    expect(ytFailed).toEqual({ comments: [], status: "fetch_failed", error: "HTTP 429" });
    expect(ledger.hotCommentsStatus).toBe("fetch_failed");
    expect(ledger.hotCommentsNotice).toContain("HTTP 429");
  });

  it("fetchSiteDanmakuWithLedger 处理 B 站账本落位、短路复用、失败提示与 YouTube 能力门控清账", async () => {
    const ledger = createFakeLedger();
    const fetchDanmaku = vi.fn(
      async (): Promise<DanmakuResult> => ({
        digest: SAMPLE_DANMAKU_DIGEST,
        status: "present"
      })
    );

    const present = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", cid: "1001", durationSeconds: 300, authorMid: "42", refresh: false },
      { clipState: ledger, fetchDanmaku }
    );
    expect(present).toEqual({ digest: SAMPLE_DANMAKU_DIGEST, status: "present" });
    expect(fetchDanmaku).toHaveBeenCalledTimes(1);
    expect(ledger.danmakuDigest).toEqual(SAMPLE_DANMAKU_DIGEST);
    expect(ledger.danmakuStatus).toBe("present");
    expect(ledger.danmakuNotice).toBe("");

    fetchDanmaku.mockClear();
    const reused = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", cid: "1001", durationSeconds: 300, refresh: false },
      { clipState: ledger, fetchDanmaku }
    );
    expect(reused).toEqual({ digest: SAMPLE_DANMAKU_DIGEST, status: "present" });
    expect(fetchDanmaku).not.toHaveBeenCalled();

    const ytCleared = await fetchSiteDanmakuWithLedger(
      { site: "youtube", cid: "1", durationSeconds: 300 },
      { clipState: ledger, fetchDanmaku }
    );
    expect(ytCleared).toEqual({ digest: null, status: "empty" });
    expect(fetchDanmaku).not.toHaveBeenCalled();
    expect(ledger.danmakuDigest).toBeNull();
    expect(ledger.danmakuStatus).toBe("empty");
    expect(ledger.danmakuNotice).toBe("");

    fetchDanmaku.mockRejectedValueOnce(new Error("HTTP 412"));
    const failed = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", cid: "1001", durationSeconds: 300, refresh: true },
      { clipState: ledger, fetchDanmaku }
    );
    expect(failed).toEqual({ digest: null, status: "fetch_failed", error: "HTTP 412" });
    expect(ledger.danmakuStatus).toBe("fetch_failed");
    expect(ledger.danmakuNotice).toContain("HTTP 412");
  });

  it("旧缓存按需刷新，缺片时保留可用结果并提示，下一轮重新获取", async () => {
    const ledger = createFakeLedger();
    const options = { site: "bilibili" as const, videoId: "BV1dmPartial", cid: "5001", durationSeconds: 720 };
    const legacy = {
      ...SAMPLE_DANMAKU_DIGEST, upItems: [],
      featuredItems: [{ timeSec: 45, content: "旧权重弹幕", count: 1, weight: 9 }]
    };
    const partial = { ...SAMPLE_DANMAKU_DIGEST, totalSegments: 2 };
    const complete = { ...partial, sampledSegments: 2 };
    const saveCachedDanmaku = vi.fn(async () => {});
    const deps = {
      clipState: ledger,
      loadCachedDanmaku: async () => legacy,
      saveCachedDanmaku,
      fetchDanmaku: vi.fn<() => Promise<DanmakuResult>>()
        .mockResolvedValueOnce({ digest: partial, status: "present" })
        .mockResolvedValueOnce({ digest: complete, status: "present" })
    };
    expect((await fetchSiteDanmakuWithLedger(options, deps)).digest).toEqual(partial);
    expect(ledger.danmakuNotice).toContain("1/2");
    expect(saveCachedDanmaku).not.toHaveBeenCalled();
    expect((await fetchSiteDanmakuWithLedger(options, deps)).digest).toEqual(complete);
    expect(ledger.danmakuNotice).toBe("");
    expect(saveCachedDanmaku).toHaveBeenCalledTimes(1);
  });

  it("fetchSiteDanmakuWithLedger 命中本地持久化缓存时不请求接口，强刷 refresh: true 时回源并更新缓存", async () => {
    const persisted = new Map<string, DanmakuDigest>();
    const cacheKeyOf = (t: { site: string; videoId?: string; cid?: string }) =>
      `${t.site}:${t.videoId ?? ""}:${t.cid ?? ""}`;
    const loadCachedDanmaku = vi.fn(async (target: { site: string; videoId?: string; cid?: string }) => {
      return persisted.get(cacheKeyOf(target)) ?? null;
    });
    const saveCachedDanmaku = vi.fn(
      async (target: { site: string; videoId?: string; cid?: string }, digest: DanmakuDigest) => {
        persisted.set(cacheKeyOf(target), digest);
      }
    );

    const firstDigest: DanmakuDigest = {
      upItems: [{ timeSec: 15, content: "首次拉取的 UP 弹幕", count: 1, likes: 10, isUp: true }],
      featuredItems: [{ timeSec: 40, content: "首次高频弹幕", count: 4, likes: 9, isUp: false }],
      sampledSegments: 1,
      totalSegments: 1,
      totalRawCount: 5
    };
    const refreshedDigest: DanmakuDigest = {
      upItems: [{ timeSec: 18, content: "强刷后的 UP 弹幕", count: 2, likes: 10, isUp: true }],
      featuredItems: [],
      sampledSegments: 1,
      totalSegments: 1,
      totalRawCount: 2
    };
    const fetchDanmaku = vi
      .fn<() => Promise<DanmakuResult>>()
      .mockResolvedValueOnce({ digest: firstDigest, status: "present" })
      .mockResolvedValueOnce({ digest: refreshedDigest, status: "present" });

    const firstLedger = createFakeLedger();
    const initial = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", videoId: "BV1cache0001", cid: "5001", durationSeconds: 200 },
      { clipState: firstLedger, fetchDanmaku, loadCachedDanmaku, saveCachedDanmaku }
    );
    expect(initial).toEqual({ digest: firstDigest, status: "present" });
    expect(fetchDanmaku).toHaveBeenCalledTimes(1);
    expect(saveCachedDanmaku).toHaveBeenCalledTimes(1);

    const refreshedPageLedger = createFakeLedger();
    const fromCache = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", videoId: "BV1cache0001", cid: "5001", durationSeconds: 200 },
      { clipState: refreshedPageLedger, fetchDanmaku, loadCachedDanmaku, saveCachedDanmaku }
    );
    expect(fromCache).toEqual({ digest: firstDigest, status: "present" });
    expect(fetchDanmaku).toHaveBeenCalledTimes(1);
    expect(refreshedPageLedger.danmakuDigest).toEqual(firstDigest);
    expect(refreshedPageLedger.danmakuStatus).toBe("present");

    const forced = await fetchSiteDanmakuWithLedger(
      { site: "bilibili", videoId: "BV1cache0001", cid: "5001", durationSeconds: 200, refresh: true },
      { clipState: refreshedPageLedger, fetchDanmaku, loadCachedDanmaku, saveCachedDanmaku }
    );
    expect(forced).toEqual({ digest: refreshedDigest, status: "present" });
    expect(fetchDanmaku).toHaveBeenCalledTimes(2);
    expect(persisted.get("bilibili:BV1cache0001:5001")).toEqual(refreshedDigest);
  });

  it("ensureSiteCommunitySignals 并行拉取双通道、按站点门控且合并为单次 presenter 通知", async () => {
    const comments: HotComment[] = [{ uname: "观众", like: 10, message: "有理有据" }];
    const ledger = createFakeLedger();
    const notifyPresenter = vi.fn();
    const fetchBiliHotComments = vi.fn(
      async (): Promise<HotCommentsResult> => ({ comments, status: "present" })
    );
    const fetchDanmaku = vi.fn(
      async (): Promise<DanmakuResult> => ({ digest: SAMPLE_DANMAKU_DIGEST, status: "present" })
    );

    const both = await ensureSiteCommunitySignals(
      {
        site: "bilibili",
        videoId: "BV1both0001",
        cid: "2001",
        durationSeconds: 180,
        authorMid: "7",
        includeComments: true,
        includeDanmaku: true,
        includeHighLikedReplies: true,
        refresh: true,
        notifyPresenter: true
      },
      { clipState: ledger, fetchBiliHotComments, fetchDanmaku, notifyPresenter }
    );
    expect(both.hotComments).toEqual({ comments, status: "present" });
    expect(both.danmaku).toEqual({ digest: SAMPLE_DANMAKU_DIGEST, status: "present" });
    expect(fetchBiliHotComments).toHaveBeenCalledWith(20, {
      includeHighLikedReplies: true,
      authorMid: "7"
    });
    expect(fetchDanmaku).toHaveBeenCalledTimes(1);
    expect(notifyPresenter).toHaveBeenCalledTimes(1);

    fetchBiliHotComments.mockClear();
    fetchDanmaku.mockClear();
    notifyPresenter.mockClear();
    const reused = await ensureSiteCommunitySignals(
      {
        site: "bilibili",
        videoId: "BV1both0001",
        cid: "2001",
        includeComments: true,
        includeDanmaku: true,
        refresh: false,
        notifyPresenter: true
      },
      { clipState: ledger, fetchBiliHotComments, fetchDanmaku, notifyPresenter }
    );
    expect(reused.hotComments.status).toBe("present");
    expect(reused.danmaku.status).toBe("present");
    expect(fetchBiliHotComments).not.toHaveBeenCalled();
    expect(fetchDanmaku).not.toHaveBeenCalled();
    expect(notifyPresenter).not.toHaveBeenCalled();

    const fetchYoutubeHotComments = vi.fn(
      async (): Promise<HotCommentsResult> => ({ comments, status: "present" })
    );
    const ytResult = await ensureSiteCommunitySignals(
      {
        site: "youtube",
        videoId: "dQw4w9WgXcQ",
        includeComments: true,
        includeDanmaku: true,
        refresh: true
      },
      { clipState: ledger, fetchYoutubeHotComments, fetchDanmaku }
    );
    expect(ytResult.hotComments).toEqual({ comments, status: "present" });
    expect(ytResult.danmaku).toEqual({ digest: null, status: "empty" });
    expect(fetchDanmaku).not.toHaveBeenCalled();
  });

  it("跨视频/跨站按需拉取社区信号时隔离全局 clipState，不返回视频 A 缓存且不污染视频 A 状态", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const videoAComments: HotComment[] = [{ uname: "视频A热评", like: 88, message: "A 的评论" }];
    const videoBComments: HotComment[] = [{ uname: "视频B热评", like: 66, message: "B 的评论" }];
    const videoADigest: DanmakuDigest = {
      ...SAMPLE_DANMAKU_DIGEST,
      upItems: [{ timeSec: 12, content: "A 的 UP 主弹幕", count: 1, likes: 10, isUp: true }]
    };
    const videoBDigest: DanmakuDigest = {
      ...SAMPLE_DANMAKU_DIGEST,
      upItems: [{ timeSec: 45, content: "B 的 UP 主弹幕", count: 1, likes: 10, isUp: true }]
    };

    clipState.setSite("bilibili");
    clipState.setBvid("BV1videoA000");
    clipState.setCid("1001");
    clipState.setAid("10001");
    clipState.setHotComments(videoAComments);
    clipState.setHotCommentsStatus("present");
    clipState.setHotCommentsNotice("");
    clipState.setDanmakuDigest(videoADigest);
    clipState.setDanmakuStatus("present");
    clipState.setDanmakuNotice("");

    const fetchDanmaku = vi.fn(async (): Promise<DanmakuResult> => ({
      digest: videoBDigest,
      status: "present"
    }));
    const fetchYoutubeHotComments = vi.fn(async (): Promise<HotCommentsResult> => ({
      comments: videoBComments,
      status: "present"
    }));

    const biliOtherVideo = await ensureSiteCommunitySignals(
      {
        site: "bilibili",
        cid: "2002",
        durationSeconds: 300,
        includeComments: false,
        includeDanmaku: true,
        refresh: false,
        notifyPresenter: false
      },
      { fetchDanmaku }
    );
    expect(fetchDanmaku).toHaveBeenCalledTimes(1);
    expect(fetchDanmaku).toHaveBeenCalledWith(expect.objectContaining({ cid: "2002" }));
    expect(biliOtherVideo.danmaku).toEqual({ digest: videoBDigest, status: "present" });
    expect(clipState.danmakuDigest).toEqual(videoADigest);
    expect(clipState.danmakuStatus).toBe("present");
    expect(clipState.danmakuNotice).toBe("");

    const crossSiteYt = await ensureSiteCommunitySignals(
      {
        site: "youtube",
        videoId: "ytVideoB123",
        includeComments: true,
        includeDanmaku: false,
        refresh: false,
        notifyPresenter: false
      },
      { fetchYoutubeHotComments }
    );
    expect(fetchYoutubeHotComments).toHaveBeenCalledTimes(1);
    expect(fetchYoutubeHotComments).toHaveBeenCalledWith(20, { videoId: "ytVideoB123" });
    expect(crossSiteYt.hotComments).toEqual({ comments: videoBComments, status: "present" });
    expect(clipState.hotComments).toEqual(videoAComments);
    expect(clipState.hotCommentsStatus).toBe("present");

    fetchDanmaku.mockRejectedValueOnce(new Error("HTTP 412"));
    const failedOtherVideo = await ensureSiteCommunitySignals(
      {
        site: "bilibili",
        cid: "3003",
        includeComments: false,
        includeDanmaku: true,
        refresh: false,
        notifyPresenter: false
      },
      { fetchDanmaku }
    );
    expect(failedOtherVideo.danmaku.status).toBe("fetch_failed");
    expect(clipState.danmakuDigest).toEqual(videoADigest);
    expect(clipState.danmakuStatus).toBe("present");
    expect(clipState.danmakuNotice).toBe("");

    fetchDanmaku.mockClear();
    const loadCachedDanmaku = vi.fn(async (target: { videoId?: string; cid?: string }) =>
      target.videoId === "BV1videoB000" && target.cid === "2002" ? videoBDigest : null
    );
    const cachedOtherVideo = await ensureSiteCommunitySignals(
      {
        site: "bilibili",
        videoId: "BV1videoB000",
        cid: "2002",
        includeComments: false,
        includeDanmaku: true,
        refresh: false,
        notifyPresenter: false
      },
      { fetchDanmaku, loadCachedDanmaku }
    );
    expect(cachedOtherVideo.danmaku).toEqual({ digest: videoBDigest, status: "present" });
    expect(loadCachedDanmaku).toHaveBeenCalledTimes(1);
    expect(fetchDanmaku).not.toHaveBeenCalled();
    expect(clipState.danmakuDigest).toEqual(videoADigest);
  });

  it("readSitePageMetadata 按站点委托 B 站与 YouTube host-adapter 提取页面元数据", () => {
    document.head.innerHTML = `
      <meta itemprop="uploadDate" content="2026-03-15" />
    `;
    document.body.innerHTML = `
      <h1 class="video-title">B 站测试标题</h1>
      <a class="up-name">硬核 UP 主</a>
      <div class="desc-info-text">B 站视频简介</div>
    `;
    expect(readSitePageMetadata("bilibili", document)).toEqual({
      title: "B 站测试标题",
      author: "硬核 UP 主",
      uploadDate: "2026-03-15",
      description: "B 站视频简介"
    });

    document.head.innerHTML = `
      <meta itemprop="datePublished" content="2026-04-02T12:00:00Z" />
      <meta name="description" content="Fallback YT desc" />
    `;
    document.body.innerHTML = `
      <ytd-watch-metadata>
        <h1><yt-formatted-string>YouTube Deep Dive</yt-formatted-string></h1>
        <div id="channel-name"><a>Channel Alpha</a></div>
      </ytd-watch-metadata>
      <ytd-text-inline-expander>
        <span id="plain-snippet-text">YouTube primary description</span>
      </ytd-text-inline-expander>
    `;
    expect(readSitePageMetadata("youtube", document)).toEqual({
      title: "YouTube Deep Dive",
      author: "Channel Alpha",
      uploadDate: "2026-04-02",
      description: "YouTube primary description"
    });
  });
});
