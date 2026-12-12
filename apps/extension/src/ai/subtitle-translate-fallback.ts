import {
  createRuntimeSubtitleFallbackController as coreCreateRuntimeSubtitleFallbackController,
  formatSubtitleTranslateFallbackNotice,
  isFatalSubtitleTranslateConfigError,
  resolveNextFreeFallbackProvider as coreResolveNextFreeFallbackProvider,
  shouldFallbackSubtitleTranslateError,
  type ChromeBuiltInAvailability,
  type ChromeTranslatorErrorCode,
  type ChromeTranslatorPairAvailabilityInput,
  type ChromeTranslatorPairAvailabilityResult,
  type ProbeChromeTranslatorAvailabilityFn,
  type ResolveNextFreeFallbackProviderInput,
  type RuntimeSubtitleFallbackController,
  type RuntimeSubtitleFallbackControllerOptions,
  type RuntimeSubtitleFallbackHandleErrorInput,
  type RuntimeSubtitleFallbackSwitchContext,
  type ShouldFallbackSubtitleTranslateErrorInput,
  type SubtitleTranslateFallbackDecision,
  type SubtitleTranslateFallbackReason
} from "@biliscript/core/ai/subtitle-translate-fallback";
import type { SubtitleTranslateProviderResolution } from "@biliscript/core/ai/subtitle-translate-config";
import { probeChromeTranslatorPairAvailability } from "./chrome-translator.js";

export {
  formatSubtitleTranslateFallbackNotice,
  isFatalSubtitleTranslateConfigError,
  shouldFallbackSubtitleTranslateError
};

export type {
  ChromeBuiltInAvailability,
  ChromeTranslatorErrorCode,
  ChromeTranslatorPairAvailabilityInput,
  ChromeTranslatorPairAvailabilityResult,
  ProbeChromeTranslatorAvailabilityFn,
  ResolveNextFreeFallbackProviderInput,
  RuntimeSubtitleFallbackController,
  RuntimeSubtitleFallbackControllerOptions,
  RuntimeSubtitleFallbackHandleErrorInput,
  RuntimeSubtitleFallbackSwitchContext,
  ShouldFallbackSubtitleTranslateErrorInput,
  SubtitleTranslateFallbackDecision,
  SubtitleTranslateFallbackReason
};

export function resolveNextFreeFallbackProvider(
  input: ResolveNextFreeFallbackProviderInput
): Promise<SubtitleTranslateProviderResolution | null> {
  return coreResolveNextFreeFallbackProvider({
    ...input,
    probeChromeAvailability: input.probeChromeAvailability ?? probeChromeTranslatorPairAvailability
  });
}

export function createRuntimeSubtitleFallbackController(
  options: RuntimeSubtitleFallbackControllerOptions
): RuntimeSubtitleFallbackController {
  return coreCreateRuntimeSubtitleFallbackController({
    ...options,
    probeChromeAvailability:
      options.probeChromeAvailability ?? probeChromeTranslatorPairAvailability
  });
}
