import { createIndexTranslateResolution, translateSubtitleTrack } from "@biliscript/core/ai/subtitle-translate";
import { INDEX_TRANSLATE_USER_AGENT } from "@biliscript/core/ai/subtitle-translate-config";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { ActiveClipEvictionLease, StoragePort } from "@biliscript/core/ports/storage";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";

declare function __translationCue(item: string): void;

const provider = createIndexTranslateResolution();

function cacheKey(clipKey: string, track: string, items: SubtitleBodyItem[], target: string) {
  const signature = fnv1a32(JSON.stringify([track, items, provider.model, target]));
  return `${SUBTITLE_CACHE_KEY_PREFIX}translation_${clipKey}_${signature}`;
}

export function createTranslationStore(storage: StoragePort) {
  const pending = new Map<string, { key: string; lease: ActiveClipEvictionLease }>();

  return {
    async restore(clipKey: string, track: string, items: SubtitleBodyItem[], target: string) {
      const key = cacheKey(clipKey, track, items, target);
      const result = await storage.get("cache", key);
      if (result) await storage.touchCacheEntry(key);
      return result;
    },
    prepare(clipKey: string, track: string, items: SubtitleBodyItem[], source: string | undefined, target: string) {
      const key = cacheKey(clipKey, track, items, target);
      pending.set(clipKey, { key, lease: storage.acquireActiveClipLock(clipKey) });
      return { items, source, target, track };
    },
    async finish(clipKey: string, subtitles: unknown) {
      const job = pending.get(clipKey);
      if (!job) return;
      pending.delete(clipKey);
      try {
        if (subtitles) {
          await storage.writeCacheEntry(job.key, subtitles, { family: SUBTITLE_CACHE_KEY_PREFIX, clipKey });
        }
      } finally {
        job.lease.release();
      }
    }
  };
}

export async function translate(
  http: HttpStreamPort,
  { items, source, target, track }: { items: SubtitleBodyItem[]; source: string; target: string; track: string }
) {
  const { translations } = await translateSubtitleTrack({
    items,
    selectedSubtitleId: track,
    selectedSubtitleLang: source,
    targetLang: target,
    providerResolution: provider,
    stream: true,
    http: {
      supportsStreaming: http.supportsStreaming,
      request: request => http.request({
        ...request,
        headers: {
          ...request.headers,
          "User-Agent": INDEX_TRANSLATE_USER_AGENT,
          Origin: new URL(provider.baseUrl).origin
        }
      })
    },
    onCueReady({ from, to, translation }) {
      if (translation.trim()) __translationCue(JSON.stringify({ from, to, content: translation }));
    }
  });
  const body = normalizeSubtitleItems(translations);
  if (!body.length) throw new Error("未收到有效译文，请重试。");
  return { body, trackId: `index-translate:${track}:${target}`, language: target };
}
