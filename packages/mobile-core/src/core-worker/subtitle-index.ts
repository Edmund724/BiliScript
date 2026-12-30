import type { SubtitleIndexStore } from "@biliscript/core/ai/l0-bm25";

declare function __readSubtitleIndex(key: string): string | null;
declare function __writeSubtitleIndex(key: string, value: string): void;

export function subtitleIndexStore(clipKey: string, track: string | undefined): SubtitleIndexStore | undefined {
  if (typeof __readSubtitleIndex !== "function" || typeof __writeSubtitleIndex !== "function") return;
  const scope = JSON.stringify([clipKey, track]);
  return {
    read: key => __readSubtitleIndex(scope + key),
    write: (key, value) => __writeSubtitleIndex(scope + key, value)
  };
}
