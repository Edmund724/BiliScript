// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverviewAnalysis } from "../../apps/extension/src/ai/analysis.js";
import type { AiProvider, ChapterItem } from "../../apps/extension/src/ai/types.js";
import type { SubtitleBodyItem } from "../../apps/extension/src/core/state.js";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";

const SHORT_A = "aaaaaaaaaaa";
const SHORT_B = "bbbbbbbbbbb";
const SHORT_C = "ccccccccccc";
const LIVE_ID = "dQw4w9WgXcQ";

const SAMPLE_BODY: SubtitleBodyItem[] = [
  { from: 0, to: 10, content: "开场白" },
  { from: 10, to: 28, content: "核心内容" }
];

const SAMPLE_ANALYSIS: OverviewAnalysis = {
  summary: "短视频核心总结。",
  chapters: [{ from: 0, to: 28, title: "要点", summary: "主旨说明" }],
  quotes: [{ from: 12, content: "金句摘录" }]
};

const PAID_PROVIDER = {
  id: "prov-paid",
  presetId: "openai",
  name: "Paid LLM",
  baseUrl: "https://api.example.com/v1",
  model: "gpt-4o-mini",
  enabled: true,
  hasSavedKey: true
} as unknown as AiProvider;

function setTestUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("YouTube Shorts 2.5s 防爆防抖、草稿隔离、热评 /next 兜底、共享缓存键与 /live 三态分流", () => {
  beforeEach(() => {
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
    setTestUrl(`https://www.youtube.com/shorts/${SHORT_A}`);
  });

  afterEach(async () => {
    vi.useRealTimers();
    const { shortsSwipeCoordinator } = await import("../../apps/extension/src/youtube/shorts-swipe-coordinator.js");
    const { clearYoutubeGatewayCacheForTests } = await import("../../apps/extension/src/youtube/gateway.js");
    const { setYoutubeMainWorldReaderForTests, setYoutubeSameOriginFetchForTests } = await import(
      "../../apps/extension/src/youtube/main-world-bridge.js"
    );
    setYoutubeMainWorldReaderForTests(null);
    setYoutubeSameOriginFetchForTests(null);
    shortsSwipeCoordinator.reset({ clearDrafts: true });
    clearYoutubeGatewayCacheForTests();
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
  });

  it("1 秒内连刷 3 条未缓存 Shorts：前 2 条发出 0 次付费 AI 请求并立即 abort，第 3 条停留满 2.5 秒触发 1 次；缓存命中与手动点击 0ms 即时响应", async () => {
    vi.useFakeTimers();
    const { createShortsSwipeCoordinator, SHORTS_PAID_DWELL_MS } = await import(
      "../../apps/extension/src/youtube/shorts-swipe-coordinator.js"
    );
    const { createOverviewCoordinator } = await import("../../apps/extension/src/reader/overview-coordinator.js");
    const {
      createChromeTranslatorResolution,
      createIndexTranslateResolution,
      isFreeSubtitleTranslateProvider
    } = await import("../../apps/extension/src/ai/subtitle-translate-config.js");

    expect(isFreeSubtitleTranslateProvider(createChromeTranslatorResolution())).toBe(true);
    expect(isFreeSubtitleTranslateProvider(createIndexTranslateResolution())).toBe(true);
    expect(
      isFreeSubtitleTranslateProvider({
        presetId: "deepseek",
        provider: {
          id: "prov-paid",
          presetId: "deepseek",
          name: "DeepSeek",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          models: ["deepseek-chat"],
          enabled: true,
          hasSavedKey: true
        }
      })
    ).toBe(false);

    let currentVideoId = SHORT_A;
    const inflightForC = deferred<OverviewAnalysis>();
    const signals: AbortSignal[] = [];
    const calledVideos: string[] = [];
    const runOverviewAnalysis = vi.fn(
      ({ context, signal }: { context: { bvid: string }; signal?: AbortSignal }) => {
        calledVideos.push(context.bvid);
        if (signal) signals.push(signal);
        return context.bvid === SHORT_C ? inflightForC.promise : Promise.resolve(SAMPLE_ANALYSIS);
      }
    );

    const swipeCoordinator = createShortsSwipeCoordinator({
      isShortsSurface: () => true,
      getCurrentVideoId: () => currentVideoId
    });

    const cachedByVideo = new Map<string, OverviewAnalysis>();
    const overviewCoordinator = createOverviewCoordinator({
      getClip: () => ({
        site: "youtube",
        bvid: currentVideoId,
        cid: "yt",
        aid: "",
        title: `Short ${currentVideoId}`,
        author: "Creator",
        description: "",
        hotComments: [],
        videoDuration: 30,
        selectedSubtitleLang: "中文",
        selectedSubtitleId: "track-1",
        selectedSubtitleUrl: `https://timedtext.test/${currentVideoId}`,
        subtitleBody: SAMPLE_BODY,
        chapters: [] as ChapterItem[]
      }),
      isReadingViewOpen: () => true,
      resolveProvider: async () => PAID_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async (ctx: { bvid: string }) => cachedByVideo.get(ctx.bvid) ?? null
        }) as unknown as Promise<typeof import("../../apps/extension/src/ai/analysis.js")>,
      shortsCoordinator: swipeCoordinator,
      now: () => Date.now(),
      setInterval: ((cb: () => void, ms?: number) => setInterval(cb, ms)) as typeof setInterval,
      clearInterval: ((id: ReturnType<typeof setInterval>) => clearInterval(id)) as typeof clearInterval,
      confirm: vi.fn(async () => true),
      registerUiActions: vi.fn()
    });

    const sigA = swipeCoordinator.onVideoSwitch(SHORT_A);
    void overviewCoordinator.trigger();
    await vi.advanceTimersByTimeAsync(300);
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    currentVideoId = SHORT_B;
    setTestUrl(`https://www.youtube.com/shorts/${SHORT_B}`);
    const sigB = swipeCoordinator.onVideoSwitch(SHORT_B);
    expect(sigA.aborted).toBe(true);
    void overviewCoordinator.trigger();
    await vi.advanceTimersByTimeAsync(400);
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    currentVideoId = SHORT_C;
    setTestUrl(`https://www.youtube.com/shorts/${SHORT_C}`);
    swipeCoordinator.onVideoSwitch(SHORT_C);
    expect(sigB.aborted).toBe(true);
    void overviewCoordinator.trigger();

    await vi.advanceTimersByTimeAsync(SHORTS_PAID_DWELL_MS - 100);
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(150);
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(calledVideos).toEqual([SHORT_C]);
    expect(signals[0]?.aborted).toBe(false);

    swipeCoordinator.onVideoSwitch(SHORT_A);
    expect(signals[0]?.aborted).toBe(true);

    cachedByVideo.set(SHORT_A, SAMPLE_ANALYSIS);
    currentVideoId = SHORT_A;
    setTestUrl(`https://www.youtube.com/shorts/${SHORT_A}`);
    await overviewCoordinator.trigger();
    expect(overviewCoordinator.getSnapshot().phase).toBe("ready");
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);

    currentVideoId = SHORT_B;
    setTestUrl(`https://www.youtube.com/shorts/${SHORT_B}`);
    swipeCoordinator.onVideoSwitch(SHORT_B);
    await overviewCoordinator.trigger({ manual: true });
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(2);
    expect(calledVideos).toEqual([SHORT_C, SHORT_B]);
  });

  it("Shorts 聊天未发送草稿按 videoId 内存隔离：A -> B 清空，B -> A 恢复，发送后清空且不写入 chrome.storage", async () => {
    const { createShortsSwipeCoordinator } = await import(
      "../../apps/extension/src/youtube/shorts-swipe-coordinator.js"
    );
    const syncSetSpy = chrome.storage.sync.set as unknown as ReturnType<typeof vi.fn>;
    const localSetSpy = chrome.storage.local.set as unknown as ReturnType<typeof vi.fn>;
    syncSetSpy.mockClear();
    localSetSpy.mockClear();

    const coordinator = createShortsSwipeCoordinator({ maxDraftEntries: 2 });
    coordinator.saveDraft(SHORT_A, "这条短视频的第三秒讲了什么？");
    expect(coordinator.loadDraft(SHORT_B)).toBe("");
    expect(coordinator.loadDraft(SHORT_A)).toBe("这条短视频的第三秒讲了什么？");

    coordinator.saveDraft(SHORT_B, "草稿 B");
    coordinator.saveDraft(SHORT_C, "草稿 C");
    expect(coordinator.loadDraft(SHORT_A)).toBe("");
    expect(coordinator.loadDraft(SHORT_B)).toBe("草稿 B");
    expect(coordinator.loadDraft(SHORT_C)).toBe("草稿 C");

    coordinator.clearDraft(SHORT_B);
    expect(coordinator.loadDraft(SHORT_B)).toBe("");
    expect(syncSetSpy).not.toHaveBeenCalled();
    expect(localSetSpy).not.toHaveBeenCalled();
  });

  it("Shorts 快照缺失 commentsContinuation 时经 youtubei/v1/next 兜底提取热评，且 watch/shorts/live 共享同一 yt~<videoId> 缓存键", async () => {
    const { resolveVideoStorageKey, extractYoutubeVideoId } = await import("../../apps/extension/src/shared/site.js");
    const { fetchYoutubeHotCommentsResult } = await import("../../apps/extension/src/youtube/gateway.js");
    const {
      setYoutubeMainWorldReaderForTests,
      setYoutubeSameOriginFetchForTests
    } = await import("../../apps/extension/src/youtube/main-world-bridge.js");

    const watchId = extractYoutubeVideoId(`https://www.youtube.com/watch?v=${LIVE_ID}`);
    const shortsId = extractYoutubeVideoId(`https://www.youtube.com/shorts/${LIVE_ID}`);
    const liveId = extractYoutubeVideoId(`https://www.youtube.com/live/${LIVE_ID}`);
    expect(watchId).toBe(LIVE_ID);
    expect(shortsId).toBe(LIVE_ID);
    expect(liveId).toBe(LIVE_ID);
    expect(resolveVideoStorageKey("youtube", shortsId)).toEqual({
      site: "youtube",
      bvid: `yt~${LIVE_ID}`,
      cid: "yt"
    });
    expect(resolveVideoStorageKey("youtube", liveId)).toEqual({
      site: "youtube",
      bvid: `yt~${LIVE_ID}`,
      cid: "yt"
    });

    setYoutubeMainWorldReaderForTests(async () => ({
      videoId: LIVE_ID,
      title: "Shorts Clip",
      author: "Creator",
      description: "",
      duration: 40,
      publishDate: "2026-01-01",
      isLiveContent: false,
      isLiveNow: false,
      captionTracks: [],
      chapters: [],
      innertubeContext: { client: { clientName: "WEB", clientVersion: "2.2026" } },
      innertubeApiKey: "test-key",
      transcriptParams: "",
      commentsContinuation: "",
      commentsDisabled: false,
      observedTimedtextUrls: []
    }));

    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    setYoutubeSameOriginFetchForTests(async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      requests.push({ url, body });
      const data =
        body.continuation === "CONT_FROM_NEXT"
          ? {
              onResponseReceivedEndpoints: [
                {
                  reloadContinuationItemsCommand: {
                    slot: "RELOAD_CONTINUATION_SLOT_BODY",
                    continuationItems: [
                      {
                        commentThreadRenderer: {
                          commentViewModel: {
                            commentViewModel: { commentKey: "c1" }
                          }
                        }
                      }
                    ]
                  }
                }
              ],
              frameworkUpdates: {
                entityBatchUpdate: {
                  mutations: [
                    {
                      payload: {
                        commentEntityPayload: {
                          key: "c1",
                          properties: { content: { content: "这条 Shorts 节奏很稳" } },
                          author: { displayName: "ShortsFan" },
                          toolbar: { likeCountLiked: "1.2K" }
                        }
                      }
                    }
                  ]
                }
              }
            }
          : {
              engagementPanels: [
                {
                  engagementPanelSectionListRenderer: {
                    panelIdentifier: "engagement-panel-comments-section",
                    content: {
                      sectionListRenderer: {
                        contents: [
                          {
                            itemSectionRenderer: {
                              contents: [
                                {
                                  continuationItemRenderer: {
                                    continuationEndpoint: {
                                      continuationCommand: { token: "CONT_FROM_NEXT" }
                                    }
                                  }
                                }
                              ]
                            }
                          }
                        ]
                      }
                    }
                  }
                }
              ]
            };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(data),
        json: async () => data
      };
    });

    const result = await fetchYoutubeHotCommentsResult(20, { videoId: LIVE_ID });

    expect(result.status).toBe("present");
    expect(result.comments).toEqual([
      { uname: "ShortsFan", like: 1200, message: "这条 Shorts 节奏很稳" }
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.body.videoId).toBe(LIVE_ID);
    expect(requests[1]?.body.continuation).toBe("CONT_FROM_NEXT");
  });

  it("/live/<id> 三态分流：live-replay 放行 VOD 与自动展开，live-now 与 upcoming 静默抑制自动展开与按钮挂载并给出统一受限提示", async () => {
    const liveUrl = `https://www.youtube.com/live/${LIVE_ID}`;
    setTestUrl(liveUrl);

    const {
      resolveYoutubeBroadcastPhase,
      isYoutubeBroadcastRestricted,
      YOUTUBE_BROADCAST_RESTRICTED_MESSAGE
    } = await import("../../apps/extension/src/youtube/broadcast-phase.js");
    const { isYoutubeAutoOpenEligible } = await import("../../apps/extension/src/shared/site.js");
    const { state } = await import("../../apps/extension/src/core/state.js");
    const { injectScriptButton, removeScriptButton } = await import("../../apps/extension/src/ui/script-button.js");
    const { startPlayerAiQuickAction, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { startPlayerControlBar, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    const replayPhase = resolveYoutubeBroadcastPhase({
      isLiveContent: true,
      isLiveNow: false,
      liveBroadcastEndTimestamp: "2026-01-01T12:00:00Z",
      hasVodStream: true
    });
    const liveNowPhase = resolveYoutubeBroadcastPhase({
      isLiveContent: true,
      isLiveNow: true
    });
    const upcomingPhase = resolveYoutubeBroadcastPhase({
      isLiveContent: true,
      isLiveNow: false,
      isUpcoming: true,
      playabilityStatus: "LIVE_STREAM_OFFLINE"
    });

    expect(replayPhase).toBe("live-replay");
    expect(liveNowPhase).toBe("live-now");
    expect(upcomingPhase).toBe("upcoming");
    expect(isYoutubeBroadcastRestricted(replayPhase)).toBe(false);
    expect(isYoutubeBroadcastRestricted(liveNowPhase)).toBe(true);
    expect(isYoutubeBroadcastRestricted(upcomingPhase)).toBe(true);
    expect(isYoutubeAutoOpenEligible(liveUrl, replayPhase)).toBe(true);
    expect(isYoutubeAutoOpenEligible(liveUrl, liveNowPhase)).toBe(false);
    expect(isYoutubeAutoOpenEligible(liveUrl, upcomingPhase)).toBe(false);
    expect(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE).toBe("当前直播尚未结束或尚未开播，暂不支持文摘");

    document.body.innerHTML = `
      <ytd-watch-flexy>
        <div id="movie_player"><video class="html5-main-video"></video></div>
        <div id="actions"><div id="top-level-buttons-computed"></div></div>
      </ytd-watch-flexy>
    `;
    state.clip.setSite("youtube");
    state.clip.setYoutubeBroadcastPhase("live-now");
    state.settings.enablePlayerAiQuickAction = true;

    injectScriptButton();
    expect(document.getElementById("biliscript-script-button")).toBeNull();
    startPlayerAiQuickAction();
    startPlayerControlBar();
    expect(document.getElementById("biliscript-player-interpret-quick-action-wrap")).toBeNull();
    stopPlayerControlBar();
    stopPlayerAiQuickAction();

    state.clip.setYoutubeBroadcastPhase("live-replay");
    injectScriptButton();
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    const sendMessage = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMessage.mockImplementation((message: { type?: string }, callback?: (resp: unknown) => void) => {
      if (message?.type === "youtube-page-snapshot") {
        callback?.({
          ok: true,
          snapshot: {
            videoId: LIVE_ID,
            isLiveContent: true,
            isLiveNow: true,
            captionTracks: [],
            chapters: [],
            observedTimedtextUrls: []
          }
        });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });
    const { handleYoutubeLiveRoute } = await import("../../apps/extension/src/subtitle/fetcher.js");
    const restrictedOnStartup = await handleYoutubeLiveRoute("startup");
    expect(restrictedOnStartup).toBe(true);
    await vi.waitFor(() => expect(document.getElementById("biliscript-script-button")).toBeNull());
    removeScriptButton();
  });

  it("schedulePaidWork 直接切换新 videoId 时清除旧防抖计时器并按 2.5s 触发新视频任务", async () => {
    vi.useFakeTimers();
    const { createShortsSwipeCoordinator, SHORTS_PAID_DWELL_MS } = await import(
      "../../apps/extension/src/youtube/shorts-swipe-coordinator.js"
    );
    const coordinator = createShortsSwipeCoordinator({ isShortsSurface: () => true });
    const started: string[] = [];

    coordinator.schedulePaidWork({
      videoId: SHORT_A,
      manual: false,
      onStart: () => {
        started.push(SHORT_A);
      }
    });
    await vi.advanceTimersByTimeAsync(1000);
    coordinator.schedulePaidWork({
      videoId: SHORT_B,
      manual: false,
      onStart: () => {
        started.push(SHORT_B);
      }
    });

    await vi.advanceTimersByTimeAsync(SHORTS_PAID_DWELL_MS - 100);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(started).toEqual([SHORT_B]);
  });
});
