import { contentFetchJson } from "../bilibili/content-transport.js";
import type { JsonTransport } from "../bilibili/gateway-core.js";
import {
  classifyBiliMediaUrlPriority,
  extractMediaHost,
  prioritizeBiliMediaUrls
} from "../bilibili/media-cdn.js";

const NO_AUDIO_MESSAGE = "该视频没有可用音轨，无法语音识别";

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

export function buildPlayurlUrl(bvid: string, cid: string): string {
  return (
    "https://api.bilibili.com/x/player/playurl" +
    `?bvid=${encodeURIComponent(bvid)}` +
    `&cid=${encodeURIComponent(cid)}` +
    "&fnval=16"
  );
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

export async function getSourceAudioUrl(
  { bvid, cid }: { bvid: string; cid: string },
  transport: JsonTransport = contentFetchJson
): Promise<AudioSource> {
  const payload: unknown = await transport(buildPlayurlUrl(bvid, cid));
  if (!isPlainObject(payload) || payload.code !== 0) {
    const message = isPlainObject(payload) && typeof payload.message === "string" ? payload.message : "";
    throw new Error(message || "无法获取音频流地址");
  }
  const dash = isPlainObject(payload.data) ? parseDashData(payload.data.dash) : null;
  return selectAudioTrack(dash);
}
