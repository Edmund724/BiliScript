import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateYoutubeNativeVideoEligibility } from "../../extension/ai/youtube-native-video.js";
import type { AiProvider, ImagePart } from "../../extension/ai/types.js";
import {
  createNativeVideoStateStore,
  syncChatNativeVideoEligibility,
  syncNativeVideoEligibilityForProvider
} from "../../extension/reader/native-video-state.js";
import {
  buildOverviewTabBodyHtml,
  syncOverviewNativeVideoBar
} from "../../extension/reader/overview-ui.js";
import { buildChatTabBodyHtml } from "../../extension/reader/chat-template.js";
import {
  CHAT_NATIVE_VIDEO_ACTIVE_NOTICE,
  syncChatNativeVideoBar
} from "../../extension/reader/chat-native-video-ui.js";
import { createSendGate } from "../../extension/chat/send-gate.js";
import { createChatRuntime, type ChatPort, type CommittedChatTurnInfo } from "../../extension/chat/chat-runtime.js";
import {
  chatSessionState,
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "../../extension/chat/chat-state.js";
import { ids } from "../../extension/reader/state.js";
import type { ClipState } from "../../extension/core/state.js";

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

const OFFICIAL_GEMINI_PROVIDER: AiProvider = {
  protocol: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: "gemini-2.5-flash"
};

const OPENAI_PROVIDER: AiProvider = {
  protocol: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-key",
  model: "gpt-4o"
};

const SAMPLE_IMAGE: ImagePart = {
  mime: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
};

function createMockChatPortFactory(state: {
  mode: "done" | "error";
  postedPayloads: Array<Record<string, unknown>>;
}): () => Promise<ChatPort> {
  return vi.fn(async (): Promise<ChatPort> => {
    const msgListeners: Array<(msg: unknown) => void> = [];
    return {
      name: "offscreen-chat",
      postMessage(raw: unknown) {
        const payload = structuredClone(raw) as Record<string, unknown>;
        state.postedPayloads.push(payload);
        queueMicrotask(() => {
          const emit = (ev: unknown) => msgListeners.forEach((fn) => fn(ev));
          const events =
            state.mode === "error"
              ? [{ type: "error", error: "原生视频请求失败 (400)" }]
              : [
                  { type: "token", data: `回复：${String(payload.prompt || "")}` },
                  {
                    type: "done",
                    ...(payload.nativeVideo ? {} : { cachedContextKey: String(payload.contextKey || "") })
                  }
                ];
          events.forEach(emit);
        });
      },
      disconnect: vi.fn(),
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: vi.fn() }
    };
  });
}

describe("overview and AI chat shared nativeVideoState UI sync", () => {
  beforeEach(() => {
    document.body.innerHTML = buildOverviewTabBodyHtml() + buildChatTabBodyHtml("youtube");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("synchronizes toggle state across overview and chat, enforces visibility/disabled rules, and resets on video switch", () => {
    const store = createNativeVideoStateStore();
    const overviewBar = document.getElementById(ids.readingOverviewNativeVideoBar) as HTMLElement;
    const getOverviewToggle = () =>
      document.getElementById(ids.readingOverviewNativeVideoToggle) as HTMLButtonElement | null;
    const getOverviewReason = () =>
      document.getElementById(ids.readingOverviewNativeVideoReason) as HTMLElement | null;

    const chatBar = document.getElementById(ids.readingChatNativeVideoBar) as HTMLElement;
    const chatToggle = document.getElementById(ids.readingChatNativeVideoToggle) as HTMLButtonElement;
    const chatReason = document.getElementById(ids.readingChatNativeVideoReason) as HTMLElement;
    const chatNotice = document.getElementById(ids.readingChatNativeVideoNotice) as HTMLElement;

    const syncBoth = () => {
      const snap = store.getState();
      syncOverviewNativeVideoBar(snap);
      syncChatNativeVideoBar(
        { bar: chatBar, toggle: chatToggle, reason: chatReason, notice: chatNotice },
        snap
      );
    };
    store.subscribe(syncBoth);
    overviewBar.addEventListener("click", (event) => {
      if ((event.target as Element | null)?.closest('[data-overview-action="toggle-native-video"]')) {
        store.toggle("overview");
      }
    });
    chatToggle.addEventListener("click", () => store.toggle("chat"));

    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OPENAI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 200 }
      }),
      `youtube:${VALID_VIDEO_ID}`
    );
    expect(overviewBar.hidden).toBe(true);
    expect(getOverviewToggle()).toBeNull();
    expect(chatBar.hidden).toBe(true);

    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 3601 }
      }),
      `youtube:${VALID_VIDEO_ID}`
    );
    expect(overviewBar.hidden).toBe(false);
    expect(chatBar.hidden).toBe(false);
    expect(getOverviewToggle()?.disabled).toBe(true);
    expect(chatToggle.disabled).toBe(true);
    expect(getOverviewReason()?.hidden).toBe(false);
    expect(chatReason.hidden).toBe(false);
    expect(chatReason.textContent).toContain("60 分钟上限");
    expect(chatNotice.hidden).toBe(true);

    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 300 }
      }),
      `youtube:${VALID_VIDEO_ID}`
    );
    expect(getOverviewToggle()?.disabled).toBe(false);
    expect(chatToggle.disabled).toBe(false);
    expect(chatToggle.getAttribute("aria-pressed")).toBe("false");
    expect(chatReason.hidden).toBe(true);
    expect(chatNotice.hidden).toBe(true);

    getOverviewToggle()!.click();
    expect(store.isActive()).toBe(true);
    expect(store.isChatActive()).toBe(true);
    expect(getOverviewToggle()?.getAttribute("aria-pressed")).toBe("true");
    expect(chatToggle.getAttribute("aria-pressed")).toBe("true");
    expect(chatNotice.hidden).toBe(false);
    expect(chatNotice.textContent).toBe(CHAT_NATIVE_VIDEO_ACTIVE_NOTICE);

    chatToggle.click();
    expect(store.isActive()).toBe(false);
    expect(store.isChatActive()).toBe(false);
    expect(getOverviewToggle()?.getAttribute("aria-pressed")).toBe("false");
    expect(chatToggle.getAttribute("aria-pressed")).toBe("false");
    expect(chatNotice.hidden).toBe(true);

    chatToggle.click();
    expect(store.isActive()).toBe(true);
    store.resetForClipSwitch("youtube:otherVideo11");
    expect(store.getState().enabled).toBe(false);
    expect(overviewBar.hidden).toBe(true);
    expect(getOverviewToggle()).toBeNull();
    expect(chatBar.hidden).toBe(true);
  });

  it("hides and deactivates native video immediately when default provider switches to non-Gemini", () => {
    const store = createNativeVideoStateStore();
    const chatBar = document.getElementById(ids.readingChatNativeVideoBar) as HTMLElement;
    const chatToggle = document.getElementById(ids.readingChatNativeVideoToggle) as HTMLButtonElement;
    const chatReason = document.getElementById(ids.readingChatNativeVideoReason) as HTMLElement;
    const chatNotice = document.getElementById(ids.readingChatNativeVideoNotice) as HTMLElement;
    store.subscribe((snap) =>
      syncChatNativeVideoBar(
        { bar: chatBar, toggle: chatToggle, reason: chatReason, notice: chatNotice },
        snap
      )
    );

    const clip = {
      site: "youtube" as const,
      bvid: `yt~${VALID_VIDEO_ID}`,
      currentUrl: CANONICAL_URL,
      currentClipSignature: `youtube:${VALID_VIDEO_ID}`,
      videoDuration: 240
    };
    syncNativeVideoEligibilityForProvider(clip, OFFICIAL_GEMINI_PROVIDER, store);
    expect(store.setEnabled(true)).toBe(true);
    expect(chatBar.hidden).toBe(false);
    expect(store.isActive()).toBe(true);

    syncNativeVideoEligibilityForProvider(clip, OPENAI_PROVIDER, store);
    expect(store.isActive()).toBe(false);
    expect(store.isChatActive()).toBe(false);
    expect(store.getActivePayload()).toBeNull();
    expect(chatBar.hidden).toBe(true);
  });

  it("decouples overview default provider eligibility from chat local provider override in both directions", () => {
    const store = createNativeVideoStateStore();
    const overviewBar = document.getElementById(ids.readingOverviewNativeVideoBar) as HTMLElement;
    const chatBar = document.getElementById(ids.readingChatNativeVideoBar) as HTMLElement;
    const chatToggle = document.getElementById(ids.readingChatNativeVideoToggle) as HTMLButtonElement;
    const chatReason = document.getElementById(ids.readingChatNativeVideoReason) as HTMLElement;
    const chatNotice = document.getElementById(ids.readingChatNativeVideoNotice) as HTMLElement;
    const syncBoth = (snap = store.getState()) => {
      syncOverviewNativeVideoBar(snap);
      syncChatNativeVideoBar(
        { bar: chatBar, toggle: chatToggle, reason: chatReason, notice: chatNotice },
        snap
      );
    };
    store.subscribe(syncBoth);

    const clip = {
      site: "youtube" as const,
      bvid: `yt~${VALID_VIDEO_ID}`,
      currentUrl: CANONICAL_URL,
      currentClipSignature: `youtube:${VALID_VIDEO_ID}`,
      videoDuration: 240
    };

    syncNativeVideoEligibilityForProvider(clip, OPENAI_PROVIDER, store);
    syncChatNativeVideoEligibility(clip, OFFICIAL_GEMINI_PROVIDER, store);
    expect(overviewBar.hidden).toBe(true);
    expect(document.getElementById(ids.readingOverviewNativeVideoToggle)).toBeNull();
    expect(chatBar.hidden).toBe(false);
    expect(chatToggle.disabled).toBe(false);
    expect(store.toggle("overview")).toBe(false);
    expect(store.toggle("chat")).toBe(true);
    expect(store.isChatActive()).toBe(true);
    expect(store.getChatActivePayload()?.videoUrl).toBe(CANONICAL_URL);
    expect(store.isActive()).toBe(false);
    expect(store.getActivePayload()).toBeNull();
    expect(chatNotice.hidden).toBe(false);

    syncNativeVideoEligibilityForProvider(clip, OFFICIAL_GEMINI_PROVIDER, store);
    syncChatNativeVideoEligibility(clip, OPENAI_PROVIDER, store);
    expect(overviewBar.hidden).toBe(false);
    expect(document.getElementById(ids.readingOverviewNativeVideoToggle)).not.toBeNull();
    expect(chatBar.hidden).toBe(true);
    expect(store.isChatActive()).toBe(false);
    expect(store.getChatActivePayload()).toBeNull();
    expect(store.isActive()).toBe(true);
    expect(store.getActivePayload()?.videoUrl).toBe(CANONICAL_URL);
  });
});

describe("sendGate bypass for subtitle-less YouTube native video", () => {
  beforeEach(() => {
    resetChatSessionStateForTests();
    chatSessionStateForTests.contextData = {
      site: "youtube",
      url: CANONICAL_URL,
      title: "无字幕公开视频",
      subtitleBody: [],
      subtitleFetchState: "empty"
    };
    chatSessionStateForTests.currentContextKey = `youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.liveContextKey = `youtube:${VALID_VIDEO_ID}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks when native video is off, clears block on activation, and bypasses subtitle fetch/wait", async () => {
    let nativeActive = false;
    const show = vi.fn();
    const clear = vi.fn();
    const startSubtitleFetch = vi.fn(async () => true);

    const gate = createSendGate({
      loadContextState: vi.fn(async () => true),
      hydratePinned: vi.fn(async () => true),
      inputNotice: { show, clear },
      replayInFlight: () => null,
      isSessionClosed: () => false,
      isReaderTranscribing: () => false,
      asrNotice: null,
      pageBvid: () => VALID_VIDEO_ID,
      clip: () => ({ bvid: VALID_VIDEO_ID, subtitleBody: [], subtitleFetchState: "empty" }) as unknown as ClipState,
      startSubtitleFetch,
      subscribeStatusPhase: () => () => {},
      isNativeVideoActive: () => nativeActive
    });

    const blocked = await gate.ensureContextForSend();
    expect(blocked).toEqual({ pass: false, kind: "no-subtitle" });
    expect(gate.isNoSubtitleBlocked()).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);

    nativeActive = true;
    gate.clearNoSubtitleBlock();
    expect(gate.isNoSubtitleBlocked()).toBe(false);
    expect(clear).toHaveBeenCalled();

    startSubtitleFetch.mockClear();
    show.mockClear();
    const passed = await gate.ensureContextForSend();
    expect(passed).toEqual({ pass: true });
    expect(startSubtitleFetch).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it("does not bypass pinned cross-video conversation even when native video is active", async () => {
    chatSessionStateForTests.currentConversationMeta = {
      id: "conv_pinned" as never,
      contextKey: "youtube:differentVid",
      pinnedContext: true
    };
    const hydratePinned = vi.fn(async () => false);
    const gate = createSendGate({
      loadContextState: vi.fn(async () => true),
      hydratePinned,
      inputNotice: { show: vi.fn(), clear: vi.fn() },
      replayInFlight: () => null,
      isSessionClosed: () => false,
      isReaderTranscribing: () => false,
      asrNotice: null,
      pageBvid: () => VALID_VIDEO_ID,
      clip: () => ({ bvid: VALID_VIDEO_ID, subtitleBody: [], subtitleFetchState: "empty" }) as unknown as ClipState,
      startSubtitleFetch: vi.fn(async () => true),
      subscribeStatusPhase: () => () => {},
      isNativeVideoActive: () => true
    });

    const outcome = await gate.ensureContextForSend();
    expect(outcome).toEqual({ pass: false, kind: "read-failed" });
    expect(hydratePinned).toHaveBeenCalledTimes(1);
  });
});

describe("chat-runtime mid-conversation smooth native video toggle", () => {
  beforeEach(() => {
    resetChatSessionStateForTests();
    document.body.innerHTML = '<div id="messages"></div><textarea id="input"></textarea>';
    chatSessionStateForTests.contextData = {
      site: "youtube",
      url: CANONICAL_URL,
      title: "中途切换视频",
      subtitleBody: [{ from: 0, to: 4, content: "原始字幕一句" }]
    };
    chatSessionStateForTests.currentContextKey = `youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.liveContextKey = `youtube:${VALID_VIDEO_ID}`;
    chatSessionStateForTests.webSearchEnabled = false;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("preserves conversation history without confirmation dialogs across subtitle -> native -> subtitle turns and marks native failure bubbles", async () => {
    const store = createNativeVideoStateStore();
    store.updateEligibility(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 240 }
      }),
      `youtube:${VALID_VIDEO_ID}`
    );

    const portState: { mode: "done" | "error"; postedPayloads: Array<Record<string, unknown>> } = {
      mode: "done",
      postedPayloads: []
    };
    const postedPayloads = portState.postedPayloads;
    const committedTurns: CommittedChatTurnInfo[] = [];
    const failedDrafts: Array<{ text: string; images: ImagePart[]; isSetupError: boolean; wasNativeVideoTurn?: boolean }> = [];
    let nextImages: ImagePart[] = [];

    const connectPort = createMockChatPortFactory(portState);

    const confirmSpy = vi.fn(async () => false);
    const messagesEl = document.getElementById("messages") as HTMLElement;
    const inputEl = document.getElementById("input") as HTMLTextAreaElement;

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
        onTurnFailedRestoreDraft: (draft) => failedDrafts.push(draft)
      },
      ensureCurrentContextForSend: async () => ({ pass: true }),
      getProviderId: () => "gemini_official",
      getSelectedModel: () => "gemini-2.5-flash",
      getInputImages: () => nextImages,
      takeInputImages: () => {
        const taken = nextImages;
        nextImages = [];
        return taken;
      },
      canUseVideoFrameTool: async () => true,
      getNativeVideoPayload: () => store.getActivePayload(),
      getTimestampNavDeps: () => ({
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort,
      confirmCostGuard: confirmSpy,
      confirmRegenerationContext: confirmSpy,
      onTurnCommitted: (info) => committedTurns.push(info),
      smoothStream: false
    });

    await runtime.sendTurn("第一轮字幕提问");
    await runtime.settleTurn();
    expect(postedPayloads[0]?.nativeVideo).toBeUndefined();
    expect(postedPayloads[0]?.videoFrameToolEnabled).toBe(true);
    expect((postedPayloads[0]?.context as { subtitleBody?: unknown[] })?.subtitleBody).toHaveLength(1);
    expect(committedTurns[0]?.wasNativeVideoTurn).toBeUndefined();

    store.setEnabled(true);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(chatSessionState.chatHistory).toHaveLength(2);

    nextImages = [SAMPLE_IMAGE];
    await runtime.sendTurn("第二轮原生看片提问");
    await runtime.settleTurn();
    expect(postedPayloads[1]?.nativeVideo).toEqual({
      enabled: true,
      videoUrl: CANONICAL_URL,
      durationSeconds: 240,
      mode: "STATIC",
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(postedPayloads[1]?.videoFrameToolEnabled).toBeUndefined();
    expect((postedPayloads[1]?.context as { subtitleBody?: unknown[] })?.subtitleBody).toBeUndefined();
    expect(postedPayloads[1]?.images).toEqual([SAMPLE_IMAGE]);
    expect(postedPayloads[1]?.history).toHaveLength(2);
    expect(committedTurns[1]?.wasNativeVideoTurn).toBe(true);

    store.setEnabled(false);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(chatSessionState.chatHistory).toHaveLength(4);

    await runtime.sendTurn("第三轮切回字幕提问");
    await runtime.settleTurn();
    expect(postedPayloads[2]?.nativeVideo).toBeUndefined();
    expect(postedPayloads[2]?.videoFrameToolEnabled).toBe(true);
    expect(postedPayloads[2]?.history).toHaveLength(4);
    expect(committedTurns[2]?.wasNativeVideoTurn).toBeUndefined();

    store.setEnabled(true);
    portState.mode = "error";
    await runtime.sendTurn("第四轮模拟失败");
    await runtime.settleTurn();
    expect(failedDrafts).toHaveLength(1);
    expect(failedDrafts[0]?.wasNativeVideoTurn).toBe(true);
    expect(messagesEl.querySelector('[data-native-video-turn="1"]')).not.toBeNull();
  });
});
