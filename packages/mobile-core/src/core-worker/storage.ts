import { ANALYSIS_SEGMENT_PREFIX } from "@biliscript/core/ai/analysis-orchestrate";
import { ANALYSIS_FINAL_PREFIX, L1_INDEX_CACHE_PREFIX } from "@biliscript/core/ai/l1-chapter-index";
import { CHAT_HISTORY_MAX_COUNT_OPTIONS, DEFAULT_SETTINGS, VIDEO_CACHE_MAX_MB_OPTIONS } from "@biliscript/core/settings/defaults";
import { createDanmakuDigestCache, DANMAKU_DIGEST_CACHE_PREFIX } from "@biliscript/core/shared/danmaku-digest";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";

type PendingKind = "chat" | "translation" | "transfer";

const families = [
  ANALYSIS_FINAL_PREFIX, ANALYSIS_SEGMENT_PREFIX, L1_INDEX_CACHE_PREFIX,
  SUBTITLE_CACHE_KEY_PREFIX, DANMAKU_DIGEST_CACHE_PREFIX, "asr-preview", "asr-chunk", "asr-pending"
] as const;
type Family = typeof families[number];

declare const __bsStorage: {
  pending(kind: PendingKind, key: string): string | null;
  pendingChats(clipKey: string): string;
  stage(kind: PendingKind, key: string, data: string, requestId?: string): void;
  finish(kind: PendingKind, key: string, requestId?: string): void;
  configure(defaultMb: number, choices: string, historyLimits: string, families: string): void;
  acquireClip(clipKey: string): void;
  releaseClip(clipKey: string): void;
  loadArtifact(family: Family, clip: string, key: string): string | null;
  storeArtifact(family: Family, clip: string, key: string, json: string): string;
  discardArtifacts(family: Family, clip: string, keys: string): string;
  subtitleKeys(clip: string, family: string): string;
  clearChunks(clip: string): string;
  quotaMonth(): string | null;
  markQuotaMonth(month: string): string;
  publicReading(url: string): string | null;
  rememberReading(url: string, clip: string, data: string): string;
  forgetReading(url: string, wholeVideo: boolean): string;
  consentKey(): string | null;
  confirmConsent(key: string): string;
};

export function configureWorker() {
  if (typeof __bsStorage === "undefined") return;
  __bsStorage.configure(DEFAULT_SETTINGS.videoCacheMaxMb, JSON.stringify(VIDEO_CACHE_MAX_MB_OPTIONS),
    JSON.stringify(CHAT_HISTORY_MAX_COUNT_OPTIONS), JSON.stringify(families));
}

export function pendingTask<T>(kind: PendingKind, key: string): T | undefined {
  const data = __bsStorage.pending(kind, key);
  return data == null ? undefined : JSON.parse(data);
}

export function pendingChats<T>(clipKey: string): T[] {
  return JSON.parse(__bsStorage.pendingChats(clipKey));
}

export function stageTask(kind: PendingKind, key: string, data: unknown, requestId?: string): void {
  __bsStorage.stage(kind, key, JSON.stringify(data), requestId);
}

export function finishTask(kind: PendingKind, key: string, requestId?: string): void {
  __bsStorage.finish(kind, key, requestId);
}

export const clipLocks = {
  acquireActiveClipLock(clipKey: string) {
    __bsStorage.acquireClip(clipKey);
    return { clipKey, release: () => __bsStorage.releaseClip(clipKey) };
  }
};

function checked(result: string) {
  if (!result.startsWith("[")) throw new Error(result);
}

export function artifacts(family: Family, clip: string) {
  return {
    keys(): string[] {
      return JSON.parse(__bsStorage.subtitleKeys(clip, family));
    },
    async load(key: string): Promise<unknown> {
      const json = __bsStorage.loadArtifact(family, clip, key);
      return json == null ? undefined : JSON.parse(json);
    },
    async save(key: string, value: unknown) {
      checked(__bsStorage.storeArtifact(family, clip, key, JSON.stringify(value)));
    },
    async discard(keys: string[]) {
      checked(__bsStorage.discardArtifacts(family, clip, JSON.stringify(keys)));
    }
  };
}

export const publicReading = (url: string) => __bsStorage.publicReading(url);
export const forgetReading = (url: string, wholeVideo = false) => checked(__bsStorage.forgetReading(url, wholeVideo));
export const rememberReading = (url: string, clip: string, header: object) =>
  checked(__bsStorage.rememberReading(url, clip, JSON.stringify(header)));

export const subtitleKeys = (clip: string): string[] => artifacts(SUBTITLE_CACHE_KEY_PREFIX, clip).keys();
export const clearAsrChunks = async (clip: string) => checked(__bsStorage.clearChunks(clip));
export const quotaMonth = () => __bsStorage.quotaMonth();
export const markQuotaMonth = async (month: string) => checked(__bsStorage.markQuotaMonth(month));
export const consentKey = () => __bsStorage.consentKey();
export const confirmConsent = (key: string) => checked(__bsStorage.confirmConsent(key));

function digest(key: string) {
  return artifacts(DANMAKU_DIGEST_CACHE_PREFIX, key.slice(DANMAKU_DIGEST_CACHE_PREFIX.length));
}

export const danmakuCache = createDanmakuDigestCache({
  get: (_, key) => digest(key).load(key),
  writeCacheEntry: (key, value) => digest(key).save(key, value),
  async remove(_, keys) {
    for (const key of typeof keys === "string" ? [keys] : keys) await digest(key).discard([key]);
  }
});
