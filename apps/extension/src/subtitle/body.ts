import {
  DEFAULT_SUBTITLE_BODY_LOG,
  loadPreferredNativeSubtitleCore,
  loadTrackBodyCore,
  resolveSubtitleBodyTarget,
  type LoadedNativeSubtitle,
  type SubtitleBodyCacheAdapter,
  type SubtitleBodyExit,
  type SubtitleBodyHooks,
  type SubtitleBodyLog,
  type SubtitleTrackCandidate
} from "@biliscript/core/subtitle/body";
import type { SiteId } from "@biliscript/core/shared/site";
import type { VideoRef } from "@biliscript/core/shared/video-ref";
import type { PreferredSubtitleContext } from "@biliscript/core/subtitle/track-selection-core";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { fetchSubtitleBodyJson, type SubtitleTrack } from "@biliscript/core/bilibili/video-api";
import {
  clearSubtitleCacheByKey,
  getSubtitleCacheKey,
  loadSubtitleFromCache,
  saveSubtitleToCache
} from "./cache.js";

export {
  DEFAULT_SUBTITLE_BODY_LOG,
  resolveSubtitleBodyTarget,
  type LoadedNativeSubtitle,
  type SubtitleBodyExit,
  type SubtitleBodyHooks,
  type SubtitleBodyLog,
  type SubtitleTrackCandidate
};

export interface SubtitleBodyRequest<T = unknown> {
  videoRef?: VideoRef;
  site?: SiteId;
  bvid: string;
  cid: string;
  videoDuration: number;
  url: string;
  lang: string;
  subtitleId?: string;
  forceRefresh?: boolean;
  isPreview?: boolean;
  transport: JsonTransport;
  fetchBody?: () => Promise<T[]>;
  checkActive?: () => void;
  onCacheSaveFailed?: () => void;
}

function createExtensionSubtitleCacheAdapter<T>(): SubtitleBodyCacheAdapter<T> {
  return {
    getCacheKey: (input) => getSubtitleCacheKey(input),
    load: async (cacheKey) => {
      const cached = await loadSubtitleFromCache(cacheKey);
      return Array.isArray(cached) ? (cached as T[]) : null;
    },
    save: (cacheKey, body) => saveSubtitleToCache(cacheKey, body),
    clear: (cacheKey) => clearSubtitleCacheByKey(cacheKey)
  };
}

export async function loadTrackBody<T = unknown>(
  {
    videoRef,
    site,
    bvid,
    cid,
    videoDuration,
    url,
    lang,
    subtitleId = "",
    forceRefresh = false,
    isPreview = false,
    transport,
    fetchBody,
    checkActive,
    onCacheSaveFailed
  }: SubtitleBodyRequest<T>,
  hooks: SubtitleBodyHooks<T> = {}
): Promise<T[]> {
  return loadTrackBodyCore<T>(
    {
      ...(videoRef !== undefined ? { videoRef } : {}),
      ...(site !== undefined ? { site } : {}),
      bvid,
      cid,
      videoDuration,
      url,
      lang,
      subtitleId,
      forceRefresh,
      isPreview,
      cache: createExtensionSubtitleCacheAdapter<T>(),
      fetchBody: fetchBody ?? (() => fetchSubtitleBodyJson<T>(transport, url)),
      ...(checkActive !== undefined ? { checkActive } : {}),
      ...(onCacheSaveFailed !== undefined ? { onCacheSaveFailed } : {})
    },
    hooks
  );
}

export interface PreferredNativeSubtitleRequest<
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
> {
  videoRef?: VideoRef;
  site?: SiteId;
  tracks: TTrack[] | null | undefined;
  preferred?: PreferredSubtitleContext;
  bvid: string;
  cid: string;
  videoDuration: number;
  forceRefresh?: boolean;
  isPreview?: boolean;
  transport: JsonTransport;
  checkActive?: () => void;
  onCacheSaveFailed?: () => void;
  log?: SubtitleBodyLog;
}

export async function loadPreferredNativeSubtitle<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
>({
  videoRef,
  site,
  tracks,
  preferred,
  bvid,
  cid,
  videoDuration,
  forceRefresh = false,
  isPreview = false,
  transport,
  checkActive,
  onCacheSaveFailed,
  log
}: PreferredNativeSubtitleRequest<TTrack>): Promise<LoadedNativeSubtitle<TBody, TTrack> | null> {
  return loadPreferredNativeSubtitleCore<TBody, TTrack>({
    ...(videoRef !== undefined ? { videoRef } : {}),
    ...(site !== undefined ? { site } : {}),
    tracks,
    ...(preferred !== undefined ? { preferred } : {}),
    bvid,
    cid,
    videoDuration,
    forceRefresh,
    isPreview,
    cache: createExtensionSubtitleCacheAdapter<TBody>(),
    fetchBodyForUrl: (url) => fetchSubtitleBodyJson<TBody>(transport, url),
    ...(checkActive !== undefined ? { checkActive } : {}),
    ...(onCacheSaveFailed !== undefined ? { onCacheSaveFailed } : {}),
    ...(log !== undefined ? { log } : {})
  });
}
