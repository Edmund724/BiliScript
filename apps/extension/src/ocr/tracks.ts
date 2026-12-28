import { ensureRunActive, makeStaleRunError } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/offline-asr-model";
import type { SubtitleBodyItem, SubtitleTrack } from "@biliscript/core/shared/video-dto";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { inferSubtitleLangFromItems } from "@biliscript/core/subtitle/selection";
import { resolveSubtitleLangLabel } from "@biliscript/core/subtitle/labels";
import { buildSubtitleSourceKey, isLocalSubtitleOrigin, localSourcePrefix, localTrackPrefix, subtitleSourceKey, type LocalSubtitleOrigin } from "@biliscript/core/subtitle/source-key";
import { clipState, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { getSubtitlePageCacheRecord, loadRawSubtitleTrack, saveRawSubtitleTrack, type SubtitlePageRecord } from "../subtitle/cache.js";
import { loadAsrProviderList } from "../asr/asr-setup.js";
import { acceptSubtitle } from "../subtitle/commit.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { isReviewLines, supportsLocalSubtitleStorage } from "./protocol.js";

function localTrackLabel(origin: LocalSubtitleOrigin, lan: string): string {
  if (origin === "manual") {
    const langLabel = resolveSubtitleLangLabel(lan);
    return langLabel ? `本地校对（${langLabel}）` : "本地校对";
  }
  return { ocr: "画面字幕", srt: "本地 SRT", fusion: "画面＋语音" }[origin];
}

function localTrack(origin: LocalSubtitleOrigin, revision: string, lan: string): SubtitleTrack {
  return { id: localTrackPrefix(origin) + revision, lan, lanDoc: localTrackLabel(origin, lan), subtitleUrl: "", origin, source: origin };
}

export function cachedLocalTracks(page: SubtitlePageRecord | null): SubtitleTrack[] {
  if (!page) return [];
  const tracks: SubtitleTrack[] = [];
  for (const { kind, trackKey, items, lang } of Object.values(page.rawTracks)) {
    if (!isLocalSubtitleOrigin(kind) || !trackKey.startsWith(localSourcePrefix(kind))) continue;
    const check = validateSubtitleByDuration(items, clipState.videoDuration);
    if (!check.ok && check.reason !== "too-short") continue;
    tracks.push(localTrack(kind, trackKey.slice(localSourcePrefix(kind).length), lang || "und"));
  }
  return tracks;
}

export async function readLocalSpeech(bvid: string, cid: string, duration: number) {
  const providers = (await loadAsrProviderList()).filter(p =>
    p.type === "builtin-offline" && p.model === BUILTIN_OFFLINE_ASR_MODEL_ID);
  if (!providers.length) return;
  const page = await getSubtitlePageCacheRecord(bvid, cid, "bilibili");
  if (!page) return;
  for (const provider of providers) {
    for (const lang of ["auto", "zh"]) {
      const key = subtitleSourceKey({ kind: "asr", providerId: provider.id, model: provider.model, lang });
      const cached = page.rawTracks[key];
      if (cached?.kind !== "asr" || !validateSubtitleByDuration(cached.items, duration).ok) continue;
      if (isReviewLines(cached.items, duration)) return cached.items;
    }
  }
  return undefined;
}

export async function rememberSelectedTrack(runId: number): Promise<void> {
  if (!supportsLocalSubtitleStorage(clipState) || clipState.fetchRunId !== runId || clipState.subtitleFetchState !== "ready") return;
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
    site: clipState.site,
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
  edited?: boolean;
  sourceKey?: string;
  lang?: string;
}): Promise<void> {
  const { bvid, cid, body, origin } = args;
  if (!supportsLocalSubtitleStorage(clipState) || bvid !== clipState.bvid || cid !== clipState.cid) throw makeStaleRunError();
  if (!body.length || body.some((line) => !line.content.trim() || !(line.to > line.from))) {
    throw new Error("字幕内容或时间轴无效，请检查后重试。");
  }
  const { fetchRunId: runId, selectedSubtitleId } = clipState;
  const digest = fnv1a32(JSON.stringify(origin === "fusion" ? body : body.map(({ from, to, content }) => [from, to, content]))).toString(36);
  let revision = digest;
  if (origin === "fusion") {
    const prefix = localTrackPrefix("fusion");
    const source = selectedSubtitleId.startsWith(prefix)
      ? selectedSubtitleId.slice(prefix.length, selectedSubtitleId.lastIndexOf("-"))
      : ["v1", selectedSubtitleId, BUILTIN_OFFLINE_ASR_MODEL_ID].join("-");
    revision = source + "-" + digest;
  }
  if (origin === "manual") {
    const prefix = localTrackPrefix("manual");
    const existing = selectedSubtitleId.startsWith(prefix)
      ? selectedSubtitleId.slice(prefix.length, selectedSubtitleId.lastIndexOf("-"))
      : "";
    const sourceHash = args.sourceKey
      ? fnv1a32(args.sourceKey).toString(36)
      : existing || fnv1a32(selectedSubtitleId).toString(36);
    revision = sourceHash + "-" + digest;
  }
  const inferred = inferSubtitleLangFromItems(body);
  const lan = origin === "srt" || origin === "manual" ? inferred || args.lang || "und" : "zh";
  const track = localTrack(origin, revision, lan);
  const result = await saveRawSubtitleTrack({
    site: clipState.site,
    bvid,
    cid,
    trackKey: buildSubtitleSourceKey(track.id, "", track.lan),
    lang: track.lan,
    kind: origin,
    ...(args.edited ? { edited: true } : {}),
    items: body
  });
  if (!result.ok) throw new Error("本地字幕保存失败，请检查本机存储空间后重试。", { cause: result.error });
  ensureRunActive(runId, clipState.fetchRunId);
  const tracks = clipState.subtitles;
  const manualPrefix = origin === "manual" ? localTrackPrefix("manual") + revision.slice(0, revision.lastIndexOf("-") + 1) : "";
  const others = tracks.filter((item) => {
    if (item.origin === "asr") return false;
    if (item.origin !== origin) return true;
    return origin === "manual" && !item.id.startsWith(manualPrefix);
  });
  const asr = tracks.filter((item) => item.origin === "asr");
  clipState.setSubtitles([...others, track, ...asr]);
  if (!args.select || selectedSubtitleId !== clipState.selectedSubtitleId) {
    notifyReaderPresenter({ kind: "rerender" });
    return;
  }
  await selectLocalTrack(track, body, runId);
  if (args.remember) await rememberSelectedTrack(runId);
}
