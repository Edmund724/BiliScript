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
import type { SidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import type { SidePanelPlaybackState } from "../shared/side-panel-protocol.js";
import type {
  StartRangeSequenceOptions,
  VideoPlayerController,
  VideoPlayerRangeSessionState,
  VideoRangeSegment,
  VideoRangeStopReason
} from "./video-player-controller.js";

export interface CreateSidePanelPlayerControllerDeps {
  getBridge: () => SidePanelBridgeRuntime | null;
  getSite: () => SiteId;
  getDurationFallback: () => number;
  getVideoKey: () => string;
  onAfterSeek?: (seconds: number) => void;
}

interface RemoteRangeSession {
  mode: "ab-loop" | "sequence";
  videoKey: string;
  segments: VideoRangeSegment[];
  activeIndex: number;
  lastPaused?: boolean;
  pendingAdvance?: { previousTo: number } | null;
  unsubscribePlayback?: (() => void) | null;
  onSegmentChange?: (index: number, segment: VideoRangeSegment) => void;
  onComplete?: () => void;
  onStop?: (reason: VideoRangeStopReason) => void;
}

const LOOP_EDGE_EPSILON = 0.08;
const OUT_OF_RANGE_TOLERANCE = 0.5;
const NOT_READY_ERROR = "当前视频播放器尚未就绪，请等待视频加载完成后再试。";

function cleanLabel(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim()
    ? raw.trim().slice(0, MAX_AB_LOOP_LABEL_CHARS)
    : undefined;
}

function liveDuration(playback: SidePanelPlaybackState | null, fallback: number): number | undefined {
  const fromPlayback = Number(playback?.duration);
  if (Number.isFinite(fromPlayback) && fromPlayback > 0) {
    return fromPlayback;
  }
  return Number.isFinite(fallback) && fallback > 0 ? fallback : undefined;
}

function buildSnapshot(
  playback: SidePanelPlaybackState | null,
  session: RemoteRangeSession | null,
  fallbackDuration: number
): VideoPlayerControlStateSnapshot {
  const duration = liveDuration(playback, fallbackDuration);
  const seg = session?.mode === "ab-loop" ? session.segments[0] : undefined;
  const currentTime = Number(playback?.currentTime);
  const playbackRate = Number(playback?.playbackRate);
  return {
    currentTime: Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0,
    ...(duration !== undefined ? { duration } : {}),
    paused: playback ? Boolean(playback.paused) : true,
    playbackRate: Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1,
    volume: 100,
    muted: false,
    abLoop: seg ? { from: seg.from, to: seg.to, ...(seg.label ? { label: seg.label } : {}) } : null
  };
}

export function createSidePanelVideoPlayerController(
  deps: CreateSidePanelPlayerControllerDeps
): VideoPlayerController {
  const listeners = new Set<
    (state: VideoPlayerRangeSessionState, reason?: VideoRangeStopReason) => void
  >();
  let activeSession: RemoteRangeSession | null = null;

  function projectState(session: RemoteRangeSession | null): VideoPlayerRangeSessionState {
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
    const playback = deps.getBridge()?.getPlaybackState() ?? null;
    return {
      mode: "sequence",
      segments: session.segments.map((item) => ({ ...item })),
      activeIndex: session.activeIndex,
      paused: playback ? Boolean(playback.paused) : false,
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
    options: { notify?: boolean; sendRemoteClear?: boolean } = {}
  ): boolean {
    const prev = activeSession;
    if (!prev) {
      return false;
    }
    activeSession = null;
    prev.unsubscribePlayback?.();
    prev.unsubscribePlayback = null;
    if (options.sendRemoteClear !== false && prev.mode === "ab-loop") {
      void deps.getBridge()?.sendPlayerCommand({ command: "setLoopRange", range: null }).catch(() => {});
    }
    prev.onStop?.(reason);
    if (options.notify !== false) {
      emitState(reason);
    }
    return true;
  }

  function handleSequencePlaybackUpdate(
    session: RemoteRangeSession,
    playback: SidePanelPlaybackState
  ): void {
    if (activeSession !== session || session.mode !== "sequence") {
      return;
    }
    const currentKey = deps.getVideoKey();
    if (session.videoKey && currentKey && currentKey !== session.videoKey) {
      clearSession("video-change", { sendRemoteClear: false });
      return;
    }
    const paused = Boolean(playback.paused);
    if (session.lastPaused !== paused) {
      session.lastPaused = paused;
      emitState();
    }
    if (paused) {
      return;
    }
    const seg = session.segments[session.activeIndex];
    if (!seg) {
      clearSession("video-unavailable", { sendRemoteClear: false });
      return;
    }
    const currentTime = Number(playback.currentTime);
    if (!Number.isFinite(currentTime)) {
      return;
    }
    if (
      session.pendingAdvance &&
      seg.to < session.pendingAdvance.previousTo &&
      currentTime >= session.pendingAdvance.previousTo - LOOP_EDGE_EPSILON
    ) {
      return;
    }
    if (currentTime < seg.to - LOOP_EDGE_EPSILON) {
      return;
    }
    const nextIndex = session.activeIndex + 1;
    if (nextIndex < session.segments.length) {
      const nextSeg = session.segments[nextIndex];
      if (!nextSeg) {
        return;
      }
      session.activeIndex = nextIndex;
      session.pendingAdvance = { previousTo: seg.to };
      emitState();
      session.onSegmentChange?.(nextIndex, { ...nextSeg });
      const activeBridge = deps.getBridge();
      if (!activeBridge) {
        clearSession("video-unavailable", { sendRemoteClear: false });
        return;
      }
      void activeBridge
        .sendPlayerCommand({ command: "seek", time: nextSeg.from, autoPlay: true })
        .then(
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
    void deps.getBridge()?.sendPlayerCommand({ command: "pause" }).catch(() => {});
    clearSession("completed", { sendRemoteClear: false });
    onComplete?.();
  }

  async function startAbLoop(range: {
    from: number;
    to: number;
    label?: string;
    minSpanSeconds?: number;
  }): Promise<VideoPlayerControlResult> {
    const bridge = deps.getBridge();
    if (!bridge) {
      return { ok: false, action: "ab_loop", error: NOT_READY_ERROR };
    }
    const playback = bridge.getPlaybackState();
    let valid: { from: number; to: number };
    try {
      valid = validateAbLoopRange(
        range.from,
        range.to,
        liveDuration(playback, deps.getDurationFallback()),
        range.minSpanSeconds
      );
    } catch (error) {
      return {
        ok: false,
        action: "ab_loop",
        error: error instanceof Error ? error.message : String(error)
      };
    }

    const label = cleanLabel(range.label);
    clearSession("replaced", { notify: false, sendRemoteClear: false });
    const session: RemoteRangeSession = {
      mode: "ab-loop",
      videoKey: deps.getVideoKey(),
      segments: [{ ...valid, ...(label ? { label } : {}) }],
      activeIndex: 0
    };
    activeSession = session;
    emitState();

    const loopPlayback = await bridge.sendPlayerCommand({
      command: "setLoopRange",
      range: { start: valid.from, end: valid.to }
    });
    if (!loopPlayback) {
      if (activeSession === session) {
        clearSession("video-unavailable", { sendRemoteClear: false });
      }
      return { ok: false, action: "ab_loop", error: NOT_READY_ERROR };
    }
    const seekPlayback = await bridge.sendPlayerCommand({
      command: "seek",
      time: valid.from,
      autoPlay: true
    });
    if (activeSession !== session) {
      return { ok: false, action: "ab_loop", error: "启动 AB 复读期间视频已切换或会话已关闭。" };
    }
    deps.onAfterSeek?.(valid.from);
    const labelRange = formatPlayerRangeLabel(valid.from, valid.to);
    const effectivePlayback = seekPlayback ?? loopPlayback;
    const playing = !effectivePlayback.paused;
    return {
      ok: true,
      action: "ab_loop",
      message: playing
        ? `已开启 AB 复读（${labelRange}）`
        : `已定位并开启 AB 复读（${labelRange}），请点击播放`,
      summary: `AB 复读 ${labelRange}`,
      state: buildSnapshot(effectivePlayback, activeSession, deps.getDurationFallback())
    };
  }

  async function startRangeSequence(
    rawSegments: readonly VideoRangeSegment[],
    options: StartRangeSequenceOptions = {}
  ): Promise<VideoPlayerControlResult> {
    const bridge = deps.getBridge();
    if (!bridge) {
      return { ok: false, action: "seek", error: NOT_READY_ERROR };
    }
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
      return { ok: false, action: "seek", error: "连播片段列表不能为空。" };
    }
    const dur = liveDuration(bridge.getPlaybackState(), deps.getDurationFallback());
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
        return {
          ok: false,
          action: "seek",
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }
    const idx = Math.min(segments.length - 1, Math.max(0, Math.floor(options.startIndex ?? 0)));
    clearSession("replaced", { notify: false });
    const session: RemoteRangeSession = {
      mode: "sequence",
      videoKey: deps.getVideoKey(),
      segments,
      activeIndex: idx,
      lastPaused: false,
      pendingAdvance: null,
      ...(options.onSegmentChange ? { onSegmentChange: options.onSegmentChange } : {}),
      ...(options.onComplete ? { onComplete: options.onComplete } : {}),
      ...(options.onStop ? { onStop: options.onStop } : {})
    };
    activeSession = session;
    if (typeof bridge.subscribePlayback === "function") {
      session.unsubscribePlayback = bridge.subscribePlayback((playback) => {
        handleSequencePlaybackUpdate(session, playback);
      });
    }
    const first = segments[idx];
    if (!first) {
      return { ok: false, action: "seek", error: "连播片段列表不能为空。" };
    }
    emitState();
    options.onSegmentChange?.(idx, { ...first });
    const seekPlayback = await bridge.sendPlayerCommand({
      command: "seek",
      time: first.from,
      autoPlay: true
    });
    if (activeSession !== session) {
      return { ok: false, action: "seek", error: "启动连播期间视频已切换或会话已关闭。" };
    }
    deps.onAfterSeek?.(first.from);
    return {
      ok: true,
      action: "seek",
      message: `已开始连播（${idx + 1}/${segments.length}：${formatPlayerRangeLabel(first.from, first.to)}）`,
      summary: `连播 ${idx + 1}/${segments.length}`,
      state: buildSnapshot(seekPlayback ?? bridge.getPlaybackState(), activeSession, deps.getDurationFallback())
    };
  }

  async function jumpToSequenceIndex(index: number): Promise<VideoPlayerControlResult> {
    const bridge = deps.getBridge();
    const session = activeSession;
    if (!bridge || !session || session.mode !== "sequence") {
      return { ok: false, action: "seek", error: "当前没有激活的看点连播会话。" };
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.segments.length) {
      return { ok: false, action: "seek", error: `连播片段序号 ${index} 越界。` };
    }
    session.activeIndex = index;
    const target = session.segments[index];
    if (!target) {
      return { ok: false, action: "seek", error: `连播片段序号 ${index} 越界。` };
    }
    emitState();
    session.onSegmentChange?.(index, { ...target });
    const seekPlayback = await bridge.sendPlayerCommand({
      command: "seek",
      time: target.from,
      autoPlay: true
    });
    deps.onAfterSeek?.(target.from);
    return {
      ok: true,
      action: "seek",
      message: `已切换至第 ${index + 1}/${session.segments.length} 段（${formatPlayerRangeLabel(target.from, target.to)}）`,
      summary: `连播 ${index + 1}/${session.segments.length}`,
      state: buildSnapshot(seekPlayback ?? bridge.getPlaybackState(), activeSession, deps.getDurationFallback())
    };
  }

  async function executeCommand(command: VideoPlayerControlCommand): Promise<VideoPlayerControlResult> {
    const bridge = deps.getBridge();
    if (command.action === "clear_ab_loop") {
      const cleared = activeSession?.mode === "ab-loop" ? clearSession("command-clear") : false;
      if (!cleared) {
        void bridge?.sendPlayerCommand({ command: "setLoopRange", range: null }).catch(() => {});
      }
      return {
        ok: true,
        action: "clear_ab_loop",
        message: cleared ? "已退出 AB 复读" : "当前没有激活的 AB 复读区间",
        summary: formatPlayerCommandSummary(command),
        state: buildSnapshot(bridge?.getPlaybackState() ?? null, activeSession, deps.getDurationFallback())
      };
    }
    if (command.action === "ab_loop") {
      return startAbLoop({
        from: command.from,
        to: command.to,
        ...(command.label ? { label: command.label } : {})
      });
    }
    if (!bridge) {
      return { ok: false, action: command.action, error: NOT_READY_ERROR };
    }
    if (command.action === "seek") {
      let target: number;
      try {
        target = validateSeekTime(
          command.time,
          liveDuration(bridge.getPlaybackState(), deps.getDurationFallback())
        );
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
      const nextPlayback = await bridge.sendPlayerCommand({ command: "seek", time: target });
      if (!nextPlayback) {
        return { ok: false, action: "seek", error: NOT_READY_ERROR };
      }
      deps.onAfterSeek?.(target);
      return {
        ok: true,
        action: "seek",
        message: `已跳播至 ${formatPlayerClock(target)}`,
        summary: formatPlayerCommandSummary({ action: "seek", time: target }),
        state: buildSnapshot(nextPlayback, activeSession, deps.getDurationFallback())
      };
    }
    if (command.action === "play") {
      const nextPlayback = await bridge.sendPlayerCommand({ command: "play" });
      if (!nextPlayback) {
        return { ok: false, action: "play", error: NOT_READY_ERROR };
      }
      return {
        ok: true,
        action: "play",
        message: "已继续播放",
        summary: "继续播放",
        state: buildSnapshot(nextPlayback, activeSession, deps.getDurationFallback())
      };
    }
    if (command.action === "pause") {
      const nextPlayback = await bridge.sendPlayerCommand({ command: "pause" });
      if (!nextPlayback) {
        return { ok: false, action: "pause", error: NOT_READY_ERROR };
      }
      return {
        ok: true,
        action: "pause",
        message: "已暂停播放",
        summary: "暂停播放",
        state: buildSnapshot(nextPlayback, activeSession, deps.getDurationFallback())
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
      const nextPlayback = await bridge.sendPlayerCommand({ command: "setPlaybackRate", rate });
      if (!nextPlayback) {
        return { ok: false, action: "rate", error: NOT_READY_ERROR };
      }
      return {
        ok: true,
        action: "rate",
        message: `已切换至 ${formatPlayerRate(rate)} 倍速`,
        summary: formatPlayerCommandSummary({ action: "rate", rate }),
        state: buildSnapshot(nextPlayback, activeSession, deps.getDurationFallback())
      };
    }
    return { ok: false, action: "volume", error: "侧边栏暂不支持直接调整视频音量。" };
  }

  return {
    executeCommand,
    startAbLoop,
    clearAbLoop: (reason = "user-exit") =>
      activeSession?.mode === "ab-loop" ? clearSession(reason) : false,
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
      if (!activeSession) {
        return;
      }
      const key = nextVideoKey ?? deps.getVideoKey();
      if (!activeSession.videoKey || !key || key !== activeSession.videoKey) {
        clearSession("video-change", { sendRemoteClear: false });
      }
    },
    dispose: (reason = "panel-close") => {
      clearSession(reason);
    }
  };
}
