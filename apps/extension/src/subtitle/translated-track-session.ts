import {
  TRANSLATION_CHUNK_SEC,
  chunkIndexForTimeSec,
  createTranslatedTrackSessionCore,
  isUsableSubtitleItem,
  resolveTranslatedTrackSource,
  sortSubtitleItemsByFrom,
  type FullTrackFallbackSwitchInput,
  type FullTrackFallbackSwitchResult,
  type HydrateTranslatedTrackInputCore,
  type HydrateTranslatedTrackResult,
  type ResolveTranslationProtocolFn,
  type TranslateSessionChunkInputCore,
  type TranslateSessionChunkResult,
  type TranslateTrackFnCore,
  type TranslatedTrackPrimaryChunk,
  type TranslatedTrackSessionCore,
  type TranslatedTrackSessionDepsCore,
  type TranslatedTrackSessionOptions,
  type TranslatedTrackSourceRef,
  type TranslatedTrackSourceSpec,
  type TranslatedTrackSourceTrackLike,
  type TranslatedTrackStorageAdapter,
  type TranslatedTrackTranslateInputCore,
  type TranslatedTrackTranslatorConfigCore,
  type TranslationProtocolMode
} from "@biliscript/core/subtitle/translated-track-session";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import {
  extractPreviousBilingualLinesBeforeTime,
  resolveL1ChapterTranslateContext,
  type SubtitlePreviousLine,
  type SubtitleTranslatePromptContext
} from "../ai/subtitle-context.js";
import type { TranslateSubtitleTrackResult } from "../ai/subtitle-translate.js";
import type { SubtitleTranslateProviderResolution } from "../ai/subtitle-translate-config.js";
import { state } from "@biliscript/reader/state/page-state";
import {
  buildTranslationSignature,
  flushSubtitleCache,
  getSubtitleCacheKey,
  loadTranslatedSubtitleTrack,
  saveTranslatedSubtitleTrack,
  scheduleTranslatedTrackWrite
} from "./cache.js";
import { acceptSecondarySubtitle } from "./commit.js";

export {
  TRANSLATION_CHUNK_SEC,
  chunkIndexForTimeSec,
  isUsableSubtitleItem,
  resolveTranslatedTrackSource,
  sortSubtitleItemsByFrom,
  type FullTrackFallbackSwitchInput,
  type FullTrackFallbackSwitchResult,
  type HydrateTranslatedTrackResult,
  type ResolveTranslationProtocolFn,
  type TranslateSessionChunkResult,
  type TranslatedTrackPrimaryChunk,
  type TranslatedTrackSessionOptions,
  type TranslatedTrackSourceRef,
  type TranslatedTrackSourceSpec,
  type TranslatedTrackSourceTrackLike,
  type TranslationProtocolMode
};

export type TranslatedTrackTranslateInput = TranslatedTrackTranslateInputCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine
>;

export type TranslateTrackFn = TranslateTrackFnCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine,
  TranslateSubtitleTrackResult
>;

export type TranslatedTrackSessionDeps = TranslatedTrackSessionDepsCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine,
  TranslateSubtitleTrackResult
>;

export type TranslateSessionChunkInput = TranslateSessionChunkInputCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext
>;

export type TranslatedTrackTranslatorConfig = TranslatedTrackTranslatorConfigCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine,
  TranslateSubtitleTrackResult
>;

export type HydrateTranslatedTrackInput = HydrateTranslatedTrackInputCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine,
  TranslateSubtitleTrackResult
>;

export type TranslatedTrackSession = TranslatedTrackSessionCore<
  SubtitleTranslateProviderResolution,
  L1VideoIndexCacheRecord,
  SubtitleTranslatePromptContext,
  SubtitlePreviousLine,
  TranslateSubtitleTrackResult
>;

const extensionTranslatedTrackStorage: TranslatedTrackStorageAdapter = {
  getCacheKey: (input) => getSubtitleCacheKey(input),
  buildTranslationSignature: (input) => buildTranslationSignature(input),
  loadTrack: (input) => loadTranslatedSubtitleTrack(input),
  saveTrack: (input) => saveTranslatedSubtitleTrack(input),
  scheduleWrite: (input) => scheduleTranslatedTrackWrite(input),
  flushCache: (scope) => flushSubtitleCache(scope)
};

export function createTranslatedTrackSession(
  options: TranslatedTrackSessionOptions,
  deps: TranslatedTrackSessionDeps = {}
): TranslatedTrackSession {
  return createTranslatedTrackSessionCore<
    SubtitleTranslateProviderResolution,
    L1VideoIndexCacheRecord,
    SubtitleTranslatePromptContext,
    SubtitlePreviousLine,
    TranslateSubtitleTrackResult
  >(
    options,
    {
      storage: extensionTranslatedTrackStorage,
      getDefaultModel: () => state.settings?.subtitleTranslateModel,
      getDefaultGlossary: () => state.settings?.subtitleTranslateGlossary,
      getSegmentationStrategy: () => state.settings?.subtitleSegmentationStrategy,
      defaultAcceptSecondary: acceptSecondarySubtitle,
      extractPreviousLines: (allPrimary, completedSecondary, beforeTimeSec, maxLines) =>
        extractPreviousBilingualLinesBeforeTime(
          allPrimary,
          completedSecondary,
          beforeTimeSec,
          maxLines
        ),
      resolveL1ChapterContext: (input) => resolveL1ChapterTranslateContext(input)
    },
    deps
  );
}
