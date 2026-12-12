import type { SiteId } from "../shared/site.js";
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

const LOOP_EDGE_EPSILON = 0.08;
const SEEK_MATCH_TOLERANCE = 0.75;
const OUT_OF_RANGE_TOLERANCE = 0.5;
const PROGRAMMATIC_SEEK_WINDOW_MS = 1500;
const NOT_READY_ERROR = "当前视频播放器尚未就绪，请等待视频加载完成后再试。";

export interface VideoRangeSegment {
  from: number;
  to: number;
  label?: string;
  id?: string;
}

export type VideoRangeStopReason =
  | "user-exit"
  | "user-seek"
  | "video-change"
  | "panel-close"
  | "replaced"
  | "completed"
  | "command-clear"
  | "seek-outside"
  | "video-unavailable";

export type VideoPlayerRangeSessionState =
  | { mode: "idle" }
  | { mode: "ab-loop"; from: number; to: number; label?: string; rangeLabel: string; videoKey: string }
  | {
      mode: "sequence";
      segments: readonly VideoRangeSegment[];
      activeIndex: number;
      from: number;
      to: number;
      label?: string;
      rangeLabel: string;
      paused: boolean;
      videoKey: string;
    };

export interface StartRangeSequenceOptions {
  startIndex?: number;
  onSegmentChange?: (index: number, segment: VideoRangeSegment) => void;
  onComplete?: () => void;
  onStop?: (reason: VideoRangeStopReason) => void;
}

export interface CreateVideoPlayerControllerDeps {
  getVideo: () => HTMLVideoElement | null;
  getSite: () => SiteId;
  getVideoKey?: () => string;
  onAfterSeek?: (seconds: number) => void;
  now?: () => number;
}

export interface VideoPlayerController {
  executeCommand(command: VideoPlayerControlCommand): Promise<VideoPlayerControlResult>;
  startAbLoop(range: { from: number; to: number; label?: string; minSpanSeconds?: number }): Promise<VideoPlayerControlResult>;
  clearAbLoop(reason?: VideoRangeStopReason): boolean;
  startRangeSequence(
    segments: readonly VideoRangeSegment[],
    options?: StartRangeSequenceOptions
  ): Promise<VideoPlayerControlResult>;
  jumpToSequenceIndex(index: number): Promise<VideoPlayerControlResult>;
  stopRangeSession(reason?: VideoRangeStopReason): boolean;
  getRangeState(): VideoPlayerRangeSessionState;
  subscribeRangeState(
    listener: (state: VideoPlayerRangeSessionState, reason?: VideoRangeStopReason) => void
  ): () => void;
  handleVideoContextChanged(nextVideoKey?: string): void;
  dispose(reason?: VideoRangeStopReason): void;
}

interface ActiveRangeSession {
  mode: "ab-loop" | "sequence";
  video: HTMLVideoElement;
  videoKey: string;
  controller: AbortController;
  segments: VideoRangeSegment[];
  activeIndex: number;
  programmaticSeek: { target: number; expiresAt: number } | null;
  onSegmentChange?: (index: number, segment: VideoRangeSegment) => void;
  onComplete?: () => void;
  onStop?: (reason: VideoRangeStopReason) => void;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const liveDuration = (v: HTMLVideoElement) => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : undefined);
const cleanLabel = (raw: unknown) =>
  typeof raw === "string" && raw.trim() ? raw.trim().slice(0, MAX_AB_LOOP_LABEL_CHARS) : undefined;

function snapshotState(video: HTMLVideoElement, session: ActiveRangeSession | null): VideoPlayerControlStateSnapshot {
  const duration = liveDuration(video);
  const seg = session?.mode === "ab-loop" ? session.segments[0] : undefined;
  return {
    currentTime: Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0,
    ...(duration !== undefined ? { duration } : {}),
    paused: Boolean(video.paused),
    playbackRate: Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1,
    volume: Math.round(clamp(Number.isFinite(video.volume) ? video.volume : 1, 0, 1) * 100),
    muted: Boolean(video.muted),
    abLoop: seg ? { from: seg.from, to: seg.to, ...(seg.label ? { label: seg.label } : {}) } : null
  };
}

export function createVideoPlayerController(deps: CreateVideoPlayerControllerDeps): VideoPlayerController {
  const now = deps.now ?? Date.now;
  const getVideoKey = deps.getVideoKey ?? (() => "");
  const listeners = new Set<(state: VideoPlayerRangeSessionState, reason?: VideoRangeStopReason) => void>();
  let activeSession: ActiveRangeSession | null = null;

  function projectState(session: ActiveRangeSession | null): VideoPlayerRangeSessionState {
    const seg = session?.segments[session.activeIndex];
    if (!session || !seg) return { mode: "idle" };
    const base = {
      from: seg.from,
      to: seg.to,
      ...(seg.label ? { label: seg.label } : {}),
      rangeLabel: formatPlayerRangeLabel(seg.from, seg.to),
      videoKey: session.videoKey
    };
    return session.mode === "ab-loop"
      ? { mode: "ab-loop", ...base }
      : {
          mode: "sequence",
          segments: session.segments.map((item) => ({ ...item })),
          activeIndex: session.activeIndex,
          paused: Boolean(session.video.paused),
          ...base
        };
  }

  function emitState(reason?: VideoRangeStopReason): void {
    const next = projectState(activeSession);
    for (const fn of [...listeners]) fn(next, reason);
  }

  function clearSession(reason: VideoRangeStopReason, notify = true): boolean {
    const prev = activeSession;
    if (!prev) return false;
    activeSession = null;
    prev.controller.abort();
    prev.onStop?.(reason);
    if (notify) emitState(reason);
    return true;
  }

  function readyVideo(): HTMLVideoElement | null {
    const video = deps.getVideo();
    return video && video.isConnected && video.readyState >= 1 ? video : null;
  }

  function isStale(session: ActiveRangeSession): boolean {
    if (!session.video.isConnected) return true;
    const latest = deps.getVideo();
    if (latest && latest !== session.video) return true;
    const key = getVideoKey();
    return Boolean(session.videoKey && key && key !== session.videoKey);
  }

  async function seekInSession(session: ActiveRangeSession, target: number, resume: boolean): Promise<boolean> {
    if (activeSession !== session || isStale(session)) return false;
    session.programmaticSeek = { target, expiresAt: now() + PROGRAMMATIC_SEEK_WINDOW_MS };
    session.video.currentTime = target;
    deps.onAfterSeek?.(target);
    if (resume && session.video.paused) {
      try {
        await Promise.resolve(session.video.play());
      } catch {
        return false;
      }
    }
    return true;
  }

  function onBoundary(session: ActiveRangeSession): void {
    if (activeSession !== session) return;
    if (isStale(session)) {
      clearSession("video-change");
      return;
    }
    if (session.mode === "ab-loop") {
      const seg = session.segments[0];
      if (!seg) clearSession("video-unavailable");
      else void seekInSession(session, seg.from, true);
      return;
    }
    const nextIndex = session.activeIndex + 1;
    if (nextIndex < session.segments.length) {
      session.activeIndex = nextIndex;
      const nextSeg = session.segments[nextIndex]!;
      emitState();
      session.onSegmentChange?.(nextIndex, { ...nextSeg });
      void seekInSession(session, nextSeg.from, true);
      return;
    }
    session.video.pause();
    const onComplete = session.onComplete;
    clearSession("completed");
    onComplete?.();
  }

  function bindListeners(session: ActiveRangeSession): void {
    const { signal } = session.controller;
    const onSeek = (event: Event) => {
      if (activeSession !== session) return;
      if (isStale(session)) {
        clearSession("video-change");
        return;
      }
      const cur = session.video.currentTime;
      const pending = session.programmaticSeek;
      if (pending) {
        const within = now() <= pending.expiresAt;
        if (within && Math.abs(cur - pending.target) <= SEEK_MATCH_TOLERANCE) {
          if (event.type === "seeked") session.programmaticSeek = null;
          return;
        }
        if (!within) session.programmaticSeek = null;
      }
      const seg = session.segments[session.activeIndex];
      if (!seg) {
        clearSession("video-unavailable");
      } else if (cur < seg.from - OUT_OF_RANGE_TOLERANCE || cur > seg.to + OUT_OF_RANGE_TOLERANCE) {
        clearSession("user-seek");
      }
    };

    const onTimeUpdate = () => {
      if (activeSession !== session) return;
      if (isStale(session)) {
        clearSession(session.video.isConnected ? "video-change" : "video-unavailable");
        return;
      }
      if (session.video.seeking) return;
      const pending = session.programmaticSeek;
      if (pending && (now() > pending.expiresAt || Math.abs(session.video.currentTime - pending.target) <= SEEK_MATCH_TOLERANCE)) {
        session.programmaticSeek = null;
      }
      const seg = session.segments[session.activeIndex];
      if (!seg) clearSession("video-unavailable");
      else if (session.video.currentTime >= seg.to - LOOP_EDGE_EPSILON) onBoundary(session);
    };

    session.video.addEventListener("seeking", onSeek, { signal });
    session.video.addEventListener("seeked", onSeek, { signal });
    session.video.addEventListener("timeupdate", onTimeUpdate, { signal });
    session.video.addEventListener("ended", () => onBoundary(session), { signal });
    session.video.addEventListener("emptied", () => clearSession("video-change"), { signal });
    const onPlayState = () => {
      if (activeSession === session && session.mode === "sequence") emitState();
    };
    session.video.addEventListener("play", onPlayState, { signal });
    session.video.addEventListener("pause", onPlayState, { signal });
  }

  function activateSession(
    video: HTMLVideoElement,
    mode: "ab-loop" | "sequence",
    segments: VideoRangeSegment[],
    activeIndex: number,
    options?: StartRangeSequenceOptions
  ): ActiveRangeSession {
    clearSession("replaced", false);
    const session: ActiveRangeSession = {
      mode,
      video,
      videoKey: getVideoKey(),
      controller: new AbortController(),
      segments,
      activeIndex,
      programmaticSeek: null,
      ...(options?.onSegmentChange ? { onSegmentChange: options.onSegmentChange } : {}),
      ...(options?.onComplete ? { onComplete: options.onComplete } : {}),
      ...(options?.onStop ? { onStop: options.onStop } : {})
    };
    activeSession = session;
    bindListeners(session);
    emitState();
    return session;
  }

  async function startAbLoop(range: {
    from: number;
    to: number;
    label?: string;
    minSpanSeconds?: number;
  }): Promise<VideoPlayerControlResult> {
    const video = readyVideo();
    if (!video) return { ok: false, action: "ab_loop", error: NOT_READY_ERROR };
    let valid: { from: number; to: number };
    try {
      valid = validateAbLoopRange(range.from, range.to, liveDuration(video), range.minSpanSeconds);
    } catch (error) {
      return { ok: false, action: "ab_loop", error: error instanceof Error ? error.message : String(error) };
    }
    const label = cleanLabel(range.label);
    const session = activateSession(video, "ab-loop", [{ ...valid, ...(label ? { label } : {}) }], 0);
    const playing = await seekInSession(session, valid.from, true);
    if (activeSession !== session) {
      return { ok: false, action: "ab_loop", error: "启动 AB 复读期间视频已切换或会话已关闭。" };
    }
    const labelRange = formatPlayerRangeLabel(valid.from, valid.to);
    return {
      ok: true,
      action: "ab_loop",
      message: playing ? `已开启 AB 复读（${labelRange}）` : `已定位并开启 AB 复读（${labelRange}），请点击播放`,
      summary: `AB 复读 ${labelRange}`,
      state: snapshotState(video, activeSession)
    };
  }

  async function startRangeSequence(
    rawSegments: readonly VideoRangeSegment[],
    options: StartRangeSequenceOptions = {}
  ): Promise<VideoPlayerControlResult> {
    const video = readyVideo();
    if (!video) return { ok: false, action: "seek", error: NOT_READY_ERROR };
    if (!Array.isArray(rawSegments) || !rawSegments.length) {
      return { ok: false, action: "seek", error: "连播片段列表不能为空。" };
    }
    const dur = liveDuration(video);
    const segments: VideoRangeSegment[] = [];
    for (const item of rawSegments) {
      try {
        const valid = validateAbLoopRange(item.from, item.to, dur);
        const label = cleanLabel(item.label);
        segments.push({
          ...valid,
          ...(label ? { label } : {}),
          ...(typeof item.id === "string" && item.id.trim() ? { id: item.id.trim() } : {})
        });
      } catch (error) {
        return { ok: false, action: "seek", error: error instanceof Error ? error.message : String(error) };
      }
    }
    const idx = clamp(Math.floor(options.startIndex ?? 0), 0, segments.length - 1);
    const session = activateSession(video, "sequence", segments, idx, options);
    const first = segments[idx]!;
    options.onSegmentChange?.(idx, { ...first });
    await seekInSession(session, first.from, true);
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "启动连播期间视频已切换或会话已关闭。" };
    }
    return {
      ok: true,
      action: "seek",
      message: `已开始连播（${idx + 1}/${segments.length}：${formatPlayerRangeLabel(first.from, first.to)}）`,
      summary: `连播 ${idx + 1}/${segments.length}`,
      state: snapshotState(video, activeSession)
    };
  }

  async function jumpToSequenceIndex(index: number): Promise<VideoPlayerControlResult> {
    const session = activeSession;
    if (!session || session.mode !== "sequence") {
      return { ok: false, action: "seek", error: "当前没有激活的看点连播会话。" };
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.segments.length) {
      return { ok: false, action: "seek", error: `连播片段序号 ${index} 越界。` };
    }
    session.activeIndex = index;
    const target = session.segments[index]!;
    emitState();
    session.onSegmentChange?.(index, { ...target });
    await seekInSession(session, target.from, true);
    return {
      ok: true,
      action: "seek",
      message: `已切换至第 ${index + 1}/${session.segments.length} 段（${formatPlayerRangeLabel(target.from, target.to)}）`,
      summary: `连播 ${index + 1}/${session.segments.length}`,
      state: snapshotState(session.video, activeSession)
    };
  }

  async function executeCommand(command: VideoPlayerControlCommand): Promise<VideoPlayerControlResult> {
    if (command.action === "clear_ab_loop") {
      const cleared = activeSession?.mode === "ab-loop" ? clearSession("command-clear") : false;
      const video = readyVideo();
      return {
        ok: true,
        action: "clear_ab_loop",
        message: cleared ? "已退出 AB 复读" : "当前没有激活的 AB 复读区间",
        summary: formatPlayerCommandSummary(command),
        state: video
          ? snapshotState(video, activeSession)
          : { currentTime: 0, paused: true, playbackRate: 1, volume: 100, muted: false, abLoop: null }
      };
    }
    if (command.action === "ab_loop") {
      return startAbLoop({ from: command.from, to: command.to, ...(command.label ? { label: command.label } : {}) });
    }
    const video = readyVideo();
    if (!video) return { ok: false, action: command.action, error: NOT_READY_ERROR };

    if (command.action === "seek") {
      let target: number;
      try {
        target = validateSeekTime(command.time, liveDuration(video));
      } catch (error) {
        return { ok: false, action: "seek", error: error instanceof Error ? error.message : String(error) };
      }
      if (activeSession) {
        const seg = activeSession.segments[activeSession.activeIndex];
        if (!seg || target < seg.from - OUT_OF_RANGE_TOLERANCE || target > seg.to + OUT_OF_RANGE_TOLERANCE) {
          clearSession("seek-outside");
        } else {
          activeSession.programmaticSeek = { target, expiresAt: now() + PROGRAMMATIC_SEEK_WINDOW_MS };
        }
      }
      video.currentTime = target;
      deps.onAfterSeek?.(target);
      return {
        ok: true,
        action: "seek",
        message: `已跳播至 ${formatPlayerClock(target)}`,
        summary: formatPlayerCommandSummary({ action: "seek", time: target }),
        state: snapshotState(video, activeSession)
      };
    }
    if (command.action === "play") {
      try {
        await Promise.resolve(video.play());
      } catch {
        return { ok: false, action: "play", error: "浏览器阻止了自动播放，请先手动点击播放。" };
      }
      if (deps.getVideo() !== video || !video.isConnected) {
        return { ok: false, action: "play", error: "播放期间视频已切换，操作已失效。" };
      }
      return { ok: true, action: "play", message: "已继续播放", summary: "继续播放", state: snapshotState(video, activeSession) };
    }
    if (command.action === "pause") {
      video.pause();
      return { ok: true, action: "pause", message: "已暂停播放", summary: "暂停播放", state: snapshotState(video, activeSession) };
    }
    if (command.action === "rate") {
      let rate: number;
      try {
        rate = validatePlaybackRateForSite(command.rate, deps.getSite());
      } catch (error) {
        return { ok: false, action: "rate", error: error instanceof Error ? error.message : String(error) };
      }
      video.playbackRate = rate;
      return {
        ok: true,
        action: "rate",
        message: `已切换至 ${formatPlayerRate(rate)} 倍速`,
        summary: formatPlayerCommandSummary({ action: "rate", rate }),
        state: snapshotState(video, activeSession)
      };
    }
    if (command.volume !== undefined) {
      const pct = Math.round(clamp(command.volume, 0, 100));
      video.volume = pct / 100;
      if (command.muted === undefined) video.muted = pct === 0;
    }
    if (command.muted !== undefined) video.muted = command.muted;
    const pct = Math.round(clamp(video.volume, 0, 1) * 100);
    return {
      ok: true,
      action: "volume",
      message: video.muted ? "已静音" : command.volume !== undefined ? `已将音量调整为 ${pct}%` : `已取消静音（${pct}%）`,
      summary: formatPlayerCommandSummary(command),
      state: snapshotState(video, activeSession)
    };
  }

  return {
    executeCommand,
    startAbLoop,
    clearAbLoop: (reason = "user-exit") => (activeSession?.mode === "ab-loop" ? clearSession(reason) : false),
    startRangeSequence,
    jumpToSequenceIndex,
    stopRangeSession: (reason = "user-exit") => clearSession(reason),
    getRangeState: () => projectState(activeSession),
    subscribeRangeState(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    handleVideoContextChanged(nextVideoKey) {
      if (!activeSession) return;
      const key = nextVideoKey ?? getVideoKey();
      if (!activeSession.videoKey || !key || key !== activeSession.videoKey) {
        clearSession("video-change");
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
