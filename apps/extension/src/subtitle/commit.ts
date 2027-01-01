import { state, clipState } from "@biliscript/reader/state/page-state";
import type { NoSubtitleReason, SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import { STATUS_LINE_BASE, getAsrFailureNotice } from "@biliscript/core/settings/asr-failure-notice";
import { normalizeSubtitleSegmentationStrategy } from "@biliscript/core/settings/validators";
import {
  classifySubtitleTrack,
  findTrackByRef,
  resolveSubtitleTrackOrigin,
  sortSubtitleBodyByFrom
} from "@biliscript/core/subtitle/selection";
import { extractYoutubeTlangFromUrl } from "@biliscript/core/subtitle/youtube-tlang";
import {
  segmentSubtitles,
  shouldSegmentTrack,
  type SubtitleSegmentationStrategy
} from "@biliscript/core/subtitle/segmentation";
import { buildSegmentationSignature, saveSegmentedSubtitleTrack } from "./cache.js";
import { subtitleSourceKey, trackIdentity } from "@biliscript/core/subtitle/source-key";
import { refreshHotComments, invalidateDerived } from "./core.js";
import { slot } from "./slot.js";
import { resolveActiveSubtitleStore } from "./store-client.js";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { publishSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { ensureRunActive } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";

export interface CommitUiCallbacks {
  setStatus(message: string): void;
}

let commitUi: CommitUiCallbacks | null = null;
let lastReadingRawBodyRef: readonly SubtitleBodyItem[] | null = null;
let lastReadingStrategy: SubtitleSegmentationStrategy | null = null;

export function resetSubtitleCommitCache(): void {
  lastReadingRawBodyRef = null;
  lastReadingStrategy = null;
}

slot.onClear(resetSubtitleCommitCache);

export function configureCommitUi({ setStatus }: CommitUiCallbacks) {
  commitUi = { setStatus };
}

export function ensureCommitUi({ setStatus }: CommitUiCallbacks) {
  if (!commitUi) {
    commitUi = { setStatus };
  }
}

export interface AcceptSubtitleArgs {
  body: SubtitleBodyItem[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  selectedSubtitleLang: string;
  runId?: number;
  skipHotComments?: boolean;
  skipSegmentedCache?: boolean;
}

function resolveSegmentTrackMeta(
  selectedSubtitleId: string,
  selectedSubtitleUrl: string,
  selectedSubtitleLang: string
) {
  const matchedTrack = findTrackByRef(state.clip.subtitles, {
    id: selectedSubtitleId,
    url: selectedSubtitleUrl
  });
  const trackLan =
    typeof matchedTrack?.lan === "string"
      ? matchedTrack.lan
      : (extractYoutubeTlangFromUrl(selectedSubtitleUrl) || undefined);
  const trackOrigin =
    matchedTrack?.origin ??
    resolveSubtitleTrackOrigin({ id: selectedSubtitleId, subtitleUrl: selectedSubtitleUrl });
  const trackKind = matchedTrack?.kind;
  const trackSource = matchedTrack?.source;
  return {
    selectedSubtitleId,
    selectedSubtitleLang,
    ...(trackLan !== undefined ? { trackLan } : {}),
    ...(trackOrigin !== undefined ? { origin: trackOrigin } : {}),
    ...(trackKind !== undefined ? { kind: trackKind } : {}),
    ...(trackSource !== undefined ? { source: trackSource } : {})
  };
}

function deriveSegmentedTrack(
  rawBody: SubtitleBodyItem[],
  strategy: SubtitleSegmentationStrategy,
  trackMeta: ReturnType<typeof resolveSegmentTrackMeta>
): { segmented: boolean; body: SubtitleBodyItem[] } {
  if (trackMeta.origin === "srt" || trackMeta.origin === "fusion" || trackMeta.origin === "manual") {
    return { segmented: false, body: rawBody };
  }
  const opts = { strategy, ...trackMeta };
  const segmented = shouldSegmentTrack({ ...opts, items: rawBody });
  const derived = segmentSubtitles(rawBody, opts);
  const body: SubtitleBodyItem[] = sortSubtitleBodyByFrom(derived) ?? [];
  if (trackMeta.origin === "ocr") {
    const uncertain = rawBody.filter((line) => line.ocrUncertain);
    let index = 0;
    for (const line of body) {
      while (index < uncertain.length && (uncertain[index]?.to ?? 0) <= line.from) index++;
      const match = uncertain[index];
      if (!match) break;
      if (match.from < line.to) line.ocrUncertain = true;
    }
  }
  return { segmented, body };
}

async function persistSegmentedTrackIfNeeded(
  segmented: boolean,
  strategy: SubtitleSegmentationStrategy,
  body: SubtitleBodyItem[],
  selectedSubtitleId: string,
  selectedSubtitleUrl: string,
  selectedSubtitleLang: string,
  trackLan?: string
): Promise<void> {
  if (!segmented || strategy === "off" || !body.length || !state.clip.bvid || !state.clip.cid) {
    return;
  }
  try {
    const trackKey = subtitleSourceKey(trackIdentity(selectedSubtitleId, selectedSubtitleUrl, selectedSubtitleLang));
    const segmentationSig = buildSegmentationSignature({
      strategy,
      lang: trackLan || selectedSubtitleLang
    });
    const saveResult = await saveSegmentedSubtitleTrack({
      site: state.clip.site,
      bvid: state.clip.bvid,
      cid: state.clip.cid,
      trackKey,
      segmentationSig,
      items: body
    });
    if (saveResult && !saveResult.ok) {
      throw saveResult.error ?? saveResult;
    }
  } catch (error) {
    logWarn("[BILISCRIPT] failed to save segmented subtitle track", {
      bvid: state.clip.bvid,
      cid: state.clip.cid,
      error
    });
  }
}

function syncCurrentPageMeta(): void {
  const { bvid, cid, site, title, coverUrl } = state.clip;
  const cleanTitle = title.trim();
  const cleanCoverUrl = coverUrl.trim();
  if (!bvid || !cid || (!cleanTitle && !cleanCoverUrl)) return;
  void resolveActiveSubtitleStore().updatePageMeta({
    bvid,
    cid,
    site,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(cleanCoverUrl ? { coverUrl: cleanCoverUrl } : {})
  }).catch((error: unknown) => {
    logWarn("[BILISCRIPT] failed to save page video meta", error);
  });
}

export async function acceptSubtitle({
  body,
  selectedSubtitleId,
  selectedSubtitleUrl,
  selectedSubtitleLang,
  runId,
  skipSegmentedCache = false,
  skipHotComments = false
}: AcceptSubtitleArgs): Promise<SubtitleBodyItem[]> {
  if (runId !== undefined) {
    ensureRunActive(runId, clipState.fetchRunId);
  }
  const sortedInput = sortSubtitleBodyByFrom(body);
  const rawBody: SubtitleBodyItem[] = Array.isArray(sortedInput) ? sortedInput : [];
  const trackMeta = resolveSegmentTrackMeta(
    selectedSubtitleId,
    selectedSubtitleUrl,
    selectedSubtitleLang
  );
  const strategy = normalizeSubtitleSegmentationStrategy(state.settings?.subtitleSegmentationStrategy);
  const reading = deriveSegmentedTrack(rawBody, strategy, trackMeta);
  const aiBody =
    strategy === "auto"
      ? reading.body
      : deriveSegmentedTrack(rawBody, "auto", trackMeta).body;
  const isManual =
    classifySubtitleTrack({
      id: selectedSubtitleId,
      lan: trackMeta.trackLan ?? selectedSubtitleLang,
      subtitleUrl: selectedSubtitleUrl,
      ...(trackMeta.origin !== undefined ? { origin: trackMeta.origin } : {}),
      ...(trackMeta.kind !== undefined ? { kind: trackMeta.kind } : {}),
      ...(trackMeta.source !== undefined ? { source: trackMeta.source } : {})
    }) === "manual-cc";
  lastReadingRawBodyRef = rawBody;
  lastReadingStrategy = strategy;
  slot.install(
    {
      id: selectedSubtitleId,
      url: selectedSubtitleUrl,
      lang: selectedSubtitleLang
    },
    reading.body,
    { rawBody, aiBody, isManual }
  );
  syncCurrentPageMeta();
  if (!skipHotComments) {
    await refreshHotComments();
  }
  notifyReaderPresenter({ kind: "subtitle-ready" });
  publishSubtitleStatusPhase("subtitle-ready");
  if (skipSegmentedCache || state.clip.asrPartial) return reading.body;
  await persistSegmentedTrackIfNeeded(
    reading.segmented,
    strategy,
    reading.body,
    selectedSubtitleId,
    selectedSubtitleUrl,
    selectedSubtitleLang,
    trackMeta.trackLan
  );
  return reading.body;
}

export async function resegmentCurrentSubtitles(options?: {
  strategy?: SubtitleSegmentationStrategy;
  notify?: boolean;
}): Promise<boolean> {
  const rawBody = state.clip.rawSubtitleBody;
  if (!Array.isArray(rawBody) || rawBody.length === 0) {
    return false;
  }
  const strategy = normalizeSubtitleSegmentationStrategy(
    options?.strategy ?? state.settings?.subtitleSegmentationStrategy
  );
  if (lastReadingRawBodyRef === rawBody && lastReadingStrategy === strategy) {
    return false;
  }
  const selectedSubtitleId = state.clip.selectedSubtitleId;
  const selectedSubtitleUrl = state.clip.selectedSubtitleUrl;
  const selectedSubtitleLang = state.clip.selectedSubtitleLang;
  const trackMeta = resolveSegmentTrackMeta(
    selectedSubtitleId,
    selectedSubtitleUrl,
    selectedSubtitleLang
  );
  const reading = deriveSegmentedTrack(rawBody, strategy, trackMeta);
  lastReadingRawBodyRef = rawBody;
  lastReadingStrategy = strategy;
  slot.updateReadingTrack(reading.body);
  invalidateDerived();
  if (options?.notify !== false) {
    notifyReaderPresenter({ kind: "segmentation-updated" });
  }
  await persistSegmentedTrackIfNeeded(
    reading.segmented,
    strategy,
    reading.body,
    selectedSubtitleId,
    selectedSubtitleUrl,
    selectedSubtitleLang,
    trackMeta.trackLan
  );
  return true;
}

export interface AcceptSecondarySubtitleArgs {
  body: SubtitleBodyItem[];
  subtitleId: string;
  subtitleUrl: string;
  runId?: number;
}

export async function acceptSecondarySubtitle({
  body,
  subtitleId,
  subtitleUrl,
  runId
}: AcceptSecondarySubtitleArgs): Promise<void> {
  if (runId !== undefined) {
    ensureRunActive(runId, clipState.fetchRunId);
  }
  const sortedBody = sortSubtitleBodyByFrom(body);
  slot.installSecondary(
    {
      id: subtitleId,
      url: subtitleUrl
    },
    Array.isArray(sortedBody) ? sortedBody : []
  );
  notifyReaderPresenter({ kind: "secondary-subtitle-ready" });
}

export interface CommitNoSubtitleArgs {
  noSubtitleReason?: NoSubtitleReason;
  runId?: number;
}

export async function commitNoSubtitle({ noSubtitleReason, runId }: CommitNoSubtitleArgs = {}): Promise<void> {
  if (!commitUi) {
    throw new Error("字幕接受事务的 UI 回调未注入（configureCommitUi），无字幕出口拒绝执行。");
  }
  if (runId !== undefined) {
    ensureRunActive(runId, clipState.fetchRunId);
  }
  slot.clearToEmpty(noSubtitleReason);
  clipState.setHotComments([]);
  clipState.setHotCommentsStatus("empty");
  clipState.setDanmakuDigest(null);
  clipState.setDanmakuStatus("empty");
  clipState.setDanmakuNotice("");
  invalidateDerived();
  const message = buildNoSubtitleStatusMessage();
  notifyReaderPresenter({ kind: "subtitle-ready" });
  commitUi.setStatus(message);
}

export function buildNoSubtitleStatusMessage(
  base = STATUS_LINE_BASE,
  reason: NoSubtitleReason = clipState.noSubtitleReason,
  detailLine = clipState.noSubtitleDetail
): string {
  const notice = getAsrFailureNotice(reason);
  return [base, notice.cause, notice.remedyText, detailLine].filter(Boolean).join(" ");
}
