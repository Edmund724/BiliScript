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
  if (!isBiliStorageId(bvid) || !isCid(cid)) throw new Error("未找到视频或分 P，请重新打开视频。");
  const episode = decodeBiliEpisodeStorageKey(bvid);
  const params = new URLSearchParams({ cid, fnval: "16" });
  let path = "x/player/playurl";
  if (!episode) {
    params.set("bvid", bvid);
  } else {
    params.set("ep_id", episode.epId);
    path = "pgc/player/web/playurl";
    if (episode.kind === "cheese") {
      if (!aid) throw new Error("缺少课程编号，请重新打开课程。");
      path = "pugv/player/web/playurl";
      params.set("avid", aid);
    }
  }
  return `https://api.bilibili.com/${path}?${params}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function audioUrls(value: unknown): string[] {
  if (!isRecord(value) || value.code !== 0) {
    throw new Error("无法获取 B 站音轨，请确认视频可正常播放后重试。");
  }
  const data = value.data ?? value.result;
  const info = isRecord(data) && isRecord(data.video_info) ? data.video_info : data;
  if ([value, data, info].some(item => isRecord(item) && (item.is_preview === true || Number(item.is_preview) === 1))) {
    throw new Error("当前视频仅提供试看音轨，请取得完整播放权限后再转写。");
  }
  const dash = isRecord(info) ? info.dash : undefined;
  const tracks: unknown[] = isRecord(dash) && Array.isArray(dash.audio) ? dash.audio : [];
  const urls = tracks.filter(isRecord)
    .sort((a, b) => Number(b.id === 30216) - Number(a.id === 30216)
      || (Number(a.bandwidth) || Infinity) - (Number(b.bandwidth) || Infinity))
    .flatMap(track => prioritizeDashAudioCandidateUrls(track, { excludeP2p: true }))
    .filter(url => /^https:\/\//i.test(url) && classifyBiliMediaUrlPriority(url) <= 2);
  if (!urls.length) throw new Error("该视频没有可用的 B 站 DASH 音轨，请稍后重试。");
  return [...new Set(urls)];
}

export async function getAudioUrls(clip: AiContext, http: HttpStreamPort, signal: AbortSignal) {
  const response = await http.request({
    ...buildBiliJsonRequest(playurl(clip)),
    ...(clip.url ? { referrer: clip.url } : {}),
    signal
  });
  if (!response.ok) {
    await response.cancel();
    throw new Error(`B 站音轨请求失败，HTTP ${response.status}，请稍后重试。`);
  }
  return audioUrls(await response.json());
}
