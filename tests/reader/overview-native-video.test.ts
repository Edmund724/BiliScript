import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import type { OverviewAnalysis } from "../../apps/extension/src/ai/analysis.js";
import type { AiProvider } from "../../apps/extension/src/ai/types.js";
import {
  createNativeVideoStateStore,
  type NativeVideoClipLike,
  type NativeVideoProviderLike
} from "../../apps/extension/src/reader/native-video-state.js";
import { createOverviewCoordinator } from "../../apps/extension/src/reader/overview-coordinator.js";
import {
  buildOverviewTabBodyHtml,
  registerOverviewUiActions,
  renderReadingOverview,
  type OverviewUiActions
} from "../../apps/extension/src/reader/overview-ui.js";
import { ids } from "../../apps/extension/src/reader/state.js";

const OFFICIAL_GEMINI_PROVIDER = {
  protocol: "gemini" as const,
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: "gemini-2.5-flash"
} as AiProvider;

const OPENAI_PROVIDER = {
  protocol: "openai" as const,
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-key",
  model: "gpt-4o"
} as AiProvider;

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

function createYoutubeClip(overrides: Partial<NativeVideoClipLike> = {}): NativeVideoClipLike {
  return {
    site: "youtube",
    bvid: `yt~${VALID_VIDEO_ID}`,
    currentUrl: CANONICAL_URL,
    currentClipSignature: `youtube:${VALID_VIDEO_ID}`,
    videoDuration: 240,
    ...overrides
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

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

    store.setProvider(OFFICIAL_GEMINI_PROVIDER, createYoutubeClip({ videoDuration: 240 }));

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
    store.setProvider(OFFICIAL_GEMINI_PROVIDER, createYoutubeClip({ videoDuration: 600 }));
    expect(store.setEnabled(true)).toBe(true);
    expect(store.isActive()).toBe(true);

    store.syncClip(createYoutubeClip({ videoDuration: 3601 }));
    expect(store.getState().enabled).toBe(false);
    expect(store.isActive()).toBe(false);
  });

  it("resolves provider once via syncClip ensureProvider and isolates provider cache per store instance", async () => {
    const resolveA = vi.fn(async (): Promise<NativeVideoProviderLike | null> => OFFICIAL_GEMINI_PROVIDER);
    const resolveB = vi.fn(async (): Promise<NativeVideoProviderLike | null> => OPENAI_PROVIDER);
    const storeA = createNativeVideoStateStore({ resolveProvider: resolveA });
    const storeB = createNativeVideoStateStore({ resolveProvider: resolveB });
    const clip = createYoutubeClip({ videoDuration: 300 });

    storeA.syncClip(() => clip, { ensureProvider: true });
    await vi.waitFor(() => {
      expect(storeA.getState().eligibility.visible).toBe(true);
    });
    expect(resolveA).toHaveBeenCalledTimes(1);

    storeA.syncClip(() => createYoutubeClip({ videoDuration: 420 }), { ensureProvider: true });
    expect(resolveA).toHaveBeenCalledTimes(1);
    expect(storeA.getState().eligibility).toMatchObject({ visible: true, eligible: true, durationSeconds: 420 });

    await storeB.refresh(() => clip);
    expect(resolveB).toHaveBeenCalledTimes(1);
    expect(storeB.getState().eligibility).toEqual({ visible: false });
    expect(storeA.getState().eligibility).toMatchObject({ visible: true, eligible: true });
  });

  it("cancels stale async refreshes across overlapping default, chat-scoped, and clip-switch races", async () => {
    const defaultSlow = createDeferred<NativeVideoProviderLike | null>();
    const defaultFast = createDeferred<NativeVideoProviderLike | null>();
    const chatSlow = createDeferred<NativeVideoProviderLike | null>();
    const chatFast = createDeferred<NativeVideoProviderLike | null>();
    const preSwitchInflight = createDeferred<NativeVideoProviderLike | null>();

    const defaultQueue = [defaultSlow.promise, defaultFast.promise, preSwitchInflight.promise];
    const chatQueue = [chatSlow.promise, chatFast.promise];

    const store = createNativeVideoStateStore({
      resolveProvider: (opts) => {
        if (opts?.providerId) {
          return chatQueue.shift() ?? Promise.resolve(null);
        }
        return defaultQueue.shift() ?? Promise.resolve(null);
      }
    });

    const clip = createYoutubeClip({ videoDuration: 240 });
    const pDefaultSlow = store.refresh(() => clip);
    const pDefaultFast = store.refresh(() => clip);

    defaultFast.resolve(OFFICIAL_GEMINI_PROVIDER);
    await pDefaultFast;
    expect(store.getState().eligibility).toMatchObject({ visible: true, eligible: true });

    defaultSlow.resolve(OPENAI_PROVIDER);
    await pDefaultSlow;
    expect(store.getState().eligibility).toMatchObject({ visible: true, eligible: true });

    const pChatSlow = store.refresh(() => clip, { providerId: "chat_slow" });
    const pChatFast = store.refresh(() => clip, { providerId: "chat_fast" });

    chatFast.resolve(OPENAI_PROVIDER);
    await pChatFast;
    expect(store.getState().chatEligibility).toEqual({ visible: false });
    expect(store.getState().eligibility).toMatchObject({ visible: true, eligible: true });

    chatSlow.resolve(OFFICIAL_GEMINI_PROVIDER);
    await pChatSlow;
    expect(store.getState().chatEligibility).toEqual({ visible: false });

    const pPreSwitch = store.refresh(() => clip);
    store.resetForClipSwitch("youtube:OTHERVID999");
    preSwitchInflight.resolve(OFFICIAL_GEMINI_PROVIDER);
    await pPreSwitch;

    expect(store.getState()).toEqual({
      enabled: false,
      eligibility: { visible: false },
      chatEligibility: { visible: false },
      clipSignature: "youtube:OTHERVID999"
    });

    const nextClip = createYoutubeClip({
      bvid: "yt~OTHERVID999",
      currentUrl: "https://www.youtube.com/watch?v=OTHERVID999",
      currentClipSignature: "youtube:OTHERVID999",
      videoDuration: 180
    });
    store.syncClip(nextClip);
    expect(store.getState().eligibility).toMatchObject({
      visible: true,
      eligible: true,
      videoUrl: "https://www.youtube.com/watch?v=OTHERVID999"
    });
    expect(store.getState().chatEligibility).toEqual({ visible: false });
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
        chatEligibility: { visible: false },
        clipSignature: "bilibili:BV1"
      }
    });
    const bar = document.getElementById(ids.readingOverviewNativeVideoBar) as HTMLElement;
    expect(bar.hidden).toBe(true);
    expect(document.getElementById(ids.readingOverviewNativeVideoToggle)).toBeNull();

    const overLimitEligibility = {
      visible: true as const,
      eligible: false as const,
      reasonCode: "duration-exceeded" as const,
      reasonText: "视频超过 60 分钟上限，请使用字幕 + 混合召回"
    };
    renderReadingOverview({
      phase: "empty",
      analysis: null,
      aiChapters: false,
      generatedFor: "",
      nativeVideo: {
        enabled: false,
        eligibility: overLimitEligibility,
        chatEligibility: overLimitEligibility,
        clipSignature: "youtube:long"
      }
    });
    const toggle = document.getElementById(ids.readingOverviewNativeVideoToggle) as HTMLButtonElement;
    const reason = document.getElementById(ids.readingOverviewNativeVideoReason) as HTMLElement;
    expect(bar.hidden).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(reason.hidden).toBe(false);
    expect(reason.textContent).toContain("60 分钟上限");

    const eligible = {
      visible: true as const,
      eligible: true as const,
      videoUrl: CANONICAL_URL,
      durationSeconds: 300
    };
    renderReadingOverview({
      phase: "empty",
      analysis: null,
      aiChapters: false,
      generatedFor: "",
      nativeVideo: {
        enabled: false,
        eligibility: eligible,
        chatEligibility: eligible,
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
    nativeVideoStore.setProvider(OFFICIAL_GEMINI_PROVIDER, createYoutubeClip({ videoDuration: 200 }));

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
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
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
    expect(badge?.classList.contains("biliscript-reading-ov-meta")).toBe(true);
    expect(badge?.textContent).toBe("原生音画");
  });

  it("aborts retryWithSubtitle cleanly when the active video switches while ensureSubtitleFetch is in flight", async () => {
    const nativeVideoStore = createNativeVideoStateStore();
    nativeVideoStore.setProvider(OFFICIAL_GEMINI_PROVIDER, createYoutubeClip({ videoDuration: 200 }));
    nativeVideoStore.setEnabled(true);

    let currentClip = {
      site: "youtube" as const,
      currentUrl: CANONICAL_URL,
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      aid: "",
      title: "旧视频",
      author: "Creator",
      description: "",
      hotComments: [],
      videoDuration: 200,
      selectedSubtitleLang: "",
      selectedSubtitleId: "",
      selectedSubtitleUrl: "",
      subtitleBody: [] as Array<{ from: number; to: number; content: string }>,
      subtitleFetchState: "idle" as const,
      chapters: []
    };

    let resolveSubtitleFetch!: () => void;
    const ensureSubtitleFetch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSubtitleFetch = resolve;
        })
    );
    const runOverviewAnalysis = vi.fn(async () => ({
      summary: "不应该触发",
      chapters: [],
      quotes: []
    }));

    const coordinator = createOverviewCoordinator({
      getClip: () => currentClip,
      nativeVideo: nativeVideoStore,
      ensureSubtitleFetch,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    const retryPromise = coordinator.retryWithSubtitle();
    expect(ensureSubtitleFetch).toHaveBeenCalledTimes(1);

    currentClip = {
      ...currentClip,
      bvid: "yt~OTHERVID999",
      currentUrl: "https://www.youtube.com/watch?v=OTHERVID999",
      title: "新视频",
      subtitleBody: [{ from: 0, to: 10, content: "新视频字幕" }]
    };
    coordinator.reset();
    resolveSubtitleFetch();
    await retryPromise;

    expect(runOverviewAnalysis).not.toHaveBeenCalled();
  });
});
