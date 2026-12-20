import { ensureRunActive, makeStaleRunError } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import type { SubtitleBodyItem, SubtitleTrack } from "@biliscript/core/shared/video-dto";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { inferSubtitleLangFromItems } from "@biliscript/core/subtitle/selection";
import { buildSubtitleSourceKey, isLocalSubtitleOrigin, localSourcePrefix, localTrackPrefix, type LocalSubtitleOrigin } from "@biliscript/core/subtitle/source-key";
import { clipState, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { loadRawSubtitleTrack, saveRawSubtitleTrack, type SubtitlePageRecord } from "../subtitle/cache.js";
import { acceptSubtitle } from "../subtitle/commit.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { supportsLocalTracks, supportsOcr } from "./protocol.js";

function localTrack(origin: LocalSubtitleOrigin, revision: string, lan: string): SubtitleTrack {
  const lanDoc = origin === "ocr" ? "画面字幕" : "本地 SRT";
  return { id: localTrackPrefix(origin) + revision, lan, lanDoc, subtitleUrl: "", origin, source: origin };
}

export function cachedLocalTracks(page: SubtitlePageRecord | null): SubtitleTrack[] {
  if (!page) return [];
  const tracks: SubtitleTrack[] = [];
  for (const { kind, trackKey, items, lang } of Object.values(page.rawTracks)) {
    if (!isLocalSubtitleOrigin(kind) || !trackKey.startsWith(localSourcePrefix(kind))) continue;
    if (kind === "ocr" && !supportsOcr(clipState.site)) continue;
    const check = validateSubtitleByDuration(items, clipState.videoDuration);
    if (!check.ok && check.reason !== "too-short") continue;
    tracks.push(localTrack(kind, trackKey.slice(localSourcePrefix(kind).length), lang || "und"));
  }
  return tracks;
}

export async function rememberSelectedTrack(runId: number): Promise<void> {
  if (!supportsLocalTracks(clipState) || clipState.fetchRunId !== runId || clipState.subtitleFetchState !== "ready") return;
  const { bvid, cid, selectedSubtitleId } = clipState;
  if (!selectedSubtitleId) return;
  try {
    await resolveActiveSubtitleStore().rememberTrack(bvid, cid, selectedSubtitleId);
  } catch (error) {
    logWarn("[BILISCRIPT] 保存字幕轨偏好失败", error);
  }
}

async function selectLocalTrack(track: SubtitleTrack, body: SubtitleBodyItem[], runId: number): Promise<void> {
  ensureRunActive(runId, clipState.fetchRunId);
  const ready = clipState.subtitleFetchState === "ready";
  if (ready && clipState.selectedSubtitleId !== track.id) {
    await triggerSubtitleSessionBoundary("source-track-switch");
    ensureRunActive(runId, clipState.fetchRunId);
  }
  await acceptSubtitle({
    body,
    selectedSubtitleId: track.id,
    selectedSubtitleUrl: "",
    selectedSubtitleLang: track.lanDoc || track.lan,
    skipHotComments: ready,
    runId
  });
}

export async function loadLocalTrack(track: SubtitleTrack, runId: number): Promise<void> {
  ensureRunActive(runId, clipState.fetchRunId);
  const body = await loadRawSubtitleTrack({
    bvid: clipState.bvid,
    cid: clipState.cid,
    trackKey: buildSubtitleSourceKey(track.id, "", track.lan)
  });
  ensureRunActive(runId, clipState.fetchRunId);
  if (!body?.length) throw new Error("本地字幕缓存已失效，请重新导入或识别。");
  await selectLocalTrack(track, body, runId);
}

export async function saveLocalTrack(args: {
  origin: LocalSubtitleOrigin;
  bvid: string;
  cid: string;
  body: SubtitleBodyItem[];
  select: boolean;
  remember: boolean;
}): Promise<void> {
  const { bvid, cid, body, origin } = args;
  if (!supportsLocalTracks(clipState) || bvid !== clipState.bvid || cid !== clipState.cid) throw makeStaleRunError();
  if (origin === "ocr" && !supportsOcr(clipState.site)) throw makeStaleRunError();
  if (!body.length || body.some((line) => !line.content.trim() || !(line.to > line.from))) {
    throw new Error("字幕内容或时间轴无效，请检查后重试。");
  }
  const runId = clipState.fetchRunId;
  const revision = fnv1a32(JSON.stringify(body.map(({ from, to, content }) => [from, to, content])));
  const lan = origin === "ocr" ? "zh" : inferSubtitleLangFromItems(body) || "und";
  const track = localTrack(origin, revision.toString(36), lan);
  const result = await saveRawSubtitleTrack({
    bvid,
    cid,
    trackKey: buildSubtitleSourceKey(track.id, "", track.lan),
    lang: track.lan,
    kind: origin,
    items: body
  });
  if (!result.ok) throw new Error("本地字幕保存失败，请检查本机存储空间后重试。", { cause: result.error });
  ensureRunActive(runId, clipState.fetchRunId);
  const tracks = clipState.subtitles;
  const others = tracks.filter((item) => item.origin !== origin && item.origin !== "asr");
  const asr = tracks.filter((item) => item.origin === "asr");
  clipState.setSubtitles([...others, track, ...asr]);
  if (!args.select) {
    notifyReaderPresenter({ kind: "rerender" });
    return;
  }
  await selectLocalTrack(track, body, runId);
  if (args.remember) await rememberSelectedTrack(runId);
}
