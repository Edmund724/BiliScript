// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HotComment, HotCommentsResult, HotCommentsStatus } from "../../extension/bilibili/gateway.js";
import {
  fetchSiteHotCommentsWithLedger,
  readSitePageMetadata,
  type SiteHotCommentsLedgerPort
} from "../../extension/subtitle/site-content-gateway.js";

function createFakeLedger(initial: {
  hotComments?: HotComment[];
  hotCommentsStatus?: HotCommentsStatus;
  hotCommentsNotice?: string;
} = {}): SiteHotCommentsLedgerPort {
  const state = {
    hotComments: initial.hotComments ?? [],
    hotCommentsStatus: initial.hotCommentsStatus ?? ("empty" as HotCommentsStatus),
    hotCommentsNotice: initial.hotCommentsNotice ?? ""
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
    }
  };
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  document.title = "";
});

describe("site-content-gateway：双站热评账本与 DOM 元数据收口", () => {
  it("fetchSiteHotCommentsWithLedger 统一 B 站/YouTube 三态（present / empty / fetch_failed）与短路刷新", async () => {
    const biliComments: HotComment[] = [{ uname: "UP 粉", like: 42, message: "干货满满" }];
    const ytComments: HotComment[] = [{ uname: "@viewer", like: 99, message: "Great breakdown!" }];
    const ledger = createFakeLedger();
    const notifyPresenter = vi.fn();

    const fetchBiliHotComments = vi.fn(async () => ({
      comments: biliComments,
      status: "present" as const
    }));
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
