import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import {
  createVideoPlayerController,
  getActiveVideoPlayerController,
  registerActiveVideoPlayerController,
  type DesktopVideoPlayerController,
  type VideoPlayerRangeSessionState,
  type VideoRangeStopReason
} from "../../apps/extension/src/reader/video-player-controller.js";
import {
  disposeReaderPlayerSession,
  toggleCurrentSubtitleLoop
} from "../../apps/extension/src/reader/player-session.js";
import {
  registerSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../../apps/extension/src/shared/side-panel-runtime-hooks.js";
import type {
  SidePanelPlaybackState,
  SidePanelPlayerCommand
} from "../../apps/extension/src/shared/side-panel-protocol.js";
import { clipState } from "../../packages/reader/src/core/state.js";
import { createPlayerLoopBar } from "../../apps/extension/src/reader/player-loop-bar.js";
import {
  createChatRuntime,
  type ChatPortMessage,
  type CreateChatRuntimeDeps
} from "../../apps/extension/src/chat/chat-runtime.js";
import {
  applyContextToMain,
  applyLiveContextSnapshot,
  resetChatSessionStateForTests
} from "../../packages/reader/src/chat/chat-state.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../apps/extension/src/chat/protocol.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import type { RunLadderChatArgs } from "../../apps/extension/src/ai/ladder.js";
import { CONTROL_VIDEO_PLAYER_TOOL_NAME } from "@biliscript/core/shared/video-player-control";
import type { SiteId } from "../../packages/reader/src/shared/site.js";

function createControllableVideo(options: {
  duration?: number;
  currentTime?: number;
  paused?: boolean;
  readyState?: number;
  volume?: number;
  muted?: boolean;
  playbackRate?: number;
  playReject?: boolean;
} = {}) {
  const video = document.createElement("video");
  document.body.appendChild(video);

  let currentTime = options.currentTime ?? 0;
  let paused = options.paused ?? true;
  let seeking = false;
  let playbackRate = options.playbackRate ?? 1;
  let volume = options.volume ?? 1;
  let muted = options.muted ?? false;
  const duration = options.duration ?? 300;
  const readyState = options.readyState ?? 4;

  Object.defineProperties(video, {
    duration: { configurable: true, get: () => duration },
    readyState: { configurable: true, get: () => readyState },
    paused: { configurable: true, get: () => paused },
    seeking: {
      configurable: true,
      get: () => seeking,
      set: (value: boolean) => {
        seeking = Boolean(value);
      }
    },
    currentTime: {
      configurable: true,
      get: () => currentTime,
      set: (value: number) => {
        currentTime = value;
      }
    },
    playbackRate: {
      configurable: true,
      get: () => playbackRate,
      set: (value: number) => {
        playbackRate = value;
      }
    },
    volume: {
      configurable: true,
      get: () => volume,
      set: (value: number) => {
        volume = value;
      }
    },
    muted: {
      configurable: true,
      get: () => muted,
      set: (value: boolean) => {
        muted = Boolean(value);
      }
    }
  });

  const playSpy = vi.fn(async () => {
    if (options.playReject) {
      throw new Error("NotAllowedError");
    }
    paused = false;
    video.dispatchEvent(new Event("play"));
  });
  const pauseSpy = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  video.play = playSpy;
  video.pause = pauseSpy;

  return {
    video,
    playSpy,
    pauseSpy,
    setTime(seconds: number) {
      currentTime = seconds;
    },
    setSeeking(next: boolean) {
      seeking = next;
    }
  };
}

function createConnectedPortPair() {
  const offscreenListeners = {
    message: [] as Array<(msg: unknown) => void>,
    disconnect: [] as Array<() => void>
  };
  const pageListeners = {
    message: [] as Array<(msg: unknown) => void>,
    disconnect: [] as Array<() => void>
  };

  const offscreenPort = {
    name: OFFSCREEN_CHAT_PORT_NAME,
    onMessage: { addListener: (fn: (msg: unknown) => void) => offscreenListeners.message.push(fn) },
    onDisconnect: { addListener: (fn: () => void) => offscreenListeners.disconnect.push(fn) },
    postMessage: vi.fn((msg: unknown) => {
      pageListeners.message.forEach((fn) => fn(msg));
    }),
    disconnect: vi.fn(() => {
      pageListeners.disconnect.forEach((fn) => fn());
    })
  };

  const pagePort = {
    name: OFFSCREEN_CHAT_PORT_NAME,
    onMessage: { addListener: (fn: (msg: unknown) => void) => pageListeners.message.push(fn) },
    onDisconnect: { addListener: (fn: () => void) => pageListeners.disconnect.push(fn) },
    postMessage: vi.fn((msg: unknown) => {
      offscreenListeners.message.forEach((fn) => fn(msg));
    }),
    disconnect: vi.fn(() => {
      offscreenListeners.disconnect.forEach((fn) => fn());
    })
  };

  return { offscreenPort, pagePort };
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  resetChatSessionStateForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("本地 DOM 播放器音量控制与自动播放拦截", () => {
  it("准确调节音量、0% 自动静音，且在浏览器拒绝自动播放时返回可读错误", async () => {
    const { video } = createControllableVideo({ duration: 240, paused: true, playReject: true });
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1xx:100"
    });

    const volRes = await controller.executeCommand({ action: "volume", volume: 40 });
    expect(volRes.ok).toBe(true);
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.muted).toBe(false);

    const muteZeroRes = await controller.executeCommand({ action: "volume", volume: 0 });
    expect(muteZeroRes.ok).toBe(true);
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);

    const blockedPlay = await controller.executeCommand({ action: "play" });
    expect(blockedPlay).toEqual({
      ok: false,
      action: "play",
      error: "浏览器阻止了自动播放，请先手动点击播放。"
    });

    controller.dispose();
  });
});

describe("区间 AB 循环复读状态机与自动清理", () => {
  it("启动后跳至起点播放，到达终点与 ended 自动回跳，且忽略自身程序化 seek", async () => {
    const { video, setTime } = createControllableVideo({ duration: 300, paused: true });
    let nowMs = 1000;
    const states: VideoPlayerRangeSessionState[] = [];
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1loop:1",
      now: () => nowMs
    });
    controller.subscribeRangeState((next) => states.push(next));

    const startRes = await controller.executeCommand({ action: "ab_loop", from: 80, to: 105 });
    expect(startRes.ok).toBe(true);
    expect(video.currentTime).toBe(80);
    expect(video.paused).toBe(false);
    expect(controller.getRangeState()).toMatchObject({
      mode: "ab-loop",
      from: 80,
      to: 105,
      rangeLabel: "01:20 - 01:45"
    });

    video.dispatchEvent(new Event("seeking"));
    video.dispatchEvent(new Event("seeked"));
    expect(controller.getRangeState().mode).toBe("ab-loop");

    nowMs += 500;
    setTime(105.02);
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(80);
    expect(controller.getRangeState().mode).toBe("ab-loop");

    setTime(105);
    video.dispatchEvent(new Event("ended"));
    expect(video.currentTime).toBe(80);
    expect(states[0]?.mode).toBe("ab-loop");

    const clearRes = await controller.executeCommand({ action: "clear_ab_loop" });
    expect(clearRes.ok).toBe(true);
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
  });

  it("用户拖动进度条越出区间时自动解除监听，区间内微调与倍速调节保持复读", async () => {
    const { video, setTime } = createControllableVideo({ duration: 300, paused: true });
    let nowMs = 1000;
    const reasons: Array<VideoRangeStopReason | undefined> = [];
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1loop:1",
      now: () => nowMs
    });
    controller.subscribeRangeState((_state, reason) => reasons.push(reason));

    await controller.startAbLoop({ from: 60, to: 90 });

    nowMs += 2000;
    setTime(75);
    video.dispatchEvent(new Event("seeked"));
    expect(controller.getRangeState().mode).toBe("ab-loop");

    await controller.executeCommand({ action: "rate", rate: 0.75 });
    expect(video.playbackRate).toBe(0.75);
    expect(controller.getRangeState().mode).toBe("ab-loop");

    setTime(140);
    video.dispatchEvent(new Event("seeked"));
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("user-seek");

    setTime(91);
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(91);
  });

  it("SPA 切换分 P / 换视频（clipKey 变化或 emptied）以及关闭面板时自动清理监听", async () => {
    const { video, setTime } = createControllableVideo({ duration: 300, paused: true });
    let clipKey = "BV1a:p1";
    const reasons: Array<VideoRangeStopReason | undefined> = [];
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => clipKey
    });
    controller.subscribeRangeState((_state, reason) => reasons.push(reason));

    await controller.startAbLoop({ from: 20, to: 40 });
    clipKey = "BV1a:p2";
    controller.handleVideoContextChanged(clipKey);
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("video-change");

    await controller.startAbLoop({ from: 20, to: 40 });
    video.dispatchEvent(new Event("emptied"));
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("video-change");

    await controller.startAbLoop({ from: 20, to: 40 });
    controller.dispose("panel-close");
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("panel-close");

    setTime(41);
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(41);
  });
});

describe("AB 复读状态胶囊 UI 与独立窗口跨文档隔离", () => {
  it("在独立 Document 中渲染 AB 复读胶囊且点击退出遥控宿主播放器，不泄漏跨文档引用", async () => {
    const { video } = createControllableVideo({ duration: 300, paused: true });
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const detachedDoc = iframe.contentDocument!;
    const chatRoot = detachedDoc.createElement("div");
    const chatMessages = detachedDoc.createElement("main");
    chatRoot.appendChild(chatMessages);
    detachedDoc.body.appendChild(chatRoot);

    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1detached:1"
    });
    const loopBar = createPlayerLoopBar({
      host: chatRoot,
      before: chatMessages,
      onExit: () => {
        controller.stopRangeSession("user-exit");
      }
    });
    controller.subscribeRangeState((next) => loopBar.sync(next));

    await controller.startAbLoop({ from: 80, to: 105 });
    const barEl = loopBar.getElement();
    expect(barEl).not.toBeNull();
    expect(barEl?.ownerDocument).toBe(detachedDoc);
    expect(video.ownerDocument).toBe(document);
    expect(barEl?.hidden).toBe(false);
    expect(barEl?.textContent).toContain("AB 复读中 01:20 - 01:45");

    const exitBtn = barEl?.querySelector<HTMLButtonElement>(".chat-player-loop-exit");
    expect(exitBtn).not.toBeNull();
    exitBtn?.click();

    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(barEl?.hidden).toBe(true);

    loopBar.dispose();
    controller.dispose();
  });
});

describe("Offscreen 端口与 ChatRuntime 跨窗口播放器控制全链路", () => {
  it("独立窗口会话发送消息自动开启 control_video_player，免批遥控宿主视频并在思维链回显", async () => {
    installMinimalChromeHost({
      offscreen: true,
      replies: {
        "check-provider-origin": { granted: true, status: "granted" },
        "resolve-ai-provider": {
          ok: true,
          apiKey: "sk-test",
          provider: {
            id: "p1",
            name: "OpenAI",
            protocol: "openai",
            baseUrl: "https://api.example.com/v1",
            model: "gpt-4o-mini"
          }
        }
      }
    });

    const { video } = createControllableVideo({ duration: 300, paused: true });
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const detachedDoc = iframe.contentDocument!;
    const readingView = detachedDoc.createElement("div");
    readingView.id = "biliscript-reading-view";
    const messages = detachedDoc.createElement("div");
    const input = detachedDoc.createElement("textarea");
    readingView.append(messages, input);
    detachedDoc.body.appendChild(readingView);

    const playerController = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "youtube",
      getVideoKey: () => "yt:video123"
    });
    const loopBar = createPlayerLoopBar({
      host: readingView,
      before: messages,
      onExit: () => playerController.stopRangeSession("user-exit")
    });
    playerController.subscribeRangeState((next) => loopBar.sync(next));

    const { offscreenPort, pagePort } = createConnectedPortPair();
    const receivedToolNames: string[] = [];
    let resolveTurnFinished!: () => void;
    const turnFinished = new Promise<void>((resolve) => {
      resolveTurnFinished = resolve;
    });

    attachOffscreenChatPort(offscreenPort as unknown as chrome.runtime.Port, {
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder: async () => async (args: RunLadderChatArgs) => {
        const tool = args.extraTools?.find((item) => item.name === CONTROL_VIDEO_PLAYER_TOOL_NAME);
        expect(tool).toBeDefined();
        receivedToolNames.push(tool!.name);
        const outcome = await tool!.execute({
          call: {
            id: "call_ctrl_1",
            type: "function",
            function: {
              name: CONTROL_VIDEO_PLAYER_TOOL_NAME,
              arguments: JSON.stringify({ action: "ab_loop", from: "00:30", to: "00:50" })
            }
          },
          rawArguments: JSON.stringify({ action: "ab_loop", from: "00:30", to: "00:50" }),
          parsedArgs: { action: "ab_loop", from: "00:30", to: "00:50" },
          hopIndex: 1,
          emitStatus: (payload) => {
            args.port.postMessage({
              type: "tool-status",
              ...payload,
              generation: 0
            } as ChatPortMessage);
          },
          emitNotice: vi.fn()
        });
        args.port.postMessage({ type: "token", data: outcome.content });
        args.port.postMessage({ type: "done" });
        resolveTurnFinished();
        return { transcriptMode: "full" };
      }
    });

    const ytContext = {
      site: "youtube" as const,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      bvid: "yt~dQw4w9WgXcQ",
      cid: "yt",
      title: "Demo",
      videoDuration: 300,
      isVideoContext: true,
      subtitleBody: [{ from: 30, to: 50, content: "Demo line" }]
    };
    applyContextToMain(ytContext);
    applyLiveContextSnapshot(ytContext);

    const deps: CreateChatRuntimeDeps = {
      messages,
      input,
      store: {
        persistCurrent: vi.fn(async () => {}),
        isCurrent: vi.fn(() => true)
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn()
      },
      ensureCurrentContextForSend: vi.fn(async () => ({ pass: true as const })),
      getProviderId: () => "p1",
      getSelectedModel: () => "gpt-4o-mini",
      executePlayerControl: (command) => playerController.executeCommand(command),
      getTimestampNavDeps: () => ({}),
      connectPort: vi.fn(async () => pagePort)
    };

    const runtime = createChatRuntime(deps);
    const verdict = await runtime.sendTurn("循环复读 00:30 到 00:50");
    expect(verdict).toBe("accepted");
    await turnFinished;

    expect(receivedToolNames).toEqual([CONTROL_VIDEO_PLAYER_TOOL_NAME]);
    expect(video.currentTime).toBe(30);
    expect(video.paused).toBe(false);
    expect(playerController.getRangeState()).toMatchObject({
      mode: "ab-loop",
      from: 30,
      to: 50,
      rangeLabel: "00:30 - 00:50"
    });
    expect(loopBar.getElement()?.hidden).toBe(false);
    expect(loopBar.getElement()?.textContent).toContain("AB 复读中 00:30 - 00:50");
    expect(messages.textContent).toContain("播放器控制");
    expect(messages.textContent).toContain("AB 复读 00:30 - 00:50");

    loopBar.dispose();
    playerController.dispose();
  });

  it("停止对话流时下发 player-control-cancel 并中止在途控制请求", async () => {
    installMinimalChromeHost({
      offscreen: true,
      replies: {
        "check-provider-origin": { granted: true, status: "granted" },
        "resolve-ai-provider": {
          ok: true,
          apiKey: "sk-test",
          provider: {
            id: "p1",
            name: "OpenAI",
            protocol: "openai",
            baseUrl: "https://api.example.com/v1",
            model: "gpt-4o-mini"
          }
        }
      }
    });

    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    const messages = document.createElement("div");
    const input = document.createElement("textarea");
    readingView.append(messages, input);
    document.body.appendChild(readingView);

    const { offscreenPort, pagePort } = createConnectedPortPair();
    let capturedSignal: AbortSignal | undefined;
    let resolveControlStarted!: () => void;
    const controlStarted = new Promise<void>((resolve) => {
      resolveControlStarted = resolve;
    });
    let resolveToolSettled!: (err: unknown) => void;
    const toolSettled = new Promise<unknown>((resolve) => {
      resolveToolSettled = resolve;
    });

    attachOffscreenChatPort(offscreenPort as unknown as chrome.runtime.Port, {
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder: async () => async (args: RunLadderChatArgs) => {
        const tool = args.extraTools?.find((item) => item.name === CONTROL_VIDEO_PLAYER_TOOL_NAME);
        expect(tool).toBeDefined();
        try {
          await tool!.execute({
            call: {
              id: "call_ctrl_cancel",
              type: "function",
              function: {
                name: CONTROL_VIDEO_PLAYER_TOOL_NAME,
                arguments: JSON.stringify({ action: "play" })
              }
            },
            rawArguments: JSON.stringify({ action: "play" }),
            parsedArgs: { action: "play" },
            signal: args.signal,
            hopIndex: 1,
            emitStatus: vi.fn(),
            emitNotice: vi.fn()
          });
          resolveToolSettled(null);
        } catch (error) {
          resolveToolSettled(error);
        }
        return { transcriptMode: "full" };
      }
    });

    const biliContext = {
      site: "bilibili" as const,
      url: "https://www.bilibili.com/video/BV1test",
      bvid: "BV1test",
      cid: "100",
      title: "Demo",
      videoDuration: 300,
      isVideoContext: true,
      subtitleBody: [{ from: 0, to: 10, content: "Hi" }]
    };
    applyContextToMain(biliContext);
    applyLiveContextSnapshot(biliContext);

    const runtime = createChatRuntime({
      messages,
      input,
      store: {
        persistCurrent: vi.fn(async () => {}),
        isCurrent: vi.fn(() => true)
      },
      ui: {
        setStreamingUiState: vi.fn(),
        messagesNotice: { show: vi.fn(), clear: vi.fn() },
        inputNotice: { show: vi.fn(), clear: vi.fn() },
        hideHistoryPopover: vi.fn(),
        removeCenteredState: vi.fn(),
        removeSuggestions: vi.fn(),
        showSetupBlockedState: vi.fn(),
        autosizeInput: vi.fn()
      },
      ensureCurrentContextForSend: vi.fn(async () => ({ pass: true as const })),
      getProviderId: () => "p1",
      getSelectedModel: () => "gpt-4o-mini",
      executePlayerControl: (_command, signal) => {
        capturedSignal = signal;
        resolveControlStarted();
        return new Promise(() => {});
      },
      getTimestampNavDeps: () => ({}),
      connectPort: vi.fn(async () => pagePort)
    });

    const verdict = await runtime.sendTurn("继续播放");
    expect(verdict).toBe("accepted");
    await controlStarted;

    runtime.stopActiveStream();
    const settledErr = await toolSettled;
    expect(settledErr).toBeTruthy();
    expect(capturedSignal?.aborted).toBe(true);
    expect(offscreenPort.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "player-control-cancel" })
    );
    runtime.resetStreamState();
  });
});

interface FakeSidePanelBridgeHarness {
  readonly bridge: SidePanelBridgeRuntime;
  readonly commands: SidePanelPlayerCommand[];
  readonly getPlayback: () => SidePanelPlaybackState;
  readonly setPlayback: (patch: Partial<SidePanelPlaybackState>) => void;
  readonly emitPlayback: (patch?: Partial<SidePanelPlaybackState>) => void;
  readonly setNextCommandFailure: (shouldFail: boolean) => void;
  readonly getSubscriberCount: () => number;
}

function createFakeSidePanelBridge(initial: Partial<SidePanelPlaybackState> = {}): FakeSidePanelBridgeHarness {
  let playback: SidePanelPlaybackState = {
    currentTime: initial.currentTime ?? 0,
    duration: initial.duration ?? 240,
    paused: initial.paused ?? true,
    playbackRate: initial.playbackRate ?? 1,
    loopRange: initial.loopRange ?? null
  };
  let failNextCommand = false;
  const commands: SidePanelPlayerCommand[] = [];
  const listeners = new Set<(next: SidePanelPlaybackState) => void>();

  const clonePlayback = (): SidePanelPlaybackState => ({
    ...playback,
    loopRange: playback.loopRange ? { ...playback.loopRange } : null
  });

  const bridge: SidePanelBridgeRuntime = {
    tabId: 42,
    getVideoUrl: () => "https://www.bilibili.com/video/BV1sidepanel1/",
    getPlaybackState: clonePlayback,
    subscribePlayback(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async sendPlayerCommand(payload) {
      commands.push(payload);
      if (failNextCommand) {
        return null;
      }
      if (payload.command === "seek") {
        playback = {
          ...playback,
          currentTime: payload.time,
          ...(payload.autoPlay === true ? { paused: false } : {})
        };
      } else if (payload.command === "play") {
        playback = { ...playback, paused: false };
      } else if (payload.command === "pause") {
        playback = { ...playback, paused: true };
      } else if (payload.command === "togglePlay") {
        playback = { ...playback, paused: !playback.paused };
      } else if (payload.command === "setPlaybackRate") {
        playback = { ...playback, playbackRate: payload.rate };
      } else if (payload.command === "setLoopRange") {
        playback = {
          ...playback,
          loopRange: payload.range ? { ...payload.range } : null
        };
      }
      return clonePlayback();
    },
    canAdvanceToNextVideo: async () => false,
    advanceToNextVideo: async () => ({ triggered: false, reason: "no-next-button" }),
    navigateVideoTab: async () => true,
    setAutoAsrSuppressed: async () => {},
    fetchSubtitles: async () => null,
    cancelAsr: async () => false,
    fetchComments: async () => null,
    syncPlayerSubtitles: async () => {},
    resolveAudioSource: async () => null,
    captureScreenshot: async () => ({ ok: false, error: "unused" }),
    cancelScreenshot: async () => {},
    captureVideoFrames: async () => [],
    getLiveStatus: () => ({
      state: "idle",
      reconnecting: false,
      muted: false,
      outputMuted: false,
      textToolRecords: []
    }),
    subscribeLiveStatus: () => () => {},
    sendLiveAction: async () => null
  };

  return {
    bridge,
    commands,
    getPlayback: clonePlayback,
    setPlayback(patch) {
      playback = { ...playback, ...patch };
    },
    emitPlayback(patch = {}) {
      playback = { ...playback, ...patch };
      const next = clonePlayback();
      for (const listener of [...listeners]) {
        listener(next);
      }
    },
    setNextCommandFailure(shouldFail) {
      failNextCommand = shouldFail;
    },
    getSubscriberCount: () => listeners.size
  };
}

interface DualAdapterHarness {
  readonly controller: DesktopVideoPlayerController;
  readonly onAfterSeek: ReturnType<typeof vi.fn>;
  readonly setSite: (next: SiteId) => void;
  readonly setVideoKey: (next: string) => void;
  readonly advancePlaybackTo: (seconds: number, paused?: boolean) => void;
  readonly readCurrentTime: () => number;
  readonly readPaused: () => boolean;
  readonly readPlaybackRate: () => number;
}

function createDualAdapterHarness(
  adapterKind: "dom" | "side-panel",
  options: { duration?: number; currentTime?: number; paused?: boolean; ready?: boolean } = {}
): DualAdapterHarness {
  let site: SiteId = "bilibili";
  let videoKey = "BV1dual:p1";
  const onAfterSeek = vi.fn();
  const isReady = options.ready !== false;

  if (adapterKind === "dom") {
    const controllable = createControllableVideo({
      duration: options.duration ?? 240,
      currentTime: options.currentTime ?? 0,
      paused: options.paused ?? true,
      readyState: isReady ? 4 : 0
    });
    const controller = createVideoPlayerController({
      getVideo: () => controllable.video,
      getSite: () => site,
      getVideoKey: () => videoKey,
      onAfterSeek
    });
    return {
      controller,
      onAfterSeek,
      setSite: (next) => {
        site = next;
      },
      setVideoKey: (next) => {
        videoKey = next;
      },
      advancePlaybackTo: (seconds, paused = false) => {
        controllable.setTime(seconds);
        if (paused !== controllable.video.paused) {
          if (paused) {
            controllable.pauseSpy();
          } else {
            void controllable.playSpy();
          }
        }
        controllable.video.dispatchEvent(new Event("timeupdate"));
      },
      readCurrentTime: () => controllable.video.currentTime,
      readPaused: () => controllable.video.paused,
      readPlaybackRate: () => controllable.video.playbackRate
    };
  }

  const remote = createFakeSidePanelBridge({
    duration: options.duration ?? 240,
    currentTime: options.currentTime ?? 0,
    paused: options.paused ?? true
  });
  const controller = createVideoPlayerController({
    getBridge: () => (isReady ? remote.bridge : null),
    getSite: () => site,
    getDurationFallback: () => options.duration ?? 240,
    getVideoKey: () => videoKey,
    onAfterSeek
  });
  return {
    controller,
    onAfterSeek,
    setSite: (next) => {
      site = next;
    },
    setVideoKey: (next) => {
      videoKey = next;
    },
    advancePlaybackTo: (seconds, paused = false) => {
      remote.emitPlayback({ currentTime: seconds, paused });
    },
    readCurrentTime: () => remote.getPlayback().currentTime,
    readPaused: () => remote.getPlayback().paused,
    readPlaybackRate: () => remote.getPlayback().playbackRate
  };
}

describe.each(["dom", "side-panel"] as const)("双 adapter 共享 VideoPlayerController 契约（%s）", (adapterKind) => {
  it("统一执行跳播、播放/暂停、双站倍速限制与回读快照，并在区间外跳播时自动退出 AB 复读", async () => {
    const harness = createDualAdapterHarness(adapterKind, { duration: 240, paused: true });

    expect(harness.controller.getPlaybackSnapshot()).toMatchObject({
      currentTime: 0,
      duration: 240,
      paused: true,
      playbackRate: 1,
      abLoop: null
    });

    const seekRes = await harness.controller.executeCommand({ action: "seek", time: 72 });
    expect(seekRes.ok).toBe(true);
    expect(harness.readCurrentTime()).toBe(72);
    expect(harness.onAfterSeek).toHaveBeenCalledWith(72);

    const playRes = await harness.controller.executeCommand({ action: "play" });
    expect(playRes.ok).toBe(true);
    expect(harness.readPaused()).toBe(false);

    const pauseRes = await harness.controller.executeCommand({ action: "pause" });
    expect(pauseRes.ok).toBe(true);
    expect(harness.readPaused()).toBe(true);

    const biliRate = await harness.controller.executeCommand({ action: "rate", rate: 3 });
    expect(biliRate.ok).toBe(true);
    expect(harness.readPlaybackRate()).toBe(3);

    harness.setSite("youtube");
    const ytAllowed = await harness.controller.executeCommand({ action: "rate", rate: 1.5 });
    expect(ytAllowed.ok).toBe(true);
    expect(harness.readPlaybackRate()).toBe(1.5);

    const ytBlocked = await harness.controller.executeCommand({ action: "rate", rate: 2.5 });
    expect(ytBlocked.ok).toBe(false);
    expect(harness.readPlaybackRate()).toBe(1.5);

    const loopRes = await harness.controller.executeCommand({
      action: "ab_loop",
      from: 40,
      to: 60,
      label: "重点句"
    });
    expect(loopRes.ok).toBe(true);
    expect(harness.controller.getRangeState()).toMatchObject({
      mode: "ab-loop",
      from: 40,
      to: 60,
      label: "重点句",
      rangeLabel: "00:40 - 01:00"
    });
    expect(harness.controller.getPlaybackSnapshot()?.abLoop).toEqual({
      from: 40,
      to: 60,
      label: "重点句"
    });

    const seekOutside = await harness.controller.executeCommand({ action: "seek", time: 120 });
    expect(seekOutside.ok).toBe(true);
    expect(harness.controller.getRangeState()).toEqual({ mode: "idle" });

    harness.controller.dispose();
  });

  it("播放器未就绪时返回可读失败结果与空快照而不抛出异常", async () => {
    const harness = createDualAdapterHarness(adapterKind, { ready: false });
    expect(harness.controller.getPlaybackSnapshot()).toBeNull();
    const res = await harness.controller.executeCommand({ action: "play" });
    expect(res).toEqual({
      ok: false,
      action: "play",
      error: "当前视频播放器尚未就绪，请等待视频加载完成后再试。"
    });
  });

  it("统一执行看点连播顺序推进、手动跳段、切视频自动清理、末段暂停完成与全局单例注册", async () => {
    const harness = createDualAdapterHarness(adapterKind, { duration: 240, paused: true });
    const segmentChanges: number[] = [];
    const onComplete = vi.fn();
    const onStop = vi.fn();

    const unregister = registerActiveVideoPlayerController(harness.controller);
    expect(getActiveVideoPlayerController()).toBe(harness.controller);

    const startRes = await harness.controller.startRangeSequence(
      [
        { from: 10, to: 20, label: "第一段" },
        { from: 50, to: 65, label: "第二段" }
      ],
      {
        onSegmentChange: (index) => segmentChanges.push(index),
        onComplete,
        onStop
      }
    );
    expect(startRes.ok).toBe(true);
    expect(harness.readCurrentTime()).toBe(10);
    expect(harness.controller.getRangeState()).toMatchObject({
      mode: "sequence",
      activeIndex: 0,
      rangeLabel: "00:10 - 00:20"
    });

    harness.advancePlaybackTo(20, false);
    await Promise.resolve();
    expect(harness.readCurrentTime()).toBe(50);
    expect(harness.controller.getRangeState()).toMatchObject({
      mode: "sequence",
      activeIndex: 1,
      rangeLabel: "00:50 - 01:05"
    });
    expect(segmentChanges).toEqual([0, 1]);

    const jumpRes = await harness.controller.jumpToSequenceIndex(0);
    expect(jumpRes.ok).toBe(true);
    expect(harness.readCurrentTime()).toBe(10);

    await harness.controller.jumpToSequenceIndex(1);
    harness.advancePlaybackTo(65, false);
    await Promise.resolve();
    expect(harness.readPaused()).toBe(true);
    expect(onStop).toHaveBeenCalledWith("completed");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(harness.controller.getRangeState()).toEqual({ mode: "idle" });

    await harness.controller.startRangeSequence([{ from: 10, to: 20 }]);
    harness.setVideoKey("BV1dual:p2");
    harness.controller.handleVideoContextChanged("BV1dual:p2");
    expect(harness.controller.getRangeState()).toEqual({ mode: "idle" });

    unregister();
    expect(getActiveVideoPlayerController()).toBeNull();
  });
});

describe("侧边栏远程 adapter 特有契约与 player-session 统一入口", () => {
  it("侧边栏下同步远端 setLoopRange、过滤逆序连播旧播放进度、拦截音量调节并在桥接不可用时返回可读错误", async () => {
    const remote = createFakeSidePanelBridge({ duration: 0, currentTime: 5, paused: false });
    let bridgeAvailable = true;
    const onAfterSeek = vi.fn();

    const controller = createVideoPlayerController({
      getBridge: () => (bridgeAvailable ? remote.bridge : null),
      getSite: () => "bilibili",
      getDurationFallback: () => 200,
      getVideoKey: () => "bilibili:BV1side:p1",
      onAfterSeek
    });

    expect(controller.getPlaybackSnapshot()).toMatchObject({
      currentTime: 5,
      duration: 200,
      paused: false
    });

    const volRes = await controller.executeCommand({ action: "volume", volume: 50 });
    expect(volRes).toEqual({
      ok: false,
      action: "volume",
      error: "侧边栏暂不支持直接调整视频音量。"
    });

    const loopRes = await controller.startAbLoop({ from: 20, to: 35 });
    expect(loopRes.ok).toBe(true);
    expect(remote.commands).toContainEqual({
      command: "setLoopRange",
      range: { start: 20, end: 35 }
    });
    expect(remote.commands).toContainEqual({
      command: "seek",
      time: 20,
      autoPlay: true
    });

    const clearRes = await controller.executeCommand({ action: "clear_ab_loop" });
    expect(clearRes.ok).toBe(true);
    expect(remote.commands[remote.commands.length - 1]).toEqual({
      command: "setLoopRange",
      range: null
    });

    remote.setNextCommandFailure(true);
    const failedLoop = await controller.startAbLoop({ from: 20, to: 35 });
    expect(failedLoop).toEqual({
      ok: false,
      action: "ab_loop",
      error: "当前视频播放器尚未就绪，请等待视频加载完成后再试。"
    });
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    remote.setNextCommandFailure(false);

    const onSegmentChange = vi.fn();
    await controller.startRangeSequence(
      [
        { from: 80, to: 90, label: "后段" },
        { from: 10, to: 20, label: "前段" }
      ],
      { onSegmentChange }
    );
    expect(remote.getSubscriberCount()).toBe(1);

    remote.emitPlayback({ currentTime: 90, paused: false });
    remote.emitPlayback({ currentTime: 90, paused: false });
    await Promise.resolve();
    expect(onSegmentChange).toHaveBeenCalledTimes(2);
    expect(controller.getRangeState()).toMatchObject({
      mode: "sequence",
      activeIndex: 1,
      from: 10,
      to: 20
    });

    controller.dispose("panel-close");
    expect(remote.getSubscriberCount()).toBe(0);

    bridgeAvailable = false;
    expect(controller.getPlaybackSnapshot()).toBeNull();
    const unavailablePlay = await controller.executeCommand({ action: "play" });
    expect(unavailablePlay).toEqual({
      ok: false,
      action: "play",
      error: "当前视频播放器尚未就绪，请等待视频加载完成后再试。"
    });
  });

  it("player-session 的 toggleCurrentSubtitleLoop 在侧边栏桥接模式下通过统一控制器快照开启与退出单句复读", async () => {
    const remote = createFakeSidePanelBridge({ duration: 120, currentTime: 15, paused: false });
    const unregisterBridge = registerSidePanelBridgeRuntime(remote.bridge);
    clipState.setSite("bilibili");
    clipState.setBvid("BV1session1");
    clipState.setCurrentClipSignature("BV1session1|1");
    clipState.setVideoDuration(120);
    clipState.setSubtitleBody([
      { from: 10, to: 14, content: "First line" },
      { from: 14.5, to: 18, content: "Second line" },
      { from: 25, to: 30, content: "Third line" }
    ]);

    try {
      const started = await toggleCurrentSubtitleLoop();
      expect(started.status).toBe("started");
      expect(getActiveVideoPlayerController()?.getRangeState()).toMatchObject({
        mode: "ab-loop",
        from: 14.5,
        to: 18.2
      });
      expect(remote.commands).toContainEqual({
        command: "setLoopRange",
        range: { start: 14.5, end: 18.2 }
      });

      const stopped = await toggleCurrentSubtitleLoop();
      expect(stopped).toEqual({ status: "stopped", message: "已退出复读" });
      expect(getActiveVideoPlayerController()?.getRangeState()).toEqual({ mode: "idle" });
      expect(remote.commands[remote.commands.length - 1]).toEqual({
        command: "setLoopRange",
        range: null
      });
    } finally {
      disposeReaderPlayerSession("panel-close");
      unregisterBridge();
    }
  });

  it("videoKey 变更后 DOM seeking/seeked 与侧边栏暂停快照均以 video-change 清理会话", async () => {
    const { video, setTime } = createControllableVideo({ duration: 300, paused: false });
    let nowMs = 1000;
    let domKey = "BV1seekKey:p1";
    const domReasons: Array<VideoRangeStopReason | undefined> = [];
    const domController = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => domKey,
      now: () => nowMs
    });
    domController.subscribeRangeState((_state, reason) => domReasons.push(reason));

    await domController.startAbLoop({ from: 20, to: 40 });
    nowMs += 2000;
    domKey = "BV1seekKey:p2";
    setTime(140);
    video.dispatchEvent(new Event("seeked"));
    expect(domController.getRangeState()).toEqual({ mode: "idle" });
    expect(domReasons[domReasons.length - 1]).toBe("video-change");

    await domController.startAbLoop({ from: 20, to: 40 });
    nowMs += 2000;
    domKey = "BV1seekKey:p3";
    setTime(30);
    video.dispatchEvent(new Event("seeking"));
    expect(domController.getRangeState()).toEqual({ mode: "idle" });
    expect(domReasons[domReasons.length - 1]).toBe("video-change");

    const remote = createFakeSidePanelBridge({ duration: 240, currentTime: 10, paused: false });
    let remoteKey = "BV1spKey:p1";
    const remoteReasons: Array<VideoRangeStopReason | undefined> = [];
    const remoteController = createVideoPlayerController({
      getBridge: () => remote.bridge,
      getSite: () => "bilibili",
      getDurationFallback: () => 240,
      getVideoKey: () => remoteKey
    });
    remoteController.subscribeRangeState((_state, reason) => remoteReasons.push(reason));

    await remoteController.startRangeSequence([
      { from: 10, to: 20 },
      { from: 30, to: 40 }
    ]);
    remote.emitPlayback({ currentTime: 12, paused: true });
    expect(remoteController.getRangeState().mode).toBe("sequence");

    remoteKey = "BV1spKey:p2";
    remote.emitPlayback({ currentTime: 12, paused: true });
    expect(remoteController.getRangeState()).toEqual({ mode: "idle" });
    expect(remoteReasons[remoteReasons.length - 1]).toBe("video-change");
  });

  it("连播回调同步重入停止或替换会话后不再对旧会话发起 seek 且返回失败结果", async () => {
    const remote = createFakeSidePanelBridge({ duration: 240, currentTime: 0, paused: true });
    const controller = createVideoPlayerController({
      getBridge: () => remote.bridge,
      getSite: () => "bilibili",
      getDurationFallback: () => 240,
      getVideoKey: () => "BV1reenter:p1"
    });

    const startStopped = await controller.startRangeSequence(
      [{ from: 10, to: 20 }],
      {
        onSegmentChange: () => {
          controller.stopRangeSession("user-exit");
        }
      }
    );
    expect(startStopped).toEqual({
      ok: false,
      action: "seek",
      error: "启动连播期间视频已切换或会话已关闭。"
    });
    expect(remote.commands).toEqual([]);

    const onBoundaryStop = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        controller.stopRangeSession("user-exit");
      });
    await controller.startRangeSequence(
      [
        { from: 10, to: 20 },
        { from: 50, to: 60 }
      ],
      { onSegmentChange: onBoundaryStop }
    );
    const commandsBeforeAdvance = remote.commands.length;
    remote.emitPlayback({ currentTime: 20, paused: false });
    await Promise.resolve();
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(remote.commands.length).toBe(commandsBeforeAdvance);

    const onJumpStop = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        controller.stopRangeSession("user-exit");
      });
    await controller.startRangeSequence(
      [
        { from: 10, to: 20 },
        { from: 50, to: 60 }
      ],
      { onSegmentChange: onJumpStop }
    );
    const commandsBeforeJump = remote.commands.length;
    const jumpStopped = await controller.jumpToSequenceIndex(1);
    expect(jumpStopped).toEqual({
      ok: false,
      action: "seek",
      error: "切换连播片段期间视频已切换或会话已关闭。"
    });
    expect(remote.commands.length).toBe(commandsBeforeJump);
  });

  it("双源控制器在 DOM 与侧边栏宿主间切换时自动清理旧会话并保持状态快照一致", async () => {
    const { video } = createControllableVideo({ duration: 300, currentTime: 12, paused: true });
    const remote = createFakeSidePanelBridge({ duration: 180, currentTime: 44, paused: true });
    let activeBridge: SidePanelBridgeRuntime | null = null;
    const reasons: Array<VideoRangeStopReason | undefined> = [];

    const controller = createVideoPlayerController({
      getVideo: () => video,
      getBridge: () => activeBridge,
      getDurationFallback: () => 180,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1hybrid:p1"
    });
    controller.subscribeRangeState((_state, reason) => reasons.push(reason));

    await controller.startAbLoop({ from: 20, to: 40 });
    expect(controller.getPlaybackSnapshot()?.abLoop).toEqual({ from: 20, to: 40 });

    activeBridge = remote.bridge;
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("video-change");
    expect(controller.getPlaybackSnapshot()).toMatchObject({
      currentTime: 44,
      duration: 180,
      abLoop: null
    });

    const playRes = await controller.executeCommand({ action: "play" });
    expect(playRes.ok).toBe(true);
    expect(playRes.ok && playRes.state.abLoop).toBeNull();

    activeBridge = null;
    await controller.startAbLoop({ from: 20, to: 40 });
    activeBridge = remote.bridge;
    const clearRes = await controller.executeCommand({ action: "clear_ab_loop" });
    expect(clearRes.ok).toBe(true);
    expect(clearRes.ok && clearRes.state.abLoop).toBeNull();
    expect(remote.commands[remote.commands.length - 1]).toEqual({
      command: "setLoopRange",
      range: null
    });

    await controller.startAbLoop({ from: 50, to: 70 });
    activeBridge = null;
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
    expect(reasons[reasons.length - 1]).toBe("video-change");
    expect(controller.getPlaybackSnapshot()).toMatchObject({
      duration: 300,
      abLoop: null
    });

    controller.dispose();
  });
});
