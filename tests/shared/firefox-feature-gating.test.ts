// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { resetModuleState, setupEnvironment } from "../setup.js";

beforeAll(() => {
  resetModuleState();
});

function stubRuntimeScheme(scheme: "moz-extension" | "chrome-extension"): void {
  const currentChrome = globalThis.chrome as unknown as Record<string, unknown>;
  const runtime = (currentChrome?.runtime ?? {}) as Record<string, unknown>;
  vi.stubGlobal("chrome", {
    ...currentChrome,
    runtime: {
      ...runtime,
      getManifest: () => ({
        version: "0.0.0",
        ...(scheme === "moz-extension" ? { sidebar_action: { default_panel: "side-panel.html" } } : {})
      }),
      getURL: vi.fn((path = "") => `${scheme}://test-ext/${path}`)
    }
  });
}

async function mountSettingsPanelInScheme(
  scheme: "moz-extension" | "chrome-extension",
  sentMessages: unknown[] = [],
  settings: Record<string, unknown> = {}
): Promise<HTMLElement> {
  stubRuntimeScheme(scheme);
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <div id="biliscript-reading-settings-host"></div>
      </section>
    </div>
  `;
  installSettingsPanelBus({
    "get-settings": () => ({ ok: true, settings }),
    "live-providers-list": (message: unknown) => {
      sentMessages.push(message);
      return { ok: true, providers: [] };
    }
  });
  const panel = await import("../../apps/extension/src/ui/settings-panel.js");
  await panel.renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  expect(host.dataset.biliscriptSettingsRendered).toBe("1");
  return host;
}

describe("平台能力判据纯函数（shared/runtime-capabilities）", () => {
  beforeEach(() => {
    setupEnvironment();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setupEnvironment();
  });

  it("moz-extension:// 判定为 Firefox 且按 speechSynthesis 决定 TTS 可用性、Live 禁用；chrome-extension:// 保持全量可用", async () => {
    const caps = await import("../../apps/extension/src/shared/runtime-capabilities.js");

    const desktop = {
      hasEmbeddedPlayer: true,
      supportsHoverExplain: true,
      supportsPanelResize: true,
      supportsDetachedWindow: true,
      supportsShortcuts: true,
      supportsHostPermissionRecovery: true,
      supportsAgentBridge: true,
      supportsMcp: true,
      supportsScreenshot: true,
      supportsVideoFrames: true,
      supportsBatchSummary: true
    };
    stubRuntimeScheme("chrome-extension");
    expect(caps.isFirefoxRuntime()).toBe(false);
    expect(caps.supportsTtsSpeech()).toBe(true);
    expect(caps.supportsLiveCompanion()).toBe(true);
    expect(caps.supportsBrowserSidePanel()).toBe(true);
    expect(caps.getRuntimeCapabilities()).toEqual({
      ...desktop,
      isFirefox: false,
      supportsTts: true,
      supportsLiveCompanion: true,
      supportsBrowserSidePanel: true
    });

    stubRuntimeScheme("moz-extension");
    expect(caps.isFirefoxRuntime()).toBe(true);
    expect(caps.supportsTtsSpeech()).toBe(false);
    expect(caps.supportsLiveCompanion()).toBe(false);
    expect(caps.supportsBrowserSidePanel()).toBe(true);
    expect(caps.getRuntimeCapabilities()).toEqual({
      ...desktop,
      isFirefox: true,
      supportsTts: false,
      supportsLiveCompanion: false,
      supportsBrowserSidePanel: true
    });

    vi.stubGlobal("speechSynthesis", {
      speak: vi.fn(),
      getVoices: vi.fn(() => [])
    });
    expect(caps.hasWebSpeechApi()).toBe(true);
    expect(caps.supportsTtsSpeech()).toBe(true);
    expect(caps.supportsLiveCompanion()).toBe(false);
    expect(caps.supportsBrowserSidePanel()).toBe(true);
    expect(caps.getRuntimeCapabilities()).toEqual({
      ...desktop,
      isFirefox: true,
      supportsTts: true,
      supportsLiveCompanion: false,
      supportsBrowserSidePanel: true
    });
  });

  it("hasChromeTtsApi 依据 chrome.tts.speak 能力位判断后台朗读可用性", async () => {
    const caps = await import("../../apps/extension/src/shared/runtime-capabilities.js");
    expect(caps.hasChromeTtsApi()).toBe(false);

    vi.stubGlobal("chrome", {
      ...(globalThis.chrome as object),
      tts: { speak: vi.fn() }
    });
    expect(caps.hasChromeTtsApi()).toBe(true);
  });
});

describe("TTS 后台防御判空与界面门控", () => {
  beforeEach(() => {
    setupEnvironment();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setupEnvironment();
  });

  it("chat-speech-bg 在 chrome.tts 缺失时返回 TTS_UNSUPPORTED 且 stop 不抛错", async () => {
    const currentChrome = globalThis.chrome as unknown as Record<string, unknown>;
    vi.stubGlobal("chrome", {
      ...currentChrome,
      tts: undefined
    });

    const { attachChatSpeechPort, TTS_UNSUPPORTED_ERROR } = await import("../../apps/extension/src/chat/chat-speech-bg.js");
    const { CHAT_SPEECH_PORT_NAME } = await import("../../apps/extension/src/chat/protocol.js");

    const messageListeners: Array<(msg: unknown) => void> = [];
    const disconnectListeners: Array<() => void> = [];
    const sent: unknown[] = [];
    const port = {
      name: CHAT_SPEECH_PORT_NAME,
      postMessage: vi.fn((msg: unknown) => sent.push(msg)),
      onMessage: { addListener: (fn: (msg: unknown) => void) => messageListeners.push(fn) },
      onDisconnect: { addListener: (fn: () => void) => disconnectListeners.push(fn) }
    } as unknown as chrome.runtime.Port;

    expect(attachChatSpeechPort(port)).toBe(true);
    expect(() => messageListeners.forEach((fn) => fn({ type: "get-voices", requestId: 1 }))).not.toThrow();
    expect(() => messageListeners.forEach((fn) => fn({ type: "speak", requestId: 2, text: "hello" }))).not.toThrow();
    expect(() => messageListeners.forEach((fn) => fn({ type: "stop" }))).not.toThrow();
    expect(() => disconnectListeners.forEach((fn) => fn())).not.toThrow();

    expect(sent).toEqual([
      { type: "error", requestId: 1, message: TTS_UNSUPPORTED_ERROR },
      { type: "error", requestId: 2, message: TTS_UNSUPPORTED_ERROR }
    ]);
  });

  it("Firefox 支持 Web Audio 或 Web Speech 时可使用朗读按钮", async () => {
    const { createChatStreamRenderer } = await import("@biliscript/reader/chat/chat-stream-render");
    const { createChatSpeechController } = await import("../../apps/extension/src/chat/chat-speech.js");
    const createRenderer = (scheme: "moz-extension" | "chrome-extension", withWebSpeech = false) => {
      vi.unstubAllGlobals();
      setupEnvironment();
      stubRuntimeScheme(scheme);
      if (withWebSpeech) {
        vi.stubGlobal("speechSynthesis", { speak: vi.fn(), getVoices: vi.fn(() => []) });
      }
      const messages = document.createElement("div");
      document.body.replaceChildren(messages);
      const renderer = createChatStreamRenderer({
        messages,
        getTimestampNavDeps: () => ({}),
        ...createChatSpeechController().actions,
        onRegenerate: vi.fn(),
        onNotice: vi.fn()
      });
      const turn = renderer.messageArea.appendAssistantMessage({ source: "live" });
      turn.finish({ raw: "这是一段可供朗读的回答内容", historyIndex: 0 });
      return messages;
    };

    const firefoxMessages = createRenderer("moz-extension", false);
    expect(firefoxMessages.querySelector(".chat-msg-speak-btn")).toBeNull();
    expect(firefoxMessages.querySelector(".chat-msg-regenerate-btn")).not.toBeNull();

    vi.stubGlobal("AudioContext", class {});
    expect(createChatSpeechController().actions.onSpeak).toBeTypeOf("function");

    const firefoxWebSpeechMessages = createRenderer("moz-extension", true);
    expect(firefoxWebSpeechMessages.querySelector(".chat-msg-speak-btn")).not.toBeNull();

    const chromeMessages = createRenderer("chrome-extension", false);
    expect(chromeMessages.querySelector(".chat-msg-speak-btn")).not.toBeNull();
  });

  it("Firefox 缺少系统语音与 Web Audio 时隐藏朗读音量控件", async () => {
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    stubRuntimeScheme("moz-extension");
    document.body.innerHTML = uiRenderer.buildUiHtml();
    expect(document.getElementById("biliscript-reading-chat-speech-volume")?.hidden).toBe(true);

    const ffSettingsHost = await mountSettingsPanelInScheme("moz-extension");
    expect(ffSettingsHost.querySelector("#speechVoiceVolume")?.closest<HTMLElement>(".biliscript-slider-row")?.hidden).toBe(true);
    expect(ffSettingsHost.querySelector("#chatPreferencesHeading")?.textContent).toBe("对话阅读");
    expect(ffSettingsHost.querySelector("#subtitleRecognitionSubtitle")?.textContent).toBe("语音转写 · 画面字幕");

    installSettingsPanelBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          enablePlayerAiQuickAction: false,
          speechVoiceVolume: 80
        }
      }),
      "live-providers-list": () => ({ ok: true, providers: [] })
    });
    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    await panel.renderReaderSettingsPanel();
    expect(ffSettingsHost.querySelector("#speechVoiceVolume")?.closest<HTMLElement>(".biliscript-slider-row")?.hidden).toBe(true);

    vi.stubGlobal("speechSynthesis", { speak: vi.fn(), getVoices: vi.fn(() => []) });
    stubRuntimeScheme("moz-extension");
    document.body.innerHTML = uiRenderer.buildUiHtml();
    expect(document.getElementById("biliscript-reading-chat-speech-volume")?.hidden).toBe(false);

    const ffSpeechSettingsHost = await mountSettingsPanelInScheme("moz-extension");
    expect(ffSpeechSettingsHost.querySelector("#speechVoiceVolume")?.closest<HTMLElement>(".biliscript-slider-row")?.hidden).toBe(false);
    expect(ffSpeechSettingsHost.querySelector("#chatPreferencesHeading")?.textContent).toBe("阅读与朗读");
    installSettingsPanelBus({
      "get-settings": () => ({ ok: true, settings: { speechVoiceVolume: 80 } }),
      "live-providers-list": () => ({ ok: true, providers: [] })
    });
    await panel.renderReaderSettingsPanel();
    expect(ffSpeechSettingsHost.querySelector<HTMLInputElement>("#speechVoiceVolume")?.value).toBe("80");

    vi.stubGlobal("speechSynthesis", undefined);
    stubRuntimeScheme("chrome-extension");
    document.body.innerHTML = uiRenderer.buildUiHtml();
    expect(document.getElementById("biliscript-reading-chat-speech-volume")?.hidden).toBe(false);

    const chromeSettingsHost = await mountSettingsPanelInScheme("chrome-extension");
    expect(chromeSettingsHost.querySelector("#speechVoiceVolume")?.closest<HTMLElement>(".biliscript-slider-row")?.hidden).toBe(false);
    expect(chromeSettingsHost.querySelector("#chatPreferencesHeading")?.textContent).toBe("阅读与朗读");
    installSettingsPanelBus({
      "get-settings": () => ({ ok: true, settings: { speechVoiceVolume: 80 } }),
      "live-providers-list": () => ({ ok: true, providers: [] })
    });
    await panel.renderReaderSettingsPanel();
    expect(chromeSettingsHost.querySelector<HTMLInputElement>("#speechVoiceVolume")?.value).toBe("80");
  });
});

describe("Live 实时伴看门控隐藏与直播间短路", () => {
  beforeEach(() => {
    setupEnvironment();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.doUnmock("../../apps/extension/src/bilibili/video-id-shared.js");
    vi.doUnmock("../../apps/extension/src/live/lazy-live-room.js");
    vi.doUnmock("../../apps/extension/src/core/runtime.js");
    vi.doUnmock("../../apps/extension/src/live/player-interpret.js");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setupEnvironment();
  });

  it("Firefox 下播放器挂载 AI 与字幕按钮但隐藏实时伴看触发按钮，Chromium 正常挂载", async () => {
    vi.doMock("../../apps/extension/src/live/player-interpret.js", () => ({
      closePlayerInterpretMenu: vi.fn(),
      syncPlayerInterpretQuickAction: vi.fn(),
      togglePlayerInterpretMenu: vi.fn()
    }));
    const { state } = await import("@biliscript/reader/state/page-state");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { schedulePlayerAiQuickActionSync, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { startPlayerControlBar, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const {
      startEnhancedSubtitleControl,
      stopEnhancedSubtitleControl
    } = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");

    const setupPlayer = async (scheme: "moz-extension" | "chrome-extension") => {
      vi.useFakeTimers();
      stubRuntimeScheme(scheme);
      await chrome.storage.sync.set({
        liveProviders: [{ id: "moss-live-1", presetId: "moss-live", enabled: true }]
      });
      await chrome.storage.local.set({
        liveProviderKeys: { "moss-live-1": "sk-live-firefox-gate" }
      });
      document.body.innerHTML = `
        <div class="bpx-player-container">
          <div class="bpx-player-control-wrap">
            <div class="bpx-player-control-bottom-right">
              <div class="bpx-player-ctrl-btn bpx-player-ctrl-volume"></div>
              <div class="bpx-player-ctrl-btn bpx-player-ctrl-quality">1080P</div>
            </div>
          </div>
        </div>
      `;
      state.setSettings({
        ...DEFAULT_SETTINGS,
        enablePlayerAiQuickAction: true,
        enablePlayerLiveQuickAction: true,
        enableEnhancedPlayerSubtitles: true
      });
      schedulePlayerAiQuickActionSync(0);
      startPlayerControlBar();
      startEnhancedSubtitleControl();
      await vi.advanceTimersByTimeAsync(20);
      const snapshot = {
        ai: document.getElementById("biliscript-player-ai-quick-action"),
        interpret: document.querySelector('[data-biliscript-subtitle-enhanced="true"]'),
        live: document.getElementById("biliscript-player-live-quick-action"),
        liveWrap: document.getElementById("biliscript-player-live-quick-action-wrap")
      };
      stopEnhancedSubtitleControl();
      stopPlayerControlBar();
      stopPlayerAiQuickAction();
      vi.useRealTimers();
      return snapshot;
    };

    const ff = await setupPlayer("moz-extension");
    expect(ff.ai).not.toBeNull();
    expect(ff.interpret).not.toBeNull();
    expect(ff.live).toBeNull();
    expect(ff.liveWrap).toBeNull();

    const ch = await setupPlayer("chrome-extension");
    expect(ch.ai).not.toBeNull();
    expect(ch.interpret).not.toBeNull();
    expect(ch.live).not.toBeNull();
    expect(ch.liveWrap).not.toBeNull();
  });

  it("Firefox 和 Chromium 的听写与发送按钮相互独立", async () => {
    const template = await import("../../apps/extension/src/reader/chat/template.js");
    stubRuntimeScheme("moz-extension");
    document.body.innerHTML = template.buildChatTabBodyHtml();
    const ffBtn = document.getElementById("biliscript-reading-chat-send-btn") as HTMLButtonElement;
    expect(document.querySelector(".chat-dictate")?.getAttribute("aria-label")).toBe("语音输入");
    expect(ffBtn.getAttribute("aria-label")).toBe("发送");
    expect(ffBtn.disabled).toBe(true);

    stubRuntimeScheme("chrome-extension");
    document.body.innerHTML = template.buildChatTabBodyHtml();
    const chBtn = document.getElementById("biliscript-reading-chat-send-btn") as HTMLButtonElement;
    expect(document.querySelector(".chat-dictate")?.getAttribute("aria-label")).toBe("语音输入");
    expect(chBtn.getAttribute("aria-label")).toBe("发送");
    expect(chBtn.disabled).toBe(true);
  });

  it("Firefox 下隐藏实时伴看根入口且不拉取 MOSS-LIVE 平台，Chromium 实时伴看独立成页", async () => {
    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    const ffSent: unknown[] = [];
    const ffHost = await mountSettingsPanelInScheme("moz-extension", ffSent);
    const ffRecognitionBtn = ffHost.querySelector<HTMLButtonElement>("#openSubtitleRecognitionBtn")!;
    const ffEntryLabel = ffHost.querySelector<HTMLElement>("#subtitleRecognitionLabel")!;
    const ffLiveBtn = ffHost.querySelector<HTMLButtonElement>("#openLiveSettingsBtn")!;
    const ffLiveSubpage = ffHost.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;
    const ffRecognitionSubpage = ffHost.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!;

    expect(ffEntryLabel.textContent?.trim()).toBe("字幕识别");
    expect(ffRecognitionBtn.hidden).toBe(false);
    expect(ffLiveBtn.hidden).toBe(true);
    expect(ffLiveBtn.getAttribute("aria-hidden")).toBe("true");
    expect(ffLiveSubpage.hidden).toBe(true);
    expect(ffSent).toEqual([]);

    await panel.openLiveSettings("live");
    expect(ffLiveSubpage.hidden).toBe(true);
    expect(ffHost.querySelector<HTMLElement>("#biliscriptSettingsRootView")?.hidden).toBe(false);

    ffRecognitionBtn.click();
    expect(ffRecognitionSubpage.hidden).toBe(false);
    expect(ffHost.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("字幕识别");
    expect(ffHost.querySelector<HTMLElement>("#subtitleRecognitionAsrSection")?.hidden).toBe(false);
    expect(ffHost.querySelector('[data-settings-section="offline-asr-model"]')).not.toBeNull();
    expect(ffHost.querySelector<HTMLElement>("#ocrPreferences")?.hidden).toBe(false);

    const chSent: unknown[] = [];
    const chHost = await mountSettingsPanelInScheme("chrome-extension", chSent);
    const chEntryLabel = chHost.querySelector<HTMLElement>("#subtitleRecognitionLabel")!;
    const chLiveBtn = chHost.querySelector<HTMLButtonElement>("#openLiveSettingsBtn")!;
    const chLiveSubpage = chHost.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;
    const chRecognitionSubpage = chHost.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!;

    expect(chEntryLabel.textContent?.trim()).toBe("字幕识别");
    expect(chLiveBtn.hidden).toBe(false);
    expect(chSent).toHaveLength(1);
    await panel.openLiveSettings("live");
    expect(chLiveSubpage.hidden).toBe(false);
    expect(chHost.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("实时伴看");
    expect(chHost.querySelector('[data-settings-section="offline-asr-model"]')).toBeNull();
    chHost.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    chHost.querySelector<HTMLButtonElement>("#openSubtitleRecognitionBtn")!.click();
    expect(chRecognitionSubpage.hidden).toBe(false);
    expect(chHost.querySelector('[data-settings-section="offline-asr-model"]')).not.toBeNull();
  });

  it("Firefox 下 content.ts 直播间短路实时伴看，Chromium 正常装载，直播音量增强由独立静态脚本负责", async () => {
    const runContentOnLiveRoom = async (scheme: "moz-extension" | "chrome-extension") => {
      resetModuleState();
      stubRuntimeScheme(scheme);
      const startLiveRoomCompanion = vi.fn(async () => {});
      const loadLiveRoom = vi.fn(async () => ({ startLiveRoomCompanion }));
      const startVolumeBoost = vi.fn();
      const loadVolumeBoost = vi.fn(async () => ({ startVolumeBoost, stopVolumeBoost: vi.fn() }));
      vi.doMock("../../apps/extension/src/bilibili/video-id-shared.js", async () => {
        const actual = await vi.importActual<typeof import("../../apps/extension/src/bilibili/video-id-shared.js")>(
          "../../apps/extension/src/bilibili/video-id-shared.js"
        );
        return {
          ...actual,
          isLiveRoomPage: () => true
        };
      });
      vi.doMock("../../apps/extension/src/live/lazy-live-room.js", () => ({
        loadLiveRoom
      }));
      vi.doMock("../../apps/extension/src/bilibili/lazy-volume-boost.js", () => ({
        loadVolumeBoost
      }));
      await import("../../apps/extension/src/entry/content.js");
      await Promise.resolve();
      await Promise.resolve();
      return { loadLiveRoom, startLiveRoomCompanion, loadVolumeBoost, startVolumeBoost };
    };

    try {
      const ff = await runContentOnLiveRoom("moz-extension");
      expect(ff.loadVolumeBoost).not.toHaveBeenCalled();
      expect(ff.startVolumeBoost).not.toHaveBeenCalled();
      expect(ff.loadLiveRoom).not.toHaveBeenCalled();
      expect(ff.startLiveRoomCompanion).not.toHaveBeenCalled();

      const ch = await runContentOnLiveRoom("chrome-extension");
      expect(ch.loadVolumeBoost).not.toHaveBeenCalled();
      expect(ch.startVolumeBoost).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(ch.startLiveRoomCompanion).toHaveBeenCalledTimes(1));
      expect(ch.loadLiveRoom).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock("../../apps/extension/src/bilibili/video-id-shared.js");
      vi.doUnmock("../../apps/extension/src/live/lazy-live-room.js");
      vi.doUnmock("../../apps/extension/src/bilibili/lazy-volume-boost.js");
      resetModuleState();
    }
  });

  it("Firefox 下清空历史确认弹窗仅在存在伴看记录时提及伴看，Chromium 保持完整文案", async () => {
    const { createConversationStore } = await import("../../apps/extension/src/chat/conversation-store.js");
    const { setSavedConversations } = await import("@biliscript/reader/chat/chat-state");
    type ConversationSummaryInput = import("@biliscript/reader/chat/conversation-types").ConversationSummaryInput;
    const runClearAllPrompt = async (
      scheme: "moz-extension" | "chrome-extension",
      history: readonly ConversationSummaryInput[]
    ): Promise<string> => {
      stubRuntimeScheme(scheme);
      setSavedConversations(history);
      let seenMessage = "";
      const store = createConversationStore({
        loadContextState: async () => true,
        resolveAiConversationRef: async () => ({}),
        onConversationChanged: () => {},
        onStreamInterrupted: () => {},
        onContextNotice: () => {},
        confirmClearAll: (message) => {
          seenMessage = message;
          return false;
        }
      });
      await store.clearAll();
      return seenMessage;
    };

    const plainHistory: ConversationSummaryInput[] = [
      {
        id: mustConversationId("c1"),
        kind: "chat",
        title: "普通对话",
        contextKey: "video:BV1test|1",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test",
        isVideoContext: true,
        createdAt: 1,
        updatedAt: 1,
        contextRef: null,
        messages: [{ role: "user", content: "hi" }]
      }
    ];
    const liveHistory: ConversationSummaryInput[] = [
      {
        id: mustConversationId("c2"),
        kind: "live-text-tool",
        title: "伴看会话",
        contextKey: "video:BV1test|1",
        contextTitle: "测试视频",
        contextUrl: "https://www.bilibili.com/video/BV1test",
        isVideoContext: true,
        createdAt: 1,
        updatedAt: 1,
        contextRef: {
          bvid: "BV1test",
          cid: "1",
          pageIndex: 1,
          title: "测试视频",
          url: "https://www.bilibili.com/video/BV1test"
        },
        messages: [],
        records: []
      }
    ];

    expect(await runClearAllPrompt("moz-extension", plainHistory)).toBe("确定要清空全部历史记录吗？");
    expect(await runClearAllPrompt("moz-extension", liveHistory)).toBe(
      "确定要清空全部历史记录吗？普通对话和伴看记录都会删除。"
    );
    expect(await runClearAllPrompt("chrome-extension", plainHistory)).toBe(
      "确定要清空全部历史记录吗？普通对话和伴看记录都会删除。"
    );
  });
});
