import type { SiteId } from "@biliscript/core/shared/site";
import { toVideoStorageIdentity, type VideoRef } from "@biliscript/core/shared/video-ref";
import { fetchSubtitleBodyJson, type SubtitleTrack } from "@biliscript/core/bilibili/video-api";
import type { SubtitleBodyItem } from "@biliscript/core/ai/types";
import {
  loadPreferredNativeSubtitleCore,
  type LoadedNativeSubtitle,
  type SubtitleTrackCandidate
} from "@biliscript/core/subtitle/body";
import type { PreferredNativeSubtitleRequest } from "./body.js";
import { isLegacyLocalMigrationDone, resolveDirectSubtitleStore } from "./direct-store.js";
import { resolveVideoStorageIdentity, sanitizeMonolingualItems } from "./idb-store.js";
import { SUBTITLE_CACHE_KEY_PREFIX, parseSubtitleCacheKey } from "@biliscript/core/subtitle/legacy-key";
import { subtitleSourceKey, type TrackIdentity } from "@biliscript/core/subtitle/source-key";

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
}): Promise<boolean> {
  if (isPreview) {
    return false;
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
    return false;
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
  return true;
}

export function loadDirectPreferredNativeSubtitle<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
>({ transport, ...request }: PreferredNativeSubtitleRequest<TTrack>): Promise<LoadedNativeSubtitle<TBody, TTrack> | null> {
  return loadPreferredNativeSubtitleCore<TBody, TTrack>({
    ...request,
    fetchBodyForUrl: (url) => fetchSubtitleBodyJson<TBody>(transport, url),
    cache: {
      getCacheKey: buildDirectSubtitleCacheKey,
      load: async (key) => (await loadDirectSubtitleFromCache(key)) as TBody[] | null,
      clear: clearDirectSubtitleCacheByKey,
      save: async (key, body) => {
        const parsed = parseSubtitleCacheKey(key);
        if (parsed?.kind !== "raw") {
          return { ok: false };
        }
        const { bvid, cid, trackKey } = parsed;
        return resolveDirectSubtitleStore()
          .putRawTrack({ bvid, cid, trackKey, items: sanitizeMonolingualItems(body) })
          .catch(() => ({ ok: false }));
      }
    }
  });
}
