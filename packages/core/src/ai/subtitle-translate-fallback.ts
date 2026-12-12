import { getHostPermissionGateStatus } from "../shared/host-permission-errors.js";
import { readErrorMessage as readSharedErrorMessage } from "../shared/error-helpers.js";
import {
  getHttpStatusFromError,
  isAbortLikeError,
  isHttp429Error
} from "./index-translate.js";
import {
  createChromeTranslatorResolution,
  createIndexTranslateResolution,
  isChromeTranslatorProvider,
  isIndexTranslateProvider,
  type SubtitleTranslateProviderResolution
} from "./subtitle-translate-config.js";
import type { SubtitleBodyItem } from "./types.js";

export type ChromeBuiltInAvailability =
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "available";

export type ChromeTranslatorErrorCode =
  | "unsupported"
  | "unavailable"
  | "create-failed"
  | "invalid-target";

export interface ChromeTranslatorPairAvailabilityInput {
  items: readonly SubtitleBodyItem[];
  targetLang: string;
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  scope?: unknown;
}

export interface ChromeTranslatorPairAvailabilityResult {
  available: boolean;
  availability?: ChromeBuiltInAvailability | string;
  sourceLanguage?: string;
  targetLanguage?: string;
  reason?: "unsupported" | "invalid-target" | "unavailable" | "probe-error";
}

function readChromeTranslatorErrorCode(error: unknown): ChromeTranslatorErrorCode | null {
  if (!error || typeof error !== "object" || !("chromeTranslatorErrorCode" in error)) {
    return null;
  }
  const code = Reflect.get(error, "chromeTranslatorErrorCode");
  if (
    code === "unsupported" ||
    code === "unavailable" ||
    code === "create-failed" ||
    code === "invalid-target"
  ) {
    return code;
  }
  return null;
}

export type SubtitleTranslateFallbackReason =
  | "chrome-unavailable"
  | "chrome-create-failed"
  | "rate-limit"
  | "quota"
  | "model-unavailable"
  | "server-error";

export interface SubtitleTranslateFallbackDecision {
  fallback: boolean;
  reason?: SubtitleTranslateFallbackReason;
}

export interface ShouldFallbackSubtitleTranslateErrorInput {
  error: unknown;
  currentProvider: SubtitleTranslateProviderResolution;
  hasPrimaryCommittedCues: boolean;
  signal?: AbortSignal | null;
}

const CHROME_UNAVAILABLE_MSG_RE =
  /availability:\s*(?:unavailable|no)\b|不支持.*语种|不支持\s*Chrome\s*内置翻译|目标语种无效/i;
const CHROME_CREATE_FAILED_MSG_RE =
  /Chrome\s*内置翻译实例创建失败|Translator\.create|failed to create translator/i;

function readErrorMessage(error: unknown): string {
  return readSharedErrorMessage(error, String(error ?? ""));
}

export function shouldFallbackSubtitleTranslateError(
  input: ShouldFallbackSubtitleTranslateErrorInput
): SubtitleTranslateFallbackDecision {
  const { error, currentProvider, hasPrimaryCommittedCues, signal } = input;

  if (isAbortLikeError(error, signal)) {
    return { fallback: false };
  }

  if (getHostPermissionGateStatus(error) === "denied") {
    return { fallback: false };
  }

  if (isIndexTranslateProvider(currentProvider.provider)) {
    return { fallback: false };
  }

  if (isChromeTranslatorProvider(currentProvider.provider)) {
    const code = readChromeTranslatorErrorCode(error);
    if (code === "unsupported" || code === "unavailable" || code === "invalid-target") {
      return { fallback: true, reason: "chrome-unavailable" };
    }
    if (code === "create-failed") {
      return { fallback: true, reason: "chrome-create-failed" };
    }
    const message = readErrorMessage(error);
    if (CHROME_CREATE_FAILED_MSG_RE.test(message)) {
      return { fallback: true, reason: "chrome-create-failed" };
    }
    if (CHROME_UNAVAILABLE_MSG_RE.test(message)) {
      return { fallback: true, reason: "chrome-unavailable" };
    }
    return { fallback: false };
  }

  const status = getHttpStatusFromError(error);

  if (!hasPrimaryCommittedCues && (status === 401 || status === 403)) {
    return { fallback: false };
  }

  if (hasPrimaryCommittedCues && (status === 402 || status === 403)) {
    return { fallback: true, reason: "quota" };
  }

  if (status === 429 || isHttp429Error(error)) {
    return { fallback: true, reason: "rate-limit" };
  }

  if (status === 402) {
    return { fallback: true, reason: "quota" };
  }

  if (status === 404) {
    return { fallback: true, reason: "model-unavailable" };
  }

  if (status !== undefined && status >= 500 && status < 600) {
    return { fallback: true, reason: "server-error" };
  }

  return { fallback: false };
}

export function isFatalSubtitleTranslateConfigError(
  error: unknown,
  hasPrimaryCommittedCues: boolean
): boolean {
  if (getHostPermissionGateStatus(error) === "denied") {
    return true;
  }
  const status = getHttpStatusFromError(error);
  return !hasPrimaryCommittedCues && (status === 401 || status === 403);
}

export type ProbeChromeTranslatorAvailabilityFn = (
  input: ChromeTranslatorPairAvailabilityInput
) => Promise<ChromeTranslatorPairAvailabilityResult>;

export interface ResolveNextFreeFallbackProviderInput {
  currentProvider: SubtitleTranslateProviderResolution;
  items: readonly SubtitleBodyItem[];
  targetLang: string;
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  scope?: unknown;
  probeChromeAvailability?: ProbeChromeTranslatorAvailabilityFn;
}

export async function resolveNextFreeFallbackProvider(
  input: ResolveNextFreeFallbackProviderInput
): Promise<SubtitleTranslateProviderResolution | null> {
  const {
    currentProvider,
    items,
    targetLang,
    sourceLang,
    trackLan,
    selectedSubtitleLang,
    signal,
    scope,
    probeChromeAvailability
  } = input;

  if (isIndexTranslateProvider(currentProvider.provider)) {
    return null;
  }

  if (isChromeTranslatorProvider(currentProvider.provider)) {
    return {
      ...createIndexTranslateResolution(),
      isFallback: true
    };
  }

  if (probeChromeAvailability) {
    const probeResult = await probeChromeAvailability({
      items,
      targetLang,
      ...(sourceLang !== undefined ? { sourceLang } : {}),
      ...(trackLan !== undefined ? { trackLan } : {}),
      ...(selectedSubtitleLang !== undefined ? { selectedSubtitleLang } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(scope !== undefined ? { scope } : {})
    });

    if (probeResult.available) {
      return {
        ...createChromeTranslatorResolution(),
        isFallback: true
      };
    }
  }

  return {
    ...createIndexTranslateResolution(),
    isFallback: true
  };
}

export function formatSubtitleTranslateFallbackNotice(input: {
  fromProvider: SubtitleTranslateProviderResolution;
  toProvider: SubtitleTranslateProviderResolution;
  reason?: SubtitleTranslateFallbackReason;
}): string {
  const toLabel = isChromeTranslatorProvider(input.toProvider.provider)
    ? "Chrome 内置翻译"
    : "Bilibili Index-Translate";
  if (
    isChromeTranslatorProvider(input.fromProvider.provider) &&
    input.reason === "chrome-unavailable"
  ) {
    return `Chrome 内置翻译暂不支持当前语种，已自动切换至 ${toLabel}`;
  }
  return `当前翻译源暂时不可用，已自动切换至 ${toLabel}`;
}

export interface RuntimeSubtitleFallbackSwitchContext {
  fromProvider: SubtitleTranslateProviderResolution;
  toProvider: SubtitleTranslateProviderResolution;
  isMidTrack: boolean;
  reason: SubtitleTranslateFallbackReason;
}

export interface RuntimeSubtitleFallbackControllerOptions {
  initialProvider: SubtitleTranslateProviderResolution;
  onNotice?: (text: string) => void;
  probeChromeAvailability?: ProbeChromeTranslatorAvailabilityFn;
  scope?: unknown;
}

export interface RuntimeSubtitleFallbackHandleErrorInput {
  error: unknown;
  failedProvider: SubtitleTranslateProviderResolution;
  hasPrimaryCommittedCues: boolean;
  items: readonly SubtitleBodyItem[];
  targetLang: string;
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  onSwitch: (ctx: RuntimeSubtitleFallbackSwitchContext) => Promise<void> | void;
}

export interface RuntimeSubtitleFallbackController {
  getActiveProvider(): SubtitleTranslateProviderResolution;
  isFallbackActive(): boolean;
  handleChunkError(
    input: RuntimeSubtitleFallbackHandleErrorInput
  ): Promise<SubtitleTranslateProviderResolution | null>;
}

function providerIdentityKey(provider: SubtitleTranslateProviderResolution): string {
  return `${String(provider.provider?.id || "").trim()}|${String(provider.model || "").trim()}`;
}

export function createRuntimeSubtitleFallbackController(
  options: RuntimeSubtitleFallbackControllerOptions
): RuntimeSubtitleFallbackController {
  let activeProvider: SubtitleTranslateProviderResolution = options.initialProvider;
  let fallbackActivated = false;
  let fallbackNoticeEmitted = false;
  let pendingTransition: Promise<SubtitleTranslateProviderResolution | null> | null = null;
  let pendingFromKey = "";

  return {
    getActiveProvider(): SubtitleTranslateProviderResolution {
      return activeProvider;
    },

    isFallbackActive(): boolean {
      return fallbackActivated;
    },

    async handleChunkError(
      input: RuntimeSubtitleFallbackHandleErrorInput
    ): Promise<SubtitleTranslateProviderResolution | null> {
      const failedKey = providerIdentityKey(input.failedProvider);

      if (pendingTransition && pendingFromKey === failedKey) {
        return pendingTransition;
      }

      if (providerIdentityKey(activeProvider) !== failedKey) {
        return activeProvider;
      }

      const decision = shouldFallbackSubtitleTranslateError({
        error: input.error,
        currentProvider: input.failedProvider,
        hasPrimaryCommittedCues: input.hasPrimaryCommittedCues,
        ...(input.signal !== undefined ? { signal: input.signal } : {})
      });
      if (!decision.fallback || !decision.reason) {
        return null;
      }

      const reason = decision.reason;
      const fromProvider = activeProvider;
      const transition = (async (): Promise<SubtitleTranslateProviderResolution | null> => {
        const nextProvider = await resolveNextFreeFallbackProvider({
          currentProvider: fromProvider,
          items: input.items,
          targetLang: input.targetLang,
          ...(input.sourceLang !== undefined ? { sourceLang: input.sourceLang } : {}),
          ...(input.trackLan !== undefined ? { trackLan: input.trackLan } : {}),
          ...(input.selectedSubtitleLang !== undefined
            ? { selectedSubtitleLang: input.selectedSubtitleLang }
            : {}),
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
          ...(options.scope !== undefined ? { scope: options.scope } : {}),
          ...(options.probeChromeAvailability !== undefined
            ? { probeChromeAvailability: options.probeChromeAvailability }
            : {})
        });
        if (!nextProvider) {
          return null;
        }

        await input.onSwitch({
          fromProvider,
          toProvider: nextProvider,
          isMidTrack: input.hasPrimaryCommittedCues,
          reason
        });

        activeProvider = nextProvider;
        fallbackActivated = true;
        if (!fallbackNoticeEmitted) {
          fallbackNoticeEmitted = true;
          options.onNotice?.(
            formatSubtitleTranslateFallbackNotice({
              fromProvider,
              toProvider: nextProvider,
              reason
            })
          );
        }
        return nextProvider;
      })();

      pendingTransition = transition;
      pendingFromKey = failedKey;
      try {
        return await transition;
      } finally {
        if (pendingTransition === transition) {
          pendingTransition = null;
          pendingFromKey = "";
        }
      }
    }
  };
}
