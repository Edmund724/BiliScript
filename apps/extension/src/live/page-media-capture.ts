import {
  DEFAULT_UPSTREAM_VIDEO_DUCK_GAIN,
  DEFAULT_VAD_BARGE_IN_MS,
  DEFAULT_VAD_HANGOVER_MS,
  DEFAULT_VAD_RELEASE_MS,
  DEFAULT_VAD_RMS_THRESHOLD,
  DEFAULT_VIDEO_SEND_AI_SPEAKING_GAIN,
  DEFAULT_VIDEO_SEND_DISABLED_GAIN,
  DEFAULT_VIDEO_SEND_DUCK_TIME_CONSTANT_SEC,
  DEFAULT_VIDEO_SEND_NORMAL_GAIN,
  DEFAULT_VIDEO_SEND_RESTORE_TIME_CONSTANT_SEC,
  MOSS_UPSTREAM_SAMPLE_RATE,
  PCM_CAPTURE_PROCESSOR_NAME,
  PCM_CAPTURE_WORKLET_REL_PATH,
  resolveVideoSendGainTarget,
  type PcmCaptureConfig,
  type PcmCaptureMainToWorkletMessage,
  type PcmCaptureWorkletToMainMessage,
  type VideoSendGainOptions,
  type VideoSendGainState,
  type VideoSendGainTransition
} from "./pcm-capture-core.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { getRuntimeVideoElement } from "../bilibili/video-probe.js";

export type VideoAudioTrackStatus = "已获取音轨" | "未检测到音轨" | "视频已静音" | "未开启";

export {
  DEFAULT_VAD_RMS_THRESHOLD,
  DEFAULT_VAD_HANGOVER_MS,
  DEFAULT_VAD_RELEASE_MS,
  DEFAULT_VAD_BARGE_IN_MS,
  DEFAULT_UPSTREAM_VIDEO_DUCK_GAIN,
  DEFAULT_VIDEO_SEND_NORMAL_GAIN,
  DEFAULT_VIDEO_SEND_AI_SPEAKING_GAIN,
  DEFAULT_VIDEO_SEND_DISABLED_GAIN,
  DEFAULT_VIDEO_SEND_DUCK_TIME_CONSTANT_SEC,
  DEFAULT_VIDEO_SEND_RESTORE_TIME_CONSTANT_SEC,
  resolveVideoSendGainTarget,
  type VideoSendGainOptions,
  type VideoSendGainState,
  type VideoSendGainTransition
};

export interface PageAudioWorkletPortLike {
  onmessage: ((event: MessageEvent<PcmCaptureWorkletToMainMessage>) => void) | null;
  postMessage(message: PcmCaptureMainToWorkletMessage): void;
}

export interface PageAudioWorkletNodeLike {
  readonly port: PageAudioWorkletPortLike;
  connect(destination: unknown, outputIndex?: number, inputIndex?: number): void;
  disconnect(): void;
}

export interface PageAudioGainParamLike {
  value: number;
  cancelScheduledValues?(cancelTime: number): void;
  cancelAndHoldAtTime?(holdTime: number): void;
  setValueAtTime?(value: number, startTime: number): void;
  setTargetAtTime?(target: number, startTime: number, timeConstant: number): void;
}

export interface PageAudioGainNodeLike {
  gain: PageAudioGainParamLike;
  connect(destination: unknown, outputIndex?: number, inputIndex?: number): void;
  disconnect(): void;
}

export interface PageAudioSourceNodeLike {
  connect(destination: unknown, outputIndex?: number, inputIndex?: number): void;
  disconnect(): void;
}

export interface PageAudioContextLike {
  readonly sampleRate: number;
  readonly currentTime?: number;
  readonly state?: string;
  readonly destination: unknown;
  readonly audioWorklet?: {
    addModule(moduleURL: string): Promise<void>;
  };
  resume?(): Promise<void>;
  close?(): Promise<void>;
  createMediaStreamSource(stream: MediaStream): PageAudioSourceNodeLike;
  createWorkletNode?(name: string, options?: AudioWorkletNodeOptions): PageAudioWorkletNodeLike;
  createGain(): PageAudioGainNodeLike;
}

export interface PageAudioCaptureOptions {
  onPcmFrame: (pcmBytes: Uint8Array<ArrayBuffer>) => void;
  initialMuted?: boolean;
  initialAiSpeaking?: boolean;
  shareVideoAudio?: boolean;
  upstreamVideoDuckGain?: number;
  vadRmsThreshold?: number;
  vadHangoverMs?: number;
  vadReleaseMs?: number;
  vadBargeInMs?: number;
  videoSendNormalGain?: number;
  videoSendAiSpeakingGain?: number;
  videoSendDuckTimeConstantSec?: number;
  videoSendRestoreTimeConstantSec?: number;
  workletModuleUrl?: string;
  onVideoAudioStatusChange?: (status: VideoAudioTrackStatus) => void;
  onVadStateChange?: (active: boolean) => void;
  onBargeInSpeechChange?: (active: boolean) => void;
  onMicrophoneError?: (error: Error) => void;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createAudioContext?: () => PageAudioContextLike | null;
  getVideoElement?: () => HTMLVideoElement | null;
  captureVideoStream?: (video: HTMLVideoElement) => MediaStream | null;
}

export interface PageAudioCaptureSession {
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  setShareVideoAudio(enabled: boolean): void;
  isSharingVideoAudio(): boolean;
  setAiSpeaking?(speaking: boolean): void;
  isAiSpeaking?(): boolean;
  getVideoAudioStatus(): VideoAudioTrackStatus;
  isMicVadActive(): boolean;
  isBargeInSpeechActive?(): boolean;
  isVoiceRecentlyActive(): boolean;
  getVideoSendGainTarget?(): number;
  stop(): void;
}

export function formatMediaCaptureError(error: unknown): string {
  const errObj = typeof error === "object" && error !== null ? error : null;
  const name = errObj && "name" in errObj && typeof errObj.name === "string" ? errObj.name : "";
  const message =
    errObj && "message" in errObj && typeof errObj.message === "string"
      ? errObj.message
      : String(error || "");
  const combined = `${name} ${message}`.toLowerCase();

  if (
    combined.includes("dismiss") ||
    combined.includes("closed") ||
    (name === "NotAllowedError" && (combined.includes("prompt") || combined.includes("dialog")))
  ) {
    return "麦克风授权弹窗被关闭，请重新点击并允许使用麦克风";
  }

  if (
    combined.includes("screen capture") ||
    combined.includes("display media") ||
    combined.includes("user cancelled") ||
    (name === "AbortError" && (combined.includes("cancel") || combined.includes("aborted"))) ||
    (name === "NotAllowedError" && combined.includes("cancel"))
  ) {
    return "屏幕共享被取消";
  }

  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError" ||
    combined.includes("permission denied") ||
    combined.includes("not allowed") ||
    combined.includes("denied")
  ) {
    return "麦克风或摄像头权限被拒绝（麦克风权限被拒绝），请在浏览器地址栏网站设置中允许权限后重试";
  }

  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    combined.includes("device not found") ||
    combined.includes("requested device not found") ||
    combined.includes("notfound")
  ) {
    return "没有找到可用设备（未检测到可用的麦克风设备），请检查音频或视频输入设备连接";
  }

  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    combined.includes("could not start audio source") ||
    combined.includes("could not start video source") ||
    combined.includes("not readable") ||
    combined.includes("concurrent") ||
    combined.includes("in use")
  ) {
    return "设备被其他应用占用或麦克风无法读取，请检查设备状态或关闭占用应用后重试";
  }

  return message ? `媒体设备启动失败：${message}` : "媒体设备启动失败";
}

export function formatMicCaptureError(error: unknown): string {
  return formatMediaCaptureError(error);
}

function parseWorkletToMainMessage(data: unknown): PcmCaptureWorkletToMainMessage | null {
  if (typeof data !== "object" || data === null || !("type" in data)) {
    return null;
  }
  switch (data.type) {
    case "vad":
      return {
        type: "vad",
        active: "active" in data && Boolean(data.active)
      };
    case "barge_in":
      return {
        type: "barge_in",
        active: "active" in data && Boolean(data.active)
      };
    case "speech":
      return { type: "speech" };
    case "pcm":
      if ("pcmBuffer" in data && data.pcmBuffer instanceof ArrayBuffer) {
        return {
          type: "pcm",
          pcmBuffer: data.pcmBuffer,
          hadSpeech: "hadSpeech" in data && Boolean(data.hadSpeech)
        };
      }
      return null;
    default:
      return null;
  }
}

function wrapAudioWorkletPort(port: MessagePort): PageAudioWorkletPortLike {
  let handler: ((event: MessageEvent<PcmCaptureWorkletToMainMessage>) => void) | null = null;
  return {
    get onmessage() {
      return handler;
    },
    set onmessage(next) {
      handler = next;
      port.onmessage = next
        ? (event: MessageEvent<unknown>) => {
            const parsed = parseWorkletToMainMessage(event.data);
            if (!parsed) return;
            next(new MessageEvent("message", { data: parsed }));
          }
        : null;
    },
    postMessage(message: PcmCaptureMainToWorkletMessage): void {
      port.postMessage(message);
    }
  };
}

function wrapBrowserAudioContext(ctx: AudioContext): PageAudioContextLike {
  const nodeMap = new WeakMap<object, AudioNode>();
  const unwrapDestination = (destination: unknown): AudioNode => {
    if (typeof destination === "object" && destination !== null) {
      const mapped = nodeMap.get(destination);
      if (mapped) return mapped;
    }
    if (destination instanceof AudioNode) {
      return destination;
    }
    throw new TypeError("Invalid WebAudio destination node");
  };
  const wrapConnectable = (node: AudioNode) => ({
    connect(destination: unknown, outputIndex?: number, inputIndex?: number): void {
      node.connect(unwrapDestination(destination), outputIndex, inputIndex);
    },
    disconnect(): void {
      node.disconnect();
    }
  });
  return {
    get sampleRate() {
      return ctx.sampleRate;
    },
    get currentTime() {
      return ctx.currentTime;
    },
    get state() {
      return ctx.state;
    },
    destination: ctx.destination,
    audioWorklet: ctx.audioWorklet,
    resume: () => ctx.resume(),
    close: () => ctx.close(),
    createMediaStreamSource(stream: MediaStream): PageAudioSourceNodeLike {
      const node = ctx.createMediaStreamSource(stream);
      const wrapper: PageAudioSourceNodeLike = wrapConnectable(node);
      nodeMap.set(wrapper, node);
      return wrapper;
    },
    createWorkletNode(name: string, options?: AudioWorkletNodeOptions): PageAudioWorkletNodeLike {
      if (typeof AudioWorkletNode === "undefined") {
        throw new Error("当前浏览器环境不支持 AudioWorkletNode");
      }
      const node = new AudioWorkletNode(ctx, name, options);
      const wrapper: PageAudioWorkletNodeLike = {
        port: wrapAudioWorkletPort(node.port),
        ...wrapConnectable(node)
      };
      nodeMap.set(wrapper, node);
      return wrapper;
    },
    createGain(): PageAudioGainNodeLike {
      const node = ctx.createGain();
      const wrapper: PageAudioGainNodeLike = {
        gain: node.gain,
        ...wrapConnectable(node)
      };
      nodeMap.set(wrapper, node);
      return wrapper;
    }
  };
}

function createDefaultPageAudioContext(): PageAudioContextLike | null {
  if (typeof AudioContext !== "function") return null;
  try {
    return wrapBrowserAudioContext(new AudioContext({ sampleRate: MOSS_UPSTREAM_SAMPLE_RATE }));
  } catch {
    try {
      return wrapBrowserAudioContext(new AudioContext());
    } catch {
      return null;
    }
  }
}

function resolveWorkletModuleUrl(explicitUrl?: string): string {
  if (explicitUrl) return explicitUrl;
  if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
    return chrome.runtime.getURL(PCM_CAPTURE_WORKLET_REL_PATH);
  }
  throw new Error("当前扩展环境无法解析 AudioWorklet 模块路径");
}

function isMediaStreamLike(value: unknown): value is MediaStream {
  return (
    typeof value === "object" &&
    value !== null &&
    "getAudioTracks" in value &&
    typeof value.getAudioTracks === "function"
  );
}

function defaultCaptureVideoStream(video: HTMLVideoElement): MediaStream | null {
  try {
    if (!("captureStream" in video) || typeof video.captureStream !== "function") {
      return null;
    }
    const stream: unknown = Reflect.apply(video.captureStream, video, []);
    return isMediaStreamLike(stream) ? stream : null;
  } catch {
    return null;
  }
}

interface VideoAudioPipelineDeps {
  audioCtx: PageAudioContextLike;
  getVideo: () => HTMLVideoElement | null;
  captureStreamFn: (video: HTMLVideoElement) => MediaStream | null;
  isSharing: () => boolean;
  onStatusChange: (status: VideoAudioTrackStatus) => void;
  connectSource: (sourceNode: PageAudioSourceNodeLike) => void;
  isStopped: () => boolean;
}

interface VideoAudioPipeline {
  sync(): void;
  getStatus(): VideoAudioTrackStatus;
  stop(): void;
}

function createVideoAudioPipeline(deps: VideoAudioPipelineDeps): VideoAudioPipeline {
  let status: VideoAudioTrackStatus = deps.isSharing() ? "未检测到音轨" : "未开启";
  let activeVideoEl: HTMLVideoElement | null = null;
  let activeVideoStream: MediaStream | null = null;
  let activeVideoSourceNode: PageAudioSourceNodeLike | null = null;

  function report(nextStatus: VideoAudioTrackStatus): void {
    if (status === nextStatus) return;
    status = nextStatus;
    try {
      deps.onStatusChange(nextStatus);
    } catch {}
  }

  function disconnectSource(): void {
    if (activeVideoSourceNode) {
      try {
        activeVideoSourceNode.disconnect();
      } catch {}
      activeVideoSourceNode = null;
    }
  }

  const videoEvents = ["volumechange", "play", "pause", "loadedmetadata"] as const;

  function detachVideoAudio(): void {
    disconnectSource();
    if (activeVideoStream) {
      activeVideoStream.removeEventListener("addtrack", onTracksChanged);
      activeVideoStream.removeEventListener("removetrack", onTracksChanged);
      stopStreamTracks(activeVideoStream);
      activeVideoStream = null;
    }
    if (activeVideoEl) {
      for (const event of videoEvents) activeVideoEl.removeEventListener(event, sync);
      activeVideoEl = null;
    }
  }

  function evaluateStatus(): VideoAudioTrackStatus {
    if (!deps.isSharing()) return "未开启";
    if (!activeVideoEl || !activeVideoStream) return "未检测到音轨";
    const tracks = activeVideoStream.getAudioTracks().filter((track) => track.readyState !== "ended");
    if (!tracks.length) return "未检测到音轨";
    if (activeVideoEl.muted || activeVideoEl.volume === 0 || tracks.every((track) => !track.enabled)) {
      return "视频已静音";
    }
    return "已获取音轨";
  }

  function onTracksChanged(): void {
    disconnectSource();
    sync();
  }

  function sync(): void {
    if (deps.isStopped()) return;
    const video = deps.isSharing() ? deps.getVideo() : null;
    if (video !== activeVideoEl) {
      detachVideoAudio();
      activeVideoEl = video;
      if (video) {
        for (const event of videoEvents) video.addEventListener(event, sync);
      }
    }
    if (video && !activeVideoStream) {
      activeVideoStream = deps.captureStreamFn(video);
      activeVideoStream?.addEventListener("addtrack", onTracksChanged);
      activeVideoStream?.addEventListener("removetrack", onTracksChanged);
    }

    const nextStatus = evaluateStatus();
    report(nextStatus);

    if (nextStatus === "已获取音轨") {
      if (!activeVideoSourceNode && activeVideoStream) {
        try {
          const sourceNode = deps.audioCtx.createMediaStreamSource(activeVideoStream);
          deps.connectSource(sourceNode);
          activeVideoSourceNode = sourceNode;
        } catch {
          activeVideoSourceNode = null;
        }
      }
    } else {
      disconnectSource();
    }
  }

  function onVideoReady(event: Event): void {
    if (event.target !== activeVideoEl && event.target instanceof HTMLVideoElement) sync();
  }

  const unsubscribe = contentEventBus.on("host:url-change", sync);
  globalThis.document?.addEventListener("loadedmetadata", onVideoReady, true);
  globalThis.document?.addEventListener("play", onVideoReady, true);
  sync();

  return {
    sync,
    getStatus: () => status,
    stop() {
      unsubscribe();
      globalThis.document?.removeEventListener("loadedmetadata", onVideoReady, true);
      globalThis.document?.removeEventListener("play", onVideoReady, true);
      detachVideoAudio();
    }
  };
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {}
  }
}

export async function createPageAudioCapture(
  options: PageAudioCaptureOptions
): Promise<PageAudioCaptureSession> {
  const getUserMediaFn =
    options.getUserMedia ??
    (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia
      ? (constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints)
      : null);

  if (!getUserMediaFn) {
    throw new Error("当前页面环境不支持麦克风采集");
  }

  let micStream: MediaStream;
  try {
    micStream = await getUserMediaFn({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: MOSS_UPSTREAM_SAMPLE_RATE,
        channelCount: 1
      }
    });
  } catch (error) {
    throw new Error(formatMediaCaptureError(error));
  }

  const rawAudioCtx = options.createAudioContext
    ? options.createAudioContext()
    : createDefaultPageAudioContext();

  if (!rawAudioCtx) {
    stopStreamTracks(micStream);
    throw new Error("当前浏览器环境不支持 WebAudio 音频处理");
  }
  const audioCtx: PageAudioContextLike =
    typeof AudioContext === "function" && rawAudioCtx instanceof AudioContext
      ? wrapBrowserAudioContext(rawAudioCtx)
      : rawAudioCtx;

  let muted = Boolean(options.initialMuted);
  let aiSpeaking = Boolean(options.initialAiSpeaking);
  let shareVideoAudio = options.shareVideoAudio ?? false;
  const vadThreshold = options.vadRmsThreshold ?? DEFAULT_VAD_RMS_THRESHOLD;
  const vadHangoverMs = options.vadHangoverMs ?? DEFAULT_VAD_HANGOVER_MS;
  const vadReleaseMs = options.vadReleaseMs ?? DEFAULT_VAD_RELEASE_MS;
  const vadBargeInMs = options.vadBargeInMs ?? DEFAULT_VAD_BARGE_IN_MS;
  const videoSendGainOptions: VideoSendGainOptions = {
    ...(options.videoSendNormalGain !== undefined ? { normalGain: options.videoSendNormalGain } : {}),
    ...(options.videoSendAiSpeakingGain !== undefined
      ? { aiSpeakingGain: options.videoSendAiSpeakingGain }
      : {}),
    ...(options.videoSendDuckTimeConstantSec !== undefined
      ? { duckTimeConstantSec: options.videoSendDuckTimeConstantSec }
      : {}),
    ...(options.videoSendRestoreTimeConstantSec !== undefined
      ? { restoreTimeConstantSec: options.videoSendRestoreTimeConstantSec }
      : {})
  };
  const upstreamVideoDuckGain =
    typeof options.upstreamVideoDuckGain === "number" &&
    Number.isFinite(options.upstreamVideoDuckGain)
      ? Math.max(0, Math.min(1, options.upstreamVideoDuckGain))
      : DEFAULT_UPSTREAM_VIDEO_DUCK_GAIN;

  let workletNode: PageAudioWorkletNodeLike;
  try {
    if (!audioCtx.audioWorklet || typeof audioCtx.audioWorklet.addModule !== "function") {
      throw new Error("当前浏览器环境不支持 AudioWorklet 音频处理");
    }
    const workletUrl = resolveWorkletModuleUrl(options.workletModuleUrl);
    await audioCtx.audioWorklet.addModule(workletUrl);

    const nodeOptions: AudioWorkletNodeOptions = {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: {
        muted,
        mixVideo: false,
        upstreamVideoDuckGain,
        vadRmsThreshold: vadThreshold,
        vadReleaseMs,
        vadBargeInMs
      } satisfies PcmCaptureConfig
    };

    if (audioCtx.createWorkletNode) {
      workletNode = audioCtx.createWorkletNode(PCM_CAPTURE_PROCESSOR_NAME, nodeOptions);
    } else {
      throw new Error("当前浏览器环境不支持 AudioWorkletNode");
    }
  } catch (error) {
    stopStreamTracks(micStream);
    void audioCtx.close?.().catch(() => {});
    throw error;
  }

  if (audioCtx.state === "suspended") {
    void audioCtx.resume?.().catch(() => {});
  }

  let stopped = false;
  let lastVoiceActivityTimestamp = 0;
  let vadSpeaking = false;
  let bargeInSpeaking = false;

  function reportVadState(active: boolean): void {
    if (vadSpeaking === active) return;
    vadSpeaking = active;
    try {
      options.onVadStateChange?.(active);
    } catch {}
  }

  function reportBargeInState(active: boolean): void {
    if (bargeInSpeaking === active) return;
    bargeInSpeaking = active;
    try {
      options.onBargeInSpeechChange?.(active);
    } catch {}
  }

  function handleMicrophoneEnded(): void {
    if (stopped) return;
    stop();
    try {
      options.onMicrophoneError?.(new Error("麦克风连接已中断，请检查设备或浏览器权限后重试"));
    } catch {}
  }

  const micAudioTracks = micStream.getAudioTracks();
  for (const track of micAudioTracks) {
    track.enabled = !muted;
    track.addEventListener("ended", handleMicrophoneEnded);
  }

  const micSource = audioCtx.createMediaStreamSource(micStream);
  const videoSendGain = audioCtx.createGain();
  const initialGainTransition = resolveVideoSendGainTarget(
    { shareVideoAudio, aiSpeaking, userSpeaking: false },
    videoSendGainOptions
  );
  let appliedVideoSendGain = initialGainTransition.targetGain;
  videoSendGain.gain.value = appliedVideoSendGain;

  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  micSource.connect(workletNode, 0, 0);
  videoSendGain.connect(workletNode, 0, 1);
  workletNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  function syncVideoSendGain(): void {
    if (stopped) return;
    const transition = resolveVideoSendGainTarget(
      {
        shareVideoAudio,
        aiSpeaking,
        userSpeaking: !muted && bargeInSpeaking
      },
      videoSendGainOptions
    );
    if (transition.targetGain === appliedVideoSendGain) return;
    appliedVideoSendGain = transition.targetGain;

    if (typeof videoSendGain.gain.setTargetAtTime === "function") {
      const now =
        typeof audioCtx.currentTime === "number" && Number.isFinite(audioCtx.currentTime)
          ? Math.max(0, audioCtx.currentTime)
          : 0;
      videoSendGain.gain.cancelAndHoldAtTime?.(now);
      videoSendGain.gain.setTargetAtTime(
        transition.targetGain,
        now,
        transition.timeConstantSec
      );
      return;
    }
    videoSendGain.gain.value = transition.targetGain;
  }

  let videoPipeline: VideoAudioPipeline | null = null;

  function syncWorkletConfig(): void {
    if (stopped) return;
    const mixVideo = Boolean(shareVideoAudio && videoPipeline?.getStatus() === "已获取音轨");
    try {
      workletNode.port.postMessage({
        type: "config",
        muted,
        mixVideo,
        upstreamVideoDuckGain,
        vadRmsThreshold: vadThreshold,
        vadReleaseMs,
        vadBargeInMs
      });
    } catch {}
  }

  videoPipeline = createVideoAudioPipeline({
    audioCtx,
    getVideo: options.getVideoElement ?? getRuntimeVideoElement,
    captureStreamFn: options.captureVideoStream ?? defaultCaptureVideoStream,
    isSharing: () => shareVideoAudio,
    onStatusChange: (status) => {
      syncWorkletConfig();
      try {
        options.onVideoAudioStatusChange?.(status);
      } catch {}
    },
    connectSource: (sourceNode) => {
      sourceNode.connect(videoSendGain);
    },
    isStopped: () => stopped
  });

  syncWorkletConfig();
  syncVideoSendGain();

  workletNode.port.onmessage = (event: MessageEvent<PcmCaptureWorkletToMainMessage>) => {
    if (stopped) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "vad") {
      if (muted) {
        reportVadState(false);
        return;
      }
      if (msg.active) {
        lastVoiceActivityTimestamp = Date.now();
      }
      reportVadState(Boolean(msg.active));
      return;
    }

    if (msg.type === "barge_in") {
      if (muted) {
        reportBargeInState(false);
        syncVideoSendGain();
        return;
      }
      if (msg.active) {
        lastVoiceActivityTimestamp = Date.now();
      }
      reportBargeInState(Boolean(msg.active));
      syncVideoSendGain();
      return;
    }

    if (msg.type === "speech") {
      if (!muted) {
        lastVoiceActivityTimestamp = Date.now();
      }
      return;
    }

    if (msg.type === "pcm") {
      if (muted) return;
      if (msg.hadSpeech) {
        lastVoiceActivityTimestamp = Date.now();
      }
      const pcmBytes = new Uint8Array(msg.pcmBuffer);
      if (pcmBytes.byteLength > 0) {
        options.onPcmFrame(pcmBytes);
      }
    }
  };

  function setMuted(nextMuted: boolean): void {
    if (stopped) return;
    const next = Boolean(nextMuted);
    if (muted === next) return;
    muted = next;
    for (const track of micStream.getAudioTracks()) {
      track.enabled = !muted;
    }
    if (muted) {
      lastVoiceActivityTimestamp = 0;
      reportVadState(false);
      reportBargeInState(false);
    }
    syncWorkletConfig();
    syncVideoSendGain();
  }

  function setShareVideoAudio(enabled: boolean): void {
    if (stopped) return;
    shareVideoAudio = Boolean(enabled);
    videoPipeline?.sync();
    syncWorkletConfig();
    syncVideoSendGain();
  }

  function setAiSpeaking(speaking: boolean): void {
    if (stopped) return;
    const next = Boolean(speaking);
    if (aiSpeaking === next) return;
    aiSpeaking = next;
    try {
      workletNode.port.postMessage({ type: "ai_speaking", speaking: aiSpeaking });
    } catch {}
    if (aiSpeaking && !vadSpeaking && bargeInSpeaking) {
      reportBargeInState(false);
    }
    syncVideoSendGain();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    lastVoiceActivityTimestamp = 0;
    reportVadState(false);
    reportBargeInState(false);

    try {
      workletNode.port.postMessage({ type: "stop" });
    } catch {}
    workletNode.port.onmessage = null;

    videoPipeline?.stop();

    try {
      micSource.disconnect();
    } catch {}
    try {
      videoSendGain.disconnect();
    } catch {}
    try {
      workletNode.disconnect();
    } catch {}
    try {
      silentGain.disconnect();
    } catch {}
    for (const track of micAudioTracks) {
      track.removeEventListener("ended", handleMicrophoneEnded);
    }
    stopStreamTracks(micStream);
    void audioCtx?.close?.().catch(() => {});
  }

  return {
    setMuted,
    isMuted: () => muted,
    setShareVideoAudio,
    isSharingVideoAudio: () => shareVideoAudio,
    setAiSpeaking,
    isAiSpeaking: () => aiSpeaking,
    getVideoAudioStatus: () => videoPipeline?.getStatus() ?? "未开启",
    isMicVadActive: () => !muted && !stopped && vadSpeaking,
    isBargeInSpeechActive: () => !muted && !stopped && bargeInSpeaking,
    isVoiceRecentlyActive: () => {
      if (muted || stopped) return false;
      if (vadSpeaking || bargeInSpeaking) return true;
      return lastVoiceActivityTimestamp > 0 && Date.now() - lastVoiceActivityTimestamp <= vadHangoverMs;
    },
    getVideoSendGainTarget: () => appliedVideoSendGain,
    stop
  };
}
