import {
  detectSiteFromUrl,
  normalizeSiteId,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  fromLegacyVideoStoragePair,
  toVideoStorageIdentity,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { fetchSubtitleBodyJson, type SubtitleTrack } from "@biliscript/core/bilibili/video-api";
import type { SubtitleBodyItem } from "@biliscript/core/ai/types";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { isLegacyLocalMigrationDone, resolveDirectSubtitleStore } from "./direct-store.js";
import { resolveVideoStorageIdentity, sanitizeMonolingualItems } from "./idb-store.js";
import { SUBTITLE_CACHE_KEY_PREFIX, parseSubtitleCacheKey } from "@biliscript/core/subtitle/legacy-key";
import { buildSubtitleCandidates } from "@biliscript/core/subtitle/signature";
import { subtitleSourceKey, trackIdentity, type TrackIdentity } from "@biliscript/core/subtitle/source-key";
import {
  normalizeSubtitleTracks,
  pickPreferredSubtitle,
  resolveTrackTarget,
  type SubtitleTrackCandidate
} from "@biliscript/core/subtitle/track-selection-core";

export function buildDirectSubtitleCacheKey({
  videoRef,
  bvid,
  cid,
  identity,
  site
}: {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  identity: TrackIdentity;
  site?: SiteId;
}): string {
  const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
  return `${SUBTITLE_CACHE_KEY_PREFIX}${resolved.bvid}_${resolved.cid}_${subtitleSourceKey(identity)}`;
}

export async function loadDirectSubtitleFromCache(cacheKey: string): Promise<SubtitleBodyItem[] | null> {
  try {
    const parsed = parseSubtitleCacheKey(cacheKey);
    if (!parsed || parsed.kind !== "raw") {
      return null;
    }
    const hit = await resolveDirectSubtitleStore().getRawTrack(parsed.bvid, parsed.cid, parsed.trackKey);
    return Array.isArray(hit) && hit.length > 0 ? hit : null;
  } catch {
    return null;
  }
}

export async function clearDirectSubtitleCacheByKey(cacheKey: string): Promise<void> {
  try {
    const parsed = parseSubtitleCacheKey(cacheKey);
    if (parsed) {
      const store = resolveDirectSubtitleStore();
      if (parsed.kind === "raw") {
        await store.deleteTrackEntry({
          bvid: parsed.bvid,
          cid: parsed.cid,
          tier: "rawTracks",
          key: parsed.trackKey
        });
      } else {
        await store.clearTranslatedTracksForPage({
          bvid: parsed.bvid,
          cid: parsed.cid,
          sourceTrackKey: parsed.sourceTrackKey
        });
      }
    }
    if (globalThis.chrome?.storage?.local && !(await isLegacyLocalMigrationDone(resolveDirectSubtitleStore()))) {
      await chrome.storage.local.remove(cacheKey);
    }
  } catch {
  }
}

export async function persistDirectAsrSubtitleToCache({
  videoRef,
  bvid,
  cid,
  identity,
  body,
  site,
  isPreview
}: {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  identity: TrackIdentity;
  body: unknown[];
  site?: SiteId;
  isPreview?: boolean;
}): Promise<void> {
  if (isPreview) {
    return;
  }
  const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
  const trackKey = subtitleSourceKey(identity);
  const store = resolveDirectSubtitleStore();
  const res = await store.putRawTrack({
    ...(videoRef !== undefined ? { videoRef } : {}),
    bvid: resolved.bvid,
    cid: resolved.cid,
    trackKey,
    ...(identity.kind === "asr" ? { lang: String(identity.lang || "") } : {}),
    kind: "asr",
    items: sanitizeMonolingualItems(body)
  });
  if (!res.ok) {
    return;
  }
  await store.pruneAsrVariants({
    bvid: resolved.bvid,
    cid: resolved.cid,
    keepTrackKey: trackKey
  });
  await store.clearTranslatedTracksForPage({
    bvid: resolved.bvid,
    cid: resolved.cid,
    sourceTrackKey: "asr"
  });
}

function resolveDirectBodyIdentity({
  videoRef,
  site,
  bvid,
  cid,
  url
}: {
  videoRef?: VideoRef;
  site?: SiteId;
  bvid: string;
  cid: string;
  url: string;
}) {
  const parsedRef =
    videoRef ??
    fromLegacyVideoStoragePair({
      bvid,
      cid,
      ...(site !== undefined ? { site: normalizeSiteId(site) } : {})
    });
  if (parsedRef) {
    return toVideoStorageIdentity(parsedRef);
  }
  const activeSite = site !== undefined ? normalizeSiteId(site) : detectSiteFromUrl(url);
  return resolveVideoStorageIdentity(bvid, cid, activeSite);
}

export async function loadDirectPreferredNativeSubtitle<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
>({
  videoRef,
  site,
  tracks,
  bvid,
  cid,
  videoDuration,
  isPreview = false,
  transport
}: {
  videoRef?: VideoRef;
  site?: SiteId;
  tracks: TTrack[] | null | undefined;
  bvid: string;
  cid: string;
  videoDuration: number;
  isPreview?: boolean;
  transport: JsonTransport;
}): Promise<{ tracks: TTrack[]; track: TTrack; body: TBody[] } | null> {
  const normalizedTracks = normalizeSubtitleTracks(tracks);
  if (normalizedTracks.length === 0) {
    return null;
  }
  const preferredTrack = pickPreferredSubtitle(normalizedTracks);
  const candidates = buildSubtitleCandidates(normalizedTracks, preferredTrack);
  if (candidates.length === 0) {
    return null;
  }

  let lastError: unknown = null;
  const store = resolveDirectSubtitleStore();
  for (const track of candidates) {
    try {
      const target = resolveTrackTarget(track);
      if (!target.url) {
        throw new Error("字幕 URL 为空。");
      }
      const trackSite = track.site ?? site;
      const resolved = resolveDirectBodyIdentity({
        ...(videoRef !== undefined ? { videoRef } : {}),
        ...(trackSite !== undefined ? { site: trackSite } : {}),
        bvid,
        cid,
        url: target.url
      });
      const trackKey = subtitleSourceKey(trackIdentity(target.id, target.url, target.lang));
      const cacheKey = `${SUBTITLE_CACHE_KEY_PREFIX}${resolved.bvid}_${resolved.cid}_${trackKey}`;

      const cachedBody = await store.getRawTrack(resolved.bvid, resolved.cid, trackKey).catch(() => null);
      if (Array.isArray(cachedBody) && cachedBody.length > 0) {
        if (validateSubtitleByDuration(cachedBody, videoDuration).ok) {
          return { tracks: normalizedTracks, track, body: cachedBody as TBody[] };
        }
        await clearDirectSubtitleCacheByKey(cacheKey);
      }

      const body = await fetchSubtitleBodyJson<TBody>(transport, target.url);
      if (!Array.isArray(body) || body.length === 0) {
        throw new Error("字幕文件为空。");
      }
      if (!validateSubtitleByDuration(body, videoDuration).ok) {
        throw new Error("字幕时长与当前视频不匹配。");
      }
      if (!isPreview) {
        await store
          .putRawTrack({
            bvid: resolved.bvid,
            cid: resolved.cid,
            trackKey,
            items: sanitizeMonolingualItems(body)
          })
          .catch(() => {});
      }
      return { tracks: normalizedTracks, track, body };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("这个视频暂时没有可用字幕。");
}
