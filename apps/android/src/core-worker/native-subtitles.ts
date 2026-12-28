import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { inspectBiliSubtitles } from "@biliscript/core/bilibili/subtitle-inspection";
import {
  fetchSubtitleBodyJson,
  type ResolvedBiliTargetUnit, type SubtitleTrack
} from "@biliscript/core/bilibili/video-api";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { withActiveClipEvictionLock } from "@biliscript/core/settings/cache-lru";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { loadPreferredNativeSubtitleCore, type SubtitleBodyCacheAdapter } from "@biliscript/core/subtitle/body";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { taskRetry } from "./diagnostics";

export interface NativeSubtitleSource {
  clipKey: string;
  unit: ResolvedBiliTargetUnit;
  transport: JsonTransport;
}

export function inspectSubtitles(
  { unit, transport }: NativeSubtitleSource,
  signWbiUrl?: (url: string) => Promise<string>
) {
  return inspectBiliSubtitles(unit, async (request, options) => {
    const target = signWbiUrl && request.includes("/x/player/wbi/")
      ? await signWbiUrl(request).catch(() => request) : request;
    return transport(target, options);
  }, taskRetry);
}

export function createSubtitleCacheAdapter(
  storage: StoragePort,
  clipKey: string
): SubtitleBodyCacheAdapter<SubtitleBodyItem> {
  return {
    getCacheKey: ({ bvid, cid, identity }) =>
      `${SUBTITLE_CACHE_KEY_PREFIX}${bvid}_${cid}_${subtitleSourceKey(identity)}`,
    async load(key) {
      const items = normalizeSubtitleItems(await storage.get("cache", key));
      if (items.length) await storage.touchCacheEntry(key);
      return items;
    },
    save: (key, body) =>
      storage.writeCacheEntry(key, body, { family: SUBTITLE_CACHE_KEY_PREFIX, clipKey }),
    clear: (key) => storage.remove("cache", key)
  };
}

export function loadNativeSubtitles(
  storage: StoragePort,
  { clipKey, unit, transport }: NativeSubtitleSource,
  tracks: SubtitleTrack[]
) {
  return withActiveClipEvictionLock(storage, clipKey, () =>
    loadPreferredNativeSubtitleCore({
      site: "bilibili",
      bvid: unit.storageBvid,
      cid: unit.cid,
      videoDuration: unit.duration,
      isPreview: unit.isPreview,
      tracks,
      onRetry: taskRetry,
      cache: createSubtitleCacheAdapter(storage, clipKey),
      fetchBodyForUrl: async url => normalizeSubtitleItems(await fetchSubtitleBodyJson(transport, url))
    })
  );
}
