// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

const { settingsStoreMock, runtimeSettingsMock } = vi.hoisted(() => ({
  settingsStoreMock: {
    getMergedSettings: vi.fn(async () => ({
      includeTimestampInBody: true,
      subtitleSegmentationStrategy: "off" as "auto" | "rule" | "stats" | "off"
    }))
  },
  runtimeSettingsMock: {
    strategy: "auto" as "auto" | "rule" | "stats" | "off"
  }
}));

vi.mock("../../apps/extension/src/core/settings-store.js", () => settingsStoreMock);
vi.mock("../../apps/extension/src/core/runtime.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/core/runtime.js")>();
  const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
  return {
    ...actual,
    getSettings: vi.fn(async () => ({
      ...DEFAULT_SETTINGS,
      subtitleSegmentationStrategy: runtimeSettingsMock.strategy
    }))
  };
});

import { state, clipState } from "../../packages/reader/src/core/state.js";
import {
  computeContextStateSignature,
  createReaderContextPayload
} from "@biliscript/core/settings/context-payload";
import { resolveOverviewClipIdentity } from "@biliscript/core/ai/overview-identity";
import { buildClipOverviewIdentity } from "../../apps/extension/src/ai/l1-chapter-index.js";
import {
  YOUTUBE_CACHE_EVICTED,
  isYoutubeCacheEvictedError,
  resolveAiConversationContext
} from "../../apps/extension/src/ai/context-resolver.js";
import { createCrossVideoFetcher } from "../../apps/extension/src/ai/cross-video-fetcher.js";
import {
  clearWatchedLibraryVectorCacheForTests,
  searchWatchedLibrary
} from "../../apps/extension/src/ai/watched-library-search.js";
import { collectAtMentionCandidates } from "../../apps/extension/src/chat/at-mentions.js";
import { getAgentBridgeSubtitles } from "../../apps/extension/src/agent-bridge/content-subtitles.js";
import { createLiveToolsBridge } from "../../apps/extension/src/live/live-tools-bridge.js";
import {
  READER_SETTINGS_WATCH_KEYS,
  READER_SYNCED_SETTING_KEYS
} from "../../apps/extension/src/reader/presentation-fields.js";
import { subscribeReaderPresenter } from "../../apps/extension/src/reader/reader-bus.js";
import { refreshSecondaryForSegmentationChange } from "../../apps/extension/src/reader/secondary-subtitle.js";
import { secondaryContentFor } from "../../packages/reader/src/subtitle/alignment.js";
import {
  buildSegmentationSignature,
  buildTranslationSignature
} from "../../apps/extension/src/subtitle/cache.js";
import {
  acceptSecondarySubtitle,
  acceptSubtitle,
  resegmentCurrentSubtitles
} from "../../apps/extension/src/subtitle/commit.js";
import {
  ensureDerivedContent,
  resolveTimelineExportSubtitleBody
} from "../../apps/extension/src/subtitle/core.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { buildSubtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/store-client.js";
import { copySubtitleTranscript, downloadSubtitle } from "../../apps/extension/src/subtitle/ui.js";
import { YOUTUBE_UNIT_CID, resolveVideoStorageKey } from "../../packages/reader/src/shared/site.js";
import type { SubtitleBodyItem } from "../../packages/reader/src/core/state.js";

const YOUTUBE_AUTO_FRAGMENTS: SubtitleBodyItem[] = [
  { from: 0.0, to: 0.6, content: "Hello everyone" },
  { from: 0.6, to: 1.2, content: "welcome back" },
  { from: 1.2, to: 1.9, content: "to our channel." },
  { from: 2.0, to: 2.7, content: "Today we will" },
  { from: 2.7, to: 3.4, content: "explain dual track" },
  { from: 3.4, to: 4.1, content: "subtitle architecture." }
];

const MANUAL_CC_CAPTIONS: SubtitleBodyItem[] = Array.from({ length: 12 }, (_, idx) => ({
  from: idx * 1.1,
  to: idx * 1.1 + 0.9,
  content: idx % 2 === 0 ? `Manual cue ${idx + 1}, first half` : `second half ${idx + 1}.`
}));

function setPageUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
}

describe("Issue #188: 字幕原始轴与阅读断句双轨分离及在线联动", () => {
  beforeEach(() => {
    setPageUrl("https://www.bilibili.com/video/BV1test000000/");
    resetModuleState();
    setPageUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    clearWatchedLibraryVectorCacheForTests();
    configureSubtitleCacheStoreForTests(createSubtitleIdbStore({ useSharedMemoryBacking: false }));
    runtimeSettingsMock.strategy = "auto";
    settingsStoreMock.getMergedSettings.mockResolvedValue({
      includeTimestampInBody: true,
      subtitleSegmentationStrategy: "off"
    });
  });

  afterEach(() => {
    configureSubtitleCacheStoreForTests(null);
    vi.restoreAllMocks();
    setPageUrl("https://www.bilibili.com/video/BV1test000000/");
  });

  it("AC1: 切换四种断句策略不改变原始主轨、概览/L1 缓存身份签名与上下文状态签名，同时阅读轨与 TXT/复制即时刷新", async () => {
    clipState.setSite("youtube");
    clipState.setBvid("dQw4w9WgXcQ");
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setTitle("Dual Track Demo");
    clipState.setSubtitles([
      {
        id: "yt-auto-en",
        lan: "en",
        lanDoc: "English (auto)",
        subtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
        origin: "youtube",
        kind: "asr",
        source: "youtube-auto"
      }
    ]);

    state.patchSettings({ subtitleSegmentationStrategy: "auto", includeTimestampInBody: false });
    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "yt-auto-en",
      selectedSubtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
      selectedSubtitleLang: "English (auto)",
      skipHotComments: true
    });

    const baselineOverviewId = buildClipOverviewIdentity(state.clip);
    const baselinePureId = resolveOverviewClipIdentity(state.clip);
    const baselineContextSig = computeContextStateSignature(
      createReaderContextPayload({ clip: state.clip, settings: state.settings, url: location.href })
    );

    expect(state.clip.rawSubtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);
    expect(state.clip.subtitleBody.length).toBeLessThan(YOUTUBE_AUTO_FRAGMENTS.length);
    expect(state.clip.aiSubtitleBody).toEqual(state.clip.subtitleBody);

    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          clipboardWrites.push(text);
        })
      }
    });

    const events: string[] = [];
    const unsubscribe = subscribeReaderPresenter((ev) => events.push(ev.kind));

    const strategies: Array<"rule" | "stats" | "off" | "auto"> = ["rule", "stats", "off", "auto"];
    for (const strategy of strategies) {
      runtimeSettingsMock.strategy = strategy;
      state.patchSettings({ subtitleSegmentationStrategy: strategy });
      await resegmentCurrentSubtitles();
      ensureDerivedContent();

      expect(state.clip.rawSubtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);
      const nextOverviewId = buildClipOverviewIdentity(state.clip);
      const nextPureId = resolveOverviewClipIdentity(state.clip);
      const nextContextSig = computeContextStateSignature(
        createReaderContextPayload({ clip: state.clip, settings: state.settings, url: location.href })
      );

      expect(nextOverviewId.finalKey).toBe(baselineOverviewId.finalKey);
      expect(nextOverviewId.l1Key).toBe(baselineOverviewId.l1Key);
      expect(nextPureId.coordinatorKey).toBe(baselinePureId.coordinatorKey);
      expect(nextContextSig).toBe(baselineContextSig);

      if (strategy === "off") {
        expect(state.clip.subtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);
        expect(state.clip.txt.split("\n")).toHaveLength(YOUTUBE_AUTO_FRAGMENTS.length);
        await copySubtitleTranscript();
        expect(clipboardWrites.at(-1)?.split("\n")).toHaveLength(YOUTUBE_AUTO_FRAGMENTS.length);
      } else {
        expect(state.clip.subtitleBody.length).toBeLessThan(YOUTUBE_AUTO_FRAGMENTS.length);
        expect(state.clip.txt.split("\n")).toHaveLength(state.clip.subtitleBody.length);
      }
    }

    expect(events.includes("segmentation-updated")).toBe(true);
    expect(events.includes("subtitle-ready")).toBe(false);
    unsubscribe();

    state.patchSettings({ subtitleSegmentationStrategy: "off" });
    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "yt-auto-en",
      selectedSubtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
      selectedSubtitleLang: "English (auto)",
      skipHotComments: true
    });
    expect(buildClipOverviewIdentity(state.clip).finalKey).toBe(baselineOverviewId.finalKey);
    expect(buildClipOverviewIdentity(state.clip).l1Key).toBe(baselineOverviewId.l1Key);
  });

  it("AC2: 断句策略纳入跨上下文同步键，在线切换同步重对齐原生双语副轨并区分 AI 译文签名", async () => {
    expect(READER_SYNCED_SETTING_KEYS).toContain("subtitleSegmentationStrategy");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("subtitleSegmentationStrategy");

    const sigDefault = buildTranslationSignature({
      model: "Index-Translate-35B-A3B",
      protocolVersion: "cc-json",
      targetLang: "zh-CN"
    });
    const sigAuto = buildTranslationSignature({
      model: "Index-Translate-35B-A3B",
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      segmentationStrategy: "auto"
    });
    const sigRule = buildTranslationSignature({
      model: "Index-Translate-35B-A3B",
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      segmentationStrategy: "rule"
    });
    const sigOff = buildTranslationSignature({
      model: "Index-Translate-35B-A3B",
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      segmentationStrategy: "off"
    });
    expect(sigAuto).toBe(sigDefault);
    expect(sigRule).not.toBe(sigAuto);
    expect(sigOff).not.toBe(sigAuto);
    expect(sigOff).not.toBe(sigRule);

    clipState.setSite("bilibili");
    clipState.setBvid("BV1dualtrack1");
    clipState.setCid("1001");
    clipState.setSubtitles([
      { id: "en-1", lan: "ai-en", lanDoc: "English", subtitleUrl: "https://example.com/en.json" },
      { id: "zh-1", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://example.com/zh.json" }
    ]);
    state.patchSettings({
      bilingualSubtitles: true,
      secondarySubtitleLang: "zh-CN",
      subtitleSegmentationStrategy: "auto"
    });

    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "en-1",
      selectedSubtitleUrl: "https://example.com/en.json",
      selectedSubtitleLang: "English",
      skipHotComments: true
    });
    await acceptSecondarySubtitle({
      body: [
        { from: 0.0, to: 1.9, content: "大家好欢迎回到频道。" },
        { from: 2.0, to: 4.1, content: "今天讲双轨字幕架构。" }
      ],
      subtitleId: "zh-1",
      subtitleUrl: "https://example.com/zh.json"
    });

    const autoCount = state.clip.subtitleBody.length;
    expect(autoCount).toBe(2);
    expect(secondaryContentFor(state.clip.subtitleBody[0]!)).toBe("大家好欢迎回到频道。");

    state.patchSettings({ subtitleSegmentationStrategy: "off" });
    await resegmentCurrentSubtitles();
    refreshSecondaryForSegmentationChange();

    expect(state.clip.subtitleBody).toHaveLength(YOUTUBE_AUTO_FRAGMENTS.length);
    const alignedOff = state.clip.subtitleBody.map((item) => secondaryContentFor(item));
    expect(alignedOff.slice(0, 3)).toEqual([
      "大家好欢迎回到频道。",
      "大家好欢迎回到频道。",
      "大家好欢迎回到频道。"
    ]);
    expect(alignedOff.slice(3, 6)).toEqual([
      "今天讲双轨字幕架构。",
      "今天讲双轨字幕架构。",
      "今天讲双轨字幕架构。"
    ]);

    clipState.setSubtitles([
      { id: "en-only", lan: "ai-en", lanDoc: "English", subtitleUrl: "https://example.com/en-only.json" }
    ]);
    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "en-only",
      selectedSubtitleUrl: "https://example.com/en-only.json",
      selectedSubtitleLang: "English",
      skipHotComments: true
    });
    await acceptSecondarySubtitle({
      body: [{ from: 0.0, to: 4.1, content: "旧断句AI译文" }],
      subtitleId: "translated-zh",
      subtitleUrl: ""
    });
    expect(clipState.secondarySubtitle.state).toBe("ready");

    state.patchSettings({ subtitleSegmentationStrategy: "rule" });
    await resegmentCurrentSubtitles({ notify: false });
    const outcome = refreshSecondaryForSegmentationChange();
    expect(outcome.kind).toBe("translation");
    expect(clipState.secondarySubtitle.body).toEqual([]);
  });

  it("AC3: 人工精校 CC 在 rule/stats 下导出 SRT/VTT 保留原始打轴；YouTube 自动字幕在 off 下 AI 对话、伴看工具与 Agent 桥接仍拿到智能识别合并句", async () => {
    clipState.setSite("youtube");
    clipState.setBvid("dQw4w9WgXcQ");
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setTitle("Manual CC Video");
    clipState.setSubtitles([
      {
        id: "yt-cc-en",
        lan: "en-US",
        lanDoc: "English",
        subtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en",
        origin: "youtube",
        source: "youtube-cc"
      }
    ]);

    runtimeSettingsMock.strategy = "rule";
    state.patchSettings({ subtitleSegmentationStrategy: "rule", downloadFormat: "vtt" });
    await acceptSubtitle({
      body: MANUAL_CC_CAPTIONS,
      selectedSubtitleId: "yt-cc-en",
      selectedSubtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en",
      selectedSubtitleLang: "English",
      skipHotComments: true
    });

    expect(state.clip.subtitleTrackIsManual).toBe(true);
    expect(state.clip.subtitleBody.length).toBeLessThan(MANUAL_CC_CAPTIONS.length);
    expect(resolveTimelineExportSubtitleBody(state.clip)).toEqual(MANUAL_CC_CAPTIONS);

    ensureDerivedContent();
    expect(state.clip.srt.trim().split("\n\n")).toHaveLength(MANUAL_CC_CAPTIONS.length);
    expect(state.clip.txt.trim().split("\n")).toHaveLength(state.clip.subtitleBody.length);

    let capturedVtt = "";
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      void (blob as Blob).text().then((text) => {
        capturedVtt = text;
      });
      return "blob:mock-vtt";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await downloadSubtitle({ format: "vtt" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(capturedVtt.startsWith("WEBVTT")).toBe(true);
    expect(capturedVtt.trim().split("\n\n").slice(1)).toHaveLength(MANUAL_CC_CAPTIONS.length);

    clipState.setSubtitles([
      {
        id: "yt-auto-en",
        lan: "en",
        lanDoc: "English (auto)",
        subtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
        origin: "youtube",
        kind: "asr",
        source: "youtube-auto"
      }
    ]);
    runtimeSettingsMock.strategy = "off";
    state.patchSettings({ subtitleSegmentationStrategy: "off" });
    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "yt-auto-en",
      selectedSubtitleUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
      selectedSubtitleLang: "English (auto)",
      skipHotComments: true
    });

    expect(state.clip.subtitleTrackIsManual).toBe(false);
    expect(state.clip.subtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);
    expect(state.clip.aiSubtitleBody.length).toBe(2);
    expect(state.clip.aiSubtitleBody[0]?.content).toContain("Hello everyone welcome back to our channel.");

    const chatPayload = createReaderContextPayload({
      clip: state.clip,
      settings: state.settings,
      url: location.href
    });
    expect(chatPayload.subtitleBody).toEqual(state.clip.aiSubtitleBody);
    expect(chatPayload.rawSubtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);

    const bridgeSubtitles = await getAgentBridgeSubtitles();
    expect(bridgeSubtitles.subtitle.items).toHaveLength(2);
    expect(bridgeSubtitles.subtitle.items[0]?.content).toContain("Hello everyone welcome back to our channel.");

    setPageUrl("https://www.bilibili.com/video/BV1dualtrack1/");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1dualtrack1");
    clipState.setCid("1001");
    clipState.setSubtitles([
      { id: "bili-ai-en", lan: "ai-en", lanDoc: "English (AI)", subtitleUrl: "https://example.com/bili-ai.json" }
    ]);
    await acceptSubtitle({
      body: YOUTUBE_AUTO_FRAGMENTS,
      selectedSubtitleId: "bili-ai-en",
      selectedSubtitleUrl: "https://example.com/bili-ai.json",
      selectedSubtitleLang: "English (AI)",
      skipHotComments: true
    });
    expect(state.clip.subtitleBody).toEqual(YOUTUBE_AUTO_FRAGMENTS);
    expect(state.clip.aiSubtitleBody).toHaveLength(2);

    const liveBridge = createLiveToolsBridge({
      getClip: () => state.clip,
      getUrl: () => "https://www.bilibili.com/video/BV1dualtrack1/",
      getCurrentTime: () => 1
    });
    const liveSearch = await liveBridge.executeTool({
      callId: "call-1",
      name: "search_video_subtitles",
      arguments: { query: "welcome back to our channel" }
    });
    expect(liveSearch.ok).toBe(true);
    if (liveSearch.ok && "items" in liveSearch) {
      expect(liveSearch.items[0]?.content).toContain("Hello everyone welcome back to our channel.");
    }
  });

  it("AC4: 断句策略为 off 时历史会话恢复、跨视频拉取、已看库检索与 @提及均严格直读原始轨，绝不回退旧分段缓存", async () => {
    const store = createSubtitleIdbStore({ useSharedMemoryBacking: false });
    configureSubtitleCacheStoreForTests(store);

    const videoId = "dQw4w9WgXcQ";
    const storageKey = resolveVideoStorageKey("youtube", videoId, YOUTUBE_UNIT_CID);
    const trackKey = buildSubtitleSourceKey("yt-auto-en", "", "English");
    const rawItems: SubtitleBodyItem[] = [
      { from: 0, to: 1, content: "rawAlphaFrag" },
      { from: 1, to: 2, content: "rawBetaFrag" }
    ];
    const staleSegmentedItems: SubtitleBodyItem[] = [
      { from: 0, to: 2, content: "staleMergedSentenceOnlyInSegCache" }
    ];

    await store.putRawTrack({
      bvid: storageKey.bvid,
      cid: storageKey.cid,
      trackKey,
      lang: "English",
      kind: "youtube-auto",
      items: rawItems
    });
    await store.putSegmentedTrack({
      bvid: storageKey.bvid,
      cid: storageKey.cid,
      trackKey,
      segmentationSig: buildSegmentationSignature({ strategy: "auto", lang: "English" }),
      items: staleSegmentedItems
    });

    const segOnlyVideoId = "abcDEF12345";
    const segOnlyStorage = resolveVideoStorageKey("youtube", segOnlyVideoId, YOUTUBE_UNIT_CID);
    const segOnlyTrackKey = buildSubtitleSourceKey("yt-auto-2", "", "English");
    await store.putSegmentedTrack({
      bvid: segOnlyStorage.bvid,
      cid: segOnlyStorage.cid,
      trackKey: segOnlyTrackKey,
      segmentationSig: buildSegmentationSignature({ strategy: "rule", lang: "English" }),
      items: [{ from: 0, to: 3, content: "orphanSegmentedTrackOnly" }]
    });

    settingsStoreMock.getMergedSettings.mockResolvedValue({
      includeTimestampInBody: true,
      subtitleSegmentationStrategy: "off"
    });

    const restored = await resolveAiConversationContext({
      site: "youtube",
      bvid: videoId,
      cid: YOUTUBE_UNIT_CID,
      selectedSubtitleId: "yt-auto-en",
      subtitleLang: "English",
      isVideoContext: true
    });
    expect(restored.subtitleBody).toEqual(rawItems);
    expect(restored.rawSubtitleBody).toEqual(rawItems);

    const segOnlyError = await resolveAiConversationContext({
      site: "youtube",
      bvid: segOnlyVideoId,
      cid: YOUTUBE_UNIT_CID,
      selectedSubtitleId: "yt-auto-2",
      subtitleLang: "English",
      isVideoContext: true
    }).catch((err) => err);
    expect(isYoutubeCacheEvictedError(segOnlyError)).toBe(true);
    expect((segOnlyError as { code?: string }).code).toBe(YOUTUBE_CACHE_EVICTED);

    const fetcher = createCrossVideoFetcher({
      store,
      biliTransport: vi.fn(async () => ({})),
      tabBridge: {
        listTabs: vi.fn(async () => []),
        getTabSubtitles: vi.fn(async () => null),
        collectYoutubeTempTab: vi.fn(async () => null)
      },
      subtitleSegmentationStrategy: "off"
    });
    const fetched = await fetcher.fetchVideoContext(`https://www.youtube.com/watch?v=${videoId}`);
    expect(fetched.record.subtitleItems).toEqual(rawItems);

    const searchStale = await searchWatchedLibrary("staleMergedSentenceOnlyInSegCache", store, {
      subtitleSegmentationStrategy: "off"
    });
    expect(searchStale.hits).toHaveLength(0);

    const searchRaw = await searchWatchedLibrary("rawAlphaFrag", store, {
      subtitleSegmentationStrategy: "off"
    });
    expect(searchRaw.hits.length).toBeGreaterThan(0);

    const mentionsOff = await collectAtMentionCandidates({
      subtitleSegmentationStrategy: "off",
      listPageHeaders: () => store.listPageHeaders(),
      listConversationMetas: () => store.listConversationMetas(),
      listNoteHighlights: () => store.listNoteHighlights()
    });
    expect(mentionsOff.some((item) => item.target === videoId)).toBe(true);
    expect(mentionsOff.some((item) => item.target === segOnlyVideoId)).toBe(false);
  });

  it("B5: context-resolver 在 seg-v2 签名未命中时禁止静默回退旧 seg-v1 断句缓存", async () => {
    const store = createSubtitleIdbStore({ useSharedMemoryBacking: false });
    configureSubtitleCacheStoreForTests(store);

    const videoId = "segV2Test01";
    const storageKey = resolveVideoStorageKey("youtube", videoId, YOUTUBE_UNIT_CID);
    const trackKey = buildSubtitleSourceKey("yt-auto-segv2", "", "English");
    const rawItems: SubtitleBodyItem[] = [
      { from: 0, to: 2, content: "rawFreshLineOne." },
      { from: 2, to: 4, content: "rawFreshLineTwo." }
    ];
    await store.putRawTrack({
      bvid: storageKey.bvid,
      cid: storageKey.cid,
      trackKey,
      lang: "English",
      kind: "youtube-auto",
      items: rawItems
    });
    await store.putSegmentedTrack({
      bvid: storageKey.bvid,
      cid: storageKey.cid,
      trackKey,
      segmentationSig: "seg_legacy_v1_sig",
      items: [{ from: 0, to: 4, content: "staleSegV1MergedContent" }]
    });

    settingsStoreMock.getMergedSettings.mockResolvedValue({
      includeTimestampInBody: true,
      subtitleSegmentationStrategy: "auto"
    });

    const restored = await resolveAiConversationContext({
      site: "youtube",
      bvid: videoId,
      cid: YOUTUBE_UNIT_CID,
      selectedSubtitleId: "yt-auto-segv2",
      subtitleLang: "English",
      isVideoContext: true
    });
    expect(restored.subtitleBody).toEqual(rawItems);
    expect(restored.subtitleBody?.map((item) => item.content)).not.toContain("staleSegV1MergedContent");
  });
});
