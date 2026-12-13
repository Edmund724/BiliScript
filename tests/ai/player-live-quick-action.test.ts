// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";
import type { InterpretSubtitleMenuChoice } from "../../apps/extension/src/live/player-interpret.js";
import type { LiveChatControllerDeps } from "../../apps/extension/src/live/live-chat-controller.js";

function reconfigureJsdomUrl(url: string): void {
  const jsdom: unknown = Reflect.get(globalThis, "jsdom");
  if (jsdom && typeof jsdom === "object" && "reconfigure" in jsdom && typeof jsdom.reconfigure === "function") {
    jsdom.reconfigure({ url });
  }
}

function hasMessageType(message: unknown, type: string): boolean {
  return typeof message === "object" && message !== null && "type" in message && message.type === type;
}

function attachBiliControlBar(container: HTMLElement): {
  controlWrap: HTMLDivElement;
  controlBottomRight: HTMLDivElement;
  qualityBtn: HTMLDivElement;
} {
  const controlWrap = document.createElement("div");
  controlWrap.className = "bpx-player-control-wrap";
  const controlBottomRight = document.createElement("div");
  controlBottomRight.className = "bpx-player-control-bottom-right";
  const qualityBtn = document.createElement("div");
  qualityBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-quality";
  qualityBtn.textContent = "1080P";
  controlBottomRight.appendChild(qualityBtn);
  controlWrap.appendChild(controlBottomRight);
  container.appendChild(controlWrap);
  return { controlWrap, controlBottomRight, qualityBtn };
}

describe("player-ai: 播放器实时伴看快捷按钮与全屏联动", () => {
  let playerContainer: HTMLElement;
  let mockLiveSession: {
    startLiveCompanion: ReturnType<typeof vi.fn>;
    stopLiveCompanion: ReturnType<typeof vi.fn>;
    getLiveController: ReturnType<typeof vi.fn>;
    ensureFullscreenOverlay: ReturnType<typeof vi.fn>;
    getFullscreenLiveOverlay: ReturnType<typeof vi.fn>;
    isLiveCompanionActive: ReturnType<typeof vi.fn>;
  };
  let mockApplyInterpretChoice: ReturnType<typeof vi.fn<(choice: InterpretSubtitleMenuChoice) => Promise<void>>>;
  let mockSyncInterpretQuickAction: ReturnType<typeof vi.fn>;
  let mockStopPlayerInterpretSession: ReturnType<typeof vi.fn>;
  let mockOverlay: {
    show: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    isVisible: ReturnType<typeof vi.fn>;
    syncState?: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    resetModuleState();
    vi.useFakeTimers();

    document.body.innerHTML = "";

    playerContainer = document.createElement("div");
    playerContainer.className = "bpx-player-container";
    document.body.appendChild(playerContainer);

    mockOverlay = {
      show: vi.fn(),
      hide: vi.fn(),
      restore: vi.fn(),
      isVisible: vi.fn(() => false)
    };

    mockLiveSession = {
      startLiveCompanion: vi.fn(async () => true),
      stopLiveCompanion: vi.fn(() => {}),
      getLiveController: vi.fn(() => null),
      ensureFullscreenOverlay: vi.fn(() => mockOverlay),
      getFullscreenLiveOverlay: vi.fn(() => mockOverlay),
      isLiveCompanionActive: vi.fn(() => false)
    };
    mockApplyInterpretChoice = vi.fn(async () => {});
    mockSyncInterpretQuickAction = vi.fn();
    mockStopPlayerInterpretSession = vi.fn(async () => {});

    vi.doMock("../../apps/extension/src/live/live-companion-session.js", () => mockLiveSession);

    const actualInterpret = await vi.importActual<typeof import("../../apps/extension/src/live/player-interpret.js")>(
      "../../apps/extension/src/live/player-interpret.js"
    );
    vi.doMock("../../apps/extension/src/live/player-interpret.js", () => ({
      ...actualInterpret,
      syncPlayerInterpretQuickAction: mockSyncInterpretQuickAction,
      stopPlayerInterpretSession: mockStopPlayerInterpretSession,
      togglePlayerInterpretMenu: (anchor: HTMLElement) =>
        actualInterpret.toggleInterpretSubtitleMenu(anchor, {
          getSessionState: () => "idle",
          getPreferences: async () => ({ targetLang: "zh", displayMode: "auto" }),
          applyChoice: (choice) => mockApplyInterpretChoice(choice)
        })
    }));

    vi.doMock("../../apps/extension/src/core/runtime.js", () => ({
      getSettings: async () => ({
        enablePlayerAiQuickAction: true
      })
    }));

    const { state } = await import("../../packages/reader/src/core/state.js");
    state.patchSettings({
      enablePlayerAiQuickAction: true,
      enablePlayerLiveQuickAction: true,
      enableEnhancedPlayerSubtitles: true
    });
    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-test", type: "moss-live", enabled: true }]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "moss-test": "sk-live-test" }
    });
  });

  afterEach(async () => {
    const { disposePlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const { stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    disposePlayerControlBar();
    stopPlayerAiQuickAction();
    reconfigureJsdomUrl(NORMAL_PAGE_URL);
    document.body.innerHTML = "";
    document.body.removeAttribute("data-biliscript-live-active");
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.doUnmock("../../apps/extension/src/live/live-companion-session.js");
    vi.doUnmock("../../apps/extension/src/live/player-interpret.js");
    vi.doUnmock("../../apps/extension/src/core/runtime.js");
  });

  it("B 站侧 player-ai 不再挂载控制栏按钮，伴看由独立控制栏挂载器挂载于清晰度左侧且互不连坐", async () => {
    const controlWrap = document.createElement("div");
    controlWrap.className = "bpx-player-control-wrap";
    const controlBottomRight = document.createElement("div");
    controlBottomRight.className = "bpx-player-control-bottom-right";
    const rateBtn = document.createElement("div");
    rateBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";
    rateBtn.textContent = "倍速";
    const volumeBtn = document.createElement("div");
    volumeBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-volume";
    const qualityBtn = document.createElement("div");
    qualityBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-quality";
    qualityBtn.textContent = "1080P 高码率";
    controlBottomRight.append(rateBtn, volumeBtn, qualityBtn);
    controlWrap.appendChild(controlBottomRight);
    playerContainer.appendChild(controlWrap);

    const { schedulePlayerAiQuickActionSync, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { startPlayerControlBar, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    schedulePlayerAiQuickActionSync(0);
    startPlayerControlBar();
    await vi.advanceTimersByTimeAsync(20);

    const aiButton = document.getElementById("biliscript-player-ai-quick-action");
    const liveButton = document.getElementById("biliscript-player-live-quick-action");
    const liveWrap = document.getElementById("biliscript-player-live-quick-action-wrap");
    const interpretButton = document.getElementById("biliscript-player-interpret-quick-action");
    const interpretWrap = document.getElementById("biliscript-player-interpret-quick-action-wrap");
    const aiWrap = playerContainer.querySelector(".biliscript-player-ai-wrap");

    expect(aiButton).not.toBeNull();
    expect(liveButton).not.toBeNull();
    expect(liveWrap).not.toBeNull();
    expect(interpretButton).toBeNull();
    expect(interpretWrap).toBeNull();
    expect(aiWrap).not.toBeNull();

    expect(aiWrap?.children[0]).toBe(aiButton);
    expect(aiWrap?.contains(liveButton)).toBe(false);
    expect(liveWrap?.contains(liveButton)).toBe(true);
    expect(liveWrap?.nextElementSibling).toBe(qualityBtn);
    expect(liveButton?.getAttribute("aria-label")).toBe("实时伴看");
    expect(mockSyncInterpretQuickAction).not.toHaveBeenCalled();

    stopPlayerAiQuickAction();
    expect(document.querySelector(".biliscript-player-ai-wrap")).toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBe(liveButton);
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBe(liveWrap);

    stopPlayerControlBar();
    expect(mockSyncInterpretQuickAction).not.toHaveBeenCalled();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBeNull();
  });

  it("未配妥有效实时伴看凭证时 B 站与 YouTube 控制栏均隐藏伴看按钮，保存密钥后即时热挂载，清空后同步卸载", async () => {
    await chrome.storage.sync.set({ liveProviders: [] });
    await chrome.storage.local.set({ liveProviderKeys: {} });

    attachBiliControlBar(playerContainer);
    const { schedulePlayerAiQuickActionSync, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { schedulePlayerControlBarSync, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    schedulePlayerAiQuickActionSync(0);
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "moss-1": "sk-hot-ready" }
    });
    storageListener({ liveProviderKeys: { newValue: { "moss-1": "sk-hot-ready" } } }, "local");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).not.toBeNull();

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: false }]
    });
    storageListener({ liveProviders: { newValue: [{ id: "moss-1", type: "moss-live", enabled: false }] } }, "sync");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();

    stopPlayerControlBar();
    stopPlayerAiQuickAction();

    reconfigureJsdomUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const { clipState } = await import("../../packages/reader/src/core/state.js");
    clipState.setSite("youtube");
    document.body.innerHTML = "";
    const ytHost = document.createElement("div");
    ytHost.id = "movie_player";
    ytHost.className = "html5-video-player";
    const ytRight = document.createElement("div");
    ytRight.className = "ytp-right-controls";
    const ytSettings = document.createElement("button");
    ytSettings.className = "ytp-button ytp-settings-button";
    ytRight.appendChild(ytSettings);
    ytHost.appendChild(ytRight);
    document.body.appendChild(ytHost);

    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }]
    });
    const ytListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;
    ytListener?.({ liveProviders: { newValue: [{ id: "moss-1", type: "moss-live", enabled: true }] } }, "sync");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();

    stopPlayerControlBar();
  });

  it("关闭 enablePlayerLiveQuickAction 时隐藏控制栏伴看按钮并保留 AI 按钮，重新开启后恢复挂载", async () => {
    const controlWrap = document.createElement("div");
    controlWrap.className = "bpx-player-control-wrap";
    const controlBottomRight = document.createElement("div");
    controlBottomRight.className = "bpx-player-control-bottom-right";
    const qualityBtn = document.createElement("div");
    qualityBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-quality";
    controlBottomRight.append(qualityBtn);
    controlWrap.appendChild(controlBottomRight);
    playerContainer.appendChild(controlWrap);

    const { state } = await import("../../packages/reader/src/core/state.js");
    const { schedulePlayerAiQuickActionSync, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { schedulePlayerControlBarSync, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    state.patchSettings({ enablePlayerLiveQuickAction: false });
    schedulePlayerAiQuickActionSync(0);
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBeNull();

    state.patchSettings({ enablePlayerLiveQuickAction: true });
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    expect(document.getElementById("biliscript-player-live-quick-action")).not.toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).not.toBeNull();

    state.patchSettings({ enablePlayerLiveQuickAction: false });
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBeNull();

    stopPlayerControlBar();
    stopPlayerAiQuickAction();
  });

  it("B 站关闭 enablePlayerAiQuickAction 时不加载悬浮 AI 按钮，控制栏伴看按钮独立挂载可点击且中途切换互不干扰", async () => {
    attachBiliControlBar(playerContainer);
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { initPlayerControlBar, disposePlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    state.patchSettings({
      enablePlayerAiQuickAction: false,
      enablePlayerLiveQuickAction: true
    });
    await chrome.storage.sync.set({
      enablePlayerAiQuickAction: false,
      enablePlayerLiveQuickAction: true
    });

    initPlayerControlBar();
    await vi.advanceTimersByTimeAsync(40);

    expect(document.getElementById("biliscript-player-ai-quick-action")).toBeNull();
    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement | null;
    expect(liveButton).not.toBeNull();

    liveButton!.click();
    await vi.advanceTimersByTimeAsync(20);
    expect(mockLiveSession.startLiveCompanion).toHaveBeenCalledTimes(1);

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0]?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;
    storageListener({ enablePlayerLiveQuickAction: { newValue: false } }, "sync");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();

    storageListener({ enablePlayerLiveQuickAction: { newValue: true } }, "sync");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-live-quick-action")).not.toBeNull();

    disposePlayerControlBar();
  });

  it("YouTube 关闭 AI 按钮或进入阅读壳短暂抑制时，底部实时字幕翻译按钮保留不闪烁；关闭增强字幕开关即刻卸载并停止叠层而不影响侧边栏双语状态", async () => {
    reconfigureJsdomUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const { state } = await import("../../packages/reader/src/core/state.js");
    state.clip.setSite("youtube");
    state.patchSettings({
      enablePlayerAiQuickAction: false,
      enableEnhancedPlayerSubtitles: true,
      bilingualSubtitles: true,
      secondarySubtitleLang: "en"
    });
    await chrome.storage.sync.set({
      enablePlayerAiQuickAction: false,
      enableEnhancedPlayerSubtitles: true
    });

    const moviePlayer = document.createElement("div");
    moviePlayer.id = "movie_player";
    moviePlayer.className = "html5-video-player";
    const rightControls = document.createElement("div");
    rightControls.className = "ytp-right-controls";
    const ccBtn = document.createElement("button");
    ccBtn.className = "ytp-subtitles-button";
    rightControls.appendChild(ccBtn);
    moviePlayer.appendChild(rightControls);
    document.body.replaceChildren(moviePlayer);

    const { initPlayerControlBar, disposePlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const { startPlayerAiQuickAction, removePlayerAiQuickActionButton, stopPlayerAiQuickAction } = await import(
      "../../apps/extension/src/ai/player-ai.js"
    );
    const { suppressUntil } = await import("../../apps/extension/src/ai/player-ai-state.js");

    initPlayerControlBar();
    await vi.advanceTimersByTimeAsync(40);

    expect(document.getElementById("biliscript-player-ai-quick-action")).toBeNull();
    const interpretBtn = document.getElementById("biliscript-player-interpret-quick-action") as HTMLButtonElement | null;
    expect(interpretBtn).not.toBeNull();

    state.patchSettings({ enablePlayerAiQuickAction: true });
    startPlayerAiQuickAction();
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();

    suppressUntil(Date.now() + 2500);
    removePlayerAiQuickActionButton();
    expect(document.getElementById("biliscript-player-ai-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-interpret-quick-action")).toBe(interpretBtn);

    const sendMessageSpy = vi.mocked(chrome.runtime.sendMessage);
    sendMessageSpy.mockClear();
    stopPlayerAiQuickAction();
    const removedPlayerAiCss = sendMessageSpy.mock.calls.some(([msg]) => {
      if (!msg || typeof msg !== "object" || !("type" in msg) || msg.type !== "content-style-remove") {
        return false;
      }
      const files = "files" in msg && Array.isArray(msg.files) ? msg.files : [];
      return files.includes("entry/styles/player-ai.css");
    });
    expect(removedPlayerAiCss).toBe(false);

    interpretBtn!.click();
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0]?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;
    storageListener({ enableEnhancedPlayerSubtitles: { newValue: false } }, "sync");
    await vi.advanceTimersByTimeAsync(20);

    expect(document.getElementById("biliscript-player-interpret-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-interpret-quick-action-wrap")).toBeNull();
    expect(mockStopPlayerInterpretSession).toHaveBeenCalledTimes(1);
    expect(state.settings.bilingualSubtitles).toBe(true);
    expect(state.settings.secondarySubtitleLang).toBe("en");

    storageListener({ enableEnhancedPlayerSubtitles: { newValue: true } }, "sync");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-player-interpret-quick-action")).not.toBeNull();

    mockStopPlayerInterpretSession.mockClear();
    disposePlayerControlBar();
    await vi.advanceTimersByTimeAsync(20);
    expect(mockStopPlayerInterpretSession).toHaveBeenCalledTimes(1);
  });

  it("页面加载期仅有空控制栏骨架或无原生按钮时，不提前挂载伴看按钮，待原生按钮出现后再挂载并随卸载清理", async () => {
    const controlWrap = document.createElement("div");
    controlWrap.className = "bpx-player-control-wrap";
    const controlBottomRight = document.createElement("div");
    controlBottomRight.className = "bpx-player-control-bottom-right";
    controlWrap.appendChild(controlBottomRight);
    playerContainer.appendChild(controlWrap);

    const { schedulePlayerAiQuickActionSync, stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { startPlayerControlBar, stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");

    schedulePlayerAiQuickActionSync(0);
    startPlayerControlBar();
    await vi.advanceTimersByTimeAsync(20);

    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action")).toBeNull();
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBeNull();

    const qualityBtn = document.createElement("div");
    qualityBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-quality";
    qualityBtn.textContent = "1080P";
    controlBottomRight.appendChild(qualityBtn);
    await vi.advanceTimersByTimeAsync(32);

    const liveWrap = document.getElementById("biliscript-player-live-quick-action-wrap");
    expect(liveWrap).not.toBeNull();
    expect(liveWrap?.nextElementSibling).toBe(qualityBtn);

    qualityBtn.remove();
    await vi.advanceTimersByTimeAsync(32);
    expect(document.getElementById("biliscript-player-live-quick-action-wrap")).toBeNull();

    stopPlayerControlBar();
    stopPlayerAiQuickAction();
  });

  it("YouTube 侧点击独立字幕按钮打开仿原生菜单，不启动伴看或创建伴看浮窗", async () => {
    reconfigureJsdomUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const { state } = await import("../../packages/reader/src/core/state.js");
    state.clip.setSite("youtube");
    const moviePlayer = document.createElement("div");
    moviePlayer.id = "movie_player";
    moviePlayer.className = "html5-video-player";
    const rightControls = document.createElement("div");
    rightControls.className = "ytp-right-controls";
    const ccBtn = document.createElement("button");
    ccBtn.className = "ytp-subtitles-button";
    rightControls.appendChild(ccBtn);
    moviePlayer.appendChild(rightControls);
    document.body.replaceChildren(moviePlayer);

    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const interpretButton = document.getElementById("biliscript-player-interpret-quick-action") as HTMLButtonElement;
    expect(interpretButton).not.toBeNull();
    interpretButton.click();
    await vi.advanceTimersByTimeAsync(20);

    expect(mockLiveSession.startLiveCompanion).not.toHaveBeenCalled();
    expect(mockLiveSession.ensureFullscreenOverlay).not.toHaveBeenCalled();
    expect(mockApplyInterpretChoice).not.toHaveBeenCalled();

    const menu = document.getElementById("biliscript-interpret-menu");
    expect(menu).not.toBeNull();
    expect(menu?.querySelector(".biliscript-interpret-menu-title")?.textContent).toBe("字幕");
    expect(menu?.querySelector('[data-action="off"]')?.classList.contains("is-selected")).toBe(true);
    expect(menu?.querySelectorAll(".biliscript-interpret-menu-langs [data-lang]")).toHaveLength(14);
    expect(menu?.querySelector('[data-lang="ja"] .biliscript-interpret-menu-item-label')?.textContent).toBe("日本語");
    expect(menu?.querySelector(".biliscript-interpret-menu-bilingual-label")?.textContent).toBe("双语字幕");

    (menu?.querySelector('[data-lang="en"]') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(20);
    expect(mockApplyInterpretChoice).toHaveBeenCalledWith({ kind: "translation", targetLang: "en" });
    expect(mockLiveSession.startLiveCompanion).not.toHaveBeenCalled();

    interpretButton.click();
    await vi.advanceTimersByTimeAsync(20);
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();
  });

  it("非全屏下点击伴看按钮：直接启动独立伴看会话，不打开文摘面板，也不初始化 AI 对话 tab", async () => {
    attachBiliControlBar(playerContainer);
    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");

    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement;
    expect(liveButton).not.toBeNull();

    liveButton.click();
    await vi.advanceTimersByTimeAsync(20);

    expect(mockLiveSession.startLiveCompanion).toHaveBeenCalledTimes(1);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(document.getElementById("biliscript-chat-messages")).toBeNull();
  });

  it("player-control-bar 最外层启动异常进入浮窗失败卡且不泄露凭据", async () => {
    attachBiliControlBar(playerContainer);
    const syncState = vi.fn();
    mockOverlay.syncState = syncState;
    mockLiveSession.startLiveCompanion.mockRejectedValue(new Error("启动失败：AIza-outer-secret"));
    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    (document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(20);

    expect(mockLiveSession.startLiveCompanion).toHaveBeenCalledTimes(1);
    expect(mockLiveSession.ensureFullscreenOverlay).toHaveBeenCalledTimes(1);
    expect(mockOverlay.show).toHaveBeenCalledWith({ forceExpand: true });
    expect(syncState).toHaveBeenCalledWith("failure", false, "实时伴看启动失败，请重试", "unknown");
    expect(document.body.textContent).not.toContain("AIza-outer-secret");
  });

  it("全屏下点击伴看按钮：直接启动独立伴看会话，不打开文摘面板，也不初始化 AI 对话 tab", async () => {
    attachBiliControlBar(playerContainer);
    playerContainer.setAttribute("data-screen", "web");

    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");

    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement;
    expect(liveButton).not.toBeNull();

    liveButton.click();
    await vi.advanceTimersByTimeAsync(20);

    expect(mockLiveSession.startLiveCompanion).toHaveBeenCalledTimes(1);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(document.getElementById("biliscript-chat-messages")).toBeNull();
  });

  it("伴看开启与关闭时实时伴看快捷按钮同步高亮态（is-active）与无障碍属性", async () => {
    attachBiliControlBar(playerContainer);
    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const { syncPlayerLiveQuickActionState } = await import("../../apps/extension/src/live/player-live-toggle.js");

    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement;
    const liveWrap = document.getElementById("biliscript-player-live-quick-action-wrap") as HTMLElement;

    expect(liveButton.classList.contains("is-active")).toBe(false);
    expect(liveWrap.classList.contains("is-active")).toBe(false);
    expect(liveButton.getAttribute("aria-pressed")).toBe("false");
    expect(liveButton.getAttribute("aria-label")).toBe("实时伴看");

    syncPlayerLiveQuickActionState(true);
    expect(liveButton.classList.contains("is-active")).toBe(true);
    expect(liveWrap.classList.contains("is-active")).toBe(true);
    expect(liveButton.getAttribute("aria-pressed")).toBe("true");
    expect(liveButton.getAttribute("aria-label")).toBe("实时伴看 (已开启)");

    syncPlayerLiveQuickActionState(false);
    expect(liveButton.classList.contains("is-active")).toBe(false);
    expect(liveWrap.classList.contains("is-active")).toBe(false);
    expect(liveButton.getAttribute("aria-pressed")).toBe("false");
    expect(liveButton.getAttribute("aria-label")).toBe("实时伴看");
  });

  it("伴看已处于开启状态下再次点击伴看按钮：调用独立会话 stopLiveCompanion 关闭伴看", async () => {
    attachBiliControlBar(playerContainer);
    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const { syncPlayerLiveQuickActionState } = await import("../../apps/extension/src/live/player-live-toggle.js");

    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement;
    expect(liveButton).not.toBeNull();

    syncPlayerLiveQuickActionState(true);
    expect(liveButton.classList.contains("is-active")).toBe(true);

    liveButton.click();
    await vi.advanceTimersByTimeAsync(20);

    expect(mockLiveSession.stopLiveCompanion).toHaveBeenCalledTimes(1);
    expect(mockLiveSession.startLiveCompanion).not.toHaveBeenCalled();
  });

  it("AI 按钮提交期间不阻塞伴看按钮；伴看按钮 250ms 节流且连接中保持可点以支持取消", async () => {
    attachBiliControlBar(playerContainer);
    const sendMessage = vi.mocked(chrome.runtime.sendMessage);
    let resolveAiAction!: (res: unknown) => void;
    sendMessage.mockImplementation((message: unknown, callback?: (res: unknown) => void) => {
      if (hasMessageType(message, "player-ai-quick-action")) {
        resolveAiAction = (res) => callback?.(res);
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    let liveState: "idle" | "connecting" | "connected" = "idle";
    mockLiveSession.getLiveController.mockImplementation(() => ({ getState: () => liveState }));
    mockLiveSession.isLiveCompanionActive.mockImplementation(() => liveState === "connecting" || liveState === "connected");
    let resolveStart!: (ok: boolean) => void;
    mockLiveSession.startLiveCompanion.mockImplementation(() => {
      liveState = "connecting";
      return new Promise<boolean>((resolve) => {
        resolveStart = resolve;
      });
    });

    const { schedulePlayerAiQuickActionSync } = await import("../../apps/extension/src/ai/player-ai.js");
    const { schedulePlayerControlBarSync } = await import("../../apps/extension/src/ui/player-control-bar.js");
    schedulePlayerAiQuickActionSync(0);
    schedulePlayerControlBarSync(0);
    await vi.advanceTimersByTimeAsync(20);

    const aiButton = document.getElementById("biliscript-player-ai-quick-action") as HTMLButtonElement;
    const liveButton = document.getElementById("biliscript-player-live-quick-action") as HTMLButtonElement;

    aiButton.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(aiButton.disabled).toBe(true);
    expect(liveButton.disabled).toBe(false);

    liveButton.click();
    liveButton.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockLiveSession.startLiveCompanion).toHaveBeenCalledTimes(1);
    expect(liveButton.disabled).toBe(false);

    await vi.advanceTimersByTimeAsync(260);
    liveButton.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockLiveSession.stopLiveCompanion).toHaveBeenCalledTimes(1);

    resolveStart(false);
    resolveAiAction({ ok: true });
    await vi.advanceTimersByTimeAsync(20);
  });

  it("网页全屏点击 AI 快捷按钮时先退出网页全屏再发送定位命令", async () => {
    playerContainer.setAttribute("data-screen", "web");
    const webBtn = document.createElement("button");
    webBtn.className = "bpx-player-ctrl-web";
    const order: string[] = [];
    webBtn.addEventListener("click", () => {
      order.push("web-exit");
      playerContainer.setAttribute("data-screen", "normal");
    });
    playerContainer.appendChild(webBtn);

    const sendMessage = vi.mocked(chrome.runtime.sendMessage);
    sendMessage.mockImplementation((message: unknown, callback?: (res: unknown) => void) => {
      if (hasMessageType(message, "player-ai-quick-action")) {
        order.push("quick-action");
      }
      callback?.({ ok: true });
      return undefined;
    });

    const { schedulePlayerAiQuickActionSync } = await import("../../apps/extension/src/ai/player-ai.js");
    schedulePlayerAiQuickActionSync(0);
    await vi.advanceTimersByTimeAsync(20);

    (document.getElementById("biliscript-player-ai-quick-action") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(20);

    expect(order).toEqual(["web-exit", "quick-action"]);
  });
});

describe("live/live-companion-session: 独立伴看会话所有权、对话按需消费与页面关闭清理", () => {
  let capturedControllerDeps: LiveChatControllerDeps | null = null;

  beforeEach(() => {
    resetModuleState();
    capturedControllerDeps = null;
    document.body.innerHTML = "";
    const playerContainer = document.createElement("div");
    playerContainer.className = "bpx-player-container";
    document.body.appendChild(playerContainer);
    vi.doMock("../../apps/extension/src/live/live-chat-controller.js", async () => {
      const actual = await vi.importActual<typeof import("../../apps/extension/src/live/live-chat-controller.js")>(
        "../../apps/extension/src/live/live-chat-controller.js"
      );
      return {
        ...actual,
        createLiveChatController: vi.fn((deps?: LiveChatControllerDeps) => {
          capturedControllerDeps = deps ?? null;
          return actual.createLiveChatController(deps);
        })
      };
    });
  });

  afterEach(() => {
    reconfigureJsdomUrl(NORMAL_PAGE_URL);
    document.body.innerHTML = "";
    vi.doUnmock("../../apps/extension/src/live/live-chat-controller.js");
    vi.restoreAllMocks();
  });

  it("独立伴看会话持有控制器与浮窗；关闭 AI 对话会话不销毁伴看，关闭页面（pagehide）彻底清理连接、浮窗与工具任务", async () => {
    const session = await import("../../apps/extension/src/live/live-companion-session.js");
    const controller = session.ensureLiveController();
    expect(controller).not.toBeNull();

    const startSpy = vi.spyOn(controller, "start").mockImplementation(async () => {
      vi.spyOn(controller, "getState").mockReturnValue("connected");
      capturedControllerDeps?.onStateChange?.("connected");
      return true;
    });
    const stopSpy = vi.spyOn(controller, "stop");
    const disposeSpy = vi.spyOn(controller, "dispose");

    expect(await session.startLiveCompanion()).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(1);
    const overlay = session.getFullscreenLiveOverlay();
    expect(overlay).not.toBeNull();
    expect(overlay?.isVisible()).toBe(true);
    expect(overlay?.isMinimized()).toBe(false);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(document.getElementById("biliscript-chat-messages")).toBeNull();

    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.ensureUiReady({ forceRecreate: true });
    const chat = await import("../../apps/extension/src/reader/chat-tab.js");
    await chat.ensureChatTabActivated();

    expect(chat.getLiveController()).toBe(controller);
    expect(chat.getFullscreenLiveOverlay()).toBe(overlay);

    chat.closeChatSession();
    expect(stopSpy).not.toHaveBeenCalled();
    expect(overlay?.isVisible()).toBe(true);

    stopSpy.mockImplementation(async () => {
      capturedControllerDeps?.onStateChange?.("idle");
    });
    const { requestLiveCompanionStop } = await import("../../apps/extension/src/reader/reader-bus.js");
    requestLiveCompanionStop("takeover");
    expect(stopSpy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const notice = document.querySelector(".bpx-player-container .biliscript-interpret-notice");
      expect(notice?.textContent).toBe("伴看已切换到另一个标签页");
    });
    expect(overlay?.isVisible()).toBe(false);

    document.querySelector(".biliscript-interpret-notice")?.remove();
    session.stopLiveCompanion();
    await vi.waitFor(() => expect(stopSpy).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(document.querySelector(".biliscript-interpret-notice")).toBeNull();

    window.dispatchEvent(new Event("pagehide"));
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(document.getElementById("biliscript-fullscreen-live-overlay")).toBeNull();
    expect(document.querySelector(".biliscript-fullscreen-live-mini-capsule")).toBeNull();
    expect(document.body.hasAttribute("data-biliscript-live-active")).toBe(false);
  });

  it("控制栏同传按钮跟随真实 CC 字幕状态，且不创建伴看浮窗", async () => {
    const session = await import("../../apps/extension/src/live/live-companion-session.js");
    const interpret = await import("../../apps/extension/src/live/player-interpret.js");
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { notifyReaderPresenter } = await import("../../apps/extension/src/reader/reader-bus.js");
    const wrap = document.createElement("div");
    wrap.id = "biliscript-player-interpret-quick-action-wrap";
    const button = document.createElement("button");
    button.id = "biliscript-player-interpret-quick-action";
    wrap.appendChild(button);
    document.body.appendChild(wrap);

    state.clip.setSubtitleFetchState("loading");
    interpret.syncPlayerInterpretQuickAction();
    expect(button.hidden).toBe(true);

    state.clip.setSubtitleFetchState("empty");
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(wrap.hidden).toBe(false);

    state.clip.setSubtitles([{ id: "cc-1", lan: "zh-CN", subtitleUrl: "https://example.com/cc.json" }]);
    state.clip.setSubtitleFetchState("ready");
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(wrap.hidden).toBe(false);
    expect(button.textContent).toBe("字幕");

    state.clip.setSubtitles([{ id: "asr-1", lan: "asr-zh", subtitleUrl: "" }]);
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("字幕");
    expect(session.getFullscreenLiveOverlay()).toBeNull();
    window.dispatchEvent(new Event("pagehide"));
  });
});
