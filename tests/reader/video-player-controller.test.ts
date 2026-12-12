import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import {
  createVideoPlayerController,
  getActiveVideoPlayerController,
  registerActiveVideoPlayerController,
  type VideoPlayerRangeSessionState,
  type VideoRangeStopReason
} from "../../apps/extension/src/reader/video-player-controller.js";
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
} from "../../apps/extension/src/chat/chat-state.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../apps/extension/src/chat/protocol.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import type { RunLadderChatArgs } from "../../apps/extension/src/ai/ladder.js";
import { CONTROL_VIDEO_PLAYER_TOOL_NAME } from "../../apps/extension/src/shared/video-player-control.js";
import type { SiteId } from "../../apps/extension/src/shared/site.js";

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

describe("受控播放器动作执行与双站边界", () => {
  it("在 B 站与 YouTube 站点准确执行跳播、播放/暂停、倍速与音量控制，并拦截越界参数", async () => {
    const { video, playSpy, pauseSpy } = createControllableVideo({ duration: 240, paused: true });
    let site: SiteId = "bilibili";
    const onAfterSeek = vi.fn();

    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => site,
      getVideoKey: () => "BV1xx:100",
      onAfterSeek
    });

    const seekRes = await controller.executeCommand({ action: "seek", time: 95 });
    expect(seekRes.ok).toBe(true);
    expect(video.currentTime).toBe(95);
    expect(onAfterSeek).toHaveBeenCalledWith(95);

    const playRes = await controller.executeCommand({ action: "play" });
    expect(playRes.ok).toBe(true);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(video.paused).toBe(false);

    const pauseRes = await controller.executeCommand({ action: "pause" });
    expect(pauseRes.ok).toBe(true);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(video.paused).toBe(true);

    const biliRateRes = await controller.executeCommand({ action: "rate", rate: 3 });
    expect(biliRateRes.ok).toBe(true);
    expect(video.playbackRate).toBe(3);

    site = "youtube";
    const ytValidRateRes = await controller.executeCommand({ action: "rate", rate: 1.5 });
    expect(ytValidRateRes.ok).toBe(true);
    expect(video.playbackRate).toBe(1.5);

    const ytBlockedRateRes = await controller.executeCommand({ action: "rate", rate: 2.5 });
    expect(ytBlockedRateRes.ok).toBe(false);
    expect(video.playbackRate).toBe(1.5);

    const volRes = await controller.executeCommand({ action: "volume", volume: 40 });
    expect(volRes.ok).toBe(true);
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.muted).toBe(false);

    const muteZeroRes = await controller.executeCommand({ action: "volume", volume: 0 });
    expect(muteZeroRes.ok).toBe(true);
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);

    controller.dispose();
  });

  it("播放器未就绪时返回可读失败结果而不抛出异常", async () => {
    const { video } = createControllableVideo({ readyState: 0 });
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili"
    });

    const res = await controller.executeCommand({ action: "play" });
    expect(res).toEqual({
      ok: false,
      action: "play",
      error: "当前视频播放器尚未就绪，请等待视频加载完成后再试。"
    });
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

describe("可复用看点连播顺序播放接口（供 #64 复用）", () => {
  it("支持非连续区间按序自动衔接、手动切段及末段结束自动暂停，并支持全局单例注册", async () => {
    const { video, setTime } = createControllableVideo({ duration: 300, paused: true });
    const segmentChanges: number[] = [];
    const onComplete = vi.fn();

    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "youtube",
      getVideoKey: () => "yt:abc"
    });
    const unregister = registerActiveVideoPlayerController(controller);
    expect(getActiveVideoPlayerController()).toBe(controller);

    const startRes = await controller.startRangeSequence(
      [
        { from: 10, to: 20, label: "要点一" },
        { from: 50, to: 65, label: "要点二" }
      ],
      {
        onSegmentChange: (index) => segmentChanges.push(index),
        onComplete
      }
    );

    expect(startRes.ok).toBe(true);
    expect(video.currentTime).toBe(10);
    expect(video.paused).toBe(false);
    expect(controller.getRangeState()).toMatchObject({
      mode: "sequence",
      activeIndex: 0,
      rangeLabel: "00:10 - 00:20"
    });

    setTime(20.05);
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(50);
    expect(controller.getRangeState()).toMatchObject({
      mode: "sequence",
      activeIndex: 1,
      rangeLabel: "00:50 - 01:05"
    });
    expect(segmentChanges).toEqual([0, 1]);

    const jumpRes = await controller.jumpToSequenceIndex(0);
    expect(jumpRes.ok).toBe(true);
    expect(video.currentTime).toBe(10);

    await controller.jumpToSequenceIndex(1);
    setTime(65.05);
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.paused).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(controller.getRangeState()).toEqual({ mode: "idle" });

    unregister();
    expect(getActiveVideoPlayerController()).toBeNull();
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
