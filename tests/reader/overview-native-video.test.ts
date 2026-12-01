import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import type { OverviewAnalysis } from "../../extension/ai/analysis.js";
import type { AiProvider } from "../../extension/ai/types.js";
import { evaluateYoutubeNativeVideoEligibility } from "../../extension/ai/youtube-native-video.js";
import { createNativeVideoStateStore } from "../../extension/reader/native-video-state.js";
import { createOverviewCoordinator } from "../../extension/reader/overview-coordinator.js";
import {
  buildOverviewTabBodyHtml,
  registerOverviewUiActions,
  renderReadingOverview,
  type OverviewUiActions
} from "../../extension/reader/overview-ui.js";
import { ids } from "../../extension/reader/state.js";

const OFFICIAL_GEMINI_PROVIDER = {
  protocol: "gemini" as const,
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: "gemini-2.5-flash"
} as AiProvider;

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

describe("native-video-state single-video store", () => {
  let chromeHost: ChromeHost;

  beforeEach(() => {
    chromeHost = installChromeHost();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps toggle in memory only, blocks ineligible activation, and resets on clip switch", () => {
    const syncSetSpy = vi.spyOn(chrome.storage.sync, "set");
    const localSetSpy = vi.spyOn(chrome.storage.local, "set");

    const store = createNativeVideoStateStore();
    const notifications: boolean[] = [];
    store.subscribe((snap) => notifications.push(snap.enabled));

    expect(store.getState().enabled).toBe(false);
    expect(store.isActive()).toBe(false);
    expect(store.setEnabled(true)).toBe(false);
    expect(store.isActive()).toBe(false);

    const eligible = evaluateYoutubeNativeVideoEligibility({
      site: "youtube",
      provider: OFFICIAL_GEMINI_PROVIDER,
      meta: { videoId: VALID_VIDEO_ID, durationSeconds: 240 }
    });
    store.updateEligibility(eligible, "youtube:dQw4w9WgXcQ");

    expect(store.setEnabled(true)).toBe(true);
    expect(store.isActive()).toBe(true);
    expect(store.getActivePayload()).toEqual({
      enabled: true,
      videoUrl: CANONICAL_URL,
      durationSeconds: 240,
      mode: "STATIC",
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });

    store.resetForClipSwitch("youtube:aaaaaaaaaaa");
    expect(store.getState().enabled).toBe(false);
    expect(store.isActive()).toBe(false);
    expect(store.getActivePayload()).toBeNull();
    expect(notifications).toEqual([false, true, false]);

    expect(syncSetSpy).not.toHaveBeenCalled();
    expect(localSetSpy).not.toHaveBeenCalled();
    expect(chromeHost.syncMap.size).toBe(0);
    expect(chromeHost.map.size).toBe(0);
  });

  it("deactivates immediately when eligibility turns hidden or ineligible", () => {
    const store = createNativeVideoStateStore();
    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 600 }
      }),
      "youtube:dQw4w9WgXcQ"
    );
    expect(store.setEnabled(true)).toBe(true);
    expect(store.isActive()).toBe(true);

    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 3601 }
      }),
      "youtube:dQw4w9WgXcQ"
    );
    expect(store.getState().enabled).toBe(false);
    expect(store.isActive()).toBe(false);
  });
});

describe("overview coordinator and UI native video integration", () => {
  beforeEach(() => {
    document.body.innerHTML = buildOverviewTabBodyHtml();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("hides toolbar when ineligible by site/provider, disables with reason when over 60 min, and hides copy when eligible-off", () => {
    renderReadingOverview({
      phase: "empty",
      analysis: null,
      aiChapters: false,
      generatedFor: "",
      nativeVideo: {
        enabled: false,
        eligibility: { visible: false },
        clipSignature: "bilibili:BV1"
      }
    });
    const bar = document.getElementById(ids.readingOverviewNativeVideoBar) as HTMLElement;
    const toggle = document.getElementById(ids.readingOverviewNativeVideoToggle) as HTMLButtonElement;
    const reason = document.getElementById(ids.readingOverviewNativeVideoReason) as HTMLElement;
    expect(bar.hidden).toBe(true);

    renderReadingOverview({
      phase: "empty",
      analysis: null,
      aiChapters: false,
      generatedFor: "",
      nativeVideo: {
        enabled: false,
        eligibility: {
          visible: true,
          eligible: false,
          reasonCode: "duration-exceeded",
          reasonText: "视频超过 60 分钟上限，请使用字幕 + 混合召回"
        },
        clipSignature: "youtube:long"
      }
    });
    expect(bar.hidden).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(reason.hidden).toBe(false);
    expect(reason.textContent).toContain("60 分钟上限");

    renderReadingOverview({
      phase: "empty",
      analysis: null,
      aiChapters: false,
      generatedFor: "",
      nativeVideo: {
        enabled: false,
        eligibility: {
          visible: true,
          eligible: true,
          videoUrl: CANONICAL_URL,
          durationSeconds: 300
        },
        clipSignature: "youtube:ok"
      }
    });
    expect(bar.hidden).toBe(false);
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(reason.hidden).toBe(true);
    expect(document.getElementById(ids.readingOverviewBody)?.textContent).not.toContain("Token 消耗较高");
  });

  it("bypasses empty subtitle gate when toggled on, shows active notice, and renders native-media source badge", async () => {
    const nativeVideoStore = createNativeVideoStateStore();
    nativeVideoStore.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 200 }
      }),
      `youtube:${VALID_VIDEO_ID}`
    );

    const nativeResult: OverviewAnalysis = {
      summary: "无字幕视频的原生音画概览。",
      chapters: [{ from: 0, to: 200, title: "全片要点", summary: "直接看片归纳" }],
      quotes: [{ from: 30, content: "原生音画理解很直观。" }],
      source: "native-media"
    };

    const runOverviewAnalysis = vi.fn(async () => nativeResult);
    const loadCachedOverviewAnalysis = vi.fn(async () => null);
    let capturedActions: OverviewUiActions | null = null;

    const coordinator = createOverviewCoordinator({
      getClip: () => ({
        site: "youtube",
        currentUrl: CANONICAL_URL,
        bvid: `yt~${VALID_VIDEO_ID}`,
        cid: "yt",
        aid: "",
        title: "无字幕公开视频",
        author: "Creator",
        description: "",
        hotComments: [],
        videoDuration: 200,
        selectedSubtitleLang: "",
        selectedSubtitleId: "",
        selectedSubtitleUrl: "",
        subtitleBody: [],
        chapters: []
      }),
      nativeVideo: nativeVideoStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis
        }) as unknown as typeof import("../../extension/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: (actions) => {
        capturedActions = actions;
        registerOverviewUiActions(actions);
      },
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    await coordinator.trigger();
    expect(coordinator.getPhase()).toBe("empty");
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    capturedActions!.toggleNativeVideo!();
    await vi.waitFor(() => {
      expect(coordinator.getPhase()).toBe("ready");
    });

    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    const firstArg = (runOverviewAnalysis.mock.calls[0] as unknown[] | undefined)?.[0] as
      | { context?: { nativeVideo?: unknown } }
      | undefined;
    expect(firstArg?.context?.nativeVideo).toEqual({
      enabled: true,
      videoUrl: CANONICAL_URL,
      durationSeconds: 200,
      mode: "STATIC",
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });

    const toggle = document.getElementById(ids.readingOverviewNativeVideoToggle) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const bodyText = document.getElementById(ids.readingOverviewBody)?.textContent || "";
    expect(bodyText).toContain("Token 消耗较高");
    expect(bodyText).toContain("仅公开视频可用");
    const badge = document.querySelector('[data-overview-source="native-media"]');
    expect(badge?.classList.contains("biliscript-reading-ov-badge")).toBe(true);
    expect(badge?.textContent).toBe("原生音画");
  });
});
