import { formatClock, parseClock, shouldUseHours, shouldUseHoursForRange } from "./clock-text.js";
import { normalizeSiteId, type SiteId } from "./site.js";

export const CONTROL_VIDEO_PLAYER_TOOL_NAME = "control_video_player" as const;
export const MIN_AB_LOOP_SPAN_SECONDS = 1;
export const MAX_AB_LOOP_LABEL_CHARS = 48;

export interface SitePlaybackRateBounds {
  readonly min: number;
  readonly max: number;
}

export const SITE_PLAYBACK_RATE_BOUNDS: Readonly<Record<SiteId, SitePlaybackRateBounds>> = Object.freeze({
  bilibili: Object.freeze({ min: 0.25, max: 4 }),
  youtube: Object.freeze({ min: 0.25, max: 2 })
});

export function getSitePlaybackRateBounds(site?: SiteId | unknown): SitePlaybackRateBounds {
  return SITE_PLAYBACK_RATE_BOUNDS[normalizeSiteId(site)];
}

export type VideoPlayerControlAction =
  | "seek"
  | "play"
  | "pause"
  | "rate"
  | "volume"
  | "ab_loop"
  | "clear_ab_loop";

export type VideoPlayerControlCommand =
  | { action: "seek"; time: number }
  | { action: "play" }
  | { action: "pause" }
  | { action: "rate"; rate: number }
  | { action: "volume"; volume?: number; muted?: boolean }
  | { action: "ab_loop"; from: number; to: number; label?: string }
  | { action: "clear_ab_loop" };

export interface VideoPlayerAbLoopSnapshot {
  from: number;
  to: number;
  label?: string;
}

export interface VideoPlayerControlStateSnapshot {
  currentTime: number;
  duration?: number;
  paused: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  abLoop: VideoPlayerAbLoopSnapshot | null;
}

export type VideoPlayerControlResult =
  | {
      ok: true;
      action: VideoPlayerControlAction;
      message: string;
      summary: string;
      state: VideoPlayerControlStateSnapshot;
    }
  | {
      ok: false;
      action?: VideoPlayerControlAction;
      error: string;
    };

export interface ParseControlVideoPlayerOptions {
  site?: SiteId;
  duration?: number;
}

const ACTION_ALIASES: Record<string, VideoPlayerControlAction> = {
  seek: "seek",
  seek_to: "seek",
  seekTo: "seek",
  play: "play",
  resume: "play",
  pause: "pause",
  rate: "rate",
  set_rate: "rate",
  playback_rate: "rate",
  setPlaybackRate: "rate",
  volume: "volume",
  set_volume: "volume",
  ab_loop: "ab_loop",
  set_ab_loop: "ab_loop",
  loop: "ab_loop",
  clear_ab_loop: "clear_ab_loop",
  clear_loop: "clear_ab_loop",
  stop_ab_loop: "clear_ab_loop",
  exit_ab_loop: "clear_ab_loop"
};

const VALID_ACTIONS = new Set<string>(["seek", "play", "pause", "rate", "volume", "ab_loop", "clear_ab_loop"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function formatPlayerRate(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded : Number(rounded.toFixed(2))}x`;
}

export function formatPlayerClock(seconds: number, withHours?: boolean): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const useHours = withHours ?? shouldUseHours(safe);
  const formatted = formatClock(safe, { hours: useHours ? "always" : "never" });
  if (!useHours && formatted.includes(":")) {
    const [mm = "0", ss = "00"] = formatted.split(":");
    return `${mm.padStart(2, "0")}:${ss}`;
  }
  return formatted;
}

export function formatPlayerRangeLabel(from: number, to: number): string {
  const safeFrom = Math.max(0, Number.isFinite(from) ? from : 0);
  const safeTo = Math.max(safeFrom, Number.isFinite(to) ? to : safeFrom);
  const withHours = shouldUseHoursForRange(safeFrom, safeTo);
  return `${formatPlayerClock(safeFrom, withHours)} - ${formatPlayerClock(safeTo, withHours)}`;
}

export function parsePlayerTimestamp(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  const match = trimmed.match(/^(\d{1,3}:\d{2}(?::\d{2})?)(\.\d+)?$/);
  const base = match ? parseClock(match[1]) : null;
  if (base === null) {
    return null;
  }
  const frac = match![2] ? Number(`0${match![2]}`) : 0;
  return Number.isFinite(frac) ? base + frac : null;
}

export function validatePlaybackRateForSite(rate: number, site?: SiteId): number {
  const normalizedSite = normalizeSiteId(site);
  const { min, max } = getSitePlaybackRateBounds(normalizedSite);
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < min || rate > max) {
    const siteName = normalizedSite === "youtube" ? "YouTube" : "B 站";
    throw new Error(`${siteName} 播放器倍速须在 ${min} 到 ${max} 之间，当前值 ${rate} 越界`);
  }
  return Math.round(rate * 100) / 100;
}

export function validateAbLoopRange(
  from: number,
  to: number,
  duration?: number,
  minSpanSeconds: number = MIN_AB_LOOP_SPAN_SECONDS
): { from: number; to: number } {
  if (!isFiniteNonNegative(from) || !isFiniteNonNegative(to)) {
    throw new Error("AB 复读时间须为非负秒数或 mm:ss / hh:mm:ss");
  }
  if (to <= from) {
    throw new Error("AB 复读结束时间必须大于起始时间");
  }
  const effectiveMinSpan = Number.isFinite(minSpanSeconds) && minSpanSeconds > 0
    ? minSpanSeconds
    : MIN_AB_LOOP_SPAN_SECONDS;
  if (to - from < effectiveMinSpan) {
    throw new Error(`AB 复读区间跨度至少为 ${effectiveMinSpan} 秒`);
  }
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0 && (from >= duration || to > duration)) {
    throw new Error(`AB 复读区间 ${formatPlayerRangeLabel(from, to)} 超出视频总时长 ${formatPlayerClock(duration)}`);
  }
  return { from, to };
}

export function validateSeekTime(time: number, duration?: number): number {
  if (!isFiniteNonNegative(time)) {
    throw new Error("seek 时间点须为非负秒数或 mm:ss / hh:mm:ss");
  }
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0 && time > duration) {
    throw new Error(`目标时间 ${formatPlayerClock(time)} 超出视频总时长 ${formatPlayerClock(duration)}`);
  }
  return time;
}

function parseFiniteNum(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function parseControlVideoPlayerArgs(
  rawArguments: string,
  options: ParseControlVideoPlayerOptions = {}
): VideoPlayerControlCommand {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(rawArguments ?? ""));
  } catch {
    throw new Error("参数必须是合法 JSON 对象");
  }
  if (!isPlainRecord(parsed)) {
    throw new Error("参数必须是合法 JSON 对象");
  }

  const rawAction = String(parsed.action ?? "").trim();
  const action = ACTION_ALIASES[rawAction];
  if (!action) {
    throw new Error(`不支持的播放器动作「${rawAction}」`);
  }
  const duration =
    typeof options.duration === "number" && Number.isFinite(options.duration) && options.duration > 0
      ? options.duration
      : undefined;

  if (action === "play" || action === "pause" || action === "clear_ab_loop") {
    return { action };
  }
  if (action === "seek") {
    const time = parsePlayerTimestamp(parsed.time ?? parsed.seconds ?? parsed.targetTime);
    if (time === null) throw new Error("seek 缺少有效时间点 time");
    return { action: "seek", time: validateSeekTime(time, duration) };
  }
  if (action === "rate") {
    const num = parseFiniteNum(parsed.rate ?? parsed.playbackRate ?? parsed.speed);
    if (num === null) {
      const { min, max } = getSitePlaybackRateBounds(options.site);
      throw new Error(`rate 须为 ${min} 到 ${max} 之间的数值`);
    }
    return { action: "rate", rate: validatePlaybackRateForSite(num, options.site) };
  }
  if (action === "volume") {
    const hasVol = parsed.volume !== undefined;
    const hasMuted = parsed.muted !== undefined;
    if (!hasVol && !hasMuted) throw new Error("volume 需提供 volume（0–100）或 muted");
    let volume: number | undefined;
    if (hasVol) {
      const num = parseFiniteNum(parsed.volume);
      if (num === null || num < 0 || num > 100) throw new Error("volume 须在 0 到 100 之间");
      volume = Math.round(num);
    }
    if (hasMuted && typeof parsed.muted !== "boolean") throw new Error("muted 须为布尔值");
    return {
      action: "volume",
      ...(volume !== undefined ? { volume } : {}),
      ...(typeof parsed.muted === "boolean" ? { muted: parsed.muted } : {})
    };
  }
  const from = parsePlayerTimestamp(parsed.from ?? parsed.start);
  const to = parsePlayerTimestamp(parsed.to ?? parsed.end);
  if (from === null || to === null) throw new Error("ab_loop 缺少有效起止时间 from / to");
  const validated = validateAbLoopRange(from, to, duration);
  const label = typeof parsed.label === "string" ? parsed.label.trim().slice(0, MAX_AB_LOOP_LABEL_CHARS) : "";
  return { action: "ab_loop", from: validated.from, to: validated.to, ...(label ? { label } : {}) };
}

export function formatPlayerCommandSummary(command: VideoPlayerControlCommand): string {
  switch (command.action) {
    case "seek":
      return `跳播至 ${formatPlayerClock(command.time)}`;
    case "play":
      return "继续播放";
    case "pause":
      return "暂停播放";
    case "rate":
      return `倍速 ${formatPlayerRate(command.rate)}`;
    case "volume":
      if (command.muted === true) return command.volume !== undefined ? `静音（${command.volume}%）` : "静音";
      if (command.volume !== undefined) return `音量 ${command.volume}%`;
      return "取消静音";
    case "ab_loop":
      return `AB 复读 ${formatPlayerRangeLabel(command.from, command.to)}`;
    case "clear_ab_loop":
      return "退出 AB 复读";
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

export function isVideoPlayerControlCommand(value: unknown): value is VideoPlayerControlCommand {
  if (!isPlainRecord(value) || typeof value.action !== "string" || !VALID_ACTIONS.has(value.action)) {
    return false;
  }
  if (value.action === "seek") return isFiniteNonNegative(value.time);
  if (value.action === "rate") return typeof value.rate === "number" && Number.isFinite(value.rate) && value.rate > 0;
  if (value.action === "volume") {
    return (
      (value.volume !== undefined || value.muted !== undefined) &&
      (value.volume === undefined || (isFiniteNonNegative(value.volume) && value.volume <= 100)) &&
      (value.muted === undefined || typeof value.muted === "boolean")
    );
  }
  if (value.action === "ab_loop") {
    return isFiniteNonNegative(value.from) && isFiniteNonNegative(value.to) && value.to > value.from;
  }
  return true;
}

export function isVideoPlayerControlResult(value: unknown): value is VideoPlayerControlResult {
  if (!isPlainRecord(value) || typeof value.ok !== "boolean") return false;
  if (!value.ok) {
    return typeof value.error === "string" && (value.action === undefined || VALID_ACTIONS.has(String(value.action)));
  }
  const s = value.state;
  return (
    typeof value.action === "string" &&
    VALID_ACTIONS.has(value.action) &&
    typeof value.message === "string" &&
    typeof value.summary === "string" &&
    isPlainRecord(s) &&
    isFiniteNonNegative(s.currentTime) &&
    typeof s.paused === "boolean" &&
    typeof s.playbackRate === "number" &&
    typeof s.volume === "number" &&
    typeof s.muted === "boolean" &&
    (s.abLoop === null || (isPlainRecord(s.abLoop) && isFiniteNonNegative(s.abLoop.from) && isFiniteNonNegative(s.abLoop.to)))
  );
}
