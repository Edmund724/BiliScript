// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { createLiveOverlayBinding } from "../../apps/extension/src/live/live-overlay-binding.js";
import {
  createThrottledLiveToggleHandler,
  mountControlBarLiveToggle,
  syncPlayerLiveQuickActionState,
  syncPlayerLiveToggleButton
} from "../../apps/extension/src/live/player-live-toggle.js";
import type {
  LiveChatController,
  LiveChatControllerDeps,
  LiveChatState
} from "../../apps/extension/src/live/live-chat-controller.js";
import type { LiveFailureKind } from "../../apps/extension/src/live/live-session-tracker.js";
import { createChatLiveStatus } from "../../apps/extension/src/reader/chat-live-status.js";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { state } from "../../apps/extension/src/core/state.js";

type SendRuntimeMessageFn = NonNullable<LiveChatControllerDeps["sendRuntimeMessage"]>;

function createFakeControllerHarness(initialState: LiveChatState = "idle") {
  let currentState: LiveChatState = initialState;
  let capturedDeps: LiveChatControllerDeps | null = null;
  let muted = false;
  let outputMuted = false;
  let shareVideoAudio = false;
  let voicePriority = true;
  let speed = 1;
  let volume = 1;
  const calls: string[] = [];

  const refreshTarget = vi.fn(async () => {
    calls.push("refreshTarget");
  });
  const start = vi.fn(async () => {
    calls.push("start");
    currentState = "connecting";
    capturedDeps?.onStateChange?.("connecting");
    return true;
  });
  const stop = vi.fn(async () => {
    calls.push("stop");
    currentState = "idle";
    capturedDeps?.onStateChange?.("idle");
  });
  const dispose = vi.fn(() => {
    calls.push("dispose");
  });
  const setVolume = vi.fn((next: number) => {
    volume = next;
  });
  const setSpeed = vi.fn((next: number) => {
    speed = next;
  });
  const setVoicePriority = vi.fn((next: boolean) => {
    voicePriority = next;
  });
  const setShareVideoAudio = vi.fn((next: boolean) => {
    shareVideoAudio = next;
  });
  const applyAudioSettings = vi.fn((patch: {
    liveVoiceVolume?: number;
    liveVoiceSpeed?: number;
    liveVoicePriority?: boolean;
    liveShareVideoAudio?: boolean;
  }) => {
    if (patch.liveVoiceVolume !== undefined) setVolume(patch.liveVoiceVolume / 100);
    if (patch.liveVoiceSpeed !== undefined) setSpeed(patch.liveVoiceSpeed);
    if (patch.liveVoicePriority !== undefined) setVoicePriority(patch.liveVoicePriority);
    if (patch.liveShareVideoAudio !== undefined) setShareVideoAudio(patch.liveShareVideoAudio);
  });
  const handleStorageChanges = vi.fn((_areaName: string, _changedKeys: readonly string[]) => {
    void refreshTarget();
  });

  const controller = {
    getState: () => currentState,
    getLastError: () => undefined,
    getLastFailureKind: () => undefined,
    isMuted: () => muted,
    isOutputMuted: () => outputMuted,
    getVideoAudioStatus: () => (shareVideoAudio ? "已获取音轨" : "未开启") as "已获取音轨" | "未开启",
    isSharingVideoAudio: () => shareVideoAudio,
    isVoicePriority: () => voicePriority,
    isVoiceRecentlyActive: () => true,
    getVideoBaseVolume: () => null,
    setVideoBaseVolume: () => null,
    getSpeed: () => speed,
    getVolume: () => volume,
    setMuted: vi.fn((next: boolean) => {
      muted = next;
    }),
    toggleMute: vi.fn(() => {
      muted = !muted;
    }),
    setOutputMuted: vi.fn((next: boolean) => {
      outputMuted = next;
    }),
    toggleOutputMute: vi.fn(() => {
      outputMuted = !outputMuted;
    }),
    interrupt: vi.fn(),
    sendUserPrompt: vi.fn(async () => true),
    setVolume,
    setSpeed,
    setVoicePriority,
    setShareVideoAudio,
    applyAudioSettings,
    refreshTarget,
    handleStorageChanges,
    getTextToolRecords: () => [],
    subscribeTextToolRecords: () => () => {},
    retryTextToolRecord: () => false,
    dismissTextToolRecord: () => {},
    start,
    stop,
    dispose
  } satisfies LiveChatController;

  const createController = vi.fn((deps: LiveChatControllerDeps) => {
    capturedDeps = deps;
    return controller;
  });

  return {
    controller,
    createController,
    getDeps: () => capturedDeps!,
    setState: (next: LiveChatState) => {
      currentState = next;
    },
    emitState: (next: LiveChatState, error?: string, failureKind?: LiveFailureKind) => {
      currentState = next;
      capturedDeps?.onStateChange?.(next, error, failureKind);
    },
    calls
  };
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
});

describe("live/live-overlay-binding 共用浮窗挂载、控制器生命周期与音频设置绑定", () => {
  it("懒创建控制器并规范化 4 项初始音频设置，状态/VAD/转写/结束联动浮窗", async () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      liveVoiceVolume: 80,
      liveVoiceSpeed: 1.25,
      liveVoicePriority: false,
      liveShareVideoAudio: true
    });

    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController,
      createControllerDeps: () => ({ showNotice: vi.fn() })
    });

    expect(binding.getController()).toBeNull();
    expect(binding.getOverlay()).toBeNull();

    await binding.ensureTargetReady();
    expect(harness.createController).toHaveBeenCalledWith(
      expect.objectContaining({
        initialVolume: 0.8,
        initialSpeed: 1.25,
        initialVoicePriority: false,
        initialShareVideoAudio: true
      })
    );
    expect(harness.controller.refreshTarget).toHaveBeenCalledTimes(1);

    harness.emitState("connected");
    expect(document.body.hasAttribute("data-biliscript-live-active")).toBe(true);
    const overlay = binding.getOverlay();
    expect(overlay).not.toBeNull();
    expect(overlay?.isVisible()).toBe(true);
    expect(host.contains(overlay?.getElement() ?? null)).toBe(true);

    harness.getDeps().onVadStateChange?.(true);
    expect(
      overlay?.getElement()?.querySelector(".live-overlay-status-capsule")?.classList.contains("is-talking")
    ).toBe(true);

    harness.getDeps().onTranscript?.({ kind: "input.done", text: "你好" });
    expect(
      overlay?.getElement()?.querySelector(".live-overlay-bubble-user")?.textContent
    ).toBe("你好");

    await binding.stop();
    expect(overlay?.isVisible()).toBe(false);
    expect(document.body.hasAttribute("data-biliscript-live-active")).toBe(false);
    binding.dispose();
  });

  it("后台状态同步保留迷你态，失败仅自动展开一次并在恢复后回到迷你", () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController
    });
    binding.ensureController();

    harness.emitState("connected");
    const overlay = binding.getOverlay()!;
    expect(overlay.isMinimized()).toBe(false);
    overlay.getElement()!.querySelector<HTMLButtonElement>(".live-overlay-min-btn")!.click();
    harness.emitState("connected");
    expect(overlay.isMinimized()).toBe(true);

    harness.emitState("failure", "网络超时", "network");
    expect(overlay.isMinimized()).toBe(false);
    harness.emitState("failure", "网络超时", "network");
    expect(overlay.isMinimized()).toBe(false);

    harness.emitState("connecting");
    expect(overlay.isMinimized()).toBe(true);
    harness.emitState("failure", "再次失败", "network");
    overlay.getElement()!.querySelector<HTMLButtonElement>(".live-overlay-min-btn")!.click();
    harness.emitState("failure", "再次失败", "network");
    expect(overlay.isMinimized()).toBe(true);
    binding.dispose();
  });

  it("浮窗四项音频操作与服务端调音调速均走单一同步入口，存储变更委托给控制器处理", async () => {
    const storageListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, area: chrome.storage.AreaName) => void
    > = [];
    const addListener = vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      storageListeners.push(fn);
    });
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      liveVoiceVolume: 100,
      liveVoiceSpeed: 1,
      liveVoicePriority: true,
      liveShareVideoAudio: false
    });

    const sendMessage = vi.spyOn(chrome.runtime, "sendMessage");
    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController
    });
    binding.ensureController();
    expect(binding.ensureOverlay().getElement()).toBeNull();
    harness.emitState("connected");

    const popover = binding.getOverlay()!.getElement()!.querySelector<HTMLElement>(".live-overlay-audio-popover")!;
    const volumeSlider = popover.querySelector<HTMLInputElement>(".live-overlay-volume-slider:not(.live-overlay-speed-slider)")!;
    const speedSlider = popover.querySelector<HTMLInputElement>(".live-overlay-speed-slider")!;
    const shareSwitch = popover.querySelector<HTMLButtonElement>(".live-overlay-share-switch")!;
    const prioritySwitch = popover.querySelector<HTMLButtonElement>(".live-overlay-priority-switch")!;

    volumeSlider.value = "140";
    volumeSlider.dispatchEvent(new Event("input"));
    expect(harness.controller.setVolume).toHaveBeenCalledWith(1.4);
    expect(sendMessage).not.toHaveBeenCalled();
    volumeSlider.dispatchEvent(new Event("change"));
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "save-settings", settings: { liveVoiceVolume: 140 } },
      expect.any(Function)
    );

    sendMessage.mockClear();
    speedSlider.value = "3";
    speedSlider.dispatchEvent(new Event("input"));
    expect(harness.controller.setSpeed).toHaveBeenCalledWith(1.25);
    expect(sendMessage).not.toHaveBeenCalled();
    speedSlider.dispatchEvent(new Event("change"));
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "save-settings", settings: { liveVoiceSpeed: 1.25 } },
      expect.any(Function)
    );

    sendMessage.mockClear();
    shareSwitch.click();
    expect(state.settings?.liveShareVideoAudio).toBe(true);
    expect(harness.controller.setShareVideoAudio).toHaveBeenCalledWith(true);
    prioritySwitch.click();
    expect(state.settings?.liveVoicePriority).toBe(false);
    expect(harness.controller.setVoicePriority).toHaveBeenCalledWith(false);
    expect(sendMessage).toHaveBeenCalledTimes(2);

    sendMessage.mockClear();
    harness.controller.applyAudioSettings.mockClear();
    const syncSpy = vi.spyOn(binding.getOverlay()!, "syncState");
    harness.getDeps().onServerOutputConfigured?.({ liveVoiceVolume: 138, liveVoiceSpeed: 1.5 });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(harness.controller.applyAudioSettings).not.toHaveBeenCalled();
    expect(state.settings).toMatchObject({ liveVoiceVolume: 138, liveVoiceSpeed: 1.5 });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "save-settings", settings: { liveVoiceVolume: 138, liveVoiceSpeed: 1.5 } },
      expect.any(Function)
    );

    harness.controller.handleStorageChanges.mockClear();
    storageListeners.forEach((listener) => {
      listener({ liveProviders: { newValue: [] } }, "sync");
    });
    await Promise.resolve();
    expect(harness.controller.handleStorageChanges).toHaveBeenCalledWith("sync", ["liveProviders"]);

    sendMessage.mockClear();
    const audioBtn = binding.getOverlay()!.getElement()!.querySelector<HTMLButtonElement>(".live-overlay-audio-btn")!;
    audioBtn.click();
    expect(harness.controller.toggleOutputMute).toHaveBeenCalledTimes(1);
    expect(audioBtn.getAttribute("aria-pressed")).toBe("true");
    expect(sendMessage).not.toHaveBeenCalled();
    harness.getDeps().onTranscript?.({ kind: "output.done", text: "静音下仍显示文字", runId: "r1", turnId: "t1" });
    expect(binding.getOverlay()!.getElement()!.querySelector(".live-overlay-bubble-assistant")?.textContent).toBe(
      "静音下仍显示文字"
    );

    const interruptBtn = binding.getOverlay()!.getElement()!.querySelector<HTMLButtonElement>(".live-overlay-interrupt-btn")!;
    harness.getDeps().onAiSpeakingChange?.(true);
    expect(interruptBtn.hidden).toBe(false);
    interruptBtn.click();
    expect(harness.controller.interrupt).toHaveBeenCalledTimes(1);
    expect(interruptBtn.hidden).toBe(true);

    const promptInput = binding.getOverlay()!.getElement()!.querySelector<HTMLInputElement>(".live-overlay-prompt-input")!;
    promptInput.value = "这段讲了什么";
    promptInput.dispatchEvent(new Event("input"));
    promptInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => {
      expect(harness.controller.sendUserPrompt).toHaveBeenCalledWith("这段讲了什么", {
        includeVideoFrame: false
      });
    });
    expect(promptInput.value).toBe("");

    binding.dispose();
    addListener.mockRestore();
  });

  it("start() 与 consumerHooks 统一接线，且已在伴看中再次 start() 直接 restore 浮窗", async () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    host.setAttribute("data-screen", "web");
    document.body.appendChild(host);

    const harness = createFakeControllerHarness();
    const onBeforeStart = vi.fn();
    const onStateChange = vi.fn();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController
    });
    binding.setConsumerHooks({ onBeforeStart, onStateChange });

    expect(await binding.start()).toBe(true);
    expect(onBeforeStart).toHaveBeenCalledTimes(1);
    expect(harness.controller.start).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenCalledWith("connecting");

    const overlay = binding.getOverlay()!;
    expect(overlay.isVisible()).toBe(true);
    expect(overlay.isMinimized()).toBe(false);

    const restoreSpy = vi.spyOn(overlay, "restore");
    expect(await binding.start()).toBe(true);
    expect(harness.controller.start).toHaveBeenCalledTimes(1);
    expect(restoreSpy).toHaveBeenCalledTimes(1);
    binding.dispose();
  });

  it("首次连接展开连接卡；连接中、已连接和通用失败均可见，失败提供取消与重试", async () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);

    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController
    });
    binding.ensureController();

    harness.emitState("connecting");
    const overlay = binding.getOverlay()!;
    expect(overlay.isVisible()).toBe(true);
    expect(overlay.isMinimized()).toBe(false);
    expect(overlay.getElement()?.querySelector(".live-overlay-status-text")?.textContent).toBe("连接中...");

    harness.emitState("failure", "网络握手超时");
    expect(overlay.isVisible()).toBe(true);
    expect(overlay.isMinimized()).toBe(false);
    expect(document.body.hasAttribute("data-biliscript-live-active")).toBe(false);

    const failureCard = overlay.getElement()?.querySelector(".live-overlay-failure-card") as HTMLElement | null;
    expect(failureCard?.hidden).toBe(false);
    expect(failureCard?.textContent).toContain("实时伴看启动失败，请重试");

    const retryBtn = failureCard?.querySelector(".live-overlay-retry-btn") as HTMLButtonElement | null;
    const cancelBtn = failureCard?.querySelector(".live-overlay-cancel-btn") as HTMLButtonElement | null;

    retryBtn!.click();
    await vi.waitFor(() => expect(harness.controller.start).toHaveBeenCalledTimes(1));
    expect(overlay.isVisible()).toBe(true);
    expect(failureCard?.hidden).toBe(true);

    harness.emitState("failure", "连接被拒绝");
    expect(failureCard?.hidden).toBe(false);
    cancelBtn!.click();
    expect(harness.controller.stop).toHaveBeenCalledTimes(2);
    expect(overlay.isVisible()).toBe(false);
    binding.dispose();
  });

  it("真实重试链在 stop idle 与 start connecting 后保留失败前迷你偏好，单飞锁拦截并发重试", async () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);

    const harness = createFakeControllerHarness();
    let resolveStop!: () => void;
    harness.controller.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = () => {
            harness.calls.push("stop");
            harness.emitState("idle");
            resolve();
          };
        })
    );

    const hookStates: string[] = [];
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController,
      consumerHooks: {
        onStateChange: (s) => hookStates.push(s)
      }
    });
    binding.ensureController();

    harness.emitState("connected");
    const overlay = binding.getOverlay()!;
    overlay.getElement()!.querySelector<HTMLButtonElement>(".live-overlay-min-btn")!.click();
    harness.emitState("failure", "网络超时", "network");
    expect(overlay.isMinimized()).toBe(false);
    hookStates.length = 0;

    const first = binding.retry();
    const second = binding.retry();
    await expect(second).resolves.toBe(false);
    expect(harness.controller.stop).toHaveBeenCalledTimes(1);

    resolveStop();
    await expect(first).resolves.toBe(true);
    expect(hookStates).toEqual(["connecting"]);
    expect(hookStates).not.toContain("idle");
    expect(overlay.isVisible()).toBe(true);
    expect(overlay.isMinimized()).toBe(true);
    expect(overlay.getMiniCapsuleElement()?.hidden).toBe(false);
    expect(overlay.getElement()?.hidden).toBe(true);

    harness.emitState("connected");
    expect(overlay.isMinimized()).toBe(true);
    binding.dispose();
  });

  it("类型化失败传递至播放器持久失败卡并把设置目标转发给设置入口", () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    const onOpenLiveSettings = vi.fn();
    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController,
      onOpenLiveSettings
    });
    binding.ensureController();

    harness.emitState("failure", "请配置 Gemini Key", "gemini-credential");

    const card = binding.getOverlay()?.getElement()?.querySelector<HTMLElement>(".live-overlay-failure-card");
    expect(card?.getAttribute("data-failure-kind")).toBe("gemini-credential");
    expect(card?.hidden).toBe(false);
    card?.querySelector<HTMLButtonElement>(".live-overlay-settings-btn")?.click();
    expect(onOpenLiveSettings).toHaveBeenCalledWith("gemini-key");
    binding.dispose();
  });

  it("stop(takeover) 触发接管回调，reconnect 遵守继续条件守卫", async () => {
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    const onStopTakeover = vi.fn();
    const harness = createFakeControllerHarness("connected");
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController,
      onStopTakeover
    });
    binding.ensureController();

    await binding.stop("takeover");
    expect(onStopTakeover).toHaveBeenCalledTimes(1);

    expect(await binding.reconnect(() => false)).toBe(false);
    expect(await binding.reconnect(() => true)).toBe(true);
    expect(harness.calls).toEqual(["refreshTarget", "stop", "refreshTarget", "stop", "start"]);
    binding.dispose();
  });

  it("伴看停止只关闭伴看浮窗，不承担同传生命周期；共享按钮原语同步状态与 250ms 节流", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);
    const harness = createFakeControllerHarness();
    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createController: harness.createController
    });
    binding.ensureController();

    harness.emitState("connected");
    harness.emitState("idle");

    expect(binding.getOverlay()?.isVisible()).toBe(false);
    expect(binding.getOverlay()?.getElement()?.querySelector(".live-overlay-interpret-btn")).toBeNull();
    binding.dispose();

    const wrap = document.createElement("div");
    wrap.id = "biliscript-player-live-quick-action-wrap";
    const btn = document.createElement("button");
    btn.id = "biliscript-player-live-quick-action";
    wrap.appendChild(btn);
    document.body.appendChild(wrap);
    syncPlayerLiveQuickActionState(true);
    expect(btn.classList.contains("is-active")).toBe(true);
    syncPlayerLiveToggleButton({ button: btn, wrap, active: false });
    expect(btn.getAttribute("aria-pressed")).toBe("false");

    const toggleSpy = vi.fn();
    const handler = createThrottledLiveToggleHandler(toggleSpy);
    await handler.handleClick();
    await handler.handleClick();
    expect(toggleSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(260);
    await handler.handleClick();
    expect(toggleSpy).toHaveBeenCalledTimes(2);
    mountControlBarLiveToggle(wrap, host, { fallbackToHost: true });
    expect(host.contains(wrap)).toBe(true);
    vi.useRealTimers();
  });

  it("处于 key-missing 时保存 Key 后浮窗与状态条显示重试，点击即发起重连", async () => {
    let storageListener: (
      changes: Record<string, chrome.storage.StorageChange>,
      area: chrome.storage.AreaName
    ) => void = () => {};
    const addListener = vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      storageListener = fn;
    });

    const host = document.createElement("div");
    host.className = "bpx-player-container";
    document.body.appendChild(host);

    const statusRoot = document.createElement("section");
    statusRoot.className = "chat-live-status";
    statusRoot.innerHTML = `
      <span class="chat-live-status-text"></span>
      <div class="chat-live-status-actions">
        <button type="button" data-live-status-action="cancel" hidden>取消</button>
        <button type="button" data-live-status-action="restore" hidden>显示浮窗</button>
        <button type="button" data-live-status-action="retry" hidden>重试</button>
        <button type="button" data-live-status-action="settings" hidden>伴看设置</button>
        <button type="button" data-live-status-action="stop" hidden>结束</button>
      </div>
      <div class="chat-live-tool-records" hidden></div>
    `;
    document.body.appendChild(statusRoot);

    let hasSavedKey = false;
    const ports: Array<{
      postMessage: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      onMessage: { addListener: (fn: (msg: unknown) => void) => void };
      onDisconnect: { addListener: (fn: () => void) => void };
      emit: (msg: unknown) => void;
    }> = [];
    const sendRuntimeMessage = vi.fn(async (msg: { type: string }) => {
      const table: Record<string, () => unknown> = {
        "live-providers-list": () => ({
          ok: true,
          providers: [
            {
              id: "moss-1",
              presetId: "moss-live",
              name: "MOSS",
              type: "moss-live",
              baseUrl: "https://api.mosi.cn",
              model: "moss-live-1.0",
              enabled: true,
              hasSavedKey
            }
          ]
        }),
        "get-settings": () => ({ ok: true, settings: { activeLiveProviderId: "moss-1" } }),
        "live-session-prepare": () =>
          hasSavedKey
            ? {
                ok: true,
                provider: {
                  id: "moss-1",
                  presetId: "moss-live",
                  name: "MOSS",
                  type: "moss-live",
                  baseUrl: "https://api.mosi.cn",
                  model: "moss-live-1.0",
                  enabled: true,
                  hasSavedKey: true
                }
              }
            : { ok: false, failureKind: "key-missing", error: "未配置 MOSS-LIVE 密钥，请先在设置中填写 API Key" }
      };
      return (table[msg.type] ?? (() => ({ ok: true })))();
    });

    const connectPort = vi.fn(() => {
      const listeners: Array<(msg: unknown) => void> = [];
      const port = {
        postMessage: vi.fn(),
        disconnect: vi.fn(),
        onMessage: { addListener: (fn: (msg: unknown) => void) => { listeners.push(fn); } },
        onDisconnect: { addListener: vi.fn() },
        emit: (msg: unknown) => listeners.forEach((fn) => fn(msg))
      };
      ports.push(port);
      return port as unknown as chrome.runtime.Port;
    });

    const binding = createLiveOverlayBinding({
      getPlayerHost: () => host,
      createControllerDeps: () => ({
        sendRuntimeMessage: sendRuntimeMessage as unknown as SendRuntimeMessageFn,
        requestOrigins: vi.fn(async () => ({ ok: true })),
        startAudioCapture: vi.fn(async () => ({
          isMuted: () => false,
          setMuted: vi.fn(),
          setAiSpeaking: vi.fn(),
          setShareVideoAudio: vi.fn(),
          isSharingVideoAudio: () => false,
          getVideoAudioStatus: () => "未开启" as const,
          isMicVadActive: () => false,
          isVoiceRecentlyActive: () => true,
          stop: vi.fn()
        })),
        connectPort
      })
    });

    const chatLiveStatus = createChatLiveStatus({
      root: statusRoot,
      getState: () => binding.getController()?.getState() ?? "idle",
      isReconnecting: () => false,
      getLastError: () => binding.getController()?.getLastError(),
      getLastFailureKind: () => binding.getController()?.getLastFailureKind(),
      onRetry: () => {
        void binding.retry();
      },
      onStop: () => {
        void binding.stop();
      },
      onRestore: () => binding.restoreOverlay(),
      onOpenSettings: vi.fn()
    });
    binding.setConsumerHooks({
      onStateChange: (liveState, error, failureKind) => {
        chatLiveStatus.sync(liveState, error, failureKind);
      }
    });
    chatLiveStatus.setOpen(true);

    expect(await binding.start()).toBe(false);
    expect(binding.getController()?.getLastFailureKind()).toBe("key-missing");
    const statusRetryBtn = statusRoot.querySelector<HTMLButtonElement>('[data-live-status-action="retry"]')!;
    const overlayRetryBtn = binding.getOverlay()?.getElement()?.querySelector<HTMLButtonElement>(".live-overlay-retry-btn")!;
    expect(statusRetryBtn.hidden).toBe(true);
    expect(overlayRetryBtn.hidden).toBe(true);
    expect(connectPort).not.toHaveBeenCalled();

    hasSavedKey = true;
    storageListener({ liveProviderKeys: { newValue: { "moss-1": "sk-moss-new" } } }, "local");

    await vi.waitFor(() => {
      expect(statusRetryBtn.hidden).toBe(false);
      expect(overlayRetryBtn.hidden).toBe(false);
    });
    expect(statusRoot.querySelector<HTMLButtonElement>('[data-live-status-action="settings"]')?.hidden).toBe(true);

    statusRetryBtn.click();
    await vi.waitFor(() => expect(connectPort).toHaveBeenCalledTimes(1));
    ports[0].emit({ type: "connected" });

    expect(binding.isActive()).toBe(true);
    expect(statusRoot.dataset.state).toBe("connected");
    binding.dispose();
    addListener.mockRestore();
  });
});
