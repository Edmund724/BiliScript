import { ensureRunActive, makeStaleRunError } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import type { SubtitleBodyItem, SubtitleTrack } from "@biliscript/core/shared/video-dto";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { buildSubtitleSourceKey, OCR_SOURCE_KEY_PREFIX, OCR_TRACK_ID_PREFIX } from "@biliscript/core/subtitle/source-key";
import { clipState, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { loadRawSubtitleTrack, saveRawSubtitleTrack, type SubtitlePageRecord } from "../subtitle/cache.js";
import { acceptSubtitle } from "../subtitle/commit.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { supportsOcr } from "./protocol.js";

export function supportsOcrTracks(): boolean {
  return supportsOcr(clipState.site) && clipState.contentKind === "ugc" && !clipState.isPreview;
}

function ocrTrack(id: string): SubtitleTrack {
  return { id, lan: "zh", lanDoc: "画面字幕", subtitleUrl: "", origin: "ocr", source: "ocr" };
}

export function cachedOcrTrack(page: SubtitlePageRecord | null): SubtitleTrack | null {
  if (!page) return null;
  const record = Object.values(page.rawTracks).find((row) => row.kind === "ocr" && row.trackKey.startsWith(OCR_SOURCE_KEY_PREFIX));
  if (!record || !validateSubtitleByDuration(record.items, clipState.videoDuration).ok) return null;
  return ocrTrack(OCR_TRACK_ID_PREFIX + record.trackKey.slice(OCR_SOURCE_KEY_PREFIX.length));
}

export async function rememberSelectedTrack(runId: number): Promise<void> {
  if (!supportsOcrTracks() || clipState.fetchRunId !== runId || clipState.subtitleFetchState !== "ready") return;
  const { bvid, cid, selectedSubtitleId } = clipState;
  if (!selectedSubtitleId) return;
  try {
    await resolveActiveSubtitleStore().rememberTrack(bvid, cid, selectedSubtitleId);
  } catch (error) {
    logWarn("[BILISCRIPT] 保存字幕轨偏好失败", error);
  }
}

async function selectOcrTrack(track: SubtitleTrack, body: SubtitleBodyItem[], runId: number): Promise<void> {
  ensureRunActive(runId, clipState.fetchRunId);
  const switching = clipState.subtitleFetchState === "ready" && clipState.selectedSubtitleId !== track.id;
  if (switching) {
    await triggerSubtitleSessionBoundary("source-track-switch");
    ensureRunActive(runId, clipState.fetchRunId);
  }
  await acceptSubtitle({
    body,
    selectedSubtitleId: track.id,
    selectedSubtitleUrl: "",
    selectedSubtitleLang: track.lanDoc || track.lan,
    skipHotComments: switching,
    runId
  });
}

export async function loadOcrTrack(track: SubtitleTrack, runId: number): Promise<void> {
  ensureRunActive(runId, clipState.fetchRunId);
  const body = await loadRawSubtitleTrack({
    bvid: clipState.bvid,
    cid: clipState.cid,
    trackKey: buildSubtitleSourceKey(track.id, "", track.lan)
  });
  ensureRunActive(runId, clipState.fetchRunId);
  if (!body?.length) throw new Error("本机未找到画面字幕，请重新识别。");
  await selectOcrTrack(track, body, runId);
}

export async function saveOcrTrack(args: {
  bvid: string;
  cid: string;
  body: SubtitleBodyItem[];
  select: boolean;
  remember: boolean;
}): Promise<void> {
  const { bvid, cid, body } = args;
  if (!supportsOcrTracks() || bvid !== clipState.bvid || cid !== clipState.cid) throw makeStaleRunError();
  if (!body.length || body.some((line) => !line.content.trim() || !(line.to > line.from))) {
    throw new Error("画面字幕内容或时间轴无效，请重新识别。");
  }
  const runId = clipState.fetchRunId;
  const revision = fnv1a32(JSON.stringify(body.map(({ from, to, content }) => [from, to, content])));
  const track = ocrTrack(OCR_TRACK_ID_PREFIX + revision.toString(36));
  const result = await saveRawSubtitleTrack({
    bvid,
    cid,
    trackKey: buildSubtitleSourceKey(track.id, "", track.lan),
    lang: track.lan,
    kind: "ocr",
    items: body
  });
  if (!result.ok) throw new Error("画面字幕保存失败，请检查本机存储空间后重试。", { cause: result.error });
  ensureRunActive(runId, clipState.fetchRunId);
  const tracks = clipState.subtitles;
  const native = tracks.filter((item) => item.origin !== "ocr" && item.origin !== "asr");
  const asr = tracks.filter((item) => item.origin === "asr");
  clipState.setSubtitles([...native, track, ...asr]);
  if (!args.select) {
    notifyReaderPresenter({ kind: "rerender" });
    return;
  }
  await selectOcrTrack(track, body, runId);
  if (args.remember) await rememberSelectedTrack(runId);
}
