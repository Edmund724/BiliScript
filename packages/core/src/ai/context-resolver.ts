import { isRecord } from "../shared/record.js";
import {
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  formatBiliSubtitleAccessBlockerMessage,
  resolveBiliSubtitleAccessBlocker
} from "../bilibili/video-api.js";
import type { JsonTransport } from "../bilibili/gateway-core.js";
import {
  extractPageIndexFromUrl,
  buildCanonicalVideoUrl,
  type BiliResolvedTarget
} from "../bilibili/video-id-shared.js";
import {
  loadPreferredNativeSubtitleCore,
  type LoadedNativeSubtitle
} from "../subtitle/body.js";
import { validateSubtitleByDuration } from "../subtitle/duration-validation.js";
import { normalizeSubtitleItems } from "../subtitle/signature.js";
import {
  buildSubtitleSourceKey,
  isAsrVariantSourceKey,
  subtitleSourceKey
} from "../subtitle/source-key.js";
import type { SubtitleTrackKind } from "../subtitle/track-selection-core.js";
import { parseBiliStorageId, type BiliStorageId } from "../shared/brand.js";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import {
  parseVideoRef,
  toLegacyVideoStoragePair,
  toVideoStorageIdentity,
  type YoutubeVideoRef
} from "../shared/video-ref.js";
import { createFetchedContextPayload } from "../settings/context-payload.js";
import { normalizeSubtitleSegmentationStrategy } from "../settings/validators.js";
import type { Settings } from "../settings/defaults.js";
import type { ChapterItem, SubtitleBodyItem, SubtitleOption, SubtitleTrack } from "../shared/video-dto.js";
import {
  ANALYSIS_FINAL_PREFIX,
  L1_INDEX_CACHE_PREFIX,
  isOverviewShape,
  parseL1VideoIndexCacheRecord
} from "./l1-chapter-index.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";
import type { OverviewAnalysis } from "./analysis-validate.js";
import { buildAiContextRef } from "./conversation.js";
import type { AiContext } from "./types.js";

export type ContextResolverTrackStorageKind = SubtitleTrackKind;

export interface ContextResolverRawTrackRecord {
  trackKey: string;
  lang?: string;
  kind?: ContextResolverTrackStorageKind;
  items: SubtitleBodyItem[];
  updatedAt: number;
}

export interface ContextResolverSegmentedTrackRecord {
  key: string;
  trackKey: string;
  segmentationSig: string;
  items: SubtitleBodyItem[];
  updatedAt: number;
}

export interface ContextResolverPageRecord {
  bvid: string;
  cid: string;
  rawTracks?: Record<string, ContextResolverRawTrackRecord>;
  segmentedTracks?: Record<string, ContextResolverSegmentedTrackRecord>;
}

export interface ContextResolverArtifactRecord {
  key: string;
  cid: string;
  payload: unknown;
  updatedAt: number;
}

export interface ContextResolverSubtitleStore {
  getPageRecord(bvid: string, cid: string): Promise<ContextResolverPageRecord | null | undefined>;
  getRawTrack(bvid: string, cid: string, trackKey: string): Promise<SubtitleBodyItem[] | null | undefined>;
  getSegmentedTrack(
    bvid: string,
    cid: string,
    trackKey: string,
    segmentationSig: string
  ): Promise<SubtitleBodyItem[] | null | undefined>;
  listAiArtifactsByFamilyBvid(
    family: string,
    bvid: string
  ): Promise<ContextResolverArtifactRecord[]>;
}

export interface ContextResolverNativeSubtitleInput {
  tracks: SubtitleTrack[];
  preferred?: {
    previousId?: string;
    previousUrl?: string;
    previousLang?: string;
  };
  bvid: string;
  cid: string;
  videoDuration: number;
  isPreview?: boolean;
  transport: JsonTransport;
}

export interface ResolveAiConversationContextDeps {
  biliTransport: JsonTransport;
  getSettings: () => Promise<Partial<Settings>>;
  resolveSubtitleStore: () => ContextResolverSubtitleStore;
  buildSegmentationSignature?: (input: { strategy?: unknown; lang?: unknown }) => string;
  buildSegmentedTrackMapKey?: (trackKey: string, segmentationSig: string) => string;
  loadPreferredNativeSubtitle?: (
    input: ContextResolverNativeSubtitleInput
  ) => Promise<LoadedNativeSubtitle<SubtitleBodyItem, SubtitleTrack> | null>;
}

export interface ResolveAiConversationPageRefDeps {
  biliTransport: JsonTransport;
}

export const YOUTUBE_CACHE_EVICTED = "YOUTUBE_CACHE_EVICTED";
export const YOUTUBE_CACHE_EVICTED_MESSAGE =
  "该 YouTube 视频的本地字幕缓存已被自动清理，历史对话仍可只读查看；如需继续追问，请重新打开原视频页面并加载字幕。";

export type YoutubeCacheEvictedError = Error & { code: typeof YOUTUBE_CACHE_EVICTED };

export function createYoutubeCacheEvictedError(
  message = YOUTUBE_CACHE_EVICTED_MESSAGE
): YoutubeCacheEvictedError {
  return Object.assign(new Error(message), { code: YOUTUBE_CACHE_EVICTED } as const);
}

export function isYoutubeCacheEvictedError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  if ("code" in error && error.code === YOUTUBE_CACHE_EVICTED) {
    return true;
  }
  return "message" in error && typeof error.message === "string" && error.message.includes(YOUTUBE_CACHE_EVICTED);
}

function resolveQueryPageIndex(ref: AiContext): number {
  const urlPage = extractPageIndexFromUrl(ref.url || "");
  if (urlPage > 1) {
    return urlPage;
  }
  return Number(ref.pageIndex) > 0 ? Number(ref.pageIndex) : 1;
}

function nonEmptyTracks<T extends { items?: SubtitleBodyItem[] }>(
  records: Record<string, T> | undefined
): T[] {
  return Object.values(records || {}).filter(
    (entry) => entry && Array.isArray(entry.items) && entry.items.length > 0
  );
}

function scoreTrackCandidate(
  trackKey: string,
  lang: string | undefined,
  preferredSourceKey: string,
  preferredLang: string
): number {
  if (preferredSourceKey && trackKey === preferredSourceKey) {
    return 3;
  }
  if (preferredLang && String(lang || "").trim().toLowerCase() === preferredLang) {
    return 2;
  }
  return 1;
}

function pickPreferredRawTrack(
  rawTracks: ContextResolverRawTrackRecord[],
  preferredSourceKey: string,
  preferredLang: string
): ContextResolverRawTrackRecord | null {
  if (rawTracks.length === 0) {
    return null;
  }
  const sorted = [...rawTracks].sort((a, b) => {
    const scoreDiff =
      scoreTrackCandidate(b.trackKey, b.lang, preferredSourceKey, preferredLang) -
      scoreTrackCandidate(a.trackKey, a.lang, preferredSourceKey, preferredLang);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    return Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
  });
  return sorted[0] ?? null;
}

function defaultBuildSegmentedTrackMapKey(trackKey: string, segmentationSig: string): string {
  return `${String(trackKey || "").trim()}:${String(segmentationSig || "").trim()}`;
}

function pickSegmentedTrackForSource(
  pageRecord: ContextResolverPageRecord,
  segmentedTracks: ContextResolverSegmentedTrackRecord[],
  trackKey: string,
  lang: string | undefined,
  settings: Partial<Settings>,
  deps: Pick<ResolveAiConversationContextDeps, "buildSegmentationSignature" | "buildSegmentedTrackMapKey">
): ContextResolverSegmentedTrackRecord | null {
  const strategy = normalizeSubtitleSegmentationStrategy(settings.subtitleSegmentationStrategy);
  if (strategy === "off") {
    return null;
  }
  if (deps.buildSegmentationSignature) {
    const segSig = deps.buildSegmentationSignature({ strategy, lang });
    const buildMapKey = deps.buildSegmentedTrackMapKey ?? defaultBuildSegmentedTrackMapKey;
    const exactKey = buildMapKey(trackKey, segSig);
    const exact = pageRecord.segmentedTracks?.[exactKey];
    if (exact && Array.isArray(exact.items) && exact.items.length > 0) {
      return exact;
    }
    return null;
  }
  const matching = segmentedTracks
    .filter((entry) => entry.trackKey === trackKey)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  return matching[0] ?? null;
}

function extractValidArtifactPayload<T>(
  payload: unknown,
  field: string,
  parse: (value: unknown) => T | null
): T | null {
  const direct = parse(payload);
  if (direct !== null) {
    return direct;
  }
  if (isRecord(payload)) {
    return parse(payload[field]);
  }
  return null;
}

function pickBestArtifact<T>(
  records: ContextResolverArtifactRecord[],
  storageCid: string,
  preferredMarker: string,
  field: string,
  parse: (value: unknown) => T | null
): T | null {
  const sorted = records
    .filter((record) => !record.cid || record.cid === storageCid)
    .sort((a, b) => {
      const aMatch = preferredMarker && String(a.key || "").includes(preferredMarker) ? 1 : 0;
      const bMatch = preferredMarker && String(b.key || "").includes(preferredMarker) ? 1 : 0;
      if (aMatch !== bMatch) {
        return bMatch - aMatch;
      }
      return Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    });
  for (const record of sorted) {
    const valid = extractValidArtifactPayload(record.payload, field, parse);
    if (valid) {
      return valid;
    }
  }
  return null;
}

async function loadYoutubeCachedArtifacts(
  store: ContextResolverSubtitleStore,
  storageBvid: string,
  storageCid: string,
  sourceKey: string
): Promise<{ l1Index: L1VideoIndexCacheRecord | null; analysisFinal: OverviewAnalysis | null }> {
  const preferredMarker = sourceKey ? `${storageBvid}_${storageCid}_${sourceKey}_` : "";
  try {
    const [l1Records, analysisRecords] = await Promise.all([
      store.listAiArtifactsByFamilyBvid(L1_INDEX_CACHE_PREFIX, storageBvid),
      store.listAiArtifactsByFamilyBvid(ANALYSIS_FINAL_PREFIX, storageBvid)
    ]);
    return {
      l1Index: pickBestArtifact(l1Records, storageCid, preferredMarker, "index", parseL1VideoIndexCacheRecord),
      analysisFinal: pickBestArtifact(analysisRecords, storageCid, preferredMarker, "analysis", (value) =>
        isOverviewShape(value) ? value : null
      )
    };
  } catch {
    return { l1Index: null, analysisFinal: null };
  }
}

function toBiliResolvedTarget(storageId: BiliStorageId): BiliResolvedTarget {
  const decoded = decodeBiliEpisodeStorageKey(storageId);
  if (decoded) {
    return {
      kind: decoded.kind,
      targetType: "ep",
      id: decoded.epId
    };
  }
  return {
    kind: "ugc",
    bvid: storageId
  };
}

type ContextResolveTarget =
  | { readonly site: "youtube"; readonly videoRef: YoutubeVideoRef }
  | { readonly site: "bilibili"; readonly bvid: BiliStorageId; readonly cid?: string };

function parseContextResolveTarget(ref: AiContext): ContextResolveTarget | null {
  const parsed = parseVideoRef(ref);
  if (parsed) {
    switch (parsed.site) {
      case "youtube":
        return { site: "youtube", videoRef: parsed };
      case "bilibili":
        return { site: "bilibili", bvid: parsed.bvid, cid: parsed.cid };
      default: {
        const _exhaustive: never = parsed;
        return _exhaustive;
      }
    }
  }
  if (ref.site === "youtube") {
    return null;
  }
  const bvid = parseBiliStorageId(ref.bvid);
  if (!bvid) {
    return null;
  }
  const cid = String(ref.cid || "").trim();
  return {
    site: "bilibili",
    bvid,
    ...(cid ? { cid } : {})
  };
}

async function defaultLoadPreferredNativeSubtitle(
  input: ContextResolverNativeSubtitleInput
): Promise<LoadedNativeSubtitle<SubtitleBodyItem, SubtitleTrack> | null> {
  return loadPreferredNativeSubtitleCore<SubtitleBodyItem, SubtitleTrack>({
    tracks: input.tracks,
    ...(input.preferred !== undefined ? { preferred: input.preferred } : {}),
    bvid: input.bvid,
    cid: input.cid,
    videoDuration: input.videoDuration,
    ...(input.isPreview !== undefined ? { isPreview: input.isPreview } : {}),
    cache: {
      getCacheKey: ({ bvid, cid, identity }) => `${bvid}_${cid}_${subtitleSourceKey(identity)}`,
      load: async () => null,
      save: async () => undefined,
      clear: async () => undefined
    },
    fetchBodyForUrl: (url) => fetchSubtitleBodyJson<SubtitleBodyItem>(input.transport, url)
  });
}

async function resolveYoutubeCachedContext(
  ref: AiContext,
  videoRef: YoutubeVideoRef,
  deps: ResolveAiConversationContextDeps
): Promise<AiContext> {
  const settings = await deps.getSettings();
  const store = deps.resolveSubtitleStore();
  const storageKey = toVideoStorageIdentity(videoRef);
  const legacyPair = toLegacyVideoStoragePair(videoRef);
  const pageRecord = await store.getPageRecord(storageKey.bvid, storageKey.cid);
  if (!pageRecord) {
    throw createYoutubeCacheEvictedError();
  }

  const hasPreferredRef = Boolean(ref.selectedSubtitleId || ref.selectedSubtitleUrl || ref.subtitleLang);
  const preferredSourceKey = hasPreferredRef
    ? buildSubtitleSourceKey(ref.selectedSubtitleId, ref.selectedSubtitleUrl, ref.subtitleLang)
    : "";
  const preferredLang = String(ref.subtitleLang || "").trim().toLowerCase();
  const strategy = normalizeSubtitleSegmentationStrategy(settings.subtitleSegmentationStrategy);
  const rawTracks = nonEmptyTracks(pageRecord.rawTracks);
  const segmentedTracks = strategy === "off" ? [] : nonEmptyTracks(pageRecord.segmentedTracks);
  const chosenRaw = pickPreferredRawTrack(rawTracks, preferredSourceKey, preferredLang);

  let subtitleBody: SubtitleBodyItem[] = [];
  let rawSubtitleBody: SubtitleBodyItem[] = [];
  let matchedTrackKey = "";
  let matchedLang = "";

  if (chosenRaw) {
    matchedTrackKey = chosenRaw.trackKey;
    matchedLang = String(chosenRaw.lang || "").trim();
    const touchedRaw = await store.getRawTrack(storageKey.bvid, storageKey.cid, chosenRaw.trackKey);
    rawSubtitleBody = Array.isArray(touchedRaw) && touchedRaw.length > 0 ? touchedRaw : chosenRaw.items;
    const chosenSegmented = pickSegmentedTrackForSource(
      pageRecord,
      segmentedTracks,
      chosenRaw.trackKey,
      chosenRaw.lang || ref.subtitleLang,
      settings,
      deps
    );
    if (chosenSegmented) {
      const touched = await store.getSegmentedTrack(
        storageKey.bvid,
        storageKey.cid,
        chosenSegmented.trackKey,
        chosenSegmented.segmentationSig
      );
      subtitleBody = Array.isArray(touched) && touched.length > 0 ? touched : chosenSegmented.items;
    } else {
      subtitleBody = rawSubtitleBody;
    }
  } else if (segmentedTracks.length > 0) {
    const sortedSeg = [...segmentedTracks].sort((a, b) => {
      const aMatch = preferredSourceKey && a.trackKey === preferredSourceKey ? 1 : 0;
      const bMatch = preferredSourceKey && b.trackKey === preferredSourceKey ? 1 : 0;
      if (aMatch !== bMatch) {
        return bMatch - aMatch;
      }
      return Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    });
    const chosenSegmented = sortedSeg[0];
    if (chosenSegmented) {
      matchedTrackKey = chosenSegmented.trackKey;
      const touched = await store.getSegmentedTrack(
        storageKey.bvid,
        storageKey.cid,
        chosenSegmented.trackKey,
        chosenSegmented.segmentationSig
      );
      subtitleBody = Array.isArray(touched) && touched.length > 0 ? touched : chosenSegmented.items;
      rawSubtitleBody = subtitleBody;
    }
  }

  if (subtitleBody.length === 0) {
    throw createYoutubeCacheEvictedError();
  }

  const subtitleLang = String(ref.subtitleLang || matchedLang || "").trim();
  const rawTrackId = matchedTrackKey.startsWith("id_") ? matchedTrackKey.slice(3) : "";
  const selectedSubtitleId = String(ref.selectedSubtitleId || rawTrackId || "").trim();
  const selectedSubtitleUrl = String(ref.selectedSubtitleUrl || "").trim();
  const artifactSourceKey = matchedTrackKey || preferredSourceKey;
  const { l1Index, analysisFinal } = await loadYoutubeCachedArtifacts(
    store,
    storageKey.bvid,
    storageKey.cid,
    artifactSourceKey
  );

  const subtitleOptions: SubtitleOption[] = rawTracks.map((track) => {
    const id = track.trackKey.startsWith("id_") ? track.trackKey.slice(3) : track.trackKey;
    const lan = String(track.lang || subtitleLang || "").trim();
    const kindMeta =
      track.kind === "asr"
        ? { origin: "asr" as const, source: "asr" }
        : track.kind === "youtube-auto"
          ? { origin: "youtube" as const, source: "youtube-auto", kind: "asr" }
          : track.kind === "bili-ai"
            ? { origin: "bilibili" as const, source: "bili-ai" }
            : track.kind === "manual-cc"
              ? { origin: "youtube" as const, source: "youtube-cc" }
              : {};
    return {
      id,
      lan,
      lanDoc: lan,
      subtitleUrl: id === selectedSubtitleId ? selectedSubtitleUrl : "",
      site: "youtube",
      ...kindMeta
    };
  });

  let chapters: ChapterItem[] = [];
  if (Array.isArray(ref.chapters) && ref.chapters.length > 0) {
    chapters = ref.chapters;
  } else if (analysisFinal && Array.isArray(analysisFinal.chapters) && analysisFinal.chapters.length > 0) {
    chapters = analysisFinal.chapters;
  } else if (l1Index && Array.isArray(l1Index.chapters) && l1Index.chapters.length > 0) {
    chapters = l1Index.chapters.map(({ title, from, to }) => ({ title, from, to }));
  }

  const payload = createFetchedContextPayload({
    site: "youtube",
    bvid: legacyPair.bvid,
    cid: legacyPair.cid,
    aid: String(ref.aid || "").trim(),
    title: String(ref.title || "").trim(),
    author: String(ref.author || "").trim(),
    uploadDate: String(ref.uploadDate || "").trim(),
    url: buildCanonicalVideoUrl(videoRef.videoId, 1, "youtube") || String(ref.url || "").trim(),
    pageIndex: 1,
    pageCount: 1,
    pageTitle: String(ref.pageTitle || "").trim(),
    duration: Number(ref.videoDuration) > 0 ? Number(ref.videoDuration) : 0,
    rawSubtitleBody,
    subtitleBody,
    selectedSubtitleId,
    selectedSubtitleUrl,
    subtitleLang,
    subtitleOptions,
    chapters,
    settings
  });

  const { url: resolvedUrl, ...payloadRest } = payload;
  return {
    ...payloadRest,
    ...(resolvedUrl !== undefined ? { url: resolvedUrl } : {}),
    ...(l1Index ? { l1Index } : {}),
    isVideoContext: true
  };
}

async function loadCachedBiliSubtitle(
  bvid: string,
  cid: string,
  videoDuration: number,
  ref: AiContext,
  deps: ResolveAiConversationContextDeps
): Promise<{
  body: SubtitleBodyItem[];
  tracks: SubtitleOption[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  subtitleLang: string;
} | null> {
  const store = deps.resolveSubtitleStore();
  const pageRecord = await store.getPageRecord(bvid, cid).catch(() => null);
  const rawTracks = nonEmptyTracks(pageRecord?.rawTracks);
  if (rawTracks.length === 0) {
    return null;
  }
  const isAsr = (track: ContextResolverRawTrackRecord) =>
    track.kind === "asr" || isAsrVariantSourceKey(track.trackKey);
  const sorted = [...rawTracks].sort((a, b) => {
    const asrDiff = Number(isAsr(b)) - Number(isAsr(a));
    if (asrDiff !== 0) {
      return asrDiff;
    }
    return Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
  });
  for (const track of sorted) {
    const touchedRaw = await store.getRawTrack(bvid, cid, track.trackKey).catch(() => null);
    const sourceItems = Array.isArray(touchedRaw) && touchedRaw.length > 0 ? touchedRaw : track.items;
    const body = normalizeSubtitleItems(sourceItems);
    if (!validateSubtitleByDuration(body, videoDuration).ok) {
      continue;
    }
    const rawTrackId = track.trackKey.startsWith("id_") ? track.trackKey.slice(3) : "";
    const subtitleLang = String(track.lang || ref.subtitleLang || "").trim();
    const selectedSubtitleId = String(rawTrackId || ref.selectedSubtitleId || "").trim();
    const selectedSubtitleUrl = String(ref.selectedSubtitleUrl || "").trim();
    const tracks: SubtitleOption[] = rawTracks.map((entry) => {
      const id = entry.trackKey.startsWith("id_") ? entry.trackKey.slice(3) : entry.trackKey;
      const lan = String(entry.lang || subtitleLang || "").trim();
      const kindMeta = isAsr(entry)
        ? { origin: "asr" as const, source: "asr" }
        : entry.kind === "bili-ai"
          ? { origin: "bilibili" as const, source: "bili-ai" }
          : {};
      return {
        id,
        lan,
        lanDoc: lan,
        subtitleUrl: id === selectedSubtitleId ? selectedSubtitleUrl : "",
        site: "bilibili",
        ...kindMeta
      };
    });
    return {
      body,
      tracks,
      selectedSubtitleId,
      selectedSubtitleUrl,
      subtitleLang
    };
  }
  return null;
}

export async function resolveAiConversationContext(
  contextRef: unknown,
  deps: ResolveAiConversationContextDeps
): Promise<AiContext> {
  const ref = buildAiContextRef(contextRef);
  if (!ref.isVideoContext || !ref.bvid) {
    return {
      ...(ref.site !== undefined ? { site: ref.site } : {}),
      ...(ref.title !== undefined ? { title: ref.title } : {}),
      ...(ref.url !== undefined ? { url: ref.url } : {}),
      ...(ref.author !== undefined ? { author: ref.author } : {}),
      ...(ref.uploadDate !== undefined ? { uploadDate: ref.uploadDate } : {}),
      subtitleBody: [],
      hotComments: [],
      isVideoContext: false
    };
  }

  const target = parseContextResolveTarget(ref);
  if (!target) {
    if (ref.site === "youtube") {
      throw createYoutubeCacheEvictedError();
    }
    return {
      ...(ref.site !== undefined ? { site: ref.site } : {}),
      ...(ref.title !== undefined ? { title: ref.title } : {}),
      ...(ref.url !== undefined ? { url: ref.url } : {}),
      ...(ref.author !== undefined ? { author: ref.author } : {}),
      ...(ref.uploadDate !== undefined ? { uploadDate: ref.uploadDate } : {}),
      subtitleBody: [],
      hotComments: [],
      isVideoContext: false
    };
  }

  switch (target.site) {
    case "youtube":
      return resolveYoutubeCachedContext(ref, target.videoRef, deps);
    case "bilibili": {
      const settings = await deps.getSettings();
      const biliTarget = toBiliResolvedTarget(target.bvid);
      const isEpisodeTarget = biliTarget.kind === "bangumi" || biliTarget.kind === "cheese";
      const unit = await fetchBiliTargetUnit(deps.biliTransport, biliTarget, {
        ...(target.cid !== undefined ? { cid: target.cid } : {}),
        ...(isEpisodeTarget ? { epId: biliTarget.id } : { pageIndex: resolveQueryPageIndex(ref) })
      });
      const videoMeta = unit.meta;
      const aid = unit.aid || String(ref.aid || "").trim();
      const subtitleBundle = await fetchSubtitleBundle(deps.biliTransport, {
        ...unit.subtitleBundleParams,
        ...(aid && !unit.subtitleBundleParams.aid ? { aid } : {})
      });
      const loadNative = deps.loadPreferredNativeSubtitle ?? defaultLoadPreferredNativeSubtitle;
      const loaded = await loadNative({
        tracks: subtitleBundle.tracks,
        preferred: {
          ...(ref.selectedSubtitleId !== undefined ? { previousId: ref.selectedSubtitleId } : {}),
          ...(ref.selectedSubtitleUrl !== undefined ? { previousUrl: ref.selectedSubtitleUrl } : {}),
          ...(ref.subtitleLang !== undefined ? { previousLang: ref.subtitleLang } : {})
        },
        bvid: target.bvid,
        cid: unit.cid,
        videoDuration: unit.duration,
        isPreview: unit.isPreview,
        transport: deps.biliTransport
      });
      const cached = loaded
        ? null
        : await loadCachedBiliSubtitle(
            unit.storageBvid || target.bvid,
            unit.cid,
            unit.duration,
            ref,
            deps
          );
      if (!loaded && !cached) {
        const blocker = resolveBiliSubtitleAccessBlocker(videoMeta, subtitleBundle);
        if (blocker) {
          throw new Error(formatBiliSubtitleAccessBlockerMessage(blocker, "原视频"));
        }
        throw new Error("原视频暂时没有可用字幕");
      }

      const title = String(videoMeta.title || ref.title || "").trim();
      const author = String(videoMeta.author || ref.author || "").trim();
      const uploadDate = String(videoMeta.uploadDate || ref.uploadDate || "").trim();
      const pageTitle = String(unit.pageTitle || ref.pageTitle || "").trim();
      const url =
        buildCanonicalVideoUrl(target.bvid, isEpisodeTarget ? 1 : unit.pageIndex, "bilibili") || ref.url;
      const selectedSubtitleId = loaded
        ? String(loaded.track.id || "").trim()
        : (cached?.selectedSubtitleId ?? "");
      const selectedSubtitleUrl = loaded
        ? String(loaded.track.subtitleUrl || "").trim()
        : (cached?.selectedSubtitleUrl ?? "");
      const subtitleLang = loaded
        ? String(loaded.track.lanDoc || loaded.track.lan || "").trim()
        : (cached?.subtitleLang ?? "");

      const payload = createFetchedContextPayload({
        site: "bilibili",
        bvid: target.bvid,
        cid: unit.cid,
        aid,
        title,
        author,
        ...(videoMeta.authorMid ? { authorMid: videoMeta.authorMid } : {}),
        uploadDate,
        ...(videoMeta.tags !== undefined ? { tags: videoMeta.tags } : {}),
        ...(videoMeta.tagsStatus !== undefined ? { tagsStatus: videoMeta.tagsStatus } : {}),
        url,
        pageIndex: unit.pageIndex,
        pageCount: unit.pageCount,
        pageTitle,
        duration: unit.duration,
        subtitleBody: loaded ? loaded.body : (cached?.body ?? []),
        selectedSubtitleId,
        selectedSubtitleUrl,
        subtitleLang,
        subtitleOptions: loaded ? loaded.tracks : (cached?.tracks ?? []),
        chapters: subtitleBundle.chapters,
        settings
      });
      const { url: resolvedUrl, ...payloadRest } = payload;
      return {
        ...payloadRest,
        ...(resolvedUrl !== undefined ? { url: resolvedUrl } : {}),
        isVideoContext: true
      };
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

export async function resolveAiConversationPageRef(
  contextRef: unknown,
  deps: ResolveAiConversationPageRefDeps
): Promise<{
  url: string;
  bvid: string;
  cid: string;
  pageIndex: number;
  pageTitle: string;
}> {
  const ref = buildAiContextRef(contextRef);
  if (!ref.isVideoContext || !ref.bvid) {
    return {
      url: ref.url || "",
      bvid: ref.bvid || "",
      cid: ref.cid || "",
      pageIndex: Number(ref.pageIndex) > 0 ? Number(ref.pageIndex) : 1,
      pageTitle: ref.pageTitle || ""
    };
  }

  const target = parseContextResolveTarget(ref);
  if (!target) {
    return {
      url: ref.url || "",
      bvid: ref.bvid || "",
      cid: ref.cid || "",
      pageIndex: Number(ref.pageIndex) > 0 ? Number(ref.pageIndex) : 1,
      pageTitle: ref.pageTitle || ""
    };
  }

  switch (target.site) {
    case "youtube": {
      const legacyPair = toLegacyVideoStoragePair(target.videoRef);
      return {
        url: buildCanonicalVideoUrl(target.videoRef.videoId, 1, "youtube") || ref.url || "",
        bvid: legacyPair.bvid,
        cid: legacyPair.cid,
        pageIndex: 1,
        pageTitle: String(ref.pageTitle || "").trim()
      };
    }
    case "bilibili": {
      const biliTarget = toBiliResolvedTarget(target.bvid);
      const isEpisodeTarget = biliTarget.kind === "bangumi" || biliTarget.kind === "cheese";
      const unit = await fetchBiliTargetUnit(deps.biliTransport, biliTarget, {
        ...(target.cid !== undefined ? { cid: target.cid } : {}),
        ...(isEpisodeTarget ? { epId: biliTarget.id } : { pageIndex: resolveQueryPageIndex(ref) })
      });
      return {
        url:
          buildCanonicalVideoUrl(target.bvid, isEpisodeTarget ? 1 : unit.pageIndex, "bilibili") ||
          ref.url ||
          "",
        bvid: target.bvid,
        cid: unit.cid,
        pageIndex: unit.pageIndex,
        pageTitle: String(unit.pageTitle || ref.pageTitle || "").trim()
      };
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}
