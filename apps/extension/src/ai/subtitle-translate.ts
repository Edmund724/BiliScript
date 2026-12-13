import {
  buildBoundaryTranslateMessages,
  buildCcTranslateMessages,
  buildSubtitleTranslateMessages,
  buildSubtitleTranslateRequest as coreBuildSubtitleTranslateRequest,
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  createChromeTranslatorResolution,
  createIndexTranslateRateLimiter,
  createIndexTranslateResolution,
  createThinkBlockStreamFilter,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_CHARS,
  INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_EVENTS,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_PROVIDER_ID,
  isAbortLikeError,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isFatalSubtitleTranslateConfigError,
  isHttp429Error,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  resolveSubtitleTranslateProtocolMode,
  resolveSubtitleTranslateProviderConfig,
  resolveTargetLangDisplayName,
  stripThinkBlocks,
  TARGET_LANG_NAME_MAP,
  translateSubtitleTrack as coreTranslateSubtitleTrack,
  type BuildBoundaryTranslateMessagesOptions,
  type ChromeTranslatorDownloadProgress,
  type ChromeTranslatorTranslateFn,
  type ChromeTranslatorTranslateInput,
  type ChromeTranslatorTranslateResult,
  type IndexTranslateModelId,
  type IndexTranslateModelOption,
  type StreamingSubtitleCue,
  type SubtitleGlossaryEntry,
  type SubtitleGlossaryInput,
  type SubtitlePreviousLine,
  type SubtitleProtocolRouteInput,
  type SubtitleTranslatePromptContext,
  type SubtitleTranslateProtocolMode,
  type SubtitleTranslateRequestInput,
  type TranslateSubtitleItemsInput,
  type TranslateSubtitleTrackResult
} from "@biliscript/core/ai/subtitle-translate";
import { providerFetchViaOffscreen } from "../core/provider-http-offscreen.js";
import { translateSubtitleItemsWithChromeTranslator } from "./chrome-translator.js";
import { chatCompletion, type ChatCompletionInput } from "./completion.js";
import { readCachedL1VideoIndex, resolveRuntimeSubtitleContext } from "./subtitle-context.js";
import {
  resolveSubtitleTranslateProvider,
  type ResolveSubtitleTranslateProviderDeps
} from "./subtitle-translate-config.js";
import {
  createRuntimeSubtitleFallbackController,
  type RuntimeSubtitleFallbackController
} from "./subtitle-translate-fallback.js";

export {
  buildBoundaryTranslateMessages,
  buildCcTranslateMessages,
  buildSubtitleTranslateMessages,
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  createChromeTranslatorResolution,
  createIndexTranslateRateLimiter,
  createIndexTranslateResolution,
  createRuntimeSubtitleFallbackController,
  createThinkBlockStreamFilter,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_CHARS,
  INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_EVENTS,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_PROVIDER_ID,
  isAbortLikeError,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isFatalSubtitleTranslateConfigError,
  isHttp429Error,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  resolveSubtitleTranslateProtocolMode,
  resolveSubtitleTranslateProvider,
  resolveSubtitleTranslateProviderConfig,
  resolveTargetLangDisplayName,
  stripThinkBlocks,
  TARGET_LANG_NAME_MAP
};

export type {
  BuildBoundaryTranslateMessagesOptions,
  ChromeTranslatorDownloadProgress,
  ChromeTranslatorTranslateFn,
  ChromeTranslatorTranslateInput,
  ChromeTranslatorTranslateResult,
  IndexTranslateModelId,
  IndexTranslateModelOption,
  ResolveSubtitleTranslateProviderDeps,
  RuntimeSubtitleFallbackController,
  StreamingSubtitleCue,
  SubtitleGlossaryEntry,
  SubtitleGlossaryInput,
  SubtitlePreviousLine,
  SubtitleProtocolRouteInput,
  SubtitleTranslatePromptContext,
  SubtitleTranslateProtocolMode,
  SubtitleTranslateRequestInput,
  TranslateSubtitleItemsInput,
  TranslateSubtitleTrackResult
};

export function buildSubtitleTranslateRequest(
  input: SubtitleTranslateRequestInput
): ChatCompletionInput {
  return coreBuildSubtitleTranslateRequest({
    ...input,
    ...(input.http === undefined
      ? { fetchImpl: input.fetchImpl ?? providerFetchViaOffscreen }
      : {})
  });
}

export function translateSubtitleTrack(
  input: TranslateSubtitleItemsInput
): Promise<TranslateSubtitleTrackResult> {
  return coreTranslateSubtitleTrack({
    ...input,
    ...(input.http === undefined
      ? { fetchImpl: input.fetchImpl ?? providerFetchViaOffscreen }
      : {}),
    chatCompletionFn: input.chatCompletionFn ?? chatCompletion,
    resolveProvider: input.resolveProvider ?? (() => resolveSubtitleTranslateProvider()),
    translateWithChromeTranslator:
      input.translateWithChromeTranslator ?? translateSubtitleItemsWithChromeTranslator,
    readCachedL1VideoIndex: input.readCachedL1VideoIndex ?? (() => readCachedL1VideoIndex()),
    resolveRuntimeSubtitleContext:
      input.resolveRuntimeSubtitleContext ?? resolveRuntimeSubtitleContext
  });
}
