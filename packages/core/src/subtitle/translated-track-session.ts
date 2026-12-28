import {
  isSourceKey,
  isTrackKey,
  type SourceKey,
  type TrackKey
} from "../shared/brand.js";
import { isStaleRunError } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import type { SubtitleGlossaryInput } from "../shared/subtitle-glossary.js";
import type { SubtitleBodyItem, SubtitleTrackOrigin } from "../shared/video-dto.js";
import {
  buildSecondaryAlignment,
  findActiveSubtitleIndexInItems,
  type SecondaryAlignment
} from "./alignment.js";
import {
  buildCueDedupeKey,
  resolveSubtitleTranslateProtocolMode,
  type SubtitleTranslateProtocolMode
} from "./boundary-protocol.js";
import {
  classifySubtitleTrack,
  findTrackByRef,
  toCanonicalTargetLangBcp47
} from "./selection.js";
import { isSubtitleWord } from "./signature.js";
import {
  buildSubtitleSourceKey,
  trackTranslatedSlotId,
  translatedTrackId,
  type TrackIdentity
} from "./source-key.js";
import type { StreamingSubtitleCue } from "./streaming-parser.js";
import { isNonSpeechSegment } from "./text-classification.js";
import type { SubtitleTrackCandidate } from "./track-selection-core.js";

export const TRANSLATION_CHUNK_SEC = 60;
export const DEFAULT_TRANSLATION_MODEL = "Index-Translate-35B-A3B";

export type TranslationProtocolMode = SubtitleTranslateProtocolMode;

export type TranslatedTrackSourceSpec =
  | {
      isAsrSource: true;
      trackLan?: string;
      targetLang: string;
    }
  | {
      isAsrSource: false;
      selectedSubtitleId: string;
      selectedSubtitleUrl: string;
      selectedSubtitleLang: string;
      trackLan?: string;
      origin?: SubtitleTrackOrigin;
      kind?: string;
      source?: string;
      targetLang: string;
    };

export type TranslatedTrackSourceTrackLike = Omit<SubtitleTrackCandidate, "site">;

export interface TranslatedTrackSourceRef {
  isAsrSource?: boolean;
  track?: TranslatedTrackSourceTrackLike | null;
  tracks?: readonly TranslatedTrackSourceTrackLike[];
  selectedSubtitleId?: string;
  selectedSubtitleUrl?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
}

export function resolveTranslatedTrackSource(
  trackRef: TranslatedTrackSourceRef,
  targetLang: string
): TranslatedTrackSourceSpec {
  const normalizedTargetLang = String(targetLang || "").trim();
  if (trackRef.isAsrSource) {
    const asrTrackLan = String(trackRef.trackLan || trackRef.track?.lan || "").trim();
    return {
      isAsrSource: true,
      ...(asrTrackLan ? { trackLan: asrTrackLan } : {}),
      targetLang: normalizedTargetLang
    };
  }

  const selectedId = String(trackRef.selectedSubtitleId || trackRef.track?.id || "").trim();
  const selectedUrl = String(trackRef.selectedSubtitleUrl || trackRef.track?.subtitleUrl || "").trim();
  const selectedLang = String(trackRef.selectedSubtitleLang || trackRef.track?.lanDoc || "").trim();
  const matchedTrack =
    trackRef.track ??
    (trackRef.tracks
      ? findTrackByRef(trackRef.tracks, {
          id: selectedId,
          url: selectedUrl
        })
      : null);

  const trackKind = classifySubtitleTrack(
    matchedTrack ?? { id: selectedId, lan: selectedLang, subtitleUrl: selectedUrl }
  );
  const isAsrSource = trackKind === "asr" || (!selectedUrl && (!selectedId || selectedId === "asr"));
  if (isAsrSource) {
    const asrTrackLan = String(trackRef.trackLan || matchedTrack?.lan || trackRef.track?.lan || "").trim();
    return {
      isAsrSource: true,
      ...(asrTrackLan ? { trackLan: asrTrackLan } : {}),
      targetLang: normalizedTargetLang
    };
  }

  return {
    isAsrSource: false,
    selectedSubtitleId: selectedId,
    selectedSubtitleUrl: selectedUrl,
    selectedSubtitleLang: selectedLang,
    ...(matchedTrack?.lan !== undefined ? { trackLan: matchedTrack.lan } : {}),
    ...(matchedTrack?.origin !== undefined ? { origin: matchedTrack.origin } : {}),
    ...(matchedTrack?.kind !== undefined ? { kind: matchedTrack.kind } : {}),
    ...(matchedTrack?.source !== undefined ? { source: matchedTrack.source } : {}),
    targetLang: normalizedTargetLang
  };
}

export interface TranslatedTrackPrimaryChunk {
  index: number;
  startSec: number;
  endSec: number;
  items: SubtitleBodyItem[];
}

export interface TranslatedTrackChunkL1Context {
  chapterContext?: string;
  referenceEntities?: string[];
}

export interface TranslatedTrackPromptContextLike {
  glossary?: SubtitleGlossaryInput | null;
}

export interface TranslatedTrackTranslateResultLike {
  translations?: readonly unknown[];
}

export interface TranslatedTrackTranslateInputCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown
> {
  items: SubtitleBodyItem[];
  targetLang: string;
  mode?: "auto" | TranslationProtocolMode;
  segmentationStrategy?: string;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  providerResolution?: TProviderResolution;
  chunkFromSec?: number;
  chunkToSec?: number;
  l1Index?: TL1Index | null;
  context?: TBaseContext & TranslatedTrackChunkL1Context;
  chapterContext?: string;
  referenceEntities?: string[];
  previousLines?: TPreviousLine[];
  signal?: AbortSignal | null;
  fallbackToOriginal?: boolean;
  onRetry?: (error: unknown) => void;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
}

export type ResolveTranslationProtocolFn = (input: {
  segmentationStrategy?: string;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  items?: readonly SubtitleBodyItem[];
}) => TranslationProtocolMode;

export type TranslateTrackFnCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
> = (
  input: TranslatedTrackTranslateInputCore<TProviderResolution, TL1Index, TBaseContext, TPreviousLine>
) => Promise<TResult>;

export interface AcceptSecondarySubtitlePayload {
  body: SubtitleBodyItem[];
  subtitleId: string;
  subtitleUrl: string;
  runId?: number;
}

export interface TranslatedTrackStorageAdapter {
  getCacheKey(input: { bvid: string; cid: string; identity: TrackIdentity }): string;
  buildTranslationSignature(input: {
    model: string;
    protocolVersion: TranslationProtocolMode;
    targetLang: string;
    segmentationStrategy?: string;
    glossary?: SubtitleGlossaryInput | null;
    sourceText?: string;
  }): string;
  loadTrack(input: {
    bvid: string;
    cid: string;
    sourceTrackKey: SourceKey;
    targetLang: string;
    translationSig: string;
    legacyCacheKey?: string;
  }): Promise<unknown[] | null | undefined>;
  saveTrack(input: {
    bvid: string;
    cid: string;
    sourceTrackKey: SourceKey;
    targetLang: string;
    translationSig: string;
    mode: TranslationProtocolMode;
    items: SubtitleBodyItem[];
    replaceRange?: { from: number; to: number };
  }): Promise<{ ok: boolean; error?: unknown } | void>;
  scheduleWrite(input: {
    bvid: string;
    cid: string;
    sourceTrackKey: SourceKey;
    targetLang: string;
    translationSig: string;
    mode: TranslationProtocolMode;
    items: SubtitleBodyItem[];
    replaceRange?: { from: number; to: number };
  }): void;
  flushCache(scope?: { bvid: string; cid: string }): Promise<unknown>;
}

export interface TranslatedTrackSessionRuntimeConfig<
  TL1Index = unknown,
  TPreviousLine = unknown
> {
  storage: TranslatedTrackStorageAdapter;
  getDefaultModel?: () => string | undefined;
  getDefaultGlossary?: () => SubtitleGlossaryInput | null | undefined;
  getSegmentationStrategy?: () => string | undefined;
  defaultAcceptSecondary?: ((args: AcceptSecondarySubtitlePayload) => Promise<void> | void) | null;
  extractPreviousLines?: (
    allPrimary: readonly SubtitleBodyItem[],
    completedSecondary: readonly SubtitleBodyItem[],
    beforeTimeSec: number,
    maxLines: number
  ) => TPreviousLine[];
  resolveL1ChapterContext?: (input: {
    l1Index: TL1Index;
    chunkFromSec: number;
    chunkToSec: number;
    items: SubtitleBodyItem[];
    glossary?: SubtitleGlossaryInput | null;
  }) => TranslatedTrackChunkL1Context;
}

export interface TranslatedTrackSessionOptions {
  bvid: string;
  cid: string;
  source: TranslatedTrackSourceSpec;
  runId?: number;
  model?: string;
  glossary?: SubtitleGlossaryInput | null;
  primaryItems?: readonly SubtitleBodyItem[];
  protocolProbeItems?: readonly SubtitleBodyItem[];
  isStale?: () => boolean;
}

export interface TranslatedTrackSessionDepsCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
> {
  onRetry?: (error: unknown) => void;
  resolveProtocolMode?: ResolveTranslationProtocolFn;
  translateTrack?: TranslateTrackFnCore<
    TProviderResolution,
    TL1Index,
    TBaseContext,
    TPreviousLine,
    TResult
  >;
  acceptSecondary?: ((args: AcceptSecondarySubtitlePayload) => Promise<void> | void) | null;
  loadCustomCache?: (cacheKey: string) => Promise<unknown[] | null>;
  saveCustomCache?: (cacheKey: string, items: SubtitleBodyItem[]) => Promise<unknown>;
  onStreamingUpdate?: (update: {
    items: readonly SubtitleBodyItem[];
    cue: { from: number; to: number; content: string };
  }) => void;
  onAfterStreamingAccept?: () => void;
  onBeforePersistChunk?: (context: {
    chunkIndex: number;
    displayBody: SubtitleBodyItem[];
    completedBody: SubtitleBodyItem[];
  }) => Promise<void>;
  onAfterPersistChunk?: (context: {
    chunkIndex: number;
    displayBody: SubtitleBodyItem[];
    completedBody: SubtitleBodyItem[];
    updatedRange?: { from: number; to: number };
  }) => void;
}

export interface TranslateSessionChunkInputCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike
> {
  chunkIndex: number;
  chunkFromSec: number;
  chunkToSec: number;
  items?: SubtitleBodyItem[];
  l1Index?: TL1Index | null;
  baseContext?: TBaseContext;
  providerResolution?: TProviderResolution;
  signal?: AbortSignal | null;
}

export interface TranslateSessionChunkResult {
  status: "done" | "incomplete" | "aborted" | "stale-revision";
  items: SubtitleBodyItem[];
}

export interface TranslatedTrackTranslatorConfigCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
> {
  model?: string;
  protocolMode?: TranslationProtocolMode;
  glossary?: SubtitleGlossaryInput | null;
  resolveProtocolMode?: ResolveTranslationProtocolFn;
  translateTrack?: TranslateTrackFnCore<
    TProviderResolution,
    TL1Index,
    TBaseContext,
    TPreviousLine,
    TResult
  >;
  protocolItems?: readonly SubtitleBodyItem[];
}

export interface FullTrackFallbackSwitchInput {
  model: string;
  protocolMode?: TranslationProtocolMode;
  protocolItems?: readonly SubtitleBodyItem[];
  acceptOnHit?: boolean;
}

export interface FullTrackFallbackSwitchResult {
  sigChanged: boolean;
  cacheHit: boolean;
  doneChunks: number;
  pendingChunks: TranslatedTrackPrimaryChunk[];
}

export interface HydrateTranslatedTrackInputCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
> {
  mode: "cache-only" | "translate";
  loadTranslator?: () => Promise<
    | TranslatedTrackTranslatorConfigCore<
        TProviderResolution,
        TL1Index,
        TBaseContext,
        TPreviousLine,
        TResult
      >
    | null
    | undefined
    | void
  >;
  acceptOnHit?: boolean;
  forceRefresh?: boolean;
  protocolItems?: readonly SubtitleBodyItem[];
}

export interface HydrateTranslatedTrackResult {
  status: "ready" | "pending" | "aborted";
  totalChunks: number;
  doneChunks: number;
  pendingChunks: TranslatedTrackPrimaryChunk[];
  secondaryItems: SubtitleBodyItem[];
  sigChanged: boolean;
}

export interface TranslatedTrackSessionCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
> {
  readonly slotId: TrackKey;
  readonly sourceKey: SourceKey;
  readonly canonicalTargetLang: string;
  readonly legacyCacheKey: string;
  readonly protocolMode: TranslationProtocolMode;
  readonly translationSig: string;
  hydrate(
    input: HydrateTranslatedTrackInputCore<
      TProviderResolution,
      TL1Index,
      TBaseContext,
      TPreviousLine,
      TResult
    >
  ): Promise<HydrateTranslatedTrackResult>;
  translateChunk(
    input: TranslateSessionChunkInputCore<TProviderResolution, TL1Index, TBaseContext>
  ): Promise<TranslateSessionChunkResult>;
  querySecondaryLine(
    currentTimeSec: number,
    activePrimaryRange?: { from: number; to: number } | null
  ): string;
  setSourceTrackLan(trackLan: string): void;
  setPrimaryChunk(chunkIndex: number, items: readonly SubtitleBodyItem[]): void;
  invalidateChunk(chunkIndex: number): void;
  getPrimaryItems(): SubtitleBodyItem[];
  getPrimaryChunks(): TranslatedTrackPrimaryChunk[];
  getSecondaryItems(): SubtitleBodyItem[];
  isChunkDone(chunkIndex: number): boolean;
  hasCommittedSecondaryCues(): boolean;
  isMixedFallbackPersistenceLocked(): boolean;
  switchToFullTrackFallback(
    input: FullTrackFallbackSwitchInput
  ): Promise<FullTrackFallbackSwitchResult>;
  lockPersistenceForMixedFallback(): void;
  persistCurrent(): Promise<void>;
  flush(): Promise<void>;
}

export function isUsableSubtitleItem(item: unknown): item is SubtitleBodyItem {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return false;
  }
  if (!("from" in item) || !("to" in item) || !("content" in item)) {
    return false;
  }
  if (
    typeof item.from !== "number" ||
    typeof item.to !== "number" ||
    !Number.isFinite(item.from) ||
    !Number.isFinite(item.to) ||
    item.to <= item.from
  ) {
    return false;
  }
  if (typeof item.content !== "string" || item.content.trim().length === 0) {
    return false;
  }
  if (
    "words" in item &&
    item.words !== undefined &&
    (!Array.isArray(item.words) || !item.words.every(isSubtitleWord))
  ) {
    return false;
  }
  return true;
}

export function sortSubtitleItemsByFrom(items: readonly SubtitleBodyItem[]): SubtitleBodyItem[] {
  return items.slice().sort((a, b) => Number(a.from) - Number(b.from));
}

export function chunkIndexForTimeSec(fromSec: unknown): number {
  return Math.floor((Number(fromSec) || 0) / TRANSLATION_CHUNK_SEC);
}

function getTranslatableSpeechItems(items: readonly SubtitleBodyItem[]): SubtitleBodyItem[] {
  return items.filter((item) => {
    const content = String(item?.content ?? "").trim();
    return content.length > 0 && !isNonSpeechSegment(content);
  });
}

function isChunkSpeechCovered(
  chunkPrimaryItems: readonly SubtitleBodyItem[],
  alignment: SecondaryAlignment
): boolean {
  const speechItems = getTranslatableSpeechItems(chunkPrimaryItems);
  return speechItems.every((item) => Boolean(alignment.query(item)));
}

function computeItemsRange(
  items: readonly SubtitleBodyItem[]
): { from: number; to: number } | undefined {
  let minFrom = Infinity;
  let maxTo = -Infinity;
  for (const item of items) {
    const from = Number(item.from);
    const to = Number(item.to);
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
      if (from < minFrom) minFrom = from;
      if (to > maxTo) maxTo = to;
    }
  }
  return Number.isFinite(minFrom) && Number.isFinite(maxTo) && maxTo > minFrom
    ? { from: minFrom, to: maxTo }
    : undefined;
}

export function createTranslatedTrackSessionCore<
  TProviderResolution = unknown,
  TL1Index = unknown,
  TBaseContext extends TranslatedTrackPromptContextLike = TranslatedTrackPromptContextLike,
  TPreviousLine = unknown,
  TResult extends TranslatedTrackTranslateResultLike = TranslatedTrackTranslateResultLike
>(
  options: TranslatedTrackSessionOptions,
  runtime: TranslatedTrackSessionRuntimeConfig<TL1Index, TPreviousLine>,
  deps: TranslatedTrackSessionDepsCore<
    TProviderResolution,
    TL1Index,
    TBaseContext,
    TPreviousLine,
    TResult
  > = {}
): TranslatedTrackSessionCore<
  TProviderResolution,
  TL1Index,
  TBaseContext,
  TPreviousLine,
  TResult
> {
  const { storage } = runtime;
  const bvid = String(options.bvid || "").trim();
  const cid = String(options.cid || "").trim();
  const runId = options.runId;
  const source = options.source;
  const targetLang = String(source.targetLang || "").trim();
  const canonicalTargetLang = toCanonicalTargetLangBcp47(targetLang);
  const selectedId = source.isAsrSource ? "" : String(source.selectedSubtitleId || "").trim();
  const selectedUrl = source.isAsrSource ? "" : String(source.selectedSubtitleUrl || "").trim();
  const selectedLang = source.isAsrSource ? "" : String(source.selectedSubtitleLang || "").trim();
  let trackLan = source.isAsrSource
    ? String(source.trackLan || "").trim() || "asr-auto"
    : String(source.trackLan || "").trim();

  const rawSourceKey: string = source.isAsrSource
    ? "asr"
    : buildSubtitleSourceKey(selectedId, selectedUrl, selectedLang);
  if (!isSourceKey(rawSourceKey)) {
    throw new Error("Invalid translated track source key");
  }
  const sourceKey: SourceKey = rawSourceKey;
  const rawSlotId: string = source.isAsrSource
    ? translatedTrackId(targetLang)
    : trackTranslatedSlotId(sourceKey, canonicalTargetLang);
  if (!isTrackKey(rawSlotId)) {
    throw new Error("Invalid translated track slot id");
  }
  const slotId: TrackKey = rawSlotId;
  const cacheIdentity: TrackIdentity = source.isAsrSource
    ? { kind: "translated", targetLang }
    : { kind: "track-translated", sourceKey, targetLang: canonicalTargetLang };
  const legacyCacheKey = storage.getCacheKey({
    bvid,
    cid,
    identity: cacheIdentity
  });

  let resolveProtocolFn = deps.resolveProtocolMode;
  let translateTrackFn = deps.translateTrack;
  let explicitProtocolMode: TranslationProtocolMode | undefined;
  const commitSecondary =
    deps.acceptSecondary === undefined ? runtime.defaultAcceptSecondary : deps.acceptSecondary;
  let resolvedModel = String(
    options.model || runtime.getDefaultModel?.() || DEFAULT_TRANSLATION_MODEL
  );
  let activeGlossary: SubtitleGlossaryInput | null | undefined =
    options.glossary ?? runtime.getDefaultGlossary?.();

  const primaryByChunk = new Map<number, SubtitleBodyItem[]>();
  const primaryRevisionByChunk = new Map<number, number>();
  const completedSecondaryByChunk = new Map<number, SubtitleBodyItem[]>();
  const streamingCuesByChunk = new Map<number, {
    cues: Map<string, SubtitleBodyItem>;
    sorted: SubtitleBodyItem[] | null;
  }>();
  const doneChunks = new Set<number>();

  let displayChunkOrder: number[] | null = null;
  let cachedDisplaySecondary: SubtitleBodyItem[] | null = null;
  let cachedSecondaryAlignment: SecondaryAlignment | null = null;
  let hasUnflushedStreamingCues = false;
  let persistenceLockedForMixedFallback = false;
  let persistQueue: Promise<void> = Promise.resolve();
  let pendingPreview: Promise<void> | null = null;
  let needsColdStartProtocolCalibration =
    !Array.isArray(options.primaryItems) ||
    getTranslatableSpeechItems(options.primaryItems).length === 0;

  function invalidateSecondaryCache(chunksChanged = true): void {
    if (chunksChanged) displayChunkOrder = null;
    cachedDisplaySecondary = null;
    cachedSecondaryAlignment = null;
  }

  if (Array.isArray(options.primaryItems)) {
    for (const item of options.primaryItems) {
      const idx = chunkIndexForTimeSec(item.from);
      const list = primaryByChunk.get(idx);
      if (list) {
        list.push(item);
      } else {
        primaryByChunk.set(idx, [item]);
      }
    }
    for (const [idx, list] of primaryByChunk.entries()) {
      primaryByChunk.set(idx, sortSubtitleItemsByFrom(list));
    }
  }

  function getPrimaryItems(): SubtitleBodyItem[] {
    return Array.from(primaryByChunk.entries())
      .sort(([a], [b]) => a - b)
      .flatMap(([, items]) => items)
      .sort((a, b) => Number(a.from) - Number(b.from));
  }

  function getPrimaryChunks(): TranslatedTrackPrimaryChunk[] {
    return Array.from(primaryByChunk.entries())
      .sort(([a], [b]) => a - b)
      .map(([index, items]) => ({
        index,
        startSec: index * TRANSLATION_CHUNK_SEC,
        endSec: (index + 1) * TRANSLATION_CHUNK_SEC,
        items
      }));
  }

  function getPendingPrimaryChunks(): TranslatedTrackPrimaryChunk[] {
    return getPrimaryChunks().filter((chunk) => !doneChunks.has(chunk.index));
  }

  function resolveProtocol(probeItems?: readonly SubtitleBodyItem[]): TranslationProtocolMode {
    const currentPrimary = getPrimaryItems();
    const itemsForProbe =
      probeItems && probeItems.length > 0
        ? probeItems
        : currentPrimary.length > 0
          ? currentPrimary
          : options.protocolProbeItems && options.protocolProbeItems.length > 0
            ? options.protocolProbeItems
            : [];
    const segmentationStrategy = runtime.getSegmentationStrategy?.();
    const protocolInput = {
      ...(segmentationStrategy !== undefined ? { segmentationStrategy } : {}),
      selectedSubtitleId: source.isAsrSource ? "asr" : selectedId,
      ...(!source.isAsrSource ? { selectedSubtitleLang: selectedLang } : {}),
      trackLan,
      ...(source.isAsrSource
        ? {}
        : {
            ...(source.origin !== undefined ? { origin: source.origin } : {}),
            ...(source.kind !== undefined ? { kind: source.kind } : {}),
            ...(source.source !== undefined ? { source: source.source } : {})
          }),
      items: itemsForProbe
    };
    if (resolveProtocolFn) {
      return resolveProtocolFn(protocolInput);
    }
    return resolveSubtitleTranslateProtocolMode(protocolInput);
  }

  function calibrateColdStartProtocolIfNeeded(probeItems?: readonly SubtitleBodyItem[]): void {
    if (
      !needsColdStartProtocolCalibration ||
      explicitProtocolMode !== undefined ||
      completedSecondaryByChunk.size > 0 ||
      streamingCuesByChunk.size > 0
    ) {
      return;
    }
    const realItems = probeItems && probeItems.length > 0 ? probeItems : getPrimaryItems();
    if (getTranslatableSpeechItems(realItems).length === 0) {
      return;
    }
    const nextProtocol = resolveProtocol(realItems);
    protocolMode = nextProtocol;
    translationSig = computeSignature(nextProtocol);
    needsColdStartProtocolCalibration = false;
  }

  function computeSignature(protocol: TranslationProtocolMode): string {
    const primary = getPrimaryItems();
    const sourceText = primary.length > 0 ? primary.map((item) => item.content).join("\n") : undefined;
    const segmentationStrategy = runtime.getSegmentationStrategy?.();
    return storage.buildTranslationSignature({
      model: resolvedModel,
      protocolVersion: protocol,
      targetLang: canonicalTargetLang,
      ...(segmentationStrategy !== undefined ? { segmentationStrategy } : {}),
      ...(activeGlossary !== undefined ? { glossary: activeGlossary } : {}),
      ...(sourceText !== undefined ? { sourceText } : {})
    });
  }

  let protocolMode: TranslationProtocolMode = resolveProtocol();
  let translationSig: string = computeSignature(protocolMode);

  function isStale(): boolean {
    return options.isStale?.() === true;
  }

  function collectSecondary(mode: "display" | "completed"): SubtitleBodyItem[] {
    const indices = mode === "display" && displayChunkOrder
      ? displayChunkOrder
      : Array.from(completedSecondaryByChunk.keys());
    if (mode === "display" && !displayChunkOrder) {
      for (const idx of streamingCuesByChunk.keys()) {
        if (!completedSecondaryByChunk.has(idx)) indices.push(idx);
      }
      displayChunkOrder = indices.sort((a, b) => a - b);
    } else if (mode === "completed") {
      indices.sort((a, b) => a - b);
    }
    const merged: SubtitleBodyItem[] = [];
    let crossesBoundary = false;
    for (const idx of indices) {
      const streaming = mode === "display" && streamingCuesByChunk.get(idx);
      let items = completedSecondaryByChunk.get(idx);
      if (streaming) {
        streaming.sorted ??= Array.from(streaming.cues.values()).sort((a, b) => a.from - b.from);
        items = streaming.sorted;
      }
      if (!items?.length) continue;
      const last = merged.at(-1);
      if (last && items[0] && last.from > items[0].from) crossesBoundary = true;
      merged.push(...items);
    }
    return crossesBoundary ? merged.sort((a, b) => a.from - b.from) : merged;
  }

  function getDisplaySecondary(): SubtitleBodyItem[] {
    cachedDisplaySecondary ??= collectSecondary("display");
    return cachedDisplaySecondary;
  }

  async function loadCachedInternal(): Promise<SubtitleBodyItem[]> {
    const raw = deps.loadCustomCache
      ? await deps.loadCustomCache(legacyCacheKey)
      : await storage.loadTrack({
          bvid,
          cid,
          sourceTrackKey: sourceKey,
          targetLang: canonicalTargetLang,
          translationSig
        });
    return Array.isArray(raw) ? sortSubtitleItemsByFrom(raw.filter(isUsableSubtitleItem)) : [];
  }

  function seedSecondaryInternal(sorted: SubtitleBodyItem[]): void {
    completedSecondaryByChunk.clear();
    streamingCuesByChunk.clear();
    doneChunks.clear();
    hasUnflushedStreamingCues = false;
    invalidateSecondaryCache();

    for (const item of sorted) {
      const idx = chunkIndexForTimeSec(item.from);
      const list = completedSecondaryByChunk.get(idx);
      if (list) {
        list.push(item);
      } else {
        completedSecondaryByChunk.set(idx, [item]);
      }
    }
    const alignment = buildSecondaryAlignment(sorted);
    for (const idx of completedSecondaryByChunk.keys()) {
      const primaryChunkItems = primaryByChunk.get(idx);
      if (!primaryChunkItems || isChunkSpeechCovered(primaryChunkItems, alignment)) {
        doneChunks.add(idx);
      }
    }
    cachedDisplaySecondary = sorted;
    cachedSecondaryAlignment = alignment;
  }

  async function acceptCurrentSecondaryInternal(): Promise<void> {
    const current = getDisplaySecondary();
    if (current.length === 0 || !commitSecondary) {
      return;
    }
    await commitSecondary({
      body: current.slice(),
      subtitleId: slotId,
      subtitleUrl: "",
      ...(runId !== undefined ? { runId } : {})
    });
  }

  function reconfigureInternal(
    next: TranslatedTrackTranslatorConfigCore<
      TProviderResolution,
      TL1Index,
      TBaseContext,
      TPreviousLine,
      TResult
    >
  ): boolean {
    if (next.resolveProtocolMode) {
      resolveProtocolFn = next.resolveProtocolMode;
    }
    if (next.translateTrack) {
      translateTrackFn = next.translateTrack;
    }
    if (next.model) {
      resolvedModel = next.model;
    }
    if (next.glossary !== undefined) {
      activeGlossary = next.glossary;
    }
    explicitProtocolMode = next.protocolMode;
    const currentPrimary = getPrimaryItems();
    const hasSpeechPrimary = getTranslatableSpeechItems(currentPrimary).length > 0;
    protocolMode =
      next.protocolMode ??
      resolveProtocol(hasSpeechPrimary ? currentPrimary : next.protocolItems);
    if (hasSpeechPrimary || next.protocolMode !== undefined) {
      needsColdStartProtocolCalibration = false;
    }
    const nextSig = computeSignature(protocolMode);
    const changed = nextSig !== translationSig;
    translationSig = nextSig;
    return changed;
  }

  function warnUnlessStaleRun(
    message: string,
    detail: Record<string, unknown>,
    error: unknown
  ): void {
    if (!isStaleRunError(error)) {
      logWarn(message, { ...detail, error });
    }
  }

  function enqueuePersist(task: () => Promise<void>): Promise<void> {
    const next = persistQueue.catch(() => {}).then(async () => {
      if (isStale()) {
        return;
      }
      await task();
    });
    persistQueue = next;
    return next;
  }

  function enqueuePreview(chunkIndex: number): void {
    if (pendingPreview === persistQueue) return;
    const preview = enqueuePersist(async () => {
      if (preview !== persistQueue) return;
      pendingPreview = null;
      if (streamingCuesByChunk.size === 0) return;
      await acceptCurrentSecondaryInternal();
      if (!isStale()) deps.onAfterStreamingAccept?.();
    });
    pendingPreview = preview;
    void preview.catch((err) => {
      warnUnlessStaleRun(
        "[BILISCRIPT] failed to accept streaming secondary subtitle",
        { bvid, cid, chunkIndex },
        err
      );
    });
  }

  async function persistSecondarySnapshot(
    displayBody: SubtitleBodyItem[],
    cacheBodyToSave?: SubtitleBodyItem[],
    replaceRange?: { from: number; to: number }
  ): Promise<void> {
    if (displayBody.length > 0 && commitSecondary) {
      await commitSecondary({
        body: displayBody,
        subtitleId: slotId,
        subtitleUrl: "",
        ...(runId !== undefined ? { runId } : {})
      });
    }
    if (isStale() || persistenceLockedForMixedFallback || !cacheBodyToSave || cacheBodyToSave.length === 0) {
      return;
    }
    if (deps.saveCustomCache && legacyCacheKey) {
      await deps.saveCustomCache(legacyCacheKey, cacheBodyToSave);
    }
    if (bvid && cid) {
      const saveResult = await storage.saveTrack({
        bvid,
        cid,
        sourceTrackKey: sourceKey,
        targetLang: canonicalTargetLang,
        translationSig,
        mode: protocolMode,
        items: cacheBodyToSave,
        ...(replaceRange ? { replaceRange } : {})
      });
      if (saveResult && saveResult.ok === false) {
        logWarn("[BILISCRIPT] failed to persist translated subtitle cache", {
          bvid,
          cid,
          targetLang
        });
      }
    }
  }

  async function rollbackChunkCacheRange(
    chunkIndex: number,
    chunkFromSec: number,
    chunkToSec: number
  ): Promise<void> {
    if (!bvid || !cid || persistenceLockedForMixedFallback || !(chunkToSec > chunkFromSec)) {
      return;
    }
    const saveResult = await storage.saveTrack({
      bvid,
      cid,
      sourceTrackKey: sourceKey,
      targetLang: canonicalTargetLang,
      translationSig,
      mode: protocolMode,
      items: [],
      replaceRange: { from: chunkFromSec, to: chunkToSec }
    });
    if (saveResult && saveResult.ok === false) {
      logWarn("[BILISCRIPT] failed to rollback translated subtitle cache", {
        bvid,
        cid,
        chunkIndex,
        error: saveResult.error
      });
    }
  }

  return {
    slotId,
    sourceKey,
    canonicalTargetLang,
    legacyCacheKey,
    get protocolMode() {
      return protocolMode;
    },
    get translationSig() {
      return translationSig;
    },

    async hydrate(input): Promise<HydrateTranslatedTrackResult> {
      const chunks = getPrimaryChunks();
      const abortedResult = (): HydrateTranslatedTrackResult => ({
        status: "aborted",
        totalChunks: chunks.length,
        doneChunks: 0,
        pendingChunks: [],
        secondaryItems: [],
        sigChanged: false
      });

      if (isStale()) {
        return abortedResult();
      }
      if (chunks.length === 0) {
        if (input.mode === "cache-only") {
          return {
            status: "ready",
            totalChunks: 0,
            doneChunks: 0,
            pendingChunks: [],
            secondaryItems: [],
            sigChanged: false
          };
        }
        let sigChanged = false;
        if (input.loadTranslator) {
          const config = await input.loadTranslator();
          if (isStale()) {
            return abortedResult();
          }
          if (config) {
            const protocolItems = config.protocolItems ?? input.protocolItems;
            sigChanged = reconfigureInternal({
              ...config,
              ...(protocolItems !== undefined ? { protocolItems } : {})
            });
          }
        }
        return {
          status: "ready",
          totalChunks: 0,
          doneChunks: 0,
          pendingChunks: [],
          secondaryItems: [],
          sigChanged
        };
      }

      if (input.forceRefresh === true) {
        completedSecondaryByChunk.clear();
        streamingCuesByChunk.clear();
        doneChunks.clear();
        hasUnflushedStreamingCues = false;
        invalidateSecondaryCache();
      } else {
        const cached = await loadCachedInternal();
        if (isStale()) {
          return abortedResult();
        }
        if (cached.length > 0) {
          seedSecondaryInternal(cached);
        }
      }

      let pending = getPendingPrimaryChunks();
      if (chunks.length > 0 && pending.length === 0) {
        if (input.acceptOnHit !== false) {
          await acceptCurrentSecondaryInternal();
          if (isStale()) {
            return abortedResult();
          }
        }
        return {
          status: "ready",
          totalChunks: chunks.length,
          doneChunks: chunks.length,
          pendingChunks: [],
          secondaryItems: getDisplaySecondary().slice(),
          sigChanged: false
        };
      }

      if (input.mode === "cache-only") {
        return {
          status: "pending",
          totalChunks: chunks.length,
          doneChunks: chunks.length - pending.length,
          pendingChunks: pending,
          secondaryItems: getDisplaySecondary().slice(),
          sigChanged: false
        };
      }

      let sigChanged = false;
      if (input.loadTranslator) {
        const config = await input.loadTranslator();
        if (isStale()) {
          return abortedResult();
        }
        if (config) {
          const protocolItems = config.protocolItems ?? input.protocolItems;
          sigChanged = reconfigureInternal({
            ...config,
            ...(protocolItems !== undefined ? { protocolItems } : {})
          });
        }
        if (sigChanged && input.forceRefresh !== true) {
          const exactCached = await loadCachedInternal();
          if (isStale()) {
            return abortedResult();
          }
          if (exactCached.length > 0) {
            seedSecondaryInternal(exactCached);
            pending = getPendingPrimaryChunks();
          }
        }
      }

      if (isStale()) {
        return abortedResult();
      }

      if (chunks.length > 0 && pending.length === 0) {
        if (input.acceptOnHit !== false) {
          await acceptCurrentSecondaryInternal();
          if (isStale()) {
            return abortedResult();
          }
        }
        return {
          status: "ready",
          totalChunks: chunks.length,
          doneChunks: chunks.length,
          pendingChunks: [],
          secondaryItems: getDisplaySecondary().slice(),
          sigChanged
        };
      }

      const currentSecondary = getDisplaySecondary();
      if (input.acceptOnHit !== false && currentSecondary.length > 0) {
        await acceptCurrentSecondaryInternal();
        if (isStale()) {
          return abortedResult();
        }
      }

      return {
        status: chunks.length === 0 ? "ready" : "pending",
        totalChunks: chunks.length,
        doneChunks: chunks.length - pending.length,
        pendingChunks: pending,
        secondaryItems: getDisplaySecondary().slice(),
        sigChanged
      };
    },

    querySecondaryLine(
      currentTimeSec: number,
      activePrimaryRange?: { from: number; to: number } | null
    ): string {
      const items = getDisplaySecondary();
      if (items.length === 0) {
        return "";
      }
      const idx = findActiveSubtitleIndexInItems(items, currentTimeSec);
      if (idx >= 0 && idx < items.length) {
        const direct = String(items[idx]?.content || "").trim();
        if (direct) {
          return direct;
        }
      }
      if (activePrimaryRange) {
        if (!cachedSecondaryAlignment) {
          cachedSecondaryAlignment = buildSecondaryAlignment(items);
        }
        return cachedSecondaryAlignment.query(activePrimaryRange) || "";
      }
      return "";
    },

    setSourceTrackLan(nextTrackLan: string): void {
      if (!source.isAsrSource) {
        return;
      }
      const clean = String(nextTrackLan || "").trim();
      if (!clean || clean === trackLan) {
        return;
      }
      trackLan = clean;
      if (
        completedSecondaryByChunk.size === 0 &&
        streamingCuesByChunk.size === 0 &&
        explicitProtocolMode === undefined
      ) {
        const currentPrimary = getPrimaryItems();
        if (getTranslatableSpeechItems(currentPrimary).length > 0) {
          protocolMode = resolveProtocol(currentPrimary);
          translationSig = computeSignature(protocolMode);
          needsColdStartProtocolCalibration = false;
        } else {
          protocolMode = resolveProtocol();
          translationSig = computeSignature(protocolMode);
        }
      }
    },

    setPrimaryChunk(chunkIndex: number, items: readonly SubtitleBodyItem[]): void {
      const sortedItems = sortSubtitleItemsByFrom(items);
      primaryByChunk.set(chunkIndex, sortedItems);
      primaryRevisionByChunk.set(chunkIndex, (primaryRevisionByChunk.get(chunkIndex) ?? 0) + 1);
      if (sortedItems.length > 0) {
        calibrateColdStartProtocolIfNeeded(getPrimaryItems());
      }
      if (
        doneChunks.has(chunkIndex) &&
        !isChunkSpeechCovered(sortedItems, buildSecondaryAlignment(collectSecondary("completed")))
      ) {
        doneChunks.delete(chunkIndex);
      }
    },

    getPrimaryItems,

    getPrimaryChunks,

    getSecondaryItems(): SubtitleBodyItem[] {
      return getDisplaySecondary().slice();
    },

    isChunkDone(chunkIndex: number): boolean {
      return doneChunks.has(chunkIndex);
    },

    hasCommittedSecondaryCues(): boolean {
      return completedSecondaryByChunk.size > 0;
    },

    isMixedFallbackPersistenceLocked(): boolean {
      return persistenceLockedForMixedFallback;
    },

    async switchToFullTrackFallback(
      input: FullTrackFallbackSwitchInput
    ): Promise<FullTrackFallbackSwitchResult> {
      const sigChanged = reconfigureInternal({
        model: input.model,
        ...(input.protocolMode !== undefined ? { protocolMode: input.protocolMode } : {}),
        ...(input.protocolItems !== undefined ? { protocolItems: input.protocolItems } : {})
      });
      if (isStale()) {
        return {
          sigChanged,
          cacheHit: false,
          doneChunks: doneChunks.size,
          pendingChunks: getPendingPrimaryChunks()
        };
      }
      const cached = await loadCachedInternal();
      if (isStale()) {
        return {
          sigChanged,
          cacheHit: false,
          doneChunks: doneChunks.size,
          pendingChunks: getPendingPrimaryChunks()
        };
      }
      if (cached.length > 0) {
        seedSecondaryInternal(cached);
        if (input.acceptOnHit !== false) {
          await acceptCurrentSecondaryInternal();
        }
      }
      return {
        sigChanged,
        cacheHit: cached.length > 0,
        doneChunks: doneChunks.size,
        pendingChunks: getPendingPrimaryChunks()
      };
    },

    lockPersistenceForMixedFallback(): void {
      persistenceLockedForMixedFallback = true;
    },

    invalidateChunk(chunkIndex: number): void {
      primaryRevisionByChunk.set(chunkIndex, (primaryRevisionByChunk.get(chunkIndex) ?? 0) + 1);
      doneChunks.delete(chunkIndex);
      completedSecondaryByChunk.delete(chunkIndex);
      streamingCuesByChunk.delete(chunkIndex);
      invalidateSecondaryCache();
    },

    async translateChunk(input): Promise<TranslateSessionChunkResult> {
      if (!translateTrackFn) {
        throw new Error("TranslatedTrackSession requires translateTrack before translateChunk");
      }
      const { chunkIndex, chunkFromSec, chunkToSec, l1Index, baseContext, providerResolution, signal } =
        input;
      const items = input.items ?? primaryByChunk.get(chunkIndex) ?? [];
      if (items.length === 0) {
        return { status: "done", items: [] };
      }

      if (isStale() || signal?.aborted) {
        return { status: "aborted", items: [] };
      }

      calibrateColdStartProtocolIfNeeded(items);

      const revisionAtStart = primaryRevisionByChunk.get(chunkIndex) ?? 0;
      const allPrimary = getPrimaryItems();
      const previousLines = runtime.extractPreviousLines
        ? runtime.extractPreviousLines(allPrimary, collectSecondary("completed"), chunkFromSec, 2)
        : [];
      const resolvedGlossary = baseContext?.glossary ?? activeGlossary;
      const chunkL1 =
        l1Index && runtime.resolveL1ChapterContext
          ? runtime.resolveL1ChapterContext({
              l1Index,
              chunkFromSec,
              chunkToSec,
              items,
              ...(resolvedGlossary !== undefined ? { glossary: resolvedGlossary } : {})
            })
          : {};
      const chunkContext = baseContext
        ? {
            ...baseContext,
            ...chunkL1
          }
        : undefined;

      let hadStreamingBeforeCleanup = false;
      const segmentationStrategy = runtime.getSegmentationStrategy?.();
      try {
        const translated = await translateTrackFn({
          ...(deps.onRetry ? { onRetry: deps.onRetry } : {}),
          items,
          targetLang,
          ...(explicitProtocolMode !== undefined ? { mode: explicitProtocolMode } : {}),
          ...(segmentationStrategy !== undefined ? { segmentationStrategy } : {}),
          selectedSubtitleId: source.isAsrSource ? "asr" : selectedId,
          ...(!source.isAsrSource ? { selectedSubtitleLang: selectedLang } : {}),
          trackLan,
          ...(source.isAsrSource
            ? {}
            : {
                ...(source.origin !== undefined ? { origin: source.origin } : {}),
                ...(source.kind !== undefined ? { kind: source.kind } : {}),
                ...(source.source !== undefined ? { source: source.source } : {})
              }),
          ...(providerResolution ? { providerResolution } : {}),
          fallbackToOriginal: false,
          chunkFromSec,
          chunkToSec,
          ...(l1Index ? { l1Index } : {}),
          ...(chunkContext
            ? { context: chunkContext }
            : {
                ...(chunkL1.chapterContext ? { chapterContext: chunkL1.chapterContext } : {}),
                ...(chunkL1.referenceEntities?.length
                  ? { referenceEntities: chunkL1.referenceEntities }
                  : {})
              }),
          ...(previousLines.length > 0 ? { previousLines } : {}),
          ...(signal !== undefined ? { signal } : {}),
          onCueReady: (cue) => {
            if (isStale() || signal?.aborted) {
              return;
            }
            if ((primaryRevisionByChunk.get(chunkIndex) ?? 0) !== revisionAtStart) {
              return;
            }
            const text = String(cue.translation ?? "").trim();
            if (!text || !(cue.to > cue.from)) {
              return;
            }
            let streaming = streamingCuesByChunk.get(chunkIndex);
            invalidateSecondaryCache(!streaming);
            if (!streaming) {
              streaming = { cues: new Map(), sorted: null };
              streamingCuesByChunk.set(chunkIndex, streaming);
            }
            const cueItem: SubtitleBodyItem = {
              from: cue.from,
              to: cue.to,
              content: text
            };
            streaming.cues.set(buildCueDedupeKey(cue), cueItem);
            streaming.sorted = null;

            hasUnflushedStreamingCues = true;
            if (bvid && cid && !persistenceLockedForMixedFallback) {
              storage.scheduleWrite({
                bvid,
                cid,
                sourceTrackKey: sourceKey,
                targetLang: canonicalTargetLang,
                translationSig,
                mode: protocolMode,
                items: [cueItem]
              });
            }
            deps.onStreamingUpdate?.({ items: getDisplaySecondary(), cue: cueItem });
            enqueuePreview(chunkIndex);
          }
        });

        hadStreamingBeforeCleanup = streamingCuesByChunk.has(chunkIndex);
        streamingCuesByChunk.delete(chunkIndex);
        invalidateSecondaryCache();
        if (isStale() || signal?.aborted) {
          if (hadStreamingBeforeCleanup) {
            await persistQueue
              .catch(() => {})
              .then(() => rollbackChunkCacheRange(chunkIndex, chunkFromSec, chunkToSec));
          }
          return { status: "aborted", items: [] };
        }

        if ((primaryRevisionByChunk.get(chunkIndex) ?? 0) !== revisionAtStart) {
          if (hadStreamingBeforeCleanup) {
            await persistQueue
              .catch(() => {})
              .then(() => rollbackChunkCacheRange(chunkIndex, chunkFromSec, chunkToSec));
          }
          return { status: "stale-revision", items: [] };
        }

        const usable = sortSubtitleItemsByFrom(
          (Array.isArray(translated?.translations) ? translated.translations : []).filter(
            isUsableSubtitleItem
          )
        );
        const speechItems = getTranslatableSpeechItems(items);
        if (speechItems.length > 0 && usable.length === 0) {
          throw new Error("字幕翻译未返回有效译文");
        }
        const isComplete = isChunkSpeechCovered(items, buildSecondaryAlignment(usable));
        if (usable.length > 0) {
          completedSecondaryByChunk.set(chunkIndex, usable);
          invalidateSecondaryCache();
        }
        if (isComplete) {
          doneChunks.add(chunkIndex);
        } else {
          doneChunks.delete(chunkIndex);
        }

        const displayBody = getDisplaySecondary().slice();
        const completedBody = collectSecondary("completed");
        const updatedRange = computeItemsRange(usable.length > 0 ? usable : items);
        const chunkReplaceRange =
          chunkToSec > chunkFromSec ? { from: chunkFromSec, to: chunkToSec } : undefined;
        if (usable.length > 0 || deps.onBeforePersistChunk) {
          hasUnflushedStreamingCues = false;
          await enqueuePersist(async () => {
            await deps.onBeforePersistChunk?.({ chunkIndex, displayBody, completedBody });
            if (isStale()) {
              return;
            }
            await persistSecondarySnapshot(
              displayBody,
              deps.saveCustomCache ? displayBody : completedBody,
              chunkReplaceRange
            );
            if (!isStale()) {
              deps.onAfterPersistChunk?.({
                chunkIndex,
                displayBody,
                completedBody,
                ...(updatedRange !== undefined ? { updatedRange } : {})
              });
            }
          });
        }

        return {
          status: isComplete ? "done" : "incomplete",
          items: usable
        };
      } catch (err) {
        const hadStreamingForChunk = hadStreamingBeforeCleanup || streamingCuesByChunk.has(chunkIndex);
        streamingCuesByChunk.delete(chunkIndex);
        invalidateSecondaryCache();
        if (hadStreamingForChunk && !isStale() && !signal?.aborted) {
          const rolledBack = getDisplaySecondary().slice();
          await enqueuePersist(async () => {
            if (bvid && cid && !persistenceLockedForMixedFallback) {
              if (rolledBack.length > 0) {
                storage.scheduleWrite({
                  bvid,
                  cid,
                  sourceTrackKey: sourceKey,
                  targetLang: canonicalTargetLang,
                  translationSig,
                  mode: protocolMode,
                  items: [],
                  replaceRange: { from: chunkFromSec, to: chunkToSec }
                });
              } else {
                hasUnflushedStreamingCues = false;
                await rollbackChunkCacheRange(chunkIndex, chunkFromSec, chunkToSec);
              }
            }
            if (commitSecondary) {
              await commitSecondary({
                body: rolledBack,
                subtitleId: slotId,
                subtitleUrl: "",
                ...(runId !== undefined ? { runId } : {})
              });
            }
          }).catch((rollbackErr) => {
            warnUnlessStaleRun(
              "[BILISCRIPT] failed to rollback translated subtitle chunk",
              { bvid, cid, chunkIndex },
              rollbackErr
            );
          });
        } else if (hadStreamingForChunk) {
          hasUnflushedStreamingCues = false;
          await persistQueue
            .catch(() => {})
            .then(() => rollbackChunkCacheRange(chunkIndex, chunkFromSec, chunkToSec));
        }
        throw err;
      }
    },

    async persistCurrent(): Promise<void> {
      const displayBody = getDisplaySecondary().slice();
      const completedBody = collectSecondary("completed");
      hasUnflushedStreamingCues = false;
      await enqueuePersist(async () => {
        await deps.onBeforePersistChunk?.({ chunkIndex: -1, displayBody, completedBody });
        if (isStale()) {
          return;
        }
        await persistSecondarySnapshot(
          displayBody,
          deps.saveCustomCache ? displayBody : completedBody
        );
        if (!isStale()) {
          deps.onAfterPersistChunk?.({
            chunkIndex: -1,
            displayBody,
            completedBody
          });
        }
      });
    },

    async flush(): Promise<void> {
      const snapItems = getDisplaySecondary().slice();
      const hadStreaming = hasUnflushedStreamingCues;
      hasUnflushedStreamingCues = false;

      await persistQueue.catch(() => {});
      const tasks: Promise<unknown>[] = [
        storage.flushCache(bvid && cid ? { bvid, cid } : undefined)
      ];
      if (
        hadStreaming &&
        !persistenceLockedForMixedFallback &&
        deps.saveCustomCache &&
        legacyCacheKey &&
        snapItems.length > 0
      ) {
        tasks.push(Promise.resolve(deps.saveCustomCache(legacyCacheKey, snapItems)));
      }
      await Promise.allSettled(tasks);
    }
  };
}
