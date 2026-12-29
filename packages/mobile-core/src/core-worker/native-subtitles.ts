import type { AiContext } from "@biliscript/core/ai/types";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { isCid } from "@biliscript/core/shared/brand";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { inspectBiliSubtitles } from "@biliscript/core/bilibili/subtitle-inspection";
import {
  fetchSubtitleBodyJson,
  type ResolvedBiliTargetUnit, type SubtitleTrack
} from "@biliscript/core/bilibili/video-api";
import { withActiveClipEvictionLock } from "@biliscript/core/settings/cache-lru";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { loadPreferredNativeSubtitleCore, type SubtitleBodyCacheAdapter } from "@biliscript/core/subtitle/body";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { isRecord } from "@biliscript/core/shared/record";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { artifacts, clipLocks, publicReading } from "./storage";
import { taskRetry } from "./diagnostics";

export interface NativeSubtitleSource {
  clipKey: string;
  unit: ResolvedBiliTargetUnit;
  transport: JsonTransport;
}

declare const __httpHasBiliSession: (() => boolean) | undefined;

export function hasBiliSession() {
  return typeof __httpHasBiliSession === "function" && __httpHasBiliSession();
}

export interface SavedReading {
  clipKey: string;
  clip: AiContext;
  pages: { title: string; input: string }[];
}

export function readingHeader(url: string) {
  if (hasBiliSession()) return null;
  const raw = publicReading(url);
  if (!raw) return null;
  const saved: SavedReading = JSON.parse(raw);
  const { clip, clipKey } = saved;
  if (!clip.bvid || !isCid(clip.cid) || clip.url !== url ||
    buildCanonicalVideoUrl(clip.bvid, clip.pageIndex, "bilibili") !== url ||
    clipKey !== buildBilingualVideoKey("bilibili", clip.bvid, clip.cid) || !Array.isArray(saved.pages)) return null;
  return saved;
}

export async function inspectSubtitles(
  { unit, transport }: NativeSubtitleSource,
  signWbiUrl?: (url: string) => Promise<string>
) {
  const signedIn = hasBiliSession();
  let privateTracks = false;
  const result = await inspectBiliSubtitles(unit, async (request, options) => {
    const target = signWbiUrl && request.includes("/x/player/wbi/")
      ? await signWbiUrl(request).catch(() => request) : request;
    const payload = await transport(target, options);
    const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
    privateTracks = Number(data?.login_mid) > 0 || !!data?.need_login_subtitle;
    return payload;
  }, taskRetry);
  const publicTracks = !signedIn && !hasBiliSession() && !privateTracks && !unit.isPreview &&
    result.blocker !== "upower-exclusive";
  return { ...result, publicTracks };
}

export function createSubtitleCacheAdapter(
  clipKey: string
): SubtitleBodyCacheAdapter<SubtitleBodyItem> {
  const cache = artifacts(SUBTITLE_CACHE_KEY_PREFIX, clipKey);
  return {
    getCacheKey: ({ bvid, cid, identity }) =>
      `${SUBTITLE_CACHE_KEY_PREFIX}${bvid}_${cid}_${subtitleSourceKey(identity)}`,
    load: async key => normalizeSubtitleItems(await cache.load(key)),
    save: cache.save,
    clear: key => cache.discard([key])
  };
}

export function loadNativeSubtitles(
  { clipKey, unit, transport }: NativeSubtitleSource,
  tracks: SubtitleTrack[],
  publicTracks: boolean
) {
  const cache = createSubtitleCacheAdapter(clipKey);
  return withActiveClipEvictionLock(clipLocks, clipKey, () =>
    loadPreferredNativeSubtitleCore({
      site: "bilibili",
      bvid: unit.storageBvid,
      cid: unit.cid,
      videoDuration: unit.duration,
      isPreview: unit.isPreview,
      tracks,
      onRetry: taskRetry,
      cache: publicTracks ? cache : {
        getCacheKey: cache.getCacheKey,
        load: async () => null,
        save: async () => {},
        clear: async () => {}
      },
      fetchBodyForUrl: async url => normalizeSubtitleItems(await fetchSubtitleBodyJson(transport, url))
    })
  );
}
