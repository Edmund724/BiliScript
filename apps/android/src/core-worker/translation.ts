import { translateSubtitleTrack } from "@biliscript/core/ai/subtitle-translate";
import { INDEX_TRANSLATE_PROVIDER_ID, INDEX_TRANSLATE_USER_AGENT } from "@biliscript/core/ai/subtitle-translate-config";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { ActiveClipEvictionLease, StoragePort } from "@biliscript/core/ports/storage";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { parseInterpretTargetLang, resolveTargetLang } from "@biliscript/core/subtitle/selection";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { TRANSLATION_ALGORITHM_VERSION } from "@biliscript/core/subtitle/source-key";

import { createSettings, translationConfig } from "./settings";
import { describeProvider, diagnostic, diagnosticHttp, taskRetry } from "./diagnostics";

declare function __translationCue(item: string): void;

type TranslationConfig = Awaited<ReturnType<typeof translationConfig>>;

function cacheKey(clipKey: string, track: string, items: SubtitleBodyItem[], target: string, config: TranslationConfig) {
  const { provider, glossary, segmentationStrategy } = config;
  const signature = fnv1a32(JSON.stringify([
    TRANSLATION_ALGORITHM_VERSION,
    track,
    items,
    provider.baseUrl,
    provider.protocol,
    provider.model,
    target,
    glossary,
    segmentationStrategy
  ]));
  return `${SUBTITLE_CACHE_KEY_PREFIX}translation_${clipKey}_${signature}`;
}

export function createTranslationStore(storage: StoragePort, http: HttpStreamPort) {
  const settings = createSettings(storage, http);
  const pending = new Map<string, { key: string; lease: ActiveClipEvictionLease }>();

  return {
    async restore(clipKey: string, track: string, items: SubtitleBodyItem[], source: string | undefined) {
      const resolved = await Promise.all([settings.getSettings(), translationConfig(storage)]).catch(() => null);
      if (!resolved) return;
      const [{ readerBilingualTargetLang }, config] = resolved;
      const target = resolveTargetLang(source, readerBilingualTargetLang);
      const key = cacheKey(clipKey, track, items, target, config);
      const result = await storage.get("cache", key);
      if (result) await storage.touchCacheEntry(key);
      return result;
    },
    async prepare(clipKey: string, track: string, items: SubtitleBodyItem[], source: string | undefined, language: string) {
      const target = parseInterpretTargetLang(language);
      if (!target) throw new Error("字幕翻译目标语言无效，请在阅读设置中重新选择。");
      const config = await translationConfig(storage);
      const key = cacheKey(clipKey, track, items, target, config);
      pending.set(clipKey, { key, lease: storage.acquireActiveClipLock(clipKey) });
      return { items, source, target, track, ...config };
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
  { items, source, target, track, provider, glossary, segmentationStrategy }: TranslationConfig & {
    items: SubtitleBodyItem[]; source: string; target: string; track: string
  }
) {
  const index = provider.presetId === INDEX_TRANSLATE_PROVIDER_ID;
  diagnostic("stage", "model");
  describeProvider(provider);
  const transport = diagnosticHttp(http);
  const { translations } = await translateSubtitleTrack({
    onRetry: taskRetry,
    items,
    segmentationStrategy,
    selectedSubtitleId: track,
    selectedSubtitleLang: source,
    targetLang: target,
    providerResolution: provider,
    stream: true,
    context: { glossary },
    http: index ? {
      supportsStreaming: http.supportsStreaming,
      request: request => transport.request({
        ...request,
        headers: {
          ...request.headers,
          "User-Agent": INDEX_TRANSLATE_USER_AGENT,
          Origin: new URL(provider.baseUrl).origin
        }
      })
    } : transport,
    onCueReady({ from, to, translation }) {
      if (translation.trim()) __translationCue(JSON.stringify({ from, to, content: translation }));
    }
  });
  const body = normalizeSubtitleItems(translations);
  if (!body.length) throw new Error("未收到有效译文，请重试。");
  if (translations.some(item => !item.content.trim())) diagnostic("partial");
  return { body, trackId: `${index ? "index-translate" : provider.provider.id}:${track}:${target}`, language: target };
}
