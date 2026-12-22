import { parseBvid } from "@biliscript/core/shared/brand";
import { decodeBiliEpisodeStorageKey, type BiliContentKind } from "@biliscript/reader/shared/site";
import { contentFetchJson } from "../bilibili/content-transport.js";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import {
  classifyBiliMediaUrlPriority,
  extractMediaHost,
  prioritizeBiliMediaUrls
} from "@biliscript/core/bilibili/media-cdn";

const NO_AUDIO_MESSAGE = "该视频没有可用音轨，无法语音识别";
const REGION_LIMIT_RE = /地区|区域|area|region/i;
const PAID_OR_VIP_RE = /大会员|付费|购买|权限|试看|vip|pay/i;
const PREVIEW_DURATION_MIN_EXPECTED_SEC = 120;
const PREVIEW_DURATION_RATIO_THRESHOLD = 0.5;

interface DashAudioTrack {
  baseUrl?: string;
  base_url?: string;
  backupUrl?: string[];
  backup_url?: string[];
  bandwidth?: number;
}

interface DashData {
  audio?: DashAudioTrack[] | null;
}

export interface AudioSource {
  url: string | undefined;
  backupUrls: string[];
}

export type PlayurlRestrictionReason = "vip-or-paid-required" | "preview-only" | "region-limited";

export type PlayurlRestrictedNoSubtitleReason =
  | "bili-vip-required"
  | "bili-preview-only"
  | "bili-region-limited";

export type PlayurlAccessDecision =
  | { status: "full"; audioUrls: readonly string[]; audioSource: AudioSource }
  | { status: "restricted"; reason: PlayurlRestrictionReason; message: string };

export interface PlayurlTarget {
  bvid?: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
}

export interface BuildPlayurlOptions {
  fnval?: number;
  qn?: number;
}

export function noSubtitleReasonFromPlayurlRestriction(
  reason: PlayurlRestrictionReason
): PlayurlRestrictedNoSubtitleReason {
  switch (reason) {
    case "vip-or-paid-required":
      return "bili-vip-required";
    case "preview-only":
      return "bili-preview-only";
    case "region-limited":
      return "bili-region-limited";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

export class PlayurlRestrictedError extends Error {
  readonly reason: PlayurlRestrictionReason;
  readonly noSubtitleReason: PlayurlRestrictedNoSubtitleReason;

  constructor(reason: PlayurlRestrictionReason, message: string) {
    super(message);
    this.name = "PlayurlRestrictedError";
    this.reason = reason;
    this.noSubtitleReason = noSubtitleReasonFromPlayurlRestriction(reason);
  }
}

export function isPlayurlRestrictedError(error: unknown): error is PlayurlRestrictedError {
  return (
    error instanceof PlayurlRestrictedError ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "PlayurlRestrictedError" &&
      "reason" in error &&
      (error.reason === "vip-or-paid-required" ||
        error.reason === "preview-only" ||
        error.reason === "region-limited"))
  );
}

function collectTrackUrls(track: DashAudioTrack | null | undefined): string[] {
  if (!track) {
    return [];
  }
  return prioritizeBiliMediaUrls([
    track.baseUrl,
    track.base_url,
    ...(Array.isArray(track.backupUrl) ? track.backupUrl : []),
    ...(Array.isArray(track.backup_url) ? track.backup_url : [])
  ]);
}

export function selectAudioTrack(dashData: DashData | null | undefined): AudioSource {
  const audio = dashData?.audio;
  if (!Array.isArray(audio) || audio.length === 0) {
    throw new Error(NO_AUDIO_MESSAGE);
  }
  const sortedTracks = audio
    .map((track, index) => ({ track, index, bandwidth: Number(track?.bandwidth) || 0 }))
    .sort((a, b) => a.bandwidth - b.bandwidth || a.index - b.index);

  const primaryUrls = collectTrackUrls(sortedTracks[0]?.track);
  const seenUrls = new Set(primaryUrls);
  const seenHosts = new Set(primaryUrls.map(extractMediaHost).filter(Boolean));
  const extraFallbackUrls: string[] = [];

  for (let i = 1; i < sortedTracks.length; i += 1) {
    for (const candidate of collectTrackUrls(sortedTracks[i]?.track)) {
      if (classifyBiliMediaUrlPriority(candidate) !== 0 || seenUrls.has(candidate)) {
        continue;
      }
      const host = extractMediaHost(candidate);
      if (host && seenHosts.has(host)) {
        continue;
      }
      seenUrls.add(candidate);
      if (host) {
        seenHosts.add(host);
      }
      extraFallbackUrls.push(candidate);
    }
  }

  const allUrls = [...primaryUrls, ...extraFallbackUrls];
  return {
    url: allUrls[0],
    backupUrls: allUrls.slice(1)
  };
}

function resolveEffectivePlayurlTarget(target: PlayurlTarget): {
  contentKind: BiliContentKind;
  rawBvid: string;
  realBvid: string;
  aid: string;
  epId: string;
  cid: string;
} {
  const rawBvid = String(target.bvid ?? "").trim();
  const decodedEpisode = decodeBiliEpisodeStorageKey(rawBvid);
  const contentKind: BiliContentKind =
    target.contentKind === "bangumi" || target.contentKind === "cheese"
      ? target.contentKind
      : decodedEpisode
        ? decodedEpisode.kind
        : "ugc";
  const realBvid = parseBvid(rawBvid) ?? "";
  const epId = String(target.epId ?? "").trim() || decodedEpisode?.epId || "";
  const aid = String(target.aid ?? "").trim();
  const cid = String(target.cid ?? "").trim();
  return { contentKind, rawBvid, realBvid, aid, epId, cid };
}

export function buildPlayurlUrlForTarget(
  target: PlayurlTarget,
  options: BuildPlayurlOptions = {}
): string {
  const resolved = resolveEffectivePlayurlTarget(target);
  const fnval = options.fnval ?? 16;
  const qnPart = options.qn !== undefined ? `&qn=${encodeURIComponent(String(options.qn))}` : "";
  const cidPart = `cid=${encodeURIComponent(resolved.cid)}`;
  const fnvalPart = `&fnval=${encodeURIComponent(String(fnval))}`;

  switch (resolved.contentKind) {
    case "bangumi":
      return (
        "https://api.bilibili.com/pgc/player/web/playurl" +
        `?ep_id=${encodeURIComponent(resolved.epId)}` +
        `&${cidPart}` +
        qnPart +
        fnvalPart
      );
    case "cheese":
      return (
        "https://api.bilibili.com/pugv/player/web/playurl" +
        `?avid=${encodeURIComponent(resolved.aid)}` +
        `&${cidPart}` +
        `&ep_id=${encodeURIComponent(resolved.epId)}` +
        qnPart +
        fnvalPart
      );
    case "ugc":
      if (resolved.realBvid || resolved.rawBvid) {
        return (
          "https://api.bilibili.com/x/player/playurl" +
          `?bvid=${encodeURIComponent(resolved.realBvid || resolved.rawBvid)}` +
          `&${cidPart}` +
          qnPart +
          fnvalPart
        );
      }
      if (resolved.aid) {
        return (
          "https://api.bilibili.com/x/player/playurl" +
          `?avid=${encodeURIComponent(resolved.aid)}` +
          `&${cidPart}` +
          qnPart +
          fnvalPart
        );
      }
      return (
        "https://api.bilibili.com/x/player/playurl" +
        `?bvid=&${cidPart}` +
        qnPart +
        fnvalPart
      );
    default: {
      const _exhaustive: never = resolved.contentKind;
      return _exhaustive;
    }
  }
}

export function buildPlayurlUrl(bvid: string, cid: string): string {
  return buildPlayurlUrlForTarget({ bvid, cid });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((item): item is string => typeof item === "string");
}

function parseDashData(value: unknown): DashData | null {
  if (!isPlainObject(value) || !Array.isArray(value.audio)) {
    return null;
  }
  const audio: DashAudioTrack[] = [];
  for (const item of value.audio) {
    if (!isPlainObject(item)) {
      continue;
    }
    const backupUrl = parseStringArray(item.backupUrl);
    const backup_url = parseStringArray(item.backup_url);
    audio.push({
      ...(typeof item.baseUrl === "string" ? { baseUrl: item.baseUrl } : {}),
      ...(typeof item.base_url === "string" ? { base_url: item.base_url } : {}),
      ...(backupUrl !== undefined ? { backupUrl } : {}),
      ...(backup_url !== undefined ? { backup_url } : {}),
      ...(typeof item.bandwidth === "number" ? { bandwidth: item.bandwidth } : {})
    });
  }
  return { audio };
}

function isPreviewFlagTrue(record: Record<string, unknown> | null): boolean {
  if (!record) {
    return false;
  }
  return record.is_preview === 1 || record.is_preview === true || record.is_preview === "1";
}

function extractStreamDurationSec(
  container: Record<string, unknown> | null,
  videoInfo: Record<string, unknown> | null,
  dashRaw: unknown
): number {
  const dashDuration = isPlainObject(dashRaw) ? Number(dashRaw.duration || 0) : 0;
  if (Number.isFinite(dashDuration) && dashDuration > 0) {
    return dashDuration;
  }
  const timelengthMs = Number(container?.timelength ?? videoInfo?.timelength ?? 0);
  if (Number.isFinite(timelengthMs) && timelengthMs > 0) {
    return timelengthMs / 1000;
  }
  return 0;
}

export function evaluatePlayurlAccess(
  payload: unknown,
  target: PlayurlTarget
): PlayurlAccessDecision {
  const resolved = resolveEffectivePlayurlTarget(target);
  if (!isPlainObject(payload)) {
    throw new Error("无法获取音频流地址");
  }

  const rawMessage = typeof payload.message === "string" ? payload.message.trim() : "";
  if (payload.code !== 0) {
    const code = Number(payload.code);
    if (code === -10403) {
      if (REGION_LIMIT_RE.test(rawMessage)) {
        return {
          status: "restricted",
          reason: "region-limited",
          message: rawMessage || "当前剧集受版权地区限制，无法获取音轨"
        };
      }
      return {
        status: "restricted",
        reason: "vip-or-paid-required",
        message: rawMessage || "当前剧集或课程需开通大会员或购买后才能获取完整音轨"
      };
    }
    if (code === -404 && resolved.contentKind === "cheese") {
      return {
        status: "restricted",
        reason: "vip-or-paid-required",
        message: rawMessage || "当前课程需购买后才能获取完整音轨"
      };
    }
    if (resolved.contentKind === "bangumi" || resolved.contentKind === "cheese") {
      if (REGION_LIMIT_RE.test(rawMessage)) {
        return {
          status: "restricted",
          reason: "region-limited",
          message: rawMessage
        };
      }
      if (PAID_OR_VIP_RE.test(rawMessage)) {
        return {
          status: "restricted",
          reason: "vip-or-paid-required",
          message: rawMessage
        };
      }
    }
    throw new Error(rawMessage || "无法获取音频流地址");
  }

  const container =
    resolved.contentKind === "bangumi"
      ? (isPlainObject(payload.result) ? payload.result : isPlainObject(payload.data) ? payload.data : null)
      : (isPlainObject(payload.data) ? payload.data : isPlainObject(payload.result) ? payload.result : null);
  const videoInfo = isPlainObject(container?.video_info) ? container.video_info : null;

  if (isPreviewFlagTrue(payload) || isPreviewFlagTrue(container) || isPreviewFlagTrue(videoInfo)) {
    return {
      status: "restricted",
      reason: "preview-only",
      message: "当前剧集/课程处于试看状态，无法完整转写"
    };
  }

  const dashRaw = container?.dash ?? videoInfo?.dash;
  const dash = parseDashData(dashRaw);
  if (!dash || !Array.isArray(dash.audio) || dash.audio.length === 0) {
    if (target.isPreviewHint) {
      return {
        status: "restricted",
        reason: "preview-only",
        message: "当前剧集/课程处于试看状态，无法完整转写"
      };
    }
    if (
      container?.has_paid === false ||
      container?.need_vip === true ||
      container?.pay_status === 0
    ) {
      return {
        status: "restricted",
        reason: "vip-or-paid-required",
        message: "当前剧集或课程需开通大会员或购买后才能获取完整音轨"
      };
    }
    throw new Error(NO_AUDIO_MESSAGE);
  }

  const expectedDurationSec = Number(target.expectedDurationSec || 0);
  const streamDurationSec = extractStreamDurationSec(container, videoInfo, dashRaw);
  if (
    target.isPreviewHint &&
    Number.isFinite(expectedDurationSec) &&
    expectedDurationSec >= PREVIEW_DURATION_MIN_EXPECTED_SEC &&
    streamDurationSec > 0 &&
    streamDurationSec / expectedDurationSec < PREVIEW_DURATION_RATIO_THRESHOLD
  ) {
    return {
      status: "restricted",
      reason: "preview-only",
      message: "当前音轨为试看截断流，已中止语音转写以避免污染字幕缓存"
    };
  }

  const audioSource = selectAudioTrack(dash);
  const audioUrls = [audioSource.url, ...audioSource.backupUrls].filter(
    (item): item is string => Boolean(item)
  );
  return {
    status: "full",
    audioUrls,
    audioSource
  };
}

export async function getSourceAudioUrl(
  target: PlayurlTarget,
  transport: JsonTransport = contentFetchJson
): Promise<AudioSource> {
  const payload: unknown = await transport(buildPlayurlUrlForTarget(target));
  const decision = evaluatePlayurlAccess(payload, target);
  if (decision.status === "restricted") {
    throw new PlayurlRestrictedError(decision.reason, decision.message);
  }
  return decision.audioSource;
}

export async function resolveBiliAudio(target: PlayurlTarget, transport?: JsonTransport): Promise<AudioSource> {
  const bridge = transport ? null : getSidePanelBridgeRuntime();
  if (!bridge) return getSourceAudioUrl(target, transport);
  const resolved = await bridge.resolveAudioSource(target);
  if (!resolved || resolved.site !== "bilibili") throw new Error("无法通过侧边栏桥接解析当前视频音轨。");
  if (resolved.status === "restricted") throw new PlayurlRestrictedError(resolved.reason, resolved.message);
  return { url: resolved.url, backupUrls: [...resolved.backupUrls] };
}
