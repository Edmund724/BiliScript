import type { AiContext } from "@biliscript/core/ai/types";
import { buildBiliJsonRequest } from "@biliscript/core/bilibili/gateway-core";
import {
  classifyBiliMediaUrlPriority,
  prioritizeDashAudioCandidateUrls
} from "@biliscript/core/bilibili/media-cdn";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { isBiliStorageId, isCid } from "@biliscript/core/shared/brand";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";

function playurl({ bvid, cid, aid }: AiContext) {
  if (!isBiliStorageId(bvid) || !isCid(cid)) throw new MediaNotice("未找到视频或分 P，请重新打开视频。");
  const episode = decodeBiliEpisodeStorageKey(bvid);
  const params = new URLSearchParams({ cid, fnval: "16" });
  let path = "x/player/playurl";
  if (!episode) {
    params.set("bvid", bvid);
  } else {
    params.set("ep_id", episode.epId);
    path = "pgc/player/web/playurl";
    if (episode.kind === "cheese") {
      if (!aid) throw new MediaNotice("缺少课程编号，请重新打开课程。");
      path = "pugv/player/web/playurl";
      params.set("avid", aid);
    }
  }
  return `https://api.bilibili.com/${path}?${params}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class MediaNotice extends Error {}

type MediaKind = "video" | "audio";

function videoPriority(track: Record<string, unknown>) {
  const height = Number(track.height) || 0;
  const avc = Number(track.codecid) === 7 || /^avc/i.test(String(track.codecs));
  return (avc ? 0 : 2000) + Math.abs(height - 720);
}

function mediaUrls(value: unknown, kind: MediaKind, label: string): string[] {
  if (!isRecord(value) || value.code !== 0) {
    throw new MediaNotice(`无法获取 B 站${label}，请确认视频可正常播放后重试。`);
  }
  const data = value.data ?? value.result;
  const info = isRecord(data) && isRecord(data.video_info) ? data.video_info : data;
  if ([value, data, info].some(item => isRecord(item) && (item.is_preview === true || Number(item.is_preview) === 1))) {
    throw new MediaNotice(`当前视频仅提供试看${label}，请取得完整播放权限后重试。`);
  }
  const dash = isRecord(info) ? info.dash : undefined;
  const tracks: unknown[] = isRecord(dash) && Array.isArray(dash[kind]) ? dash[kind] : [];
  const candidates = tracks.filter(isRecord);
  const ordered = kind === "video"
    ? candidates.filter(track => !(Number(track.height) > 1920 || Number(track.width) > 1920))
      .sort((a, b) => videoPriority(a) - videoPriority(b))
    : candidates.sort((a, b) => Number(b.id === 30216) - Number(a.id === 30216)
      || (Number(a.bandwidth) || Infinity) - (Number(b.bandwidth) || Infinity));
  const urls = ordered
    .flatMap(track => prioritizeDashAudioCandidateUrls(track, { excludeP2p: true }))
    .filter(url => /^https:\/\//i.test(url) && classifyBiliMediaUrlPriority(url) <= 2);
  if (!urls.length) throw new MediaNotice(`该视频没有可用的 B 站 DASH ${label}，请稍后重试。`);
  return [...new Set(urls)];
}

export async function getMediaUrls(clip: AiContext, http: HttpStreamPort, signal: AbortSignal, kind: MediaKind) {
  const label = kind === "audio" ? "音轨" : "视频轨";
  const response = await http.request({
    ...buildBiliJsonRequest(playurl(clip)),
    ...(clip.url ? { referrer: clip.url } : {}),
    signal
  });
  if (!response.ok) {
    await response.cancel();
    throw new MediaNotice(`B 站${label}请求失败，HTTP ${response.status}，请稍后重试。`);
  }
  return mediaUrls(await response.json(), kind, label);
}
