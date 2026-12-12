import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverviewAnalysis } from "../../apps/extension/src/ai/analysis.js";
import type { AiProvider, ImagePart } from "../../apps/extension/src/ai/types.js";
import { MISSING_PROVIDER_KEY_MESSAGE } from "../../apps/extension/src/core/overview-setup-error.js";
import type { ClipState, NoSubtitleReason, SubtitleBodyItem, SubtitleFetchState } from "../../apps/extension/src/core/state.js";
import { createChatRuntime, type ChatRuntimePort, type CommittedChatTurnInfo } from "../../apps/extension/src/chat/chat-runtime.js";
import {
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "../../apps/extension/src/chat/chat-state.js";
import { createSendGate } from "../../apps/extension/src/chat/send-gate.js";
import { buildChatTabBodyHtml } from "../../apps/extension/src/reader/chat-template.js";
import {
  createNativeVideoStateStore,
  syncNativeVideoToggleBar,
  type NativeVideoStateStore
} from "../../apps/extension/src/reader/native-video-state.js";
import { createOverviewCoordinator } from "../../apps/extension/src/reader/overview-coordinator.js";
import {
  buildOverviewTabBodyHtml,
  onReadingOverviewClick,
  registerOverviewUiActions,
  syncOverviewNativeVideoBar,
  type OverviewUiActions
} from "../../apps/extension/src/reader/overview-ui.js";
import { ids } from "../../apps/extension/src/reader/state.js";

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

const OFFICIAL_GEMINI_PROVIDER: AiProvider = {
  protocol: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: "gemini-2.5-flash"
};

const SAMPLE_SUBTITLES: SubtitleBodyItem[] = [
  { from: 0, to: 8, content: "第一句字幕内容" },
  { from: 8, to: 16, content: "第二句字幕内容" }
];

const SAMPLE_IMAGE: ImagePart = {
  mime: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
};

function createEligibleNativeStore(): NativeVideoStateStore {
  const store = createNativeVideoStateStore();
  store.setProvider(OFFICIAL_GEMINI_PROVIDER, {
    site: "youtube",
    bvid: `yt~${VALID_VIDEO_ID}`,
    currentUrl: CANONICAL_URL,
    currentClipSignature: `youtube:${VALID_VIDEO_ID}`,
    videoDuration: 240
  });
  store.setEnabled(true);
  return store;
}

function createOverviewClip(overrides: {
  subtitleBody?: SubtitleBodyItem[];
  subtitleFetchState?: SubtitleFetchState;
  noSubtitleReason?: NoSubtitleReason;
} = {}) {
  return {
    site: "youtube" as const,
    currentUrl: CANONICAL_URL,
    bvid: `yt~${VALID_VIDEO_ID}`,
    cid: "yt",
    aid: "",
    title: "测试原生看片视频",
    author: "Creator",
    description: "",
    hotComments: [],
    videoDuration: 240,
    selectedSubtitleLang: "zh-CN",
    selectedSubtitleId: "sub-1",
    selectedSubtitleUrl: "",
    subtitleBody: overrides.subtitleBody ?? SAMPLE_SUBTITLES,
    ...(overrides.subtitleFetchState !== undefined ? { subtitleFetchState: overrides.subtitleFetchState } : {}),
    ...(overrides.noSubtitleReason !== undefined ? { noSubtitleReason: overrides.noSubtitleReason } : {}),
    chapters: []
  };
}

function createScriptedChatPortFactory(
  script: Array<{ kind: "error"; error: string } | { kind: "done"; reply: string }>
) {
  const postedPayloads: Array<Record<string, unknown>> = [];
  let callIndex = 0;
  const connectPort = vi.fn(async (): Promise<ChatRuntimePort> => {
    const step = script[callIndex] ?? { kind: "done", reply: "默认回复" };
    callIndex += 1;
    const msgListeners: Array<(msg: unknown) => void> = [];
    return {
      name: "offscreen-chat",
      postMessage(raw: unknown) {
        const payload = structuredClone(raw) as Record<string, unknown>;
        postedPayloads.push(payload);
        queueMicrotask(() => {
          const emit = (ev: unknown) => msgListeners.forEach((fn) => fn(ev));
          if (step.kind === "error") {
            emit({ type: "error", error: step.error });
            return;
          }
          emit({ type: "token", data: step.reply });
          emit({
            type: "done",
            ...(payload.nativeVideo ? {} : { cachedContextKey: String(payload.contextKey || "") })
          });
        });
      },
      disconnect: vi.fn(),
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: vi.fn() }
    };
  });
  return { connectPort, postedPayloads };
}

describe("overview native video runtime error interruption and retry-with-subtitle", () => {
  beforeEach(() => {
    document.body.innerHTML = buildOverviewTabBodyHtml() + buildChatTabBodyHtml("youtube");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("interrupts on native video runtime error without silent fallback, keeps toggle on, and retries with subtitles on click", async () => {
    const nativeStore = createEligibleNativeStore();
    const chatBarEls = {
      bar: document.getElementById(ids.readingChatNativeVideoBar),
      toggle: document.getElementById(ids.readingChatNativeVideoToggle) as HTMLButtonElement,
      reason: document.getElementById(ids.readingChatNativeVideoReason),
      notice: document.getElementById(ids.readingChatNativeVideoNotice)
    };
    const syncBars = () => {
      syncOverviewNativeVideoBar(nativeStore.getState());
      syncNativeVideoToggleBar(chatBarEls, nativeStore.getState(), "chat");
    };
    nativeStore.subscribe(syncBars);
    syncBars();

    const subtitleResult: OverviewAnalysis = {
      summary: "基于字幕生成的概览结果。",
      chapters: [{ from: 0, to: 16, title: "开场", summary: "字幕总结" }],
      quotes: [{ from: 4, content: "第一句字幕内容" }],
      source: "subtitle"
    };
    const runOverviewAnalysis = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED: Video is private"), { status: 403 }))
      .mockResolvedValueOnce(subtitleResult);

    let capturedActions: OverviewUiActions | null = null;
    const coordinator = createOverviewCoordinator({
      getClip: () => createOverviewClip({ subtitleBody: SAMPLE_SUBTITLES, subtitleFetchState: "ready" }),
      nativeVideo: nativeStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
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

    await coordinator.trigger({ manual: true });

    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(nativeStore.isActive()).toBe(true);
    const failedSnap = coordinator.getSnapshot();
    expect(failedSnap).toMatchObject({
      phase: "error",
      nativeVideoFailed: true,
      errorText: expect.stringContaining("无法被 Gemini 访问")
    });

    const errorStrip = document.querySelector(".biliscript-reading-ov-strip.is-error") as HTMLElement;
    expect(errorStrip.textContent).toContain("原生看片失败：当前视频无法被 Gemini 访问");
    expect(errorStrip.textContent).not.toContain("概览生成失败：原生看片失败");

    const retrySubtitleBtn = errorStrip.querySelector<HTMLButtonElement>(
      'button[data-overview-action="retry-with-subtitle"]'
    );
    const retryBtn = errorStrip.querySelector<HTMLButtonElement>('button[data-overview-action="retry"]');
    expect(retrySubtitleBtn?.classList.contains("is-primary")).toBe(true);
    expect(retrySubtitleBtn?.textContent).toBe("改用字幕重试");
    expect(retryBtn?.textContent).toBe("重试");

    onReadingOverviewClick(
      { target: retrySubtitleBtn } as unknown as MouseEvent,
      capturedActions!
    );

    await vi.waitFor(() => {
      expect(coordinator.getPhase()).toBe("ready");
    });

    expect(nativeStore.isActive()).toBe(false);
    expect(nativeStore.getState().enabled).toBe(false);
    expect(document.getElementById(ids.readingOverviewNativeVideoToggle)?.getAttribute("aria-pressed")).toBe("false");
    expect(chatBarEls.toggle.getAttribute("aria-pressed")).toBe("false");
    expect(coordinator.getSnapshot().nativeVideoFailed).toBeUndefined();

    expect(runOverviewAnalysis).toHaveBeenCalledTimes(2);
    const secondCallArg = (runOverviewAnalysis.mock.calls[1] as unknown[] | undefined)?.[0] as {
      forceRefresh?: boolean;
      context?: { nativeVideo?: unknown; subtitleBody?: SubtitleBodyItem[] };
    };
    expect(secondCallArg.forceRefresh).toBe(true);
    expect(secondCallArg.context?.nativeVideo).toBeUndefined();
    expect(secondCallArg.context?.subtitleBody).toHaveLength(2);
  });

  it("preserves setup errors and AbortError semantics without misclassifying as native video runtime failure", async () => {
    const nativeStore = createEligibleNativeStore();
    const runOverviewAnalysis = vi
      .fn()
      .mockRejectedValueOnce(new Error(MISSING_PROVIDER_KEY_MESSAGE))
      .mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));

    const coordinator = createOverviewCoordinator({
      getClip: () => createOverviewClip({ subtitleBody: SAMPLE_SUBTITLES, subtitleFetchState: "ready" }),
      nativeVideo: nativeStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: (actions) => registerOverviewUiActions(actions),
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    await coordinator.trigger({ manual: true });
    const setupSnap = coordinator.getSnapshot();
    expect(setupSnap.phase).toBe("error");
    expect(setupSnap.nativeVideoFailed).toBeUndefined();
    expect(document.querySelector('button[data-overview-action="setup"]')).not.toBeNull();
    expect(document.querySelector('button[data-overview-action="retry-with-subtitle"]')).toBeNull();

    await coordinator.trigger({ forceRefresh: true, manual: true });
    const abortedSnap = coordinator.getSnapshot();
    expect(abortedSnap.phase).toBe("idle");
    expect(abortedSnap.nativeVideoFailed).toBeUndefined();
  });

  it("enters guided empty state with ASR settings CTA when retrying with subtitles on subtitle-less video without ASR config", async () => {
    const nativeStore = createEligibleNativeStore();
    const openTranscribeSettings = vi.fn();
    const runOverviewAnalysis = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("Gateway Timeout"), { status: 504 }));

    let capturedActions: OverviewUiActions | null = null;
    const coordinator = createOverviewCoordinator({
      getClip: () =>
        createOverviewClip({
          subtitleBody: [],
          subtitleFetchState: "empty",
          noSubtitleReason: "no-asr-config"
        }),
      nativeVideo: nativeStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: (actions) => {
        capturedActions = actions;
        registerOverviewUiActions(actions);
      },
      openTranscribeSettings,
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    await coordinator.trigger({ manual: true });
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot().nativeVideoFailed).toBe(true);

    await coordinator.retryWithSubtitle();

    expect(nativeStore.isActive()).toBe(false);
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    const snap = coordinator.getSnapshot();
    expect(snap.phase).toBe("empty");
    expect(snap.nativeVideoFailed).toBeUndefined();

    const body = document.getElementById(ids.readingOverviewBody) as HTMLElement;
    expect(body.textContent).toContain("已切换回字幕模式，当前视频暂无可用字幕");
    const settingsBtn = body.querySelector<HTMLButtonElement>(
      'button[data-overview-action="open-transcribe-settings"]'
    );
    expect(settingsBtn?.textContent).toBe("前往设置");

    onReadingOverviewClick({ target: settingsBtn } as unknown as MouseEvent, capturedActions!);
    expect(openTranscribeSettings).toHaveBeenCalledTimes(1);
  });

  it("shows manual ASR CTA for youtube-no-subtitles after switching back from failed native video", async () => {
    const nativeStore = createEligibleNativeStore();
    const runOverviewAnalysis = vi.fn().mockRejectedValueOnce(new Error("HTTP 429: Too Many Requests"));

    const coordinator = createOverviewCoordinator({
      getClip: () =>
        createOverviewClip({
          subtitleBody: [],
          subtitleFetchState: "empty",
          noSubtitleReason: "youtube-no-subtitles"
        }),
      nativeVideo: nativeStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: (actions) => registerOverviewUiActions(actions),
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    await coordinator.trigger({ manual: true });
    await coordinator.retryWithSubtitle();

    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getPhase()).toBe("empty");
    const body = document.getElementById(ids.readingOverviewBody) as HTMLElement;
    expect(body.textContent).toContain("已切换回字幕模式，当前视频暂无可用字幕");
    expect(body.querySelector('button[data-overview-action="manual-asr"]')?.textContent).toBe("使用语音转写");
  });

  it("triggers subtitle fetch when subtitles are idle on retry-with-subtitle and generates overview once ready", async () => {
    const nativeStore = createEligibleNativeStore();
    const clip = createOverviewClip({
      subtitleBody: [],
      subtitleFetchState: "idle"
    });
    const ensureSubtitleFetch = vi.fn(async () => {
      clip.subtitleBody = SAMPLE_SUBTITLES;
      clip.subtitleFetchState = "ready";
    });
    const subtitleResult: OverviewAnalysis = {
      summary: "抓取字幕后生成的概览。",
      chapters: [{ from: 0, to: 16, title: "要点", summary: "概述" }],
      quotes: [],
      source: "subtitle"
    };
    const runOverviewAnalysis = vi
      .fn()
      .mockRejectedValueOnce(new Error("Stream timed out"))
      .mockResolvedValueOnce(subtitleResult);

    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      nativeVideo: nativeStore,
      ensureSubtitleFetch,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: (actions) => registerOverviewUiActions(actions),
      now: () => 1_000,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval
    });

    await coordinator.trigger({ manual: true });
    expect(coordinator.getSnapshot().nativeVideoFailed).toBe(true);

    await coordinator.retryWithSubtitle();

    expect(ensureSubtitleFetch).toHaveBeenCalledTimes(1);
    expect(nativeStore.isActive()).toBe(false);
    expect(coordinator.getPhase()).toBe("ready");
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(2);
  });

  it("clears nativeVideoFailed when toggling native video off manually", async () => {
    const nativeStore = createEligibleNativeStore();
    const runOverviewAnalysis = vi.fn().mockRejectedValueOnce(new Error("HTTP 403 Forbidden"));
    let capturedActions: OverviewUiActions | null = null;

    const coordinator = createOverviewCoordinator({
      getClip: () => createOverviewClip({ subtitleBody: SAMPLE_SUBTITLES, subtitleFetchState: "ready" }),
      nativeVideo: nativeStore,
      isReadingViewOpen: () => true,
      resolveProvider: async () => OFFICIAL_GEMINI_PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: vi.fn(async () => null)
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

    await coordinator.trigger({ manual: true });
    expect(coordinator.getSnapshot().nativeVideoFailed).toBe(true);

    capturedActions!.toggleNativeVideo!();
    expect(nativeStore.isActive()).toBe(false);
    expect(coordinator.getPhase()).toBe("idle");
    expect(coordinator.getSnapshot().nativeVideoFailed).toBeUndefined();
  });
});

describe("AI chat native video runtime error interruption and retry-with-subtitle", () => {
  beforeEach(() => {
    resetChatSessionStateForTests();
    document.body.innerHTML =
      buildOverviewTabBodyHtml() +
      buildChatTabBodyHtml("youtube") +
      '<div id="test-messages"></div><textarea id="test-input"></textarea>';
    chatSessionStateForTests.currentContextKey = `youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.liveContextKey = `youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.webSearchEnabled = false;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("interrupts without silent fallback on native error, keeps toggle on, and resends prompt + image via subtitle + frame pipeline on click", async () => {
    const nativeStore = createEligibleNativeStore();
    const chatBarEls = {
      bar: document.getElementById(ids.readingChatNativeVideoBar),
      toggle: document.getElementById(ids.readingChatNativeVideoToggle) as HTMLButtonElement,
      reason: document.getElementById(ids.readingChatNativeVideoReason),
      notice: document.getElementById(ids.readingChatNativeVideoNotice)
    };
    const syncBars = () => {
      syncOverviewNativeVideoBar(nativeStore.getState());
      syncNativeVideoToggleBar(chatBarEls, nativeStore.getState(), "chat");
    };
    nativeStore.subscribe(syncBars);
    syncBars();

    chatSessionStateForTests.contextData = {
      site: "youtube",
      url: CANONICAL_URL,
      title: "原生看片对话测试",
      subtitleBody: SAMPLE_SUBTITLES,
      subtitleFetchState: "ready"
    };

    const { connectPort, postedPayloads } = createScriptedChatPortFactory([
      { kind: "error", error: "HTTP 429: RESOURCE_EXHAUSTED: You exceeded your current quota (8 hours per day)" },
      { kind: "done", reply: "已按字幕与截帧回答" }
    ]);
    const committed: CommittedChatTurnInfo[] = [];
    const messagesEl = document.getElementById("test-messages") as HTMLElement;
    const inputEl = document.getElementById("test-input") as HTMLTextAreaElement;
    let draftImages: ImagePart[] = [SAMPLE_IMAGE];

    const runtime = createChatRuntime({
      messages: messagesEl,
      input: inputEl,
      store: {
        isCurrent: () => true,
        persistCurrent: vi.fn(async () => {})
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn(),
        onTurnFailedRestoreDraft: ({ text, images }) => {
          inputEl.value = text;
          draftImages = images.map((img) => ({ ...img }));
        }
      },
      ensureCurrentContextForSend: async () => ({ pass: true }),
      getProviderId: () => "gemini_official",
      getSelectedModel: () => "gemini-2.5-flash",
      getInputImages: () => draftImages,
      takeInputImages: () => {
        const taken = draftImages;
        draftImages = [];
        return taken;
      },
      canUseVideoFrameTool: async () => true,
      getNativeVideoPayload: () => nativeStore.getActivePayload(),
      onDisableNativeVideo: () => {
        nativeStore.setEnabled(false);
      },
      getTimestampNavDeps: () => ({
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort,
      onTurnCommitted: (info) => committed.push(info),
      smoothStream: false
    });

    await runtime.sendTurn("黑板上写了什么？");
    await runtime.settleTurn();

    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0]?.nativeVideo).toMatchObject({ enabled: true, videoUrl: CANONICAL_URL });
    expect(nativeStore.isActive()).toBe(true);

    const errorBadge = messagesEl.querySelector(".chat-msg-error") as HTMLElement;
    expect(errorBadge.textContent).toContain("原生看片失败：已达到 Gemini 每日视频处理额度上限");
    expect(errorBadge.textContent).not.toContain("错误：原生看片失败");

    const retrySubtitleBtn = messagesEl.querySelector<HTMLButtonElement>(
      '.chat-msg-retry-subtitle-btn[data-action="retry-with-subtitle"]'
    );
    const retryBtn = messagesEl.querySelector<HTMLButtonElement>(".chat-msg-retry-btn");
    expect(retrySubtitleBtn?.textContent).toBe("改用字幕重试");
    expect(retryBtn).not.toBeNull();

    retrySubtitleBtn!.click();
    await vi.waitFor(() => {
      expect(committed).toHaveLength(1);
    });

    expect(nativeStore.isActive()).toBe(false);
    expect(document.getElementById(ids.readingOverviewNativeVideoToggle)?.getAttribute("aria-pressed")).toBe("false");
    expect(chatBarEls.toggle.getAttribute("aria-pressed")).toBe("false");
    expect(postedPayloads).toHaveLength(2);
    expect(postedPayloads[1]?.nativeVideo).toBeUndefined();
    expect(postedPayloads[1]?.videoFrameToolEnabled).toBe(true);
    expect((postedPayloads[1]?.context as { subtitleBody?: SubtitleBodyItem[] })?.subtitleBody).toHaveLength(2);
    expect(postedPayloads[1]?.prompt).toBe("黑板上写了什么？");
    expect(postedPayloads[1]?.images).toEqual([SAMPLE_IMAGE]);
    expect(messagesEl.querySelector('[data-uncommitted-failed-turn="1"]')).toBeNull();
  });

  it("blocks retry-with-subtitle via sendGate on subtitle-less video without ASR config while preserving draft + images", async () => {
    const nativeStore = createEligibleNativeStore();
    const emptyClip = {
      site: "youtube",
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      subtitleBody: [],
      subtitleFetchState: "empty" as const,
      noSubtitleReason: "no-asr-config" as const
    };
    chatSessionStateForTests.contextData = {
      site: "youtube",
      url: CANONICAL_URL,
      title: "无字幕视频",
      subtitleBody: [],
      subtitleFetchState: "empty",
      noSubtitleReason: "no-asr-config"
    };

    const showInputNotice = vi.fn();
    const clearInputNotice = vi.fn();
    const startSubtitleFetch = vi.fn(async () => true);

    const sendGate = createSendGate({
      loadContextState: vi.fn(async () => true),
      hydratePinned: vi.fn(async () => true),
      inputNotice: { show: showInputNotice, clear: clearInputNotice },
      replayInFlight: () => null,
      isSessionClosed: () => false,
      isReaderTranscribing: () => false,
      asrNotice: null,
      pageBvid: () => `yt~${VALID_VIDEO_ID}`,
      clip: () => emptyClip as unknown as ClipState,
      startSubtitleFetch,
      subscribeStatusPhase: () => () => {},
      isNativeVideoActive: () => nativeStore.isActive()
    });

    const { connectPort, postedPayloads } = createScriptedChatPortFactory([
      { kind: "error", error: "HTTP 403 PERMISSION_DENIED: Video is private" }
    ]);
    const messagesEl = document.getElementById("test-messages") as HTMLElement;
    const inputEl = document.getElementById("test-input") as HTMLTextAreaElement;
    let draftImages: ImagePart[] = [SAMPLE_IMAGE];

    const runtime = createChatRuntime({
      messages: messagesEl,
      input: inputEl,
      store: {
        isCurrent: () => true,
        persistCurrent: vi.fn(async () => {})
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: showInputNotice, clear: clearInputNotice },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn(),
        onTurnFailedRestoreDraft: ({ text, images }) => {
          inputEl.value = text;
          draftImages = images.map((img) => ({ ...img }));
        }
      },
      ensureCurrentContextForSend: () => sendGate.ensureContextForSend(),
      getProviderId: () => "gemini_official",
      getSelectedModel: () => "gemini-2.5-flash",
      getInputImages: () => draftImages,
      takeInputImages: () => {
        const taken = draftImages;
        draftImages = [];
        return taken;
      },
      canUseVideoFrameTool: async () => true,
      getNativeVideoPayload: () => nativeStore.getActivePayload(),
      onDisableNativeVideo: () => {
        nativeStore.setEnabled(false);
      },
      getTimestampNavDeps: () => ({
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort,
      smoothStream: false
    });

    await runtime.sendTurn("请概括这段画面");
    await runtime.settleTurn();

    expect(postedPayloads).toHaveLength(1);
    expect(inputEl.value).toBe("请概括这段画面");
    expect(draftImages).toEqual([SAMPLE_IMAGE]);

    const retrySubtitleBtn = messagesEl.querySelector<HTMLButtonElement>(
      '.chat-msg-retry-subtitle-btn[data-action="retry-with-subtitle"]'
    );
    expect(retrySubtitleBtn).not.toBeNull();

    retrySubtitleBtn!.click();

    await vi.waitFor(() => {
      expect(showInputNotice).toHaveBeenCalledTimes(1);
    });

    expect(nativeStore.isActive()).toBe(false);
    expect(sendGate.isNoSubtitleBlocked()).toBe(true);
    expect(showInputNotice).toHaveBeenCalledWith(
      expect.stringContaining("语音识别平台不可用"),
      0,
      expect.objectContaining({
        openSettingsAction: true,
        settingsTarget: "asr",
        action: expect.objectContaining({ label: "重新抓取" })
      })
    );
    expect(postedPayloads).toHaveLength(1);
    expect(connectPort).toHaveBeenCalledTimes(1);
    expect(inputEl.value).toBe("请概括这段画面");
    expect(draftImages).toEqual([SAMPLE_IMAGE]);
    await vi.waitFor(() => {
      expect(retrySubtitleBtn!.disabled).toBe(false);
    });
  });

  it("shows manual toggle-off guidance instead of retry button copy when branch regeneration fails in native video mode", async () => {
    const nativeStore = createEligibleNativeStore();
    chatSessionStateForTests.contextData = {
      site: "youtube",
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      url: CANONICAL_URL,
      title: "原生看片重生成测试",
      subtitleBody: SAMPLE_SUBTITLES,
      subtitleFetchState: "ready"
    };
    chatSessionStateForTests.currentContextKey = `video:youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.liveContextKey = `video:youtube:${VALID_VIDEO_ID}`;
    const { connectPort } = createScriptedChatPortFactory([
      { kind: "done", reply: "首轮回答。" },
      { kind: "error", error: "HTTP 403 PERMISSION_DENIED: Video is private" }
    ]);
    const messagesEl = document.getElementById("test-messages") as HTMLElement;
    const inputEl = document.getElementById("test-input") as HTMLTextAreaElement;
    const showMessagesNotice = vi.fn();

    const runtime = createChatRuntime({
      messages: messagesEl,
      input: inputEl,
      store: {
        isCurrent: () => true,
        persistCurrent: vi.fn(async () => {})
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: showMessagesNotice, clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn()
      },
      ensureCurrentContextForSend: async () => ({ pass: true }),
      getProviderId: () => "gemini_official",
      getSelectedModel: () => "gemini-2.5-flash",
      getInputImages: () => [],
      takeInputImages: () => [],
      canUseVideoFrameTool: async () => true,
      getNativeVideoPayload: () => nativeStore.getActivePayload("chat"),
      onDisableNativeVideo: () => {
        nativeStore.setEnabled(false);
      },
      getTimestampNavDeps: () => ({
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort,
      smoothStream: false
    });

    await runtime.sendTurn("第一轮提问");
    await runtime.settleTurn();

    const regenBtn = messagesEl.querySelector<HTMLButtonElement>(".chat-msg-regenerate-btn");
    expect(regenBtn).not.toBeNull();
    regenBtn!.click();
    await vi.waitFor(() => {
      expect(showMessagesNotice).toHaveBeenCalledTimes(1);
    });

    const noticeText = String(showMessagesNotice.mock.calls[0]?.[0] ?? "");
    expect(noticeText).toContain("请关闭原生看片开关后重试。");
    expect(noticeText).not.toContain("改用字幕重试");
  });
});
