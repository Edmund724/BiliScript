// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { YOUTUBE_UNIT_CID } from "@biliscript/reader/shared/site";
import type {
  YoutubePageSnapshot,
  YoutubeSameOriginFetch
} from "../../apps/extension/src/youtube/main-world-bridge.js";
import {
  classifySubtitleTrack,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  isMonolingualNativeTracks,
  isPlatformAutoTrack,
  resolveSubtitleTrackOrigin
} from "@biliscript/core/subtitle/selection";
import {
  BILI_AI_TRACK_SUFFIX,
  YOUTUBE_AUTO_TRACK_SUFFIX,
  formatSubtitleTrackOptionLabel,
  resolveSubtitleTrackLabel,
  shouldMarkAiSubtitleTracks
} from "@biliscript/core/subtitle/labels";
import { shouldSegmentTrack } from "@biliscript/core/subtitle/segmentation";
import { trackIdentity } from "@biliscript/core/subtitle/source-key";

let clipState: (typeof import("@biliscript/reader/state/page-state"))["clipState"];
let state: (typeof import("@biliscript/reader/state/page-state"))["state"];
let transitionReaderShell: (typeof import("@biliscript/reader/state/page-state"))["transitionReaderShell"];
let clearYoutubeGatewayCacheForTests: (typeof import("../../apps/extension/src/youtube/gateway.js"))["clearYoutubeGatewayCacheForTests"];
let fetchYoutubeSubtitleBody: (typeof import("../../apps/extension/src/youtube/gateway.js"))["fetchYoutubeSubtitleBody"];
let fetchYoutubeVideoBundle: (typeof import("../../apps/extension/src/youtube/gateway.js"))["fetchYoutubeVideoBundle"];
let getCachedYoutubeSnapshot: (typeof import("../../apps/extension/src/youtube/gateway.js"))["getCachedYoutubeSnapshot"];
let isYoutubeCoarseTranscriptLoaded: (typeof import("../../apps/extension/src/youtube/gateway.js"))["isYoutubeCoarseTranscriptLoaded"];
let readYoutubePageSnapshot: (typeof import("../../apps/extension/src/youtube/main-world-bridge.js"))["readYoutubePageSnapshot"];
let setYoutubeMainWorldReaderForTests: (typeof import("../../apps/extension/src/youtube/main-world-bridge.js"))["setYoutubeMainWorldReaderForTests"];
let setYoutubePotCapturerForTests: (typeof import("../../apps/extension/src/youtube/main-world-bridge.js"))["setYoutubePotCapturerForTests"];
let setYoutubeSameOriginFetchForTests: (typeof import("../../apps/extension/src/youtube/main-world-bridge.js"))["setYoutubeSameOriginFetchForTests"];
let YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE"];
let YoutubeSubtitleError: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["YoutubeSubtitleError"];
let encodeModernYoutubeTranscriptParams: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["encodeModernYoutubeTranscriptParams"];
let fetchYoutubeGetPanelTranscript: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["fetchYoutubeGetPanelTranscript"];
let fetchYoutubeGetTranscript: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["fetchYoutubeGetTranscript"];
let fetchYoutubeSubtitleTrackBody: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["fetchYoutubeSubtitleTrackBody"];
let hasMatchingYoutubeObservedPot: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["hasMatchingYoutubeObservedPot"];
let mapYoutubeCaptionTracks: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["mapYoutubeCaptionTracks"];
let parseYoutubeGetPanelSubtitles: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["parseYoutubeGetPanelSubtitles"];
let parseYoutubeGetTranscriptSubtitles: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["parseYoutubeGetTranscriptSubtitles"];
let parseYoutubeJson3Subtitles: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["parseYoutubeJson3Subtitles"];
let resolveYoutubeTimedtextRequestUrl: (typeof import("../../apps/extension/src/youtube/subtitle-fetcher.js"))["resolveYoutubeTimedtextRequestUrl"];
let configureCommitUi: (typeof import("../../apps/extension/src/subtitle/commit.js"))["configureCommitUi"];
let fetcher: typeof import("../../apps/extension/src/subtitle/fetcher.js");
let loadTrackBody: (typeof import("../../apps/extension/src/subtitle/body.js"))["loadTrackBody"];
let getSubtitleCacheKey: (typeof import("../../apps/extension/src/subtitle/cache.js"))["getSubtitleCacheKey"];
let loadSubtitleFromCache: (typeof import("../../apps/extension/src/subtitle/cache.js"))["loadSubtitleFromCache"];
let isSubtitleInHandOrInFlight: (typeof import("../../apps/extension/src/subtitle/subtitle-in-hand.js"))["isSubtitleInHandOrInFlight"];
let createTranslatedTrackSession: (typeof import("../../apps/extension/src/subtitle/translated-track-session.js"))["createTranslatedTrackSession"];
let ensureAsrSecondarySubtitle: (typeof import("../../apps/extension/src/subtitle/asr-translation.js"))["ensureAsrSecondarySubtitle"];
let YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE: (typeof import("../../apps/extension/src/reader/subtitle/notice.js"))["YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE"];
let resolveNoSubtitleNoticeText: (typeof import("../../apps/extension/src/reader/subtitle/notice.js"))["resolveNoSubtitleNoticeText"];
let showNoSubtitleNotice: (typeof import("../../apps/extension/src/reader/subtitle/notice.js"))["showNoSubtitleNotice"];
let resolveBilingualPickerView: (typeof import("../../apps/extension/src/reader/subtitle/secondary-track.js"))["resolveBilingualPickerView"];
let ids: (typeof import("@biliscript/reader/shared/dom-ids"))["ids"];
let createViewRender: (typeof import("../../apps/extension/src/reader/view-render.js"))["createViewRender"];
let getReadingSubtitlePlaceholderText: (typeof import("../../apps/extension/src/subtitle/core.js"))["getReadingSubtitlePlaceholderText"];
let refreshHotComments: (typeof import("../../apps/extension/src/subtitle/core.js"))["refreshHotComments"];
let downloadSubtitle: (typeof import("../../apps/extension/src/subtitle/ui.js"))["downloadSubtitle"];
let subtitleTranslate: typeof import("../../apps/extension/src/ai/subtitle-translate.js");
let subtitleContext: typeof import("../../apps/extension/src/ai/subtitle-context.js");
let biliGateway: typeof import("../../apps/extension/src/bilibili/gateway.js");

function readYoutubeFixture<T>(name: string): T {
  const fullPath = resolve(process.cwd(), "tests", "fixtures", "youtube", name);
  return JSON.parse(readFileSync(fullPath, "utf8")) as T;
}

interface RawPlayerFixture {
  videoDetails: {
    videoId: string;
    title: string;
    author: string;
    shortDescription: string;
    lengthSeconds: string;
    isLiveContent?: boolean;
    isLive?: boolean;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      publishDate?: string;
      liveBroadcastDetails?: { isLiveNow?: boolean };
    };
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Array<{
        baseUrl: string;
        languageCode: string;
        name: { simpleText?: string; runs?: Array<{ text: string }> };
        kind?: string;
        vssId?: string;
        isTranslatable?: boolean;
      }>;
    };
  };
}

interface RawInitialDataFixture {
  playerOverlays: {
    playerOverlayRenderer: {
      decoratedPlayerBarRenderer: {
        decoratedPlayerBarRenderer: {
          playerBar: {
            multiMarkersPlayerBarRenderer: {
              markersMap: Array<{
                value: {
                  chapters: Array<{
                    chapterRenderer: {
                      title: { simpleText?: string; runs?: Array<{ text: string }> };
                      timeRangeStartMillis: number;
                    };
                  }>;
                };
              }>;
            };
          };
        };
      };
    };
  };
  engagementPanels: Array<{
    engagementPanelSectionListRenderer: {
      content: {
        continuationItemRenderer: {
          continuationEndpoint: {
            getTranscriptEndpoint: { params: string };
          };
        };
      };
    };
  }>;
}

function readFixtureText(nameObj: { simpleText?: string; runs?: Array<{ text: string }> } | undefined): string {
  if (!nameObj) {
    return "";
  }
  if (typeof nameObj.simpleText === "string") {
    return nameObj.simpleText;
  }
  return (nameObj.runs || []).map((run) => run.text).join("");
}

function buildSnapshotFromFixtures(overrides: Partial<YoutubePageSnapshot> = {}): YoutubePageSnapshot {
  const player = readYoutubeFixture<RawPlayerFixture>("player-response.json");
  const initialData = readYoutubeFixture<RawInitialDataFixture>("initial-data.json");
  const rawChapters =
    initialData.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer
      .playerBar.multiMarkersPlayerBarRenderer.markersMap[0].value.chapters;
  const duration = Number(player.videoDetails.lengthSeconds) || 0;
  const captionTracks = (player.captions?.playerCaptionsTracklistRenderer?.captionTracks || []).map((track) => ({
    baseUrl: track.baseUrl,
    languageCode: track.languageCode,
    name: readFixtureText(track.name),
    ...(track.kind ? { kind: track.kind } : {}),
    ...(track.vssId ? { vssId: track.vssId } : {}),
    ...(typeof track.isTranslatable === "boolean" ? { isTranslatable: track.isTranslatable } : {})
  }));
  const chapters = rawChapters.map((item, idx) => {
    const from = Math.floor(item.chapterRenderer.timeRangeStartMillis / 1000);
    const next = rawChapters[idx + 1];
    const to = next
      ? Math.floor(next.chapterRenderer.timeRangeStartMillis / 1000)
      : duration;
    return {
      title: readFixtureText(item.chapterRenderer.title),
      from,
      to
    };
  });

  return {
    videoId: player.videoDetails.videoId,
    title: player.videoDetails.title,
    author: player.videoDetails.author,
    description: player.videoDetails.shortDescription,
    duration,
    publishDate: player.microformat?.playerMicroformatRenderer?.publishDate || "",
    isLiveContent: Boolean(player.videoDetails.isLiveContent),
    isLiveNow: Boolean(player.videoDetails.isLive || player.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow),
    captionTracks,
    chapters,
    innertubeContext: { client: { clientName: "WEB", clientVersion: "2.20260315.01.00" } },
    innertubeApiKey: "AIzaSanitizedTestKey",
    transcriptParams:
      initialData.engagementPanels[0].engagementPanelSectionListRenderer.content
        .continuationItemRenderer.continuationEndpoint.getTranscriptEndpoint.params,
    observedTimedtextUrls: [],
    ...overrides
  };
}

function makeTextFetchResponse(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    json: async () => JSON.parse(body)
  };
}

function makeJsonFetchResponse(payload: unknown, status = 200) {
  const serialized = JSON.stringify(payload);
  return makeTextFetchResponse(serialized, status);
}

function setLocationUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
}

beforeEach(async () => {
  setLocationUrl(NORMAL_PAGE_URL);
  resetModuleState();
  installChromeHost();

  const [
    coreStateMod,
    ytGatewayMod,
    ytBridgeMod,
    ytFetcherMod,
    commitMod,
    fetcherMod,
    bodyMod,
    cacheMod,
    inHandMod,
    sessionMod,
    asrTransMod,
    noticeMod,
    secMod,
    readerStateMod,
    viewRenderMod,
    coreMod,
    uiMod,
    subtitleTranslateMod,
    subtitleContextMod,
    biliGatewayMod
  ] = await Promise.all([
    import("@biliscript/reader/state/page-state"),
    import("../../apps/extension/src/youtube/gateway.js"),
    import("../../apps/extension/src/youtube/main-world-bridge.js"),
    import("../../apps/extension/src/youtube/subtitle-fetcher.js"),
    import("../../apps/extension/src/subtitle/commit.js"),
    import("../../apps/extension/src/subtitle/fetcher.js"),
    import("../../apps/extension/src/subtitle/body.js"),
    import("../../apps/extension/src/subtitle/cache.js"),
    import("../../apps/extension/src/subtitle/subtitle-in-hand.js"),
    import("../../apps/extension/src/subtitle/translated-track-session.js"),
    import("../../apps/extension/src/subtitle/asr-translation.js"),
    import("../../apps/extension/src/reader/subtitle/notice.js"),
    import("../../apps/extension/src/reader/subtitle/secondary-track.js"),
    import("@biliscript/reader/shared/dom-ids"),
    import("../../apps/extension/src/reader/view-render.js"),
    import("../../apps/extension/src/subtitle/core.js"),
    import("../../apps/extension/src/subtitle/ui.js"),
    import("../../apps/extension/src/ai/subtitle-translate.js"),
    import("../../apps/extension/src/ai/subtitle-context.js"),
    import("../../apps/extension/src/bilibili/gateway.js")
  ]);

  ({ clipState, state, transitionReaderShell } = coreStateMod);
  ({
    clearYoutubeGatewayCacheForTests,
    fetchYoutubeSubtitleBody,
    fetchYoutubeVideoBundle,
    getCachedYoutubeSnapshot,
    isYoutubeCoarseTranscriptLoaded
  } = ytGatewayMod);
  ({
    readYoutubePageSnapshot,
    setYoutubeMainWorldReaderForTests,
    setYoutubePotCapturerForTests,
    setYoutubeSameOriginFetchForTests
  } = ytBridgeMod);
  ({
    YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE,
    YoutubeSubtitleError,
    encodeModernYoutubeTranscriptParams,
    fetchYoutubeGetPanelTranscript,
    fetchYoutubeGetTranscript,
    fetchYoutubeSubtitleTrackBody,
    hasMatchingYoutubeObservedPot,
    mapYoutubeCaptionTracks,
    parseYoutubeGetPanelSubtitles,
    parseYoutubeGetTranscriptSubtitles,
    parseYoutubeJson3Subtitles,
    resolveYoutubeTimedtextRequestUrl
  } = ytFetcherMod);
  ({ configureCommitUi } = commitMod);
  fetcher = fetcherMod;
  ({ loadTrackBody } = bodyMod);
  ({ getSubtitleCacheKey, loadSubtitleFromCache } = cacheMod);
  ({ isSubtitleInHandOrInFlight } = inHandMod);
  ({ createTranslatedTrackSession } = sessionMod);
  ({ ensureAsrSecondarySubtitle } = asrTransMod);
  ({ YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE, resolveNoSubtitleNoticeText, showNoSubtitleNotice } =
    noticeMod);
  ({ resolveBilingualPickerView } = secMod);
  ({ ids } = readerStateMod);
  ({ createViewRender } = viewRenderMod);
  ({ getReadingSubtitlePlaceholderText, refreshHotComments } = coreMod);
  ({ downloadSubtitle } = uiMod);
  subtitleTranslate = subtitleTranslateMod;
  subtitleContext = subtitleContextMod;
  biliGateway = biliGatewayMod;

  clearYoutubeGatewayCacheForTests();
  setYoutubeMainWorldReaderForTests(null);
  setYoutubePotCapturerForTests(null);
  setYoutubeSameOriginFetchForTests(null);
  configureCommitUi({ setStatus: (message) => state.ui.setStatusText(message) });
  state.setSettings({ ...DEFAULT_SETTINGS });
});

afterEach(() => {
  setYoutubeMainWorldReaderForTests(null);
  setYoutubeSameOriginFetchForTests(null);
  setLocationUrl(NORMAL_PAGE_URL);
  vi.restoreAllMocks();
});

describe("YouTube 主世界桥接与快照规范化（fixtures）", () => {
  it("读取标准元数据、章节、live 状态，并支持 SPA 换片 videoId 短重试", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const staleSnapshot = buildSnapshotFromFixtures({ videoId: "OLDVID99999", title: "Old Title" });
    const freshSnapshot = buildSnapshotFromFixtures();
    const reader = vi
      .fn<() => Promise<YoutubePageSnapshot>>()
      .mockResolvedValueOnce(staleSnapshot)
      .mockResolvedValueOnce(freshSnapshot);
    setYoutubeMainWorldReaderForTests(reader);

    const resolved = await readYoutubePageSnapshot({ retryDelayMs: 0, maxAttempts: 3 });

    expect(reader).toHaveBeenCalledTimes(2);
    expect(resolved.videoId).toBe("ytDemo01234");
    expect(resolved.title).toBe("YouTube Multisite Subtitle Demo");
    expect(resolved.author).toBe("Demo Channel");
    expect(resolved.duration).toBe(212);
    expect(resolved.publishDate).toBe("2026-03-15");
    expect(resolved.isLiveNow).toBe(false);
    expect(resolved.isLiveReplay).toBe(false);
    expect(resolved.chapters).toEqual([
      { title: "Intro", from: 0, to: 65, source: "youtube-chapters" },
      { title: "Core Pipeline", from: 65, to: 145, source: "youtube-chapters" },
      { title: "Summary", from: 145, to: 212, source: "youtube-chapters" }
    ]);
    expect(resolved.captionTracks.map((t) => t.kind)).toEqual([undefined, undefined, "asr"]);
  });

  it("readYoutubePageSnapshot 默认重试 8 次且对同 videoId 未 hydrate 快照继续等待重试", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const unhydrated: YoutubePageSnapshot = buildSnapshotFromFixtures({
      captionTracks: [],
      chapters: [],
      duration: 0,
      transcriptParams: ""
    });
    const hydrated = buildSnapshotFromFixtures();

    const untilHydratedReader = vi
      .fn<() => Promise<YoutubePageSnapshot>>()
      .mockResolvedValueOnce(unhydrated)
      .mockResolvedValueOnce(hydrated);
    setYoutubeMainWorldReaderForTests(untilHydratedReader);

    const settled = await readYoutubePageSnapshot({ retryDelayMs: 0 });
    expect(untilHydratedReader).toHaveBeenCalledTimes(2);
    expect(settled.duration).toBe(212);
    expect(settled.captionTracks).toHaveLength(3);

    const alwaysUnhydratedReader = vi.fn<() => Promise<YoutubePageSnapshot>>().mockResolvedValue(unhydrated);
    setYoutubeMainWorldReaderForTests(alwaysUnhydratedReader);

    const exhausted = await readYoutubePageSnapshot({ retryDelayMs: 0 });
    expect(alwaysUnhydratedReader).toHaveBeenCalledTimes(8);
    expect(exhausted.videoId).toBe("ytDemo01234");
    expect(exhausted.captionTracks).toEqual([]);
  });

  it("已结束直播回放（isLiveContent=true && isLiveNow=false）放行，直播中（isLiveNow=true）识别标记", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytLive12345");
    const liveFixture = readYoutubeFixture<RawPlayerFixture>("live-stream-player-response.json");

    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({
        videoId: liveFixture.videoDetails.videoId,
        title: liveFixture.videoDetails.title,
        author: liveFixture.videoDetails.author,
        duration: Number(liveFixture.videoDetails.lengthSeconds) || 0,
        isLiveContent: Boolean(liveFixture.videoDetails.isLiveContent),
        isLiveNow: Boolean(
          liveFixture.videoDetails.isLive ||
            liveFixture.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow
        ),
        captionTracks: []
      })
    );
    const liveMeta = await readYoutubePageSnapshot({ retryDelayMs: 0 });
    expect(liveMeta.isLiveContent).toBe(true);
    expect(liveMeta.isLiveNow).toBe(true);
    expect(liveMeta.isLiveReplay).toBe(false);

    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({
        videoId: "ytLive12345",
        isLiveContent: true,
        isLiveNow: false
      })
    );
    const replayMeta = await readYoutubePageSnapshot({ retryDelayMs: 0 });
    expect(replayMeta.isLiveContent).toBe(true);
    expect(replayMeta.isLiveNow).toBe(false);
    expect(replayMeta.isLiveReplay).toBe(true);
  });
});

describe("YouTube 三级字幕采集（timedtext json3 / get_transcript / 失败错误）", () => {
  it("Tier 1：缺 pot 时从匹配当前视频的 observedTimedtextUrls 补齐，并解析 events/segs 为 { from, to, content, words? }", async () => {
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const fetchMock = vi.fn<YoutubeSameOriginFetch>(async () => makeJsonFetchResponse(json3Fixture));
    const snapshot = buildSnapshotFromFixtures({
      observedTimedtextUrls: [
        "https://www.youtube.com/api/timedtext?v=OTHERVIDEO1&lang=en&pot=WRONG_POT",
        "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&pot=VALID_YT_POT"
      ]
    });

    const result = await fetchYoutubeSubtitleTrackBody({
      trackUrl: snapshot.captionTracks[2].baseUrl,
      videoId: snapshot.videoId,
      languageCode: "en",
      snapshot,
      fetchFn: fetchMock
    });

    expect(result.tier).toBe("timedtext");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(requestedUrl.searchParams.get("fmt")).toBe("json3");
    expect(requestedUrl.searchParams.get("pot")).toBe("VALID_YT_POT");

    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      from: 1.2,
      to: 3.4,
      content: "Hello everyone welcome back"
    });
    expect(result.items[0].words).toEqual([
      { word: "Hello", startMs: 1200, endMs: 1600, start: 1.2, end: 1.6 },
      { word: "everyone", startMs: 1600, endMs: 2100, start: 1.6, end: 2.1 },
      { word: "welcome", startMs: 2100, endMs: 2700, start: 2.1, end: 2.7 },
      { word: "back", startMs: 2700, endMs: 3400, start: 2.7, end: 3.4 }
    ]);
    expect(result.items[2]).toEqual({ from: 6.5, to: 8, content: "[Music]" });
  });

  it("Tier 2：timedtext 返回空正文时默认优先同源 POST /youtubei/v1/get_panel（零副作用主路）并对齐毫秒时间轴", async () => {
    expect(encodeModernYoutubeTranscriptParams("aircAruvnKk")).toBe("qgkPCgthaXJjQXJ1dm5LaxgB");
    expect(encodeModernYoutubeTranscriptParams("zjkBMFhNj_g")).toBe("qgkPCgt6amtCTUZoTmpfZxgB");
    expect(encodeModernYoutubeTranscriptParams("jNQXAC9IVRw")).toBe("qgkPCgtqTlFYQUM5SVZSdxgB");

    const getPanelFixture = {
      content: {
        engagementPanelSectionListRenderer: {
          content: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        macroMarkersPanelItemViewModel: {
                          item: { timelineChapterViewModel: { title: "Intro", timestamp: "0:00" } }
                        }
                      },
                      {
                        macroMarkersPanelItemViewModel: {
                          item: {
                            timelineItemViewModel: {
                              timestamp: "0:04",
                              contentItems: [
                                {
                                  transcriptSegmentViewModel: {
                                    simpleText: "Hello everyone welcome back",
                                    timestamp: "0:04"
                                  }
                                }
                              ]
                            }
                          },
                          onTap: { innertubeCommand: { watchEndpoint: { startTimeSeconds: 4 } } }
                        }
                      },
                      {
                        macroMarkersPanelItemViewModel: {
                          item: {
                            timelineItemViewModel: {
                              timestamp: "0:10",
                              contentItems: [
                                {
                                  transcriptSegmentViewModel: {
                                    simpleText: "today we test get_panel transcript",
                                    timestamp: "0:10"
                                  }
                                }
                              ]
                            }
                          },
                          onTap: { innertubeCommand: { watchEndpoint: { startTimeSeconds: 10 } } }
                        }
                      }
                    ]
                  }
                }
              ]
            }
          }
        }
      },
      frameworkUpdates: {
        entityBatchUpdate: {
          mutations: [
            {
              payload: {
                timedMarkersListSyncEntity: {
                  timedListData: {
                    sections: [
                      {
                        timedSyncDataList: [
                          { videoTimeMs: "0", syncItemId: "chapter_0" },
                          { videoTimeMs: "4000", endTimeMs: "10680", syncItemId: "seg_1" },
                          { videoTimeMs: "10000", endTimeMs: "18949", syncItemId: "seg_2" }
                        ]
                      }
                    ]
                  }
                }
              }
            }
          ]
        }
      }
    };

    const snapshot = buildSnapshotFromFixtures({
      modernTranscriptParams: "qgkPCgt5dERlbW8wMTIzNBgB"
    });
    const capturePot = vi.fn(async () => []);
    const fetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(getPanelFixture, 200));

    const result = await fetchYoutubeSubtitleTrackBody({
      trackUrl: `${snapshot.captionTracks[0].baseUrl}&exp=xpe`,
      videoId: snapshot.videoId,
      languageCode: "en",
      snapshot,
      capturePot,
      fetchFn: fetchMock
    });

    expect(result.tier).toBe("get_panel");
    expect(capturePot).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [postUrl, postInit] = fetchMock.mock.calls[1];
    expect(postUrl).toBe(
      `https://www.youtube.com/youtubei/v1/get_panel?key=${encodeURIComponent(snapshot.innertubeApiKey)}`
    );
    expect(postInit?.method).toBe("POST");
    const parsedBody = JSON.parse(String(postInit?.body || "{}")) as {
      context: { client: { clientName: string; hl?: string } };
      panelId: string;
      params: string;
    };
    expect(parsedBody.context.client.clientName).toBe("WEB");
    expect(parsedBody.context.client.hl).toBe("en");
    expect(parsedBody.panelId).toBe("PAmodern_transcript_view");
    expect(parsedBody.params).toBe("qgkPCgt5dERlbW8wMTIzNBgB");
    expect(result.items).toEqual([
      { from: 4, to: 10.68, content: "Hello everyone welcome back" },
      { from: 10, to: 18.949, content: "today we test get_panel transcript" }
    ]);
    expect(parseYoutubeGetPanelSubtitles({})).toEqual([]);
  });

  it("Tier 2 兼容回落：get_panel 不可得时同源回退至 /youtubei/v1/get_transcript 解析 cueGroups", async () => {
    const transcriptFixture = readYoutubeFixture<unknown>("get-transcript.json");
    const snapshot = buildSnapshotFromFixtures();
    const fetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 400))
      .mockResolvedValueOnce(makeJsonFetchResponse(transcriptFixture, 200));

    const result = await fetchYoutubeSubtitleTrackBody({
      trackUrl: `${snapshot.captionTracks[0].baseUrl}&exp=xpe`,
      videoId: snapshot.videoId,
      languageCode: "en",
      snapshot,
      fetchFn: fetchMock
    });

    expect(result.tier).toBe("get_transcript");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [postUrl, postInit] = fetchMock.mock.calls[2];
    expect(postUrl).toBe(
      `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(snapshot.innertubeApiKey)}`
    );
    expect(postInit?.method).toBe("POST");
    const parsedBody = JSON.parse(String(postInit?.body || "{}")) as {
      context: { client: { clientName: string } };
      params: string;
    };
    expect(parsedBody.context.client.clientName).toBe("WEB");
    expect(parsedBody.params).toBe(snapshot.transcriptParams);
    expect(result.items).toEqual([
      { from: 1.2, to: 3.4, content: "Hello everyone welcome back" },
      { from: 3.6, to: 6, content: "today we test fallback transcript" },
      { from: 180, to: 200, content: "thanks for watching" }
    ]);
  });

  it("方案 B 按需增强：preferTimedtextPot=true 静默取 pot 后精确拉取 json3 并缓存复用，未起播跳过时平滑回落 get_panel", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const getPanelFixture = {
      content: {
        engagementPanelSectionListRenderer: {
          content: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        macroMarkersPanelItemViewModel: {
                          item: {
                            timelineItemViewModel: {
                              timestamp: "0:01",
                              contentItems: [
                                { transcriptSegmentViewModel: { simpleText: "Coarse panel cue", timestamp: "0:01" } }
                              ]
                            }
                          },
                          onTap: { innertubeCommand: { watchEndpoint: { startTimeSeconds: 1 } } }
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
    };
    const baseSnapshot = buildSnapshotFromFixtures({ observedTimedtextUrls: [] });
    setYoutubeMainWorldReaderForTests(vi.fn(async () => baseSnapshot));
    const potCapturer = vi.fn<
      (opts: { expectedVideoId?: string; languageCode?: string; kind?: string }) => Promise<string[]>
    >();
    setYoutubePotCapturerForTests(potCapturer);

    const fetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(getPanelFixture, 200))
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(getPanelFixture, 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(json3Fixture, 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(json3Fixture, 200));
    setYoutubeSameOriginFetchForTests(fetchMock);

    await fetchYoutubeVideoBundle("ytDemo01234", { retryDelayMs: 0 });
    const defaultItems = await fetchYoutubeSubtitleBody({
      videoId: "ytDemo01234",
      trackUrl: baseSnapshot.captionTracks[0].baseUrl,
      lang: "en"
    });
    expect(defaultItems).toHaveLength(1);
    expect(potCapturer).not.toHaveBeenCalled();
    expect(isYoutubeCoarseTranscriptLoaded("ytDemo01234", baseSnapshot.captionTracks[0].baseUrl)).toBe(true);

    potCapturer.mockResolvedValueOnce([]);
    const unstartedSwitchItems = await fetchYoutubeSubtitleBody({
      videoId: "ytDemo01234",
      trackUrl: baseSnapshot.captionTracks[1].baseUrl,
      lang: "中文（简体）",
      preferTimedtextPot: true
    });
    expect(unstartedSwitchItems).toHaveLength(1);
    expect(potCapturer).toHaveBeenCalledTimes(1);
    expect(potCapturer).toHaveBeenLastCalledWith({
      expectedVideoId: "ytDemo01234",
      languageCode: "zh-Hans",
      kind: ""
    });
    const unstartedPanelReqBody = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body || "{}"));
    expect(unstartedPanelReqBody?.context?.client?.hl).toBe("zh-Hans");

    potCapturer.mockResolvedValueOnce([
      "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=zh-Hans&pot=ACTIVE_CAPTURED_POT&potc=1&c=WEB"
    ]);
    const exactSwitchItems = await fetchYoutubeSubtitleBody({
      videoId: "ytDemo01234",
      trackUrl: baseSnapshot.captionTracks[1].baseUrl,
      lang: "中文（简体）",
      preferTimedtextPot: true
    });
    expect(exactSwitchItems).toHaveLength(4);
    expect(potCapturer).toHaveBeenCalledTimes(2);
    expect(isYoutubeCoarseTranscriptLoaded("ytDemo01234", baseSnapshot.captionTracks[1].baseUrl)).toBe(false);
    expect(new URL(fetchMock.mock.calls[4][0]).searchParams.get("pot")).toBe("ACTIVE_CAPTURED_POT");

    const reusedPotItems = await fetchYoutubeSubtitleBody({
      videoId: "ytDemo01234",
      trackUrl: baseSnapshot.captionTracks[0].baseUrl,
      lang: "en",
      preferTimedtextPot: true
    });
    expect(reusedPotItems).toHaveLength(4);
    expect(potCapturer).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[5][0]).searchParams.get("pot")).toBe("ACTIVE_CAPTURED_POT");
    expect(isYoutubeCoarseTranscriptLoaded("ytDemo01234", baseSnapshot.captionTracks[0].baseUrl)).toBe(false);
  });

  it("严禁伪装 ANDROID / IOS / MWEB InnerTube 客户端", async () => {
    const snapshot = buildSnapshotFromFixtures({
      innertubeContext: { client: { clientName: "ANDROID", clientVersion: "19.01.1" } }
    });
    const fetchMock = vi.fn(async () => makeTextFetchResponse("", 200));

    await expect(
      fetchYoutubeSubtitleTrackBody({
        trackUrl: snapshot.captionTracks[0].baseUrl,
        videoId: snapshot.videoId,
        snapshot,
        fetchFn: fetchMock
      })
    ).rejects.toMatchObject({
      code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(
      fetchYoutubeGetPanelTranscript({
        innertubeContext: { client: { clientName: "IOS", clientVersion: "19.01.1" } },
        videoId: "ytDemo01234",
        fetchFn: fetchMock
      })
    ).rejects.toMatchObject({
      code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("Tier 3：timedtext、get_panel 与 get_transcript 全路径均不可得时抛出清晰 YOUTUBE_CAPTIONS_UNAVAILABLE 错误", async () => {
    const snapshot = buildSnapshotFromFixtures();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500));

    await expect(
      fetchYoutubeSubtitleTrackBody({
        trackUrl: snapshot.captionTracks[0].baseUrl,
        videoId: snapshot.videoId,
        snapshot,
        fetchFn: fetchMock
      })
    ).rejects.toBeInstanceOf(YoutubeSubtitleError);

    expect(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: snapshot.captionTracks[0].baseUrl,
        videoId: snapshot.videoId
      })
    ).toContain("fmt=json3");
    expect(parseYoutubeJson3Subtitles({})).toEqual([]);
    expect(parseYoutubeGetTranscriptSubtitles({})).toEqual([]);
  });

  it("resolveYoutubeTimedtextRequestUrl 复用同源 observedTimedtextUrls 全量参数、跨语言兜底并拒绝非 WEB 客户端", () => {
    const snapshot = buildSnapshotFromFixtures();
    const asrTrackUrl = snapshot.captionTracks[2].baseUrl;
    const zhTrackUrl = snapshot.captionTracks[1].baseUrl;
    const manualEnTrackUrl = snapshot.captionTracks[0].baseUrl;

    const exactMatchedUrl = new URL(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: asrTrackUrl,
        videoId: snapshot.videoId,
        languageCode: "EN",
        observedTimedtextUrls: [
          "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&kind=asr&pot=EXACT_POT&potc=1&c=WEB&cver=2.20261123.00.00&opi=999&fmt=srv3"
        ]
      })
    );
    expect(exactMatchedUrl.searchParams.get("fmt")).toBe("json3");
    expect(exactMatchedUrl.searchParams.get("pot")).toBe("EXACT_POT");
    expect(exactMatchedUrl.searchParams.get("potc")).toBe("1");
    expect(exactMatchedUrl.searchParams.get("c")).toBe("WEB");
    expect(exactMatchedUrl.searchParams.get("cver")).toBe("2.20261123.00.00");
    expect(exactMatchedUrl.searchParams.get("opi")).toBe("999");

    const crossLangFallbackUrl = new URL(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: zhTrackUrl,
        videoId: snapshot.videoId,
        languageCode: "zh-Hans",
        observedTimedtextUrls: [
          "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&kind=asr&pot=CROSS_POT&c=WEB&cver=2.20261123.00.00"
        ]
      })
    );
    expect(crossLangFallbackUrl.searchParams.get("lang")).toBe("zh-Hans");
    expect(crossLangFallbackUrl.searchParams.get("kind")).toBeNull();
    expect(crossLangFallbackUrl.searchParams.get("fmt")).toBe("json3");
    expect(crossLangFallbackUrl.searchParams.get("pot")).toBe("CROSS_POT");
    expect(crossLangFallbackUrl.searchParams.get("potc")).toBe("1");
    expect(crossLangFallbackUrl.searchParams.get("c")).toBe("WEB");
    expect(crossLangFallbackUrl.searchParams.get("cver")).toBe("2.20261123.00.00");

    const nonWebObserved = [
      "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&pot=ANDROID_POT&potc=1&c=ANDROID&cver=19.01.1"
    ];
    expect(hasMatchingYoutubeObservedPot(nonWebObserved, snapshot.videoId, "en")).toBe(false);
    const rejectedUrl = new URL(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: manualEnTrackUrl,
        videoId: snapshot.videoId,
        languageCode: "en",
        observedTimedtextUrls: nonWebObserved
      })
    );
    expect(rejectedUrl.searchParams.get("fmt")).toBe("json3");
    expect(rejectedUrl.searchParams.get("pot")).toBeNull();
    expect(rejectedUrl.searchParams.get("potc")).toBeNull();
    expect(rejectedUrl.searchParams.get("c")).toBeNull();
  });

  it("get_transcript 请求体与请求头同时携带 WEB 上下文及标准请求头，且继续拒绝 ANDROID / IOS / MWEB", async () => {
    const transcriptFixture = readYoutubeFixture<unknown>("get-transcript.json");
    const fetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeJsonFetchResponse(transcriptFixture, 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(transcriptFixture, 200));

    const webContextWithVisitor = {
      client: {
        clientName: "WEB",
        clientVersion: "2.20260315.01.00",
        visitorData: "Cgt2aXNpdG9yMTIz%3D"
      }
    };

    const fullRes = await fetchYoutubeGetTranscript({
      innertubeContext: webContextWithVisitor,
      innertubeApiKey: "AIzaSanitizedTestKey",
      transcriptParams: "PARAMS_WITH_HEADERS",
      fetchFn: fetchMock
    });

    expect(fullRes.items).toHaveLength(3);
    const [fullUrl, fullInit] = fetchMock.mock.calls[0];
    expect(fullUrl).toBe(
      "https://www.youtube.com/youtubei/v1/get_transcript?key=AIzaSanitizedTestKey"
    );
    expect(fullInit?.headers).toEqual({
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": "1",
      "X-Origin": "https://www.youtube.com",
      "X-Youtube-Client-Version": "2.20260315.01.00",
      "X-Goog-Visitor-Id": "Cgt2aXNpdG9yMTIz%3D"
    });
    expect(JSON.parse(String(fullInit?.body || "{}"))).toEqual({
      context: webContextWithVisitor,
      params: "PARAMS_WITH_HEADERS"
    });

    const minimalWebContext = {
      client: {
        clientName: "WEB",
        clientVersion: "   "
      }
    };
    await fetchYoutubeGetTranscript({
      innertubeContext: minimalWebContext,
      innertubeApiKey: "AIzaSanitizedTestKey",
      transcriptParams: "PARAMS_MINIMAL",
      fetchFn: fetchMock
    });
    const [, minimalInit] = fetchMock.mock.calls[1];
    expect(minimalInit?.headers).toEqual({
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": "1",
      "X-Origin": "https://www.youtube.com"
    });

    const rejectedFetchMock = vi.fn<YoutubeSameOriginFetch>();
    await expect(
      fetchYoutubeGetTranscript({
        innertubeContext: { client: { clientName: "ANDROID", clientVersion: "19.01.1" } },
        transcriptParams: "PARAMS_DISALLOWED",
        fetchFn: rejectedFetchMock
      })
    ).rejects.toMatchObject({ code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE });
    await expect(
      fetchYoutubeGetTranscript({
        innertubeContext: { client: { clientName: "IOS", clientVersion: "19.01.1" } },
        transcriptParams: "PARAMS_DISALLOWED",
        fetchFn: rejectedFetchMock
      })
    ).rejects.toMatchObject({ code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE });
    await expect(
      fetchYoutubeGetTranscript({
        innertubeContext: { client: { clientName: "MWEB", clientVersion: "2.20260315.01.00" } },
        transcriptParams: "PARAMS_DISALLOWED",
        fetchFn: rejectedFetchMock
      })
    ).rejects.toMatchObject({ code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE });
    expect(rejectedFetchMock).not.toHaveBeenCalled();
  });

  it("首次快照无 pot 失败后，第二次快照包含新 pot 时点击重试即可命中 Tier 1 timedtext 成功", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const baseSnapshot = buildSnapshotFromFixtures({
      captionTracks: [buildSnapshotFromFixtures().captionTracks[0]]
    });
    const snapshotWithoutPot: YoutubePageSnapshot = {
      ...baseSnapshot,
      observedTimedtextUrls: [
        "https://www.youtube.com/api/timedtext?v=OTHERVIDEO1&lang=en&pot=WRONG_VIDEO_POT"
      ]
    };
    const snapshotWithPot: YoutubePageSnapshot = {
      ...baseSnapshot,
      observedTimedtextUrls: [
        "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&pot=NEW_RETRY_POT"
      ]
    };

    const reader = vi.fn<() => Promise<YoutubePageSnapshot>>().mockResolvedValue(snapshotWithoutPot);
    setYoutubeMainWorldReaderForTests(reader);
    setYoutubePotCapturerForTests(vi.fn(async () => []));

    const fetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500))
      .mockResolvedValueOnce(makeJsonFetchResponse(json3Fixture, 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(json3Fixture, 200));
    setYoutubeSameOriginFetchForTests(fetchMock);

    await fetchYoutubeVideoBundle("ytDemo01234", { retryDelayMs: 0 });
    await expect(
      fetchYoutubeSubtitleBody({
        videoId: "ytDemo01234",
        trackUrl: baseSnapshot.captionTracks[0].baseUrl,
        lang: "en"
      })
    ).rejects.toMatchObject({ code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE });
    expect(getCachedYoutubeSnapshot("ytDemo01234")?.observedTimedtextUrls).toEqual(
      snapshotWithoutPot.observedTimedtextUrls
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);

    reader.mockResolvedValue(snapshotWithPot);
    const readerCallsBeforeRetry = reader.mock.calls.length;

    const retryItems = await fetchYoutubeSubtitleBody({
      videoId: "ytDemo01234",
      trackUrl: baseSnapshot.captionTracks[0].baseUrl,
      lang: "en"
    });

    expect(retryItems).toHaveLength(4);
    expect(reader.mock.calls.length).toBeGreaterThan(readerCallsBeforeRetry);
    expect(getCachedYoutubeSnapshot("ytDemo01234")?.observedTimedtextUrls).toEqual(
      snapshotWithPot.observedTimedtextUrls
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const retryRequestUrl = new URL(fetchMock.mock.calls[3][0]);
    expect(retryRequestUrl.pathname).toContain("/api/timedtext");
    expect(retryRequestUrl.searchParams.get("pot")).toBe("NEW_RETRY_POT");

    await fetcher.refreshClip({ forceRefresh: true });
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.noSubtitleReason).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const refreshRetryUrl = new URL(fetchMock.mock.calls[4][0]);
    expect(refreshRetryUrl.pathname).toContain("/api/timedtext");
    expect(refreshRetryUrl.searchParams.get("pot")).toBe("NEW_RETRY_POT");
  });
});

describe("YouTube 本地校对与 SRT 轨", () => {
  it("原生轨编辑保存为本地校对副本，刷新后仍加载修改内容", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const snapshot = buildSnapshotFromFixtures();
    setYoutubeMainWorldReaderForTests(async () => snapshot);
    const fetchMock = vi.fn(async () => makeJsonFetchResponse(readYoutubeFixture<unknown>("timedtext-json3.json")));
    setYoutubeSameOriginFetchForTests(fetchMock);
    await fetcher.refreshClip();
    expect(state.clip.subtitleFetchState).toBe("ready");

    const { reviewLocalLine } = await import("../../apps/extension/src/ocr/controls.js");
    const { buildReadingSubtitleItemHtml } = await import("@biliscript/reader/views/batched-render");
    document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
    const view = document.querySelector<HTMLElement>("#biliscript-reading-view")!;
    view.innerHTML = buildReadingSubtitleItemHtml({ ...clipState.subtitleBody[0]!, index: 0 }, false);
    reviewLocalLine(view.querySelector<HTMLElement>("[data-edit-subtitle]")!);
    const input = view.querySelector("textarea")!;
    input.value = "Edited YouTube line";
    view.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await vi.waitFor(() => expect(clipState.rawSubtitleBody[0]?.content).toBe("Edited YouTube line"));
    expect(clipState.selectedSubtitleId.startsWith("manual-")).toBe(true);
    expect(clipState.subtitles.some(track => track.origin === "youtube")).toBe(true);

    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.selectedSubtitleId.startsWith("manual-")).toBe(true);
    expect(clipState.rawSubtitleBody[0]?.content).toBe("Edited YouTube line");
    view.remove();
  });

  it("保存本地 SRT 后刷新仍保留并选中", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const snapshot = buildSnapshotFromFixtures();
    setYoutubeMainWorldReaderForTests(async () => snapshot);
    const fetchMock = vi.fn(async () => makeJsonFetchResponse(readYoutubeFixture<unknown>("timedtext-json3.json")));
    setYoutubeSameOriginFetchForTests(fetchMock);
    await fetcher.refreshClip();
    expect(state.clip.subtitleFetchState).toBe("ready");

    const { saveLocalTrack } = await import("../../apps/extension/src/ocr/tracks.js");
    const body = [{ from: 0, to: 2, content: "Local line" }, { from: 3, to: 5, content: "Second line" }];
    await saveLocalTrack({
      bvid: clipState.bvid,
      cid: clipState.cid,
      origin: "srt",
      body,
      select: true,
      remember: true
    });
    expect(clipState.selectedSubtitleId.startsWith("srt-")).toBe(true);
    expect(clipState.subtitles.filter(track => track.origin === "srt")).toHaveLength(1);

    fetcher.resetClipState();
    await fetcher.refreshClip();
    expect(clipState.subtitles.some(track => track.origin === "youtube")).toBe(true);
    expect(clipState.subtitles.filter(track => track.origin === "srt")).toHaveLength(1);
    expect(clipState.selectedSubtitleId.startsWith("srt-")).toBe(true);
    expect(clipState.rawSubtitleBody).toEqual(body);
  });
});

describe("YouTube 平台自动字幕分类、标签与自动断句", () => {
  it("kind=asr 映射为 youtube-auto（绝不归入扩展 asr），混源标注（YouTube 自动）且紧凑 trigger 保留裸语言名", () => {
    const snapshot = buildSnapshotFromFixtures();
    const mapped = mapYoutubeCaptionTracks(snapshot.captionTracks);
    const manualEn = mapped[0];
    const manualZh = mapped[1];
    const autoEn = mapped[2];

    expect(autoEn).toMatchObject({
      origin: "youtube",
      source: "youtube-auto",
      kind: "asr",
      site: "youtube",
      lan: "en",
      lanDoc: "English"
    });
    expect(autoEn.id.startsWith("asr")).toBe(false);
    expect(resolveSubtitleTrackOrigin(autoEn)).toBe("youtube");
    expect(isAsrSubtitleTrack(autoEn)).toBe(false);
    expect(classifySubtitleTrack(autoEn)).toBe("youtube-auto");
    expect(isPlatformAutoTrack(autoEn)).toBe(true);
    expect(isLoadableNativeTrack(autoEn)).toBe(true);
    expect(classifySubtitleTrack(manualEn)).toBe("manual-cc");
    expect(isPlatformAutoTrack(manualEn)).toBe(false);
    expect(isLoadableNativeTrack(manualZh)).toBe(true);

    expect(shouldMarkAiSubtitleTracks([autoEn])).toBe(false);
    expect(shouldMarkAiSubtitleTracks([manualEn, autoEn])).toBe(true);
    expect(resolveSubtitleTrackLabel(autoEn)).toBe("English");
    expect(formatSubtitleTrackOptionLabel(autoEn, true)).toBe(`English${YOUTUBE_AUTO_TRACK_SUFFIX}`);
    expect(formatSubtitleTrackOptionLabel(manualEn, true)).toBe("English");

    const biliAi = { id: "1", lan: "ai-zh", lanDoc: "中文", subtitleUrl: "https://sub/ai-zh.json" };
    expect(formatSubtitleTrackOptionLabel(biliAi, true)).toBe(`中文${BILI_AI_TRACK_SUFFIX}`);
  });

  it("shouldSegmentTrack 对 youtube-auto 或缺少标点密度的轨道触发自动断句", () => {
    const punctuatedCues = Array.from({ length: 12 }, (_, idx) => ({
      from: idx * 2,
      to: idx * 2 + 1.5,
      content: `Sentence ${idx + 1}.`
    }));
    const unpunctuatedCues = Array.from({ length: 12 }, (_, idx) => ({
      from: idx * 2,
      to: idx * 2 + 1.5,
      content: `word segment ${idx + 1}`
    }));

    expect(
      shouldSegmentTrack({
        strategy: "auto",
        selectedSubtitleId: "yt-auto-a.en",
        trackLan: "en",
        origin: "youtube",
        kind: "asr",
        source: "youtube-auto",
        items: punctuatedCues
      })
    ).toBe(true);
    expect(
      shouldSegmentTrack({
        strategy: "auto",
        selectedSubtitleId: "yt-cc-.en",
        trackLan: "en",
        origin: "youtube",
        source: "youtube-cc",
        items: punctuatedCues
      })
    ).toBe(false);
    expect(
      shouldSegmentTrack({
        strategy: "auto",
        selectedSubtitleId: "yt-cc-.en",
        trackLan: "en",
        origin: "youtube",
        source: "youtube-cc",
        items: unpunctuatedCues
      })
    ).toBe(true);
  });
});

describe("YouTube fetcher / body / core / ui / reader 端到端闭环", () => {
  it("正常抓取写入 raw 11 位 videoId + cid=yt、不触发 B 站热评与 ASR、生成作者元行与导出文件名", async () => {
    const rawUnderscoreId = "_a_b-C12_34";
    setLocationUrl(`https://www.youtube.com/watch?v=${rawUnderscoreId}`);
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const snapshot = buildSnapshotFromFixtures({
      videoId: rawUnderscoreId,
      captionTracks: [buildSnapshotFromFixtures().captionTracks[2]]
    });
    setYoutubeMainWorldReaderForTests(async () => snapshot);
    setYoutubeSameOriginFetchForTests(async () => makeJsonFetchResponse(json3Fixture));
    const hotCommentSpy = vi.spyOn(biliGateway, "fetchHotComments");
    const saveCacheSpy = vi.spyOn(
      await import("../../apps/extension/src/subtitle/cache.js"),
      "saveSubtitleToCache"
    );

    await fetcher.refreshClip();

    expect(state.clip.site).toBe("youtube");
    expect(state.clip.bvid).toBe(rawUnderscoreId);
    expect(state.clip.cid).toBe(YOUTUBE_UNIT_CID);
    expect(state.clip.pageCount).toBe(1);
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(hotCommentSpy).not.toHaveBeenCalled();
    expect(isSubtitleInHandOrInFlight()).toBe(true);
    expect(saveCacheSpy).toHaveBeenCalled();
    const cacheKeyArg = saveCacheSpy.mock.calls[0][0];
    expect(cacheKeyArg).not.toContain("id_asr:");
    expect(state.clip.subtitleBody[0].content).toBe("Hello everyone welcome back today we test youtube captions");

    const metaEl = document.createElement("div");
    metaEl.id = ids.readingMeta;
    const subListEl = document.createElement("div");
    subListEl.id = ids.readingSubtitleList;
    const viewRoot = document.createElement("div");
    viewRoot.id = ids.readingView;
    document.body.append(viewRoot, metaEl, subListEl);

    createViewRender({ sessionProjections: [] }).render();
    expect(metaEl.textContent).toBe("作者：Demo Channel");

    clipState.setTitle("");
    const createElementSpy = vi.spyOn(document, "createElement");
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:test-yt");
    URL.revokeObjectURL = vi.fn();
    try {
      const downloaded = await downloadSubtitle({ format: "srt" });
      expect(downloaded).toBe(true);
      const anchorCall = createElementSpy.mock.results.find(
        (res) => (res.value as HTMLElement | undefined)?.tagName === "A"
      );
      expect((anchorCall?.value as HTMLAnchorElement).download).toContain(`${rawUnderscoreId}.`);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }

    await refreshHotComments({ refreshComments: true });
    expect(state.clip.hotComments).toEqual([]);
  });

  it("loadTrackBody 对普通 YouTube ID 完成缓存命中读写，且回落通用 <video> duration", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const videoEl = document.createElement("video");
    Object.defineProperty(videoEl, "duration", { value: 212, configurable: true });
    document.body.appendChild(videoEl);

    const snapshot = buildSnapshotFromFixtures({
      duration: 0,
      captionTracks: [buildSnapshotFromFixtures().captionTracks[0]]
    });
    setYoutubeMainWorldReaderForTests(async () => snapshot);
    const fetchMock = vi.fn(async () => makeJsonFetchResponse(json3Fixture));
    setYoutubeSameOriginFetchForTests(fetchMock);

    await fetcher.refreshClip();

    expect(state.clip.videoDuration).toBe(212);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cacheKey = getSubtitleCacheKey({
      bvid: "ytDemo01234",
      cid: YOUTUBE_UNIT_CID,
      identity: trackIdentity(
        state.clip.selectedSubtitleId,
        state.clip.selectedSubtitleUrl,
        state.clip.selectedSubtitleLang
      )
    });
    await expect(loadSubtitleFromCache(cacheKey)).resolves.toHaveLength(4);

    const cachedBody = await loadTrackBody({
      site: "youtube",
      bvid: "ytDemo01234",
      cid: YOUTUBE_UNIT_CID,
      videoDuration: 212,
      url: state.clip.selectedSubtitleUrl,
      lang: state.clip.selectedSubtitleLang,
      subtitleId: state.clip.selectedSubtitleId,
      transport: vi.fn()
    });
    expect(cachedBody).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("isLiveNow 直播中中止绑定并报清晰不支持提示；已结束直播回放正常放行", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytLive12345");
    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({
        videoId: "ytLive12345",
        isLiveContent: true,
        isLiveNow: true
      })
    );

    await fetcher.refreshClip();

    expect(state.clip.subtitleFetchState).toBe("error");
    expect(state.clip.cid).toBe("");
    expect(state.clip.subtitles).toEqual([]);
    expect(state.ui.statusText).toContain("当前直播尚未结束或尚未开播，暂不支持文摘");

    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({
        videoId: "ytLive12345",
        isLiveContent: true,
        isLiveNow: false,
        captionTracks: [buildSnapshotFromFixtures().captionTracks[0]]
      })
    );
    setYoutubeSameOriginFetchForTests(async () => makeJsonFetchResponse(json3Fixture));

    await fetcher.refreshClip();

    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.cid).toBe(YOUTUBE_UNIT_CID);
  });

  it("无轨道默认不自动回退 ASR（报 asr-disabled），开启开关后未配置报 no-asr-config；双路抓取失败映射 youtube-captions-unavailable 且不自动回退 ASR", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({ captionTracks: [] })
    );

    await fetcher.refreshClip();

    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.noSubtitleReason).toBe("asr-disabled");

    const origSendMessage = chrome.runtime.sendMessage;
    (chrome.runtime as unknown as { sendMessage: typeof origSendMessage }).sendMessage = vi.fn(
      (msg: unknown, cb?: (resp: unknown) => void) => {
        if (msg && typeof msg === "object" && (msg as { type?: string }).type === "get-settings") {
          const reply = { ok: true, settings: { ...DEFAULT_SETTINGS, asrAutoFallback: true } };
          if (typeof cb === "function") {
            cb(reply);
            return;
          }
          return Promise.resolve(reply);
        }
        return origSendMessage(msg as never, cb as never);
      }
    ) as unknown as typeof origSendMessage;

    try {
      await fetcher.refreshClip();

      expect(state.clip.subtitleFetchState).toBe("empty");
      expect(state.clip.noSubtitleReason).toBe("no-asr-config");
      expect(getReadingSubtitlePlaceholderText()).toContain("语音识别平台不可用");
    } finally {
      (chrome.runtime as unknown as { sendMessage: typeof origSendMessage }).sendMessage = origSendMessage;
    }

    setYoutubeMainWorldReaderForTests(async () =>
      buildSnapshotFromFixtures({
        captionTracks: [buildSnapshotFromFixtures().captionTracks[0]]
      })
    );
    setYoutubeSameOriginFetchForTests(async () => makeTextFetchResponse("", 200));

    const { subscribeReaderPresenter } = await import("../../apps/extension/src/reader/event-bus.js");
    const presenterEvents: Array<{ kind: string }> = [];
    const unsubscribePresenter = subscribeReaderPresenter((event) => {
      presenterEvents.push(event);
    });
    try {
      await fetcher.refreshClip();
    } finally {
      unsubscribePresenter();
    }

    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.noSubtitleReason).toBe("youtube-captions-unavailable");
    expect(getReadingSubtitlePlaceholderText()).toContain("未能获取该 YouTube 视频的字幕正文");
    expect(getReadingSubtitlePlaceholderText()).toContain("原生字幕开关");
    expect(presenterEvents.filter((event) => event.kind === "notice")).toHaveLength(0);
    expect(resolveNoSubtitleNoticeText("youtube-captions-unavailable")).toBe(
      YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE
    );

    const noticeEl = document.createElement("p");
    noticeEl.id = ids.readingSubtitleNotice;
    noticeEl.hidden = true;
    document.body.appendChild(noticeEl);
    showNoSubtitleNotice("youtube-captions-unavailable");
    expect(noticeEl.hidden).toBe(false);
    expect(noticeEl.textContent).toContain("CC");
  });

  it("31 轨多语言视频双路不可用时经 tryLoadSubtitleCandidates / fetcher 立即熔断，仅单轨错误继续下一候选", async () => {
    const langs31 = [
      "en", "zh-CN", "zh-TW", "ja", "ko", "fr", "de", "es", "pt", "ru",
      "it", "nl", "pl", "tr", "ar", "hi", "th", "vi", "id", "ms",
      "sv", "no", "da", "fi", "cs", "hu", "ro", "el", "uk", "he", "bg"
    ];
    const tracks31 = langs31.map((languageCode, idx) => ({
      baseUrl: `https://www.youtube.com/api/timedtext?v=yt31Tracks1&lang=${languageCode}`,
      languageCode,
      name: `Language ${idx + 1}`,
      vssId: `.${languageCode}`
    }));
    const snapshot31 = buildSnapshotFromFixtures({
      videoId: "yt31Tracks1",
      captionTracks: tracks31
    });

    setLocationUrl("https://www.youtube.com/watch?v=yt31Tracks1");
    setYoutubeMainWorldReaderForTests(async () => snapshot31);
    setYoutubePotCapturerForTests(vi.fn(async () => []));
    const refreshFetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500));
    setYoutubeSameOriginFetchForTests(refreshFetchMock);

    await fetcher.refreshClip();

    expect(state.clip.subtitles).toHaveLength(31);
    expect(state.clip.subtitleFetchState).toBe("empty");
    expect(state.clip.noSubtitleReason).toBe("youtube-captions-unavailable");
    expect(refreshFetchMock).toHaveBeenCalledTimes(3);
    expect(
      refreshFetchMock.mock.calls.filter(([url]) => url.includes("/api/timedtext"))
    ).toHaveLength(1);
    expect(
      refreshFetchMock.mock.calls.filter(([url]) => url.includes("/youtubei/v1/get_panel"))
    ).toHaveLength(1);
    expect(
      refreshFetchMock.mock.calls.filter(([url]) => url.includes("/youtubei/v1/get_transcript"))
    ).toHaveLength(1);

    const directFetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeTextFetchResponse("", 200))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500))
      .mockResolvedValueOnce(makeJsonFetchResponse({}, 500));
    setYoutubeSameOriginFetchForTests(directFetchMock);
    clipState.setSite("youtube");
    clipState.setBvid("yt31Tracks1");
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setVideoDuration(212);
    clipState.setFetchRunId(42);

    const mapped31 = mapYoutubeCaptionTracks(tracks31);
    await expect(fetcher.tryLoadSubtitleCandidates(mapped31, 42, true)).rejects.toMatchObject({
      code: YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE
    });
    expect(directFetchMock).toHaveBeenCalledTimes(3);
    expect(
      directFetchMock.mock.calls.filter(([url]) => url.includes("/youtubei/v1/get_panel"))
    ).toHaveLength(1);
    expect(
      directFetchMock.mock.calls.filter(([url]) => url.includes("/youtubei/v1/get_transcript"))
    ).toHaveLength(1);

    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const shortMismatchPayload = {
      events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: "Too short track" }] }]
    };
    const twoTracks = mapYoutubeCaptionTracks(tracks31.slice(0, 2));
    const fallbackFetchMock = vi
      .fn<YoutubeSameOriginFetch>()
      .mockResolvedValueOnce(makeJsonFetchResponse(shortMismatchPayload, 200))
      .mockResolvedValueOnce(makeJsonFetchResponse(json3Fixture, 200));
    setYoutubeSameOriginFetchForTests(fallbackFetchMock);

    const selected = await fetcher.tryLoadSubtitleCandidates(twoTracks, 42, true);
    expect(selected.id).toBe(twoTracks[1].id);
    expect(fallbackFetchMock).toHaveBeenCalledTimes(2);
  });

  it("YouTube 优先复用原生目标轨与 tlang 自动翻译，保留 AI 精翻入口；自动轨 AI 精翻走 boundary-v3", async () => {
    setLocationUrl("https://www.youtube.com/watch?v=ytDemo01234");
    const snapshot = buildSnapshotFromFixtures();
    const mapped = mapYoutubeCaptionTracks(snapshot.captionTracks);
    const manualEn = mapped[0];
    const manualZh = mapped[1];
    const autoEn = mapped[2];

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true, secondarySubtitleLang: "zh-CN" });
    clipState.setSite("youtube");
    clipState.setBvid("ytDemo01234");
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setVideoDuration(212);
    clipState.setSubtitles([manualEn, manualZh]);
    clipState.setSelectedSubtitleId(manualEn.id);
    clipState.setSelectedSubtitleUrl(manualEn.subtitleUrl);
    clipState.setSelectedSubtitleLang(manualEn.lanDoc || "English");

    expect(resolveBilingualPickerView()).toMatchObject({
      mode: "translation",
      selectedValue: "zh",
      aiRefineAction: { kind: "manual-refine", label: "改用 AI 重新精翻" }
    });

    const zhHant = { ...manualZh, id: "yt-cc-.zh-Hant", lan: "zh-Hant", lanDoc: "中文（繁體）" };
    clipState.setSubtitles([manualZh, zhHant]);
    clipState.setSelectedSubtitleId(manualZh.id);
    expect(isMonolingualNativeTracks([manualZh, zhHant])).toBe(true);
    expect(resolveBilingualPickerView()).toMatchObject({
      mode: "translation",
      selectedValue: "en",
      aiRefineAction: { kind: "manual-refine", label: "改用 AI 重新精翻" }
    });

    transitionReaderShell("open");
    clipState.setSubtitles([autoEn]);
    clipState.setSelectedSubtitleId(autoEn.id);
    clipState.setSelectedSubtitleUrl(autoEn.subtitleUrl);
    clipState.setSelectedSubtitleLang("English");
    clipState.setSubtitleBody([
      { from: 1.2, to: 3.4, content: "Hello everyone welcome back" },
      { from: 3.6, to: 6.0, content: "today we test youtube captions" }
    ]);
    clipState.setSubtitleFetchState("ready");
    clipState.clearSecondarySubtitle();

    expect(resolveBilingualPickerView()).toMatchObject({
      mode: "translation",
      selectedValue: "zh"
    });

    const autoSession = createTranslatedTrackSession({
      bvid: "ytDemo01234",
      cid: YOUTUBE_UNIT_CID,
      source: {
        isAsrSource: false,
        selectedSubtitleId: autoEn.id,
        selectedSubtitleUrl: autoEn.subtitleUrl,
        selectedSubtitleLang: "English",
        trackLan: autoEn.lan,
        ...(autoEn.origin !== undefined ? { origin: autoEn.origin } : {}),
        ...(autoEn.kind !== undefined ? { kind: autoEn.kind } : {}),
        ...(autoEn.source !== undefined ? { source: autoEn.source } : {}),
        targetLang: "zh"
      },
      primaryItems: state.clip.subtitleBody
    });
    expect(autoSession.protocolMode).toBe("boundary-v3");
    expect(autoSession.legacyCacheKey).not.toContain("id_asr:");

    vi.spyOn(subtitleContext, "readCachedL1VideoIndex").mockResolvedValue(null);
    vi.spyOn(subtitleContext, "resolveRuntimeSubtitleContext").mockResolvedValue({});
    vi.spyOn(subtitleTranslate, "resolveSubtitleTranslateProvider").mockResolvedValue({
      presetId: "index-translate",
      baseUrl: "https://translate.example.invalid",
      apiKey: "",
      model: "Index-Translate-35B-A3B",
      protocol: "openai"
    } as never);
    const translateSpy = vi
      .spyOn(subtitleTranslate, "translateSubtitleTrack")
      .mockResolvedValue({
        mode: "boundary-v3",
        items: state.clip.subtitleBody,
        translations: [
          { from: 1.2, to: 3.4, content: "大家好欢迎回来" },
          { from: 3.6, to: 6.0, content: "今天我们来测试 YouTube 字幕" }
        ]
      });

    const translationRes = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: clipState.fetchRunId
    });

    expect(translationRes.kind).toBe("done");
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(state.clip.secondarySubtitle.state).toBe("ready");
    expect(state.clip.secondarySubtitle.id).toBe(`id_${autoEn.id}_translate-zh-CN`);
    expect(state.clip.secondarySubtitle.body.map((item) => item.content)).toEqual([
      "大家好欢迎回来",
      "今天我们来测试 YouTube 字幕"
    ]);
  });

  it("Chain 3 互通：含前导/中间 _ 的 ID（_a_b-C12_34）经 fetcher + loadTrackBody(fetchBody) 写入 IDB 后，context-resolver 同键读回", async () => {
    const rawId = "_a_b-C12_34";
    setLocationUrl(`https://www.youtube.com/watch?v=${rawId}`);
    const json3Fixture = readYoutubeFixture<unknown>("timedtext-json3.json");
    const snapshot = buildSnapshotFromFixtures({
      videoId: rawId,
      title: "Underscore ID Video",
      author: "Channel",
      duration: 212,
      captionTracks: [buildSnapshotFromFixtures().captionTracks[0]]
    });
    setYoutubeMainWorldReaderForTests(async () => snapshot);
    const fetchMock = vi.fn(async () => makeJsonFetchResponse(json3Fixture));
    setYoutubeSameOriginFetchForTests(fetchMock);

    await fetcher.refreshClip();

    expect(state.clip.site).toBe("youtube");
    expect(state.clip.bvid).toBe(rawId);
    expect(state.clip.cid).toBe(YOUTUBE_UNIT_CID);
    expect(state.clip.subtitleBody.length).toBeGreaterThan(0);

    const { resolveAiConversationContext } = await import("../../apps/extension/src/ai/context-resolver.js");
    const { buildAiContextRef } = await import("@biliscript/core/ai/conversation");
    const ref = buildAiContextRef({
      site: "youtube",
      bvid: rawId,
      cid: YOUTUBE_UNIT_CID,
      title: state.clip.title,
      author: state.clip.author,
      url: `https://www.youtube.com/watch?v=${rawId}`,
      videoDuration: state.clip.videoDuration,
      selectedSubtitleId: state.clip.selectedSubtitleId,
      selectedSubtitleUrl: state.clip.selectedSubtitleUrl,
      subtitleLang: state.clip.selectedSubtitleLang
    });

    const resolved = await resolveAiConversationContext(ref);
    expect(resolved.site).toBe("youtube");
    expect(resolved.bvid).toBe(rawId);
    expect(resolved.cid).toBe(YOUTUBE_UNIT_CID);
    expect(
      (resolved.subtitleBody ?? []).map(({ from, to, content }) => ({ from, to, content }))
    ).toEqual(
      state.clip.subtitleBody.map(({ from, to, content }) => ({ from, to, content }))
    );

    const customBody = [{ from: 0, to: 212, content: "Injected fetchBody line" }];
    const fetchBodySpy = vi.fn(async () => customBody);
    const customUrl = "https://www.youtube.com/api/timedtext?v=_a_b-C12_34&lang=fr";
    const freshLoaded = await loadTrackBody({
      site: "youtube",
      bvid: rawId,
      cid: YOUTUBE_UNIT_CID,
      videoDuration: 212,
      url: customUrl,
      lang: "fr",
      subtitleId: "track-fr",
      transport: vi.fn(),
      fetchBody: fetchBodySpy
    });
    expect(freshLoaded).toEqual(customBody);
    expect(fetchBodySpy).toHaveBeenCalledTimes(1);

    const hitLoaded = await loadTrackBody({
      site: "youtube",
      bvid: rawId,
      cid: YOUTUBE_UNIT_CID,
      videoDuration: 212,
      url: customUrl,
      lang: "fr",
      subtitleId: "track-fr",
      transport: vi.fn(),
      fetchBody: fetchBodySpy
    });
    expect(hitLoaded).toEqual(customBody);
    expect(fetchBodySpy).toHaveBeenCalledTimes(1);
  });

  it("tlang 自动翻译：复用 observed pot 时保留目标 tlang、原轨请求剥离观察 tlang，且 tlang 失败绝不回落 get_panel", async () => {
    const {
      resolveYoutubeTranslationLangCode,
      buildYoutubeAutoTranslateTrackUrl
    } = await import("@biliscript/core/subtitle/youtube-tlang");

    expect(resolveYoutubeTranslationLangCode("zh", ["en", "zh-Hans", "ja"])).toBe("zh-Hans");
    expect(resolveYoutubeTranslationLangCode("zh-TW", ["en", "zh-Hant", "zh-Hans"])).toBe("zh-Hant");
    expect(resolveYoutubeTranslationLangCode("ko", ["en", "zh-Hans", "ja"])).toBe("");

    const baseEnUrl = "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en";
    const tlangZhUrl = buildYoutubeAutoTranslateTrackUrl(baseEnUrl, "zh-Hans");
    const observedWithTlang = [
      "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&tlang=ja&pot=pot_demo_99&potc=1&c=WEB&cver=2.2026"
    ];

    const resolvedTlang = new URL(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: tlangZhUrl,
        videoId: "dQw4w9WgXcQ",
        languageCode: "en",
        observedTimedtextUrls: observedWithTlang
      })
    );
    expect(resolvedTlang.searchParams.get("pot")).toBe("pot_demo_99");
    expect(resolvedTlang.searchParams.get("tlang")).toBe("zh-Hans");
    expect(resolvedTlang.searchParams.get("fmt")).toBe("json3");

    const resolvedPrimary = new URL(
      resolveYoutubeTimedtextRequestUrl({
        baseUrl: baseEnUrl,
        videoId: "dQw4w9WgXcQ",
        languageCode: "en",
        observedTimedtextUrls: observedWithTlang
      })
    );
    expect(resolvedPrimary.searchParams.get("pot")).toBe("pot_demo_99");
    expect(resolvedPrimary.searchParams.get("tlang")).toBeNull();

    const snapshot = buildSnapshotFromFixtures({ observedTimedtextUrls: [] });
    const fetchCalls: string[] = [];
    const emptyFetch: YoutubeSameOriginFetch = vi.fn(async (input) => {
      fetchCalls.push(String(input));
      return makeJsonFetchResponse("", 200);
    });
    const capturePot = vi.fn(async () => []);

    await expect(
      fetchYoutubeSubtitleTrackBody({
        trackUrl: tlangZhUrl,
        videoId: "dQw4w9WgXcQ",
        languageCode: "en",
        snapshot,
        capturePot,
        fetchFn: emptyFetch
      })
    ).rejects.toThrow("tlang=zh-Hans");

    expect(capturePot).toHaveBeenCalledTimes(1);
    expect(fetchCalls.every((u) => u.includes("/api/timedtext"))).toBe(true);
    expect(fetchCalls.some((u) => u.includes("get_panel") || u.includes("get_transcript"))).toBe(false);
  });
});
