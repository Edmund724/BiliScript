import type { SiteId } from "@biliscript/reader/shared/site";
import {
  formatPlayerClock,
  formatPlayerCommandSummary,
  formatPlayerRangeLabel,
  formatPlayerRate,
  MAX_AB_LOOP_LABEL_CHARS,
  validateAbLoopRange,
  validatePlaybackRateForSite,
  validateSeekTime,
  type VideoPlayerControlCommand,
  type VideoPlayerControlResult,
  type VideoPlayerControlStateSnapshot
} from "@biliscript/core/shared/video-player-control";
import type {
  StartRangeSequenceOptions,
  VideoPlayerController,
  VideoPlayerRangeSessionState,
  VideoRangeSegment,
  VideoRangeStopReason
} from "@biliscript/reader/ui/widget-player";
import type {
  SidePanelPlaybackState,
  SidePanelPlayerCommand
} from "../shared/side-panel-protocol.js";
import type { SidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";

export type {
  StartRangeSequenceOptions,
  VideoPlayerController,
  VideoPlayerRangeSessionState,
  VideoRangeSegment,
  VideoRangeStopReason
} from "@biliscript/reader/ui/widget-player";

const LOOP_EDGE_EPSILON = 0.08;
const SEEK_MATCH_TOLERANCE = 0.75;
const OUT_OF_RANGE_TOLERANCE = 0.5;
const PROGRAMMATIC_SEEK_WINDOW_MS = 1500;
const NOT_READY_ERROR = "当前视频播放器尚未就绪，请等待视频加载完成后再试。";

export interface DesktopVideoPlayerController extends VideoPlayerController {
  getPlaybackSnapshot(): VideoPlayerControlStateSnapshot | null;
}

export interface CreateVideoPlayerControllerBaseDeps {
  getSite: () => SiteId;
  getVideoKey?: () => string;
  onAfterSeek?: (seconds: number) => void;
  now?: () => number;
}

export interface CreateDomVideoPlayerControllerDeps extends CreateVideoPlayerControllerBaseDeps {
  getVideo: () => HTMLVideoElement | null;
  getBridge?: () => SidePanelBridgeRuntime | null;
  getDurationFallback?: () => number;
}

export interface CreateSidePanelVideoPlayerControllerDeps extends CreateVideoPlayerControllerBaseDeps {
  getBridge: () => SidePanelBridgeRuntime | null;
  getDurationFallback?: () => number;
  getVideo?: () => HTMLVideoElement | null;
}

export type CreateVideoPlayerControllerDeps =
  | CreateDomVideoPlayerControllerDeps
  | CreateSidePanelVideoPlayerControllerDeps;

interface TransportPlaybackSnapshot {
  readonly currentTime: number;
  readonly duration?: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly volume: number;
  readonly muted: boolean;
}

type TransportCommandOutcome =
  | { readonly ok: true; readonly snapshot: TransportPlaybackSnapshot }
  | { readonly ok: false; readonly error: string };

type TransportSeekOutcome =
  | { readonly ok: true; readonly snapshot: TransportPlaybackSnapshot; readonly playing: boolean }
  | { readonly ok: false; readonly error: string };

interface SessionTransportCallbacks {
  ensureSessionFresh: () => boolean;
  getCurrentSegment: () => VideoRangeSegment | undefined;
  onPlaybackProgress: (currentTime: number) => void;
  onPlaybackEnded: () => void;
  onPlayStateChange: () => void;
  onUserSeekOutside: () => void;
  onStale: (reason: "video-change" | "video-unavailable") => void;
}

interface VideoPlayerTransport {
  readonly handlesAbLoopRemotely: boolean;
  readSnapshot(): TransportPlaybackSnapshot | null;
  readFallbackSnapshot(): TransportPlaybackSnapshot;
  seek(time: number, autoPlay: boolean): Promise<TransportSeekOutcome>;
  play(): Promise<TransportCommandOutcome>;
  pause(): Promise<TransportCommandOutcome>;
  pauseBestEffort(): void;
  setRate(rate: number): Promise<TransportCommandOutcome>;
  setVolume?: (volume: number | undefined, muted: boolean | undefined) => TransportCommandOutcome;
  setRemoteLoopRange?: (range: { start: number; end: number } | null) => Promise<TransportCommandOutcome>;
  clearRemoteLoopRangeBestEffort?: () => void;
  attachSession(mode: "ab-loop" | "sequence", callbacks: SessionTransportCallbacks): () => void;
}

interface ActiveRangeSession {
  mode: "ab-loop" | "sequence";
  transport: VideoPlayerTransport;
  videoKey: string;
  segments: VideoRangeSegment[];
  activeIndex: number;
  pendingAdvance: { previousTo: number } | null;
  detachTransport: () => void;
  onSegmentChange?: (index: number, segment: VideoRangeSegment) => void;
  onComplete?: () => void;
  onStop?: (reason: VideoRangeStopReason) => void;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const cleanLabel = (raw: unknown) =>
  typeof raw === "string" && raw.trim() ? raw.trim().slice(0, MAX_AB_LOOP_LABEL_CHARS) : undefined;

function toPositiveFinite(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function toNonNegativeFinite(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function readDomSnapshot(video: HTMLVideoElement): TransportPlaybackSnapshot {
  const duration = toPositiveFinite(video.duration);
  return {
    currentTime: toNonNegativeFinite(video.currentTime),
    ...(duration !== undefined ? { duration } : {}),
    paused: Boolean(video.paused),
    playbackRate: toPositiveFinite(video.playbackRate) ?? 1,
    volume: Math.round(clamp(Number.isFinite(video.volume) ? video.volume : 1, 0, 1) * 100),
    muted: Boolean(video.muted)
  };
}

function readSidePanelSnapshot(
  playback: SidePanelPlaybackState | null,
  fallbackDuration: number
): TransportPlaybackSnapshot {
  const duration = toPositiveFinite(playback?.duration) ?? toPositiveFinite(fallbackDuration);
  return {
    currentTime: toNonNegativeFinite(playback?.currentTime),
    ...(duration !== undefined ? { duration } : {}),
    paused: playback ? Boolean(playback.paused) : true,
    playbackRate: toPositiveFinite(playback?.playbackRate) ?? 1,
    volume: 100,
    muted: false
  };
}

function toControlStateSnapshot(
  snapshot: TransportPlaybackSnapshot,
  session: ActiveRangeSession | null
): VideoPlayerControlStateSnapshot {
  const seg = session?.mode === "ab-loop" ? session.segments[0] : undefined;
  return {
    currentTime: snapshot.currentTime,
    ...(snapshot.duration !== undefined ? { duration: snapshot.duration } : {}),
    paused: snapshot.paused,
    playbackRate: snapshot.playbackRate,
    volume: snapshot.volume,
    muted: snapshot.muted,
    abLoop: seg ? { from: seg.from, to: seg.to, ...(seg.label ? { label: seg.label } : {}) } : null
  };
}

function createDomVideoPlayerTransport(deps: {
  getVideo: () => HTMLVideoElement | null;
  now?: () => number;
}): VideoPlayerTransport {
  const now = deps.now ?? Date.now;
  let boundVideo: HTMLVideoElement | null = null;
  let programmaticSeek: { target: number; expiresAt: number } | null = null;

  function readyVideo(): HTMLVideoElement | null {
    const video = deps.getVideo();
    return video && video.isConnected && video.readyState >= 1 ? video : null;
  }

  function resolveTargetVideo(): HTMLVideoElement | null {
    if (boundVideo) {
      if (!boundVideo.isConnected) {
        return null;
      }
      const latest = deps.getVideo();
      if (latest && latest !== boundVideo) {
        return null;
      }
      return boundVideo;
    }
    return readyVideo();
  }

  function isBoundVideoStale(video: HTMLVideoElement): "video-change" | "video-unavailable" | null {
    if (!video.isConnected) {
      return "video-unavailable";
    }
    const latest = deps.getVideo();
    if (latest && latest !== video) {
      return "video-change";
    }
    return null;
  }

  return {
    handlesAbLoopRemotely: false,
    readSnapshot(): TransportPlaybackSnapshot | null {
      const video = readyVideo();
      return video ? readDomSnapshot(video) : null;
    },
    readFallbackSnapshot(): TransportPlaybackSnapshot {
      return {
        currentTime: 0,
        paused: true,
        playbackRate: 1,
        volume: 100,
        muted: false
      };
    },
    async seek(time: number, autoPlay: boolean): Promise<TransportSeekOutcome> {
      const video = resolveTargetVideo();
      if (!video) {
        return { ok: false, error: NOT_READY_ERROR };
      }
      if (boundVideo === video) {
        programmaticSeek = { target: time, expiresAt: now() + PROGRAMMATIC_SEEK_WINDOW_MS };
      }
      video.currentTime = time;
      let playing = !video.paused;
      if (autoPlay) {
        if (video.paused) {
          try {
            await Promise.resolve(video.play());
            playing = true;
          } catch {
            playing = false;
          }
        } else {
          playing = true;
        }
      }
      return { ok: true, snapshot: readDomSnapshot(video), playing };
    },
    async play(): Promise<TransportCommandOutcome> {
      const video = readyVideo();
      if (!video) {
        return { ok: false, error: NOT_READY_ERROR };
      }
      try {
        await Promise.resolve(video.play());
      } catch {
        return { ok: false, error: "浏览器阻止了自动播放，请先手动点击播放。" };
      }
      if (deps.getVideo() !== video || !video.isConnected) {
        return { ok: false, error: "播放期间视频已切换，操作已失效。" };
      }
      return { ok: true, snapshot: readDomSnapshot(video) };
    },
    async pause(): Promise<TransportCommandOutcome> {
      const video = readyVideo();
      if (!video) {
        return { ok: false, error: NOT_READY_ERROR };
      }
      video.pause();
      return { ok: true, snapshot: readDomSnapshot(video) };
    },
    pauseBestEffort(): void {
      const video = boundVideo ?? readyVideo();
      video?.pause();
    },
    async setRate(rate: number): Promise<TransportCommandOutcome> {
      const video = readyVideo();
      if (!video) {
        return { ok: false, error: NOT_READY_ERROR };
      }
      video.playbackRate = rate;
      return { ok: true, snapshot: readDomSnapshot(video) };
    },
    setVolume(volume: number | undefined, muted: boolean | undefined): TransportCommandOutcome {
      const video = readyVideo();
      if (!video) {
        return { ok: false, error: NOT_READY_ERROR };
      }
      if (volume !== undefined) {
        const pct = Math.round(clamp(volume, 0, 100));
        video.volume = pct / 100;
        if (muted === undefined) {
          video.muted = pct === 0;
        }
      }
      if (muted !== undefined) {
        video.muted = muted;
      }
      return { ok: true, snapshot: readDomSnapshot(video) };
    },
    attachSession(mode: "ab-loop" | "sequence", callbacks: SessionTransportCallbacks): () => void {
      const video = readyVideo();
      if (!video) {
        return () => {};
      }
      const controller = new AbortController();
      const { signal } = controller;
      boundVideo = video;
      programmaticSeek = null;

      const onSeek = (event: Event) => {
        const staleReason = isBoundVideoStale(video);
        if (staleReason) {
          callbacks.onStale("video-change");
          return;
        }
        if (!callbacks.ensureSessionFresh()) {
          return;
        }
        const cur = video.currentTime;
        const pending = programmaticSeek;
        if (pending) {
          const within = now() <= pending.expiresAt;
          if (within && Math.abs(cur - pending.target) <= SEEK_MATCH_TOLERANCE) {
            if (event.type === "seeked") {
              programmaticSeek = null;
            }
            return;
          }
          if (!within) {
            programmaticSeek = null;
          }
        }
        const seg = callbacks.getCurrentSegment();
        if (!seg) {
          callbacks.onStale("video-unavailable");
        } else if (cur < seg.from - OUT_OF_RANGE_TOLERANCE || cur > seg.to + OUT_OF_RANGE_TOLERANCE) {
          callbacks.onUserSeekOutside();
        }
      };

      const onTimeUpdate = () => {
        const staleReason = isBoundVideoStale(video);
        if (staleReason) {
          callbacks.onStale(staleReason);
          return;
        }
        if (!callbacks.ensureSessionFresh()) {
          return;
        }
        if (video.seeking) {
          return;
        }
        const pending = programmaticSeek;
        if (
          pending &&
          (now() > pending.expiresAt || Math.abs(video.currentTime - pending.target) <= SEEK_MATCH_TOLERANCE)
        ) {
          programmaticSeek = null;
        }
        callbacks.onPlaybackProgress(video.currentTime);
      };

      const onEnded = () => {
        const staleReason = isBoundVideoStale(video);
        if (staleReason) {
          callbacks.onStale("video-change");
          return;
        }
        if (!callbacks.ensureSessionFresh()) {
          return;
        }
        callbacks.onPlaybackEnded();
      };

      const onPlayState = () => {
        if (mode === "sequence" && callbacks.ensureSessionFresh()) {
          callbacks.onPlayStateChange();
        }
      };

      video.addEventListener("seeking", onSeek, { signal });
      video.addEventListener("seeked", onSeek, { signal });
      video.addEventListener("timeupdate", onTimeUpdate, { signal });
      video.addEventListener("ended", onEnded, { signal });
      video.addEventListener("emptied", () => callbacks.onStale("video-change"), { signal });
      video.addEventListener("play", onPlayState, { signal });
      video.addEventListener("pause", onPlayState, { signal });

      return () => {
        controller.abort();
        if (boundVideo === video) {
          boundVideo = null;
          programmaticSeek = null;
        }
      };
    }
  };
}

function createSidePanelVideoPlayerTransport(deps: {
  getBridge: () => SidePanelBridgeRuntime | null;
  getDurationFallback?: () => number;
}): VideoPlayerTransport {
  const getDurationFallback = deps.getDurationFallback ?? (() => 0);

  async function runBridgeCommand(payload: SidePanelPlayerCommand): Promise<TransportCommandOutcome> {
    const bridge = deps.getBridge();
    if (!bridge) {
      return { ok: false, error: NOT_READY_ERROR };
    }
    const nextPlayback = await bridge.sendPlayerCommand(payload);
    if (!nextPlayback) {
      return { ok: false, error: NOT_READY_ERROR };
    }
    return { ok: true, snapshot: readSidePanelSnapshot(nextPlayback, getDurationFallback()) };
  }

  return {
    handlesAbLoopRemotely: true,
    readSnapshot(): TransportPlaybackSnapshot | null {
      const bridge = deps.getBridge();
      if (!bridge) {
        return null;
      }
      return readSidePanelSnapshot(bridge.getPlaybackState(), getDurationFallback());
    },
    readFallbackSnapshot(): TransportPlaybackSnapshot {
      return readSidePanelSnapshot(null, getDurationFallback());
    },
    async seek(time: number, autoPlay: boolean): Promise<TransportSeekOutcome> {
      const outcome = await runBridgeCommand(
        autoPlay ? { command: "seek", time, autoPlay: true } : { command: "seek", time }
      );
      return outcome.ok ? { ...outcome, playing: !outcome.snapshot.paused } : outcome;
    },
    play(): Promise<TransportCommandOutcome> {
      return runBridgeCommand({ command: "play" });
    },
    pause(): Promise<TransportCommandOutcome> {
      return runBridgeCommand({ command: "pause" });
    },
    pauseBestEffort(): void {
      void deps.getBridge()?.sendPlayerCommand({ command: "pause" }).catch(() => {});
    },
    setRate(rate: number): Promise<TransportCommandOutcome> {
      return runBridgeCommand({ command: "setPlaybackRate", rate });
    },
    setRemoteLoopRange(range: { start: number; end: number } | null): Promise<TransportCommandOutcome> {
      return runBridgeCommand({ command: "setLoopRange", range });
    },
    clearRemoteLoopRangeBestEffort(): void {
      void deps.getBridge()?.sendPlayerCommand({ command: "setLoopRange", range: null }).catch(() => {});
    },
    attachSession(mode: "ab-loop" | "sequence", callbacks: SessionTransportCallbacks): () => void {
      if (mode !== "sequence") {
        return () => {};
      }
      const bridge = deps.getBridge();
      if (!bridge || typeof bridge.subscribePlayback !== "function") {
        return () => {};
      }
      let lastPaused = false;
      return bridge.subscribePlayback((playback) => {
        if (!callbacks.ensureSessionFresh()) {
          return;
        }
        const paused = Boolean(playback.paused);
        if (lastPaused !== paused) {
          lastPaused = paused;
          callbacks.onPlayStateChange();
          if (!callbacks.ensureSessionFresh()) {
            return;
          }
        }
        if (paused) {
          return;
        }
        const currentTime = Number(playback.currentTime);
        if (!Number.isFinite(currentTime)) {
          return;
        }
        callbacks.onPlaybackProgress(currentTime);
      });
    }
  };
}

export function createVideoPlayerController(
  deps: CreateVideoPlayerControllerDeps
): DesktopVideoPlayerController {
  const getVideoKey = deps.getVideoKey ?? (() => "");
  const domTransport = deps.getVideo
    ? createDomVideoPlayerTransport({
        getVideo: deps.getVideo,
        ...(deps.now ? { now: deps.now } : {})
      })
    : null;
  const sidePanelTransport = deps.getBridge
    ? createSidePanelVideoPlayerTransport({
        getBridge: deps.getBridge,
        ...(deps.getDurationFallback ? { getDurationFallback: deps.getDurationFallback } : {})
      })
    : null;
  const listeners = new Set<(state: VideoPlayerRangeSessionState, reason?: VideoRangeStopReason) => void>();
  let activeSession: ActiveRangeSession | null = null;

  function resolveTransport(): VideoPlayerTransport {
    const next =
      sidePanelTransport && (!domTransport || Boolean(deps.getBridge?.()))
        ? sidePanelTransport
        : domTransport;
    if (!next) {
      throw new Error("VideoPlayerController requires getVideo or getBridge.");
    }
    if (activeSession && activeSession.transport !== next) {
      clearSession("video-change", { clearRemoteLoop: false });
    }
    return next;
  }

  function projectState(session: ActiveRangeSession | null): VideoPlayerRangeSessionState {
    const seg = session?.segments[session.activeIndex];
    if (!session || !seg) {
      return { mode: "idle" };
    }
    const base = {
      from: seg.from,
      to: seg.to,
      ...(seg.label ? { label: seg.label } : {}),
      rangeLabel: formatPlayerRangeLabel(seg.from, seg.to),
      videoKey: session.videoKey
    };
    if (session.mode === "ab-loop") {
      return { mode: "ab-loop", ...base };
    }
    const snap = session.transport.readSnapshot();
    return {
      mode: "sequence",
      segments: session.segments.map((item) => ({ ...item })),
      activeIndex: session.activeIndex,
      paused: snap ? snap.paused : false,
      ...base
    };
  }

  function emitState(reason?: VideoRangeStopReason): void {
    const next = projectState(activeSession);
    for (const fn of [...listeners]) {
      fn(next, reason);
    }
  }

  function clearSession(
    reason: VideoRangeStopReason,
    options: { notify?: boolean; clearRemoteLoop?: boolean } = {}
  ): boolean {
    const prev = activeSession;
    if (!prev) {
      return false;
    }
    activeSession = null;
    prev.detachTransport();
    if (options.clearRemoteLoop !== false && prev.mode === "ab-loop") {
      prev.transport.clearRemoteLoopRangeBestEffort?.();
    }
    prev.onStop?.(reason);
    if (options.notify !== false) {
      emitState(reason);
    }
    return true;
  }

  function isSessionVideoKeyChanged(session: ActiveRangeSession): boolean {
    const currentKey = getVideoKey();
    return Boolean(session.videoKey && currentKey && currentKey !== session.videoKey);
  }

  function onBoundary(session: ActiveRangeSession): void {
    if (activeSession !== session) {
      return;
    }
    if (isSessionVideoKeyChanged(session)) {
      clearSession("video-change", { clearRemoteLoop: false });
      return;
    }
    if (session.mode === "ab-loop") {
      const seg = session.segments[0];
      if (!seg) {
        clearSession("video-unavailable", { clearRemoteLoop: false });
        return;
      }
      void session.transport.seek(seg.from, true).then(
        (outcome) => {
          if (outcome.ok && activeSession === session) {
            deps.onAfterSeek?.(seg.from);
          }
        },
        () => {}
      );
      return;
    }
    const currentSeg = session.segments[session.activeIndex];
    const nextIndex = session.activeIndex + 1;
    if (nextIndex < session.segments.length) {
      const nextSeg = session.segments[nextIndex]!;
      session.activeIndex = nextIndex;
      session.pendingAdvance = currentSeg ? { previousTo: currentSeg.to } : null;
      emitState();
      if (activeSession !== session) {
        return;
      }
      session.onSegmentChange?.(nextIndex, { ...nextSeg });
      if (activeSession !== session) {
        return;
      }
      if (!session.transport.readSnapshot()) {
        clearSession("video-unavailable", { clearRemoteLoop: false });
        return;
      }
      void session.transport.seek(nextSeg.from, true).then(
        () => {
          if (activeSession === session) {
            session.pendingAdvance = null;
            deps.onAfterSeek?.(nextSeg.from);
          }
        },
        () => {
          if (activeSession === session) {
            session.pendingAdvance = null;
          }
        }
      );
      return;
    }
    const onComplete = session.onComplete;
    session.transport.pauseBestEffort();
    clearSession("completed", { clearRemoteLoop: false });
    onComplete?.();
  }

  function activateSession(
    transport: VideoPlayerTransport,
    mode: "ab-loop" | "sequence",
    segments: VideoRangeSegment[],
    activeIndex: number,
    options?: {
      clearRemoteLoopOnReplace?: boolean;
      sequenceOptions?: StartRangeSequenceOptions;
    }
  ): ActiveRangeSession {
    clearSession("replaced", {
      notify: false,
      ...(options?.clearRemoteLoopOnReplace !== undefined
        ? { clearRemoteLoop: options.clearRemoteLoopOnReplace }
        : {})
    });
    const seqOpts = options?.sequenceOptions;
    const session: ActiveRangeSession = {
      mode,
      transport,
      videoKey: getVideoKey(),
      segments,
      activeIndex,
      pendingAdvance: null,
      detachTransport: () => {},
      ...(seqOpts?.onSegmentChange ? { onSegmentChange: seqOpts.onSegmentChange } : {}),
      ...(seqOpts?.onComplete ? { onComplete: seqOpts.onComplete } : {}),
      ...(seqOpts?.onStop ? { onStop: seqOpts.onStop } : {})
    };
    activeSession = session;
    const ensureSessionFresh = (): boolean => {
      if (activeSession !== session) {
        return false;
      }
      if (isSessionVideoKeyChanged(session)) {
        clearSession("video-change", { clearRemoteLoop: false });
        return false;
      }
      return true;
    };
    session.detachTransport = transport.attachSession(mode, {
      ensureSessionFresh,
      getCurrentSegment: () => (activeSession === session ? session.segments[session.activeIndex] : undefined),
      onPlaybackProgress: (currentTime) => {
        if (!ensureSessionFresh()) {
          return;
        }
        const seg = session.segments[session.activeIndex];
        if (!seg) {
          clearSession("video-unavailable", { clearRemoteLoop: false });
          return;
        }
        if (
          session.pendingAdvance &&
          seg.to < session.pendingAdvance.previousTo &&
          currentTime >= session.pendingAdvance.previousTo - LOOP_EDGE_EPSILON
        ) {
          return;
        }
        if (currentTime >= seg.to - LOOP_EDGE_EPSILON) {
          onBoundary(session);
        }
      },
      onPlaybackEnded: () => {
        onBoundary(session);
      },
      onPlayStateChange: () => {
        if (ensureSessionFresh() && session.mode === "sequence") {
          emitState();
        }
      },
      onUserSeekOutside: () => {
        if (ensureSessionFresh()) {
          clearSession("user-seek");
        }
      },
      onStale: (reason) => {
        if (activeSession === session) {
          clearSession(reason, { clearRemoteLoop: false });
        }
      }
    });
    emitState();
    return session;
  }

  async function startAbLoop(range: {
    from: number;
    to: number;
    label?: string;
    minSpanSeconds?: number;
  }): Promise<VideoPlayerControlResult> {
    const transport = resolveTransport();
    const initialSnap = transport.readSnapshot();
    if (!initialSnap) {
      return { ok: false, action: "ab_loop", error: NOT_READY_ERROR };
    }
    let valid: { from: number; to: number };
    try {
      valid = validateAbLoopRange(range.from, range.to, initialSnap.duration, range.minSpanSeconds);
    } catch (error) {
      return {
        ok: false,
        action: "ab_loop",
        error: error instanceof Error ? error.message : String(error)
      };
    }
    const label = cleanLabel(range.label);
    const session = activateSession(transport, "ab-loop", [{ ...valid, ...(label ? { label } : {}) }], 0, {
      clearRemoteLoopOnReplace: false
    });
    if (activeSession !== session) {
      return { ok: false, action: "ab_loop", error: "启动 AB 复读期间视频已切换或会话已关闭。" };
    }

    let loopSnapshot: TransportPlaybackSnapshot | null = null;
    if (transport.handlesAbLoopRemotely && transport.setRemoteLoopRange) {
      const loopOutcome = await transport.setRemoteLoopRange({ start: valid.from, end: valid.to });
      if (!loopOutcome.ok) {
        if (activeSession === session) {
          clearSession("video-unavailable", { clearRemoteLoop: false });
        }
        return { ok: false, action: "ab_loop", error: loopOutcome.error };
      }
      loopSnapshot = loopOutcome.snapshot;
    }

    const seekOutcome = await transport.seek(valid.from, true);
    if (activeSession !== session) {
      return { ok: false, action: "ab_loop", error: "启动 AB 复读期间视频已切换或会话已关闭。" };
    }
    deps.onAfterSeek?.(valid.from);
    const effectiveSnapshot = seekOutcome.ok
      ? seekOutcome.snapshot
      : (loopSnapshot ?? transport.readSnapshot() ?? transport.readFallbackSnapshot());
    const playing = seekOutcome.ok ? seekOutcome.playing : !effectiveSnapshot.paused;
    const labelRange = formatPlayerRangeLabel(valid.from, valid.to);
    return {
      ok: true,
      action: "ab_loop",
      message: playing
        ? `已开启 AB 复读（${labelRange}）`
        : `已定位并开启 AB 复读（${labelRange}），请点击播放`,
      summary: `AB 复读 ${labelRange}`,
      state: toControlStateSnapshot(effectiveSnapshot, activeSession)
    };
  }

  async function startRangeSequence(
    rawSegments: readonly VideoRangeSegment[],
    options: StartRangeSequenceOptions = {}
  ): Promise<VideoPlayerControlResult> {
    const transport = resolveTransport();
    const initialSnap = transport.readSnapshot();
    if (!initialSnap) {
      return { ok: false, action: "seek", error: NOT_READY_ERROR };
    }
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
      return { ok: false, action: "seek", error: "连播片段列表不能为空。" };
    }
    const segments: VideoRangeSegment[] = [];
    for (const item of rawSegments) {
      try {
        const valid = validateAbLoopRange(item.from, item.to, initialSnap.duration);
        const label = cleanLabel(item.label);
        segments.push({
          ...valid,
          ...(label ? { label } : {}),
          ...(typeof item.id === "string" && item.id.trim() ? { id: item.id.trim() } : {})
        });
      } catch (error) {
        return {
          ok: false,
          action: "seek",
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }
    const idx = clamp(Math.floor(options.startIndex ?? 0), 0, segments.length - 1);
    const first = segments[idx]!;
    const session = activateSession(transport, "sequence", segments, idx, {
      clearRemoteLoopOnReplace: true,
      sequenceOptions: options
    });
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "启动连播期间视频已切换或会话已关闭。" };
    }
    options.onSegmentChange?.(idx, { ...first });
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "启动连播期间视频已切换或会话已关闭。" };
    }
    const seekOutcome = await transport.seek(first.from, true);
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "启动连播期间视频已切换或会话已关闭。" };
    }
    deps.onAfterSeek?.(first.from);
    const effectiveSnapshot = seekOutcome.ok
      ? seekOutcome.snapshot
      : (transport.readSnapshot() ?? transport.readFallbackSnapshot());
    return {
      ok: true,
      action: "seek",
      message: `已开始连播（${idx + 1}/${segments.length}：${formatPlayerRangeLabel(first.from, first.to)}）`,
      summary: `连播 ${idx + 1}/${segments.length}`,
      state: toControlStateSnapshot(effectiveSnapshot, activeSession)
    };
  }

  async function jumpToSequenceIndex(index: number): Promise<VideoPlayerControlResult> {
    const transport = resolveTransport();
    const session = activeSession;
    if (!session || session.mode !== "sequence" || !transport.readSnapshot()) {
      return { ok: false, action: "seek", error: "当前没有激活的看点连播会话。" };
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.segments.length) {
      return { ok: false, action: "seek", error: `连播片段序号 ${index} 越界。` };
    }
    const target = session.segments[index]!;
    session.activeIndex = index;
    session.pendingAdvance = null;
    emitState();
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "切换连播片段期间视频已切换或会话已关闭。" };
    }
    session.onSegmentChange?.(index, { ...target });
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "切换连播片段期间视频已切换或会话已关闭。" };
    }
    const seekOutcome = await transport.seek(target.from, true);
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "切换连播片段期间视频已切换或会话已关闭。" };
    }
    deps.onAfterSeek?.(target.from);
    const effectiveSnapshot = seekOutcome.ok
      ? seekOutcome.snapshot
      : (transport.readSnapshot() ?? transport.readFallbackSnapshot());
    return {
      ok: true,
      action: "seek",
      message: `已切换至第 ${index + 1}/${session.segments.length} 段（${formatPlayerRangeLabel(target.from, target.to)}）`,
      summary: `连播 ${index + 1}/${session.segments.length}`,
      state: toControlStateSnapshot(effectiveSnapshot, activeSession)
    };
  }

  async function executeCommand(command: VideoPlayerControlCommand): Promise<VideoPlayerControlResult> {
    const transport = resolveTransport();
    if (command.action === "clear_ab_loop") {
      const cleared = activeSession?.mode === "ab-loop" ? clearSession("command-clear") : false;
      if (!cleared) {
        transport.clearRemoteLoopRangeBestEffort?.();
      }
      const snap = transport.readSnapshot() ?? transport.readFallbackSnapshot();
      return {
        ok: true,
        action: "clear_ab_loop",
        message: cleared ? "已退出 AB 复读" : "当前没有激活的 AB 复读区间",
        summary: formatPlayerCommandSummary(command),
        state: toControlStateSnapshot(snap, activeSession)
      };
    }
    if (command.action === "ab_loop") {
      return startAbLoop({
        from: command.from,
        to: command.to,
        ...(command.label ? { label: command.label } : {})
      });
    }

    const currentSnap = transport.readSnapshot();
    if (!currentSnap) {
      return { ok: false, action: command.action, error: NOT_READY_ERROR };
    }

    if (command.action === "seek") {
      let target: number;
      try {
        target = validateSeekTime(command.time, currentSnap.duration);
      } catch (error) {
        return {
          ok: false,
          action: "seek",
          error: error instanceof Error ? error.message : String(error)
        };
      }
      if (activeSession) {
        const seg = activeSession.segments[activeSession.activeIndex];
        if (!seg || target < seg.from - OUT_OF_RANGE_TOLERANCE || target > seg.to + OUT_OF_RANGE_TOLERANCE) {
          clearSession("seek-outside");
        }
      }
      const outcome = await transport.seek(target, false);
      if (!outcome.ok) {
        return { ok: false, action: "seek", error: outcome.error };
      }
      deps.onAfterSeek?.(target);
      return {
        ok: true,
        action: "seek",
        message: `已跳播至 ${formatPlayerClock(target)}`,
        summary: formatPlayerCommandSummary({ action: "seek", time: target }),
        state: toControlStateSnapshot(outcome.snapshot, activeSession)
      };
    }

    if (command.action === "play") {
      const outcome = await transport.play();
      if (!outcome.ok) {
        return { ok: false, action: "play", error: outcome.error };
      }
      return {
        ok: true,
        action: "play",
        message: "已继续播放",
        summary: "继续播放",
        state: toControlStateSnapshot(outcome.snapshot, activeSession)
      };
    }

    if (command.action === "pause") {
      const outcome = await transport.pause();
      if (!outcome.ok) {
        return { ok: false, action: "pause", error: outcome.error };
      }
      return {
        ok: true,
        action: "pause",
        message: "已暂停播放",
        summary: "暂停播放",
        state: toControlStateSnapshot(outcome.snapshot, activeSession)
      };
    }

    if (command.action === "rate") {
      let rate: number;
      try {
        rate = validatePlaybackRateForSite(command.rate, deps.getSite());
      } catch (error) {
        return {
          ok: false,
          action: "rate",
          error: error instanceof Error ? error.message : String(error)
        };
      }
      const outcome = await transport.setRate(rate);
      if (!outcome.ok) {
        return { ok: false, action: "rate", error: outcome.error };
      }
      return {
        ok: true,
        action: "rate",
        message: `已切换至 ${formatPlayerRate(rate)} 倍速`,
        summary: formatPlayerCommandSummary({ action: "rate", rate }),
        state: toControlStateSnapshot(outcome.snapshot, activeSession)
      };
    }

    if (!transport.setVolume) {
      return { ok: false, action: "volume", error: "侧边栏暂不支持直接调整视频音量。" };
    }
    const outcome = transport.setVolume(command.volume, command.muted);
    if (!outcome.ok) {
      return { ok: false, action: "volume", error: outcome.error };
    }
    const pct = outcome.snapshot.volume;
    return {
      ok: true,
      action: "volume",
      message: outcome.snapshot.muted
        ? "已静音"
        : command.volume !== undefined
          ? `已将音量调整为 ${pct}%`
          : `已取消静音（${pct}%）`,
      summary: formatPlayerCommandSummary(command),
      state: toControlStateSnapshot(outcome.snapshot, activeSession)
    };
  }

  return {
    executeCommand,
    startAbLoop,
    clearAbLoop: (reason = "user-exit") =>
      activeSession?.mode === "ab-loop" ? clearSession(reason) : false,
    startRangeSequence,
    jumpToSequenceIndex,
    stopRangeSession: (reason = "user-exit") => clearSession(reason),
    getRangeState: () => {
      resolveTransport();
      return projectState(activeSession);
    },
    getPlaybackSnapshot: () => {
      const snap = resolveTransport().readSnapshot();
      return snap ? toControlStateSnapshot(snap, activeSession) : null;
    },
    subscribeRangeState(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    handleVideoContextChanged(nextVideoKey) {
      if (!activeSession) {
        return;
      }
      const key = nextVideoKey ?? getVideoKey();
      if (!activeSession.videoKey || !key || key !== activeSession.videoKey) {
        clearSession("video-change", { clearRemoteLoop: false });
      }
    },
    dispose: (reason = "panel-close") => {
      clearSession(reason);
    }
  };
}

let activeController: VideoPlayerController | null = null;

export function getActiveVideoPlayerController(): VideoPlayerController | null {
  return activeController;
}

export function registerActiveVideoPlayerController(controller: VideoPlayerController): () => void {
  activeController = controller;
  return () => {
    if (activeController === controller) {
      activeController = null;
    }
  };
}
