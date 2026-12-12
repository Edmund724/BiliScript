import type { StreamingSubtitleCue } from "@biliscript/core/subtitle/streaming-parser";
import { isNonSpeechSegment } from "@biliscript/core/subtitle/text-classification";
import { isAbortLikeError } from "@biliscript/core/ai/index-translate";
import { isChromeBuiltInTranslatorSupported } from "./subtitle-translate-config.js";
import type { SubtitleBodyItem } from "@biliscript/core/ai/types";

export { isChromeBuiltInTranslatorSupported };

export type ChromeBuiltInAvailability =
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "available";

export interface ChromeTranslatorDownloadProgressEvent {
  loaded?: number;
  total?: number;
}

export interface ChromeTranslatorMonitor {
  addEventListener(
    type: "downloadprogress",
    listener: (event: ChromeTranslatorDownloadProgressEvent) => void
  ): void;
}

export interface ChromeTranslatorAvailabilityOptions {
  sourceLanguage: string;
  targetLanguage: string;
}

export interface ChromeTranslatorCreateOptions {
  sourceLanguage: string;
  targetLanguage: string;
  signal?: AbortSignal;
  monitor?: (monitor: ChromeTranslatorMonitor) => void;
}

export interface ChromeTranslatorInstance {
  translate(input: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy(): void;
  readonly sourceLanguage?: string;
  readonly targetLanguage?: string;
}

export interface ChromeTranslatorStatic {
  availability(options: ChromeTranslatorAvailabilityOptions): Promise<ChromeBuiltInAvailability | string>;
  create(options: ChromeTranslatorCreateOptions): Promise<ChromeTranslatorInstance>;
}

export interface ChromeLanguageDetectionResult {
  detectedLanguage?: string;
  confidence?: number;
}

export interface ChromeLanguageDetectorInstance {
  detect(input: string, options?: { signal?: AbortSignal }): Promise<ChromeLanguageDetectionResult[]>;
  destroy(): void;
}

export interface ChromeLanguageDetectorStatic {
  availability?(): Promise<ChromeBuiltInAvailability | string>;
  create(options?: {
    signal?: AbortSignal;
    monitor?: (monitor: ChromeTranslatorMonitor) => void;
  }): Promise<ChromeLanguageDetectorInstance>;
}

export interface ChromeTranslatorDownloadProgress {
  status: "downloadable" | "downloading" | "available";
  loaded: number;
  total: number;
  progress: number;
  sourceLanguage: string;
  targetLanguage: string;
}

export interface ChromeTranslatorPoolOptions {
  maxCachedPairs?: number;
  scope?: unknown;
}

export interface AcquireChromeTranslatorOptions {
  sourceLanguage: string;
  targetLanguage: string;
  signal?: AbortSignal | null;
  onDownloadProgress?: (progress: ChromeTranslatorDownloadProgress) => void;
  scope?: unknown;
}

export interface ChromeTranslatorPool {
  acquire(options: AcquireChromeTranslatorOptions): Promise<ChromeTranslatorInstance>;
  destroy(sourceLanguage: string, targetLanguage: string): void;
  clear(): void;
  size(): number;
}

export interface TranslateWithChromeTranslatorInput {
  items: readonly SubtitleBodyItem[];
  targetLang: string;
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  fallbackToOriginal?: boolean;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
  onDownloadProgress?: (progress: ChromeTranslatorDownloadProgress) => void;
  pool?: ChromeTranslatorPool;
  scope?: unknown;
}

export interface TranslateWithChromeTranslatorResult {
  mode: "cc-json";
  items: SubtitleBodyItem[];
  translations: SubtitleBodyItem[];
  sourceLanguage: string;
  targetLanguage: string;
}

export type ChromeTranslatorErrorCode =
  | "unsupported"
  | "unavailable"
  | "create-failed"
  | "invalid-target";

export interface ChromeTranslatorError extends Error {
  readonly chromeTranslatorErrorCode: ChromeTranslatorErrorCode;
  readonly cause?: unknown;
}

export function makeChromeTranslatorError(
  code: ChromeTranslatorErrorCode,
  message: string,
  cause?: unknown
): ChromeTranslatorError {
  const err: ChromeTranslatorError = Object.assign(new Error(message), {
    chromeTranslatorErrorCode: code
  });
  if (cause !== undefined) {
    Object.assign(err, { cause });
  }
  return err;
}

export function getChromeTranslatorErrorCode(error: unknown): ChromeTranslatorErrorCode | null {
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

export const CHROME_TRANSLATOR_UNSUPPORTED_MESSAGE =
  "当前浏览器不支持 Chrome 内置翻译 API（需要 Chrome 138+）";

const DEFAULT_MAX_CACHED_PAIRS = 2;

const LANG_PRIMARY_ALIASES: Record<string, string> = {
  zh: "zh-Hans",
  zho: "zh-Hans",
  chi: "zh-Hans",
  cmn: "zh-Hans",
  yue: "zh-Hans",
  wuu: "zh-Hans",
  nan: "zh-Hans",
  hak: "zh-Hans",
  en: "en",
  eng: "en",
  ja: "ja",
  jp: "ja",
  jpn: "ja",
  ko: "ko",
  kr: "ko",
  kor: "ko",
  de: "de",
  deu: "de",
  ger: "de",
  fr: "fr",
  fra: "fr",
  fre: "fr",
  es: "es",
  spa: "es",
  ru: "ru",
  rus: "ru",
  it: "it",
  ita: "it",
  pt: "pt",
  por: "pt",
  tr: "tr",
  tur: "tr",
  el: "el",
  ell: "el",
  gre: "el",
  id: "id",
  ind: "id",
  in: "id",
  ms: "ms",
  msa: "ms",
  may: "ms"
};

const TRADITIONAL_CHINESE_SUBTAGS = new Set(["hant", "tw", "hk", "mo"]);
const GENERIC_BCP47_RE = /^([a-z]{2,3})(?:-[a-z0-9]{2,8})*$/i;
const ASR_SYNTHETIC_PREFIX_RE = /^asr(?:[-_]|$)/i;

const KANA_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/g;
const HANGUL_CHAR_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g;
const HAN_CHAR_RE = /\p{Script=Han}/gu;
const CYRILLIC_CHAR_RE = /\p{Script=Cyrillic}/gu;
const GREEK_CHAR_RE = /\p{Script=Greek}/gu;
const LATIN_CHAR_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/g;

function makeAbortError(signal?: AbortSignal | null): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    throw makeAbortError(signal);
  }
}

function safeDestroy(resource: { destroy?: () => void } | null | undefined): void {
  if (!resource || typeof resource.destroy !== "function") {
    return;
  }
  try {
    resource.destroy();
  } catch {
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(makeAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(makeAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

function resolveScope(scope?: unknown): unknown {
  return scope !== undefined ? scope : typeof globalThis !== "undefined" ? globalThis : undefined;
}

export function getChromeTranslatorApi(scope?: unknown): ChromeTranslatorStatic | null {
  if (!isChromeBuiltInTranslatorSupported(scope)) {
    return null;
  }
  const target = resolveScope(scope) as { Translator?: ChromeTranslatorStatic };
  return target.Translator ?? null;
}

export function getChromeLanguageDetectorApi(scope?: unknown): ChromeLanguageDetectorStatic | null {
  try {
    const target = resolveScope(scope);
    if (!target || (typeof target !== "object" && typeof target !== "function")) {
      return null;
    }
    const detector = (target as { LanguageDetector?: unknown }).LanguageDetector;
    if (!detector || (typeof detector !== "object" && typeof detector !== "function")) {
      return null;
    }
    const api = detector as { create?: unknown };
    return typeof api.create === "function" ? (detector as ChromeLanguageDetectorStatic) : null;
  } catch {
    return null;
  }
}

function isUnavailableStatus(status: unknown): boolean {
  const normalized = String(status || "").trim().toLowerCase();
  return normalized === "unavailable" || normalized === "no";
}

function isAsrSyntheticLangTag(raw: unknown): boolean {
  const trimmed = String(raw ?? "").trim();
  return trimmed.length > 0 && ASR_SYNTHETIC_PREFIX_RE.test(trimmed);
}

export function normalizeChromeTranslatorLang(raw: unknown): string {
  const original = String(raw ?? "").trim();
  if (!original) {
    return "";
  }
  const lower = original.toLowerCase();
  if (lower === "auto" || lower === "unknown" || lower === "und" || lower === "asr") {
    return "";
  }

  const normalizedTag = lower.replace(/_/g, "-").replace(/^(?:ai|asr)-/, "");
  if (normalizedTag && GENERIC_BCP47_RE.test(normalizedTag)) {
    const subtags = normalizedTag.split("-");
    const primary = subtags[0];
    if (primary) {
      if (
        primary === "zh" ||
        primary === "zho" ||
        primary === "chi" ||
        primary === "cmn" ||
        primary === "yue" ||
        primary === "wuu" ||
        primary === "nan" ||
        primary === "hak"
      ) {
        const hasTraditional = subtags.slice(1).some((part) => TRADITIONAL_CHINESE_SUBTAGS.has(part));
        return hasTraditional ? "zh-Hant" : "zh-Hans";
      }
      if (Object.prototype.hasOwnProperty.call(LANG_PRIMARY_ALIASES, primary)) {
        const alias = LANG_PRIMARY_ALIASES[primary];
        if (alias !== undefined) {
          return alias;
        }
      }
      return primary;
    }
  }

  if (
    lower.includes("繁体") ||
    lower.includes("繁體") ||
    lower.includes("traditional") ||
    lower.includes("台湾") ||
    lower.includes("台灣") ||
    lower.includes("香港")
  ) {
    return "zh-Hant";
  }
  if (
    lower.includes("中文") ||
    lower.includes("简体") ||
    lower.includes("簡體") ||
    lower.includes("汉语") ||
    lower.includes("漢語") ||
    lower.includes("chinese") ||
    lower.includes("mandarin")
  ) {
    return "zh-Hans";
  }
  if (lower.includes("英语") || lower.includes("英文") || lower.includes("english")) {
    return "en";
  }
  if (lower.includes("日语") || lower.includes("日文") || lower.includes("日語") || lower.includes("japanese")) {
    return "ja";
  }
  if (lower.includes("韩语") || lower.includes("韩文") || lower.includes("韓語") || lower.includes("korean")) {
    return "ko";
  }
  if (lower.includes("德语") || lower.includes("德文") || lower.includes("german")) {
    return "de";
  }
  if (lower.includes("法语") || lower.includes("法文") || lower.includes("french")) {
    return "fr";
  }
  if (lower.includes("西班牙") || lower.includes("spanish")) {
    return "es";
  }
  if (lower.includes("俄语") || lower.includes("俄文") || lower.includes("russian")) {
    return "ru";
  }
  if (lower.includes("意大利") || lower.includes("italian")) {
    return "it";
  }
  if (lower.includes("葡萄牙") || lower.includes("portuguese")) {
    return "pt";
  }
  if (lower.includes("土耳其") || lower.includes("turkish")) {
    return "tr";
  }
  if (lower.includes("希腊") || lower.includes("希臘") || lower.includes("greek")) {
    return "el";
  }
  if (lower.includes("印尼") || lower.includes("印度尼西亚") || lower.includes("indonesian")) {
    return "id";
  }
  if (lower.includes("马来") || lower.includes("馬來") || lower.includes("malay")) {
    return "ms";
  }

  return "";
}

function countMatches(text: string, re: RegExp): number {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

export function inferLanguageFromSubtitleText(text: string): string {
  const sample = String(text ?? "").trim();
  if (!sample) {
    return "";
  }
  const kanaCount = countMatches(sample, KANA_CHAR_RE);
  const hangulCount = countMatches(sample, HANGUL_CHAR_RE);
  const hanCount = countMatches(sample, HAN_CHAR_RE);
  const cyrillicCount = countMatches(sample, CYRILLIC_CHAR_RE);
  const greekCount = countMatches(sample, GREEK_CHAR_RE);
  const latinCount = countMatches(sample, LATIN_CHAR_RE);

  const totalLetters = kanaCount + hangulCount + hanCount + cyrillicCount + greekCount + latinCount;
  if (totalLetters === 0) {
    return "";
  }

  if (kanaCount >= 2 || kanaCount / totalLetters >= 0.05) {
    return "ja";
  }
  if (hangulCount >= 2 || hangulCount / totalLetters >= 0.15) {
    return "ko";
  }
  if (hanCount / totalLetters >= 0.2) {
    return "zh-Hans";
  }
  if (cyrillicCount / totalLetters >= 0.3) {
    return "ru";
  }
  if (greekCount / totalLetters >= 0.3) {
    return "el";
  }
  if (latinCount / totalLetters >= 0.3) {
    return "en";
  }

  return "";
}

function buildSubtitleLanguageSample(items: readonly SubtitleBodyItem[]): string {
  const parts: string[] = [];
  let charCount = 0;
  for (const item of items) {
    const content = String(item?.content ?? "").trim();
    if (!content || isNonSpeechSegment(content)) {
      continue;
    }
    parts.push(content);
    charCount += content.length;
    if (parts.length >= 12 || charCount >= 800) {
      break;
    }
  }
  return parts.join(" ");
}

async function detectLanguageWithChromeApi(
  sampleText: string,
  options: { signal?: AbortSignal | null; scope?: unknown } = {}
): Promise<string> {
  const sample = sampleText.trim();
  if (!sample) {
    return "";
  }
  const api = getChromeLanguageDetectorApi(options.scope);
  if (!api) {
    return "";
  }
  throwIfAborted(options.signal);
  let detector: ChromeLanguageDetectorInstance | null = null;
  try {
    if (typeof api.availability === "function") {
      const availability = await raceWithAbort(api.availability(), options.signal);
      if (isUnavailableStatus(availability)) {
        return "";
      }
    }
    detector = await raceWithAbort(
      api.create(options.signal ? { signal: options.signal } : undefined),
      options.signal
    );
    const results = await raceWithAbort(
      detector.detect(sample, options.signal ? { signal: options.signal } : undefined),
      options.signal
    );
    if (!Array.isArray(results) || results.length === 0) {
      return "";
    }
    const sorted = results
      .filter((entry) => Boolean(entry && entry.detectedLanguage && entry.detectedLanguage !== "und"))
      .sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0));
    for (const candidate of sorted) {
      if (candidate.confidence !== undefined && Number(candidate.confidence) < 0.3) {
        continue;
      }
      const normalized = normalizeChromeTranslatorLang(candidate.detectedLanguage);
      if (normalized) {
        return normalized;
      }
    }
    return "";
  } catch (error) {
    if (isAbortLikeError(error, options.signal)) {
      throw error;
    }
    return "";
  } finally {
    safeDestroy(detector);
  }
}

export interface ResolveChromeTranslatorSourceLangResult {
  sourceLanguage: string;
  isSameLanguage: boolean;
}

export async function resolveChromeTranslatorSourceLanguage(input: {
  targetLanguage: string;
  items: readonly SubtitleBodyItem[];
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  scope?: unknown;
}): Promise<ResolveChromeTranslatorSourceLangResult> {
  const { targetLanguage, items, sourceLang, trackLan, selectedSubtitleLang, signal, scope } = input;
  const rawCandidates = [sourceLang, trackLan, selectedSubtitleLang];

  let explicitLang = "";
  let syntheticAsrHint = "";

  for (const raw of rawCandidates) {
    const normalized = normalizeChromeTranslatorLang(raw);
    if (!normalized) {
      continue;
    }
    if (isAsrSyntheticLangTag(raw)) {
      if (!syntheticAsrHint) {
        syntheticAsrHint = normalized;
      }
      continue;
    }
    explicitLang = normalized;
    break;
  }

  if (explicitLang && explicitLang !== targetLanguage) {
    return { sourceLanguage: explicitLang, isSameLanguage: false };
  }

  const sampleText = buildSubtitleLanguageSample(items);
  if (sampleText) {
    const detectedByApi = await detectLanguageWithChromeApi(sampleText, {
      ...(signal !== undefined ? { signal } : {}),
      ...(scope !== undefined ? { scope } : {})
    });
    if (detectedByApi) {
      return {
        sourceLanguage: detectedByApi,
        isSameLanguage: detectedByApi === targetLanguage
      };
    }
    const inferred = inferLanguageFromSubtitleText(sampleText);
    if (inferred) {
      return {
        sourceLanguage: inferred,
        isSameLanguage: inferred === targetLanguage
      };
    }
  }

  if (explicitLang) {
    return {
      sourceLanguage: explicitLang,
      isSameLanguage: explicitLang === targetLanguage
    };
  }

  if (syntheticAsrHint && syntheticAsrHint !== targetLanguage) {
    return { sourceLanguage: syntheticAsrHint, isSameLanguage: false };
  }

  const fallbackSource = targetLanguage.startsWith("zh") ? "en" : "zh-Hans";
  return { sourceLanguage: fallbackSource, isSameLanguage: false };
}

function buildPairKey(sourceLanguage: string, targetLanguage: string): string {
  return `${sourceLanguage}::${targetLanguage}`;
}

interface PendingTranslatorCreation {
  promise: Promise<ChromeTranslatorInstance>;
  controller: AbortController;
  waiters: Set<symbol>;
  listeners: Set<(progress: ChromeTranslatorDownloadProgress) => void>;
}

function normalizeProgressEvent(
  event: ChromeTranslatorDownloadProgressEvent,
  sourceLanguage: string,
  targetLanguage: string
): ChromeTranslatorDownloadProgress {
  const loaded = Number.isFinite(Number(event?.loaded)) ? Math.max(0, Number(event.loaded)) : 0;
  const rawTotal = Number(event?.total);
  const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : 1;
  const progress = Math.min(1, Math.max(0, loaded / total));
  return {
    status: "downloading",
    loaded,
    total,
    progress,
    sourceLanguage,
    targetLanguage
  };
}

export function createChromeTranslatorPool(
  options: ChromeTranslatorPoolOptions = {}
): ChromeTranslatorPool {
  const maxCachedPairs = Math.max(1, Math.floor(options.maxCachedPairs ?? DEFAULT_MAX_CACHED_PAIRS));
  const instances = new Map<string, ChromeTranslatorInstance>();
  const pending = new Map<string, PendingTranslatorCreation>();
  let generation = 0;

  function touchInstance(key: string, instance: ChromeTranslatorInstance): void {
    instances.delete(key);
    instances.set(key, instance);
    while (instances.size > maxCachedPairs) {
      const oldestKey = instances.keys().next().value;
      if (!oldestKey) {
        break;
      }
      const evicted = instances.get(oldestKey);
      instances.delete(oldestKey);
      safeDestroy(evicted);
    }
  }

  function destroyPair(key: string): void {
    const existing = instances.get(key);
    if (existing) {
      instances.delete(key);
      safeDestroy(existing);
    }
    const inflight = pending.get(key);
    if (inflight) {
      pending.delete(key);
      inflight.controller.abort();
    }
  }

  return {
    async acquire(acquireOptions: AcquireChromeTranslatorOptions): Promise<ChromeTranslatorInstance> {
      const { sourceLanguage, targetLanguage, signal, onDownloadProgress } = acquireOptions;
      const effectiveScope = acquireOptions.scope !== undefined ? acquireOptions.scope : options.scope;
      throwIfAborted(signal);

      const api = getChromeTranslatorApi(effectiveScope);
      if (!api) {
        throw makeChromeTranslatorError("unsupported", CHROME_TRANSLATOR_UNSUPPORTED_MESSAGE);
      }

      const key = buildPairKey(sourceLanguage, targetLanguage);
      const cached = instances.get(key);
      if (cached) {
        touchInstance(key, cached);
        return cached;
      }

      const waiterId = Symbol("waiter");
      let inflight = pending.get(key);
      if (!inflight) {
        const currentGeneration = generation;
        const controller = new AbortController();
        const waiters = new Set<symbol>([waiterId]);
        const listeners = new Set<(progress: ChromeTranslatorDownloadProgress) => void>();
        if (onDownloadProgress) {
          listeners.add(onDownloadProgress);
        }

        const emitProgress = (progress: ChromeTranslatorDownloadProgress): void => {
          for (const listener of listeners) {
            try {
              listener(progress);
            } catch {
            }
          }
        };

        let entry: PendingTranslatorCreation | null = null;
        const promise = (async (): Promise<ChromeTranslatorInstance> => {
          const availability = await raceWithAbort(
            api.availability({ sourceLanguage, targetLanguage }),
            controller.signal
          );
          if (isUnavailableStatus(availability)) {
            throw makeChromeTranslatorError(
              "unavailable",
              `Chrome 内置翻译暂不支持 ${sourceLanguage} → ${targetLanguage} 语种对（availability: ${availability}）`
            );
          }

          const needsDownload = availability === "downloadable" || availability === "downloading";
          if (needsDownload) {
            emitProgress({
              status: availability,
              loaded: 0,
              total: 1,
              progress: 0,
              sourceLanguage,
              targetLanguage
            });
          }

          let instance: ChromeTranslatorInstance;
          try {
            instance = await raceWithAbort(
              api.create({
                sourceLanguage,
                targetLanguage,
                signal: controller.signal,
                monitor(monitor) {
                  monitor.addEventListener("downloadprogress", (event) => {
                    emitProgress(normalizeProgressEvent(event, sourceLanguage, targetLanguage));
                  });
                }
              }),
              controller.signal
            );
          } catch (createErr) {
            if (isAbortLikeError(createErr, controller.signal)) {
              throw createErr;
            }
            const detail = createErr instanceof Error ? createErr.message : String(createErr || "");
            throw makeChromeTranslatorError(
              "create-failed",
              detail
                ? `Chrome 内置翻译实例创建失败：${detail}`
                : "Chrome 内置翻译实例创建失败",
              createErr
            );
          }

          if (currentGeneration !== generation || controller.signal.aborted || pending.get(key) !== entry) {
            safeDestroy(instance);
            throw makeAbortError(controller.signal);
          }

          if (needsDownload) {
            emitProgress({
              status: "available",
              loaded: 1,
              total: 1,
              progress: 1,
              sourceLanguage,
              targetLanguage
            });
          }

          touchInstance(key, instance);
          return instance;
        })().finally(() => {
          if (pending.get(key) === entry) {
            pending.delete(key);
          }
        });

        entry = {
          promise,
          controller,
          waiters,
          listeners
        };
        pending.set(key, entry);
        inflight = entry;
      } else {
        inflight.waiters.add(waiterId);
        if (onDownloadProgress) {
          inflight.listeners.add(onDownloadProgress);
        }
      }

      const activeInflight = inflight;
      const onCallerAbort = (): void => {
        activeInflight.waiters.delete(waiterId);
        if (onDownloadProgress) {
          activeInflight.listeners.delete(onDownloadProgress);
        }
        if (activeInflight.waiters.size === 0) {
          if (pending.get(key) === activeInflight) {
            pending.delete(key);
          }
          activeInflight.controller.abort(signal?.reason);
        }
      };

      signal?.addEventListener("abort", onCallerAbort, { once: true });
      try {
        return await raceWithAbort(activeInflight.promise, signal);
      } finally {
        signal?.removeEventListener("abort", onCallerAbort);
        activeInflight.waiters.delete(waiterId);
        if (onDownloadProgress) {
          activeInflight.listeners.delete(onDownloadProgress);
        }
      }
    },

    destroy(sourceLanguage: string, targetLanguage: string): void {
      destroyPair(buildPairKey(sourceLanguage, targetLanguage));
    },

    clear(): void {
      generation += 1;
      for (const inflight of pending.values()) {
        inflight.controller.abort();
      }
      pending.clear();
      for (const instance of instances.values()) {
        safeDestroy(instance);
      }
      instances.clear();
    },

    size(): number {
      return instances.size;
    }
  };
}

export const defaultChromeTranslatorPool: ChromeTranslatorPool = createChromeTranslatorPool();

export function destroyChromeTranslator(sourceLanguage: string, targetLanguage: string): void {
  const src = normalizeChromeTranslatorLang(sourceLanguage) || String(sourceLanguage || "").trim();
  const dst = normalizeChromeTranslatorLang(targetLanguage) || String(targetLanguage || "").trim();
  if (!src || !dst) {
    return;
  }
  defaultChromeTranslatorPool.destroy(src, dst);
}

export function clearChromeTranslatorCache(): void {
  defaultChromeTranslatorPool.clear();
}

export async function translateSubtitleItemsWithChromeTranslator(
  input: TranslateWithChromeTranslatorInput
): Promise<TranslateWithChromeTranslatorResult> {
  const {
    items,
    targetLang,
    sourceLang,
    trackLan,
    selectedSubtitleLang,
    signal,
    fallbackToOriginal = false,
    onCueReady,
    onDownloadProgress,
    pool = defaultChromeTranslatorPool,
    scope
  } = input;

  throwIfAborted(signal);

  const normalizedItems: SubtitleBodyItem[] = (items || []).map((item) => ({
    from: Number(item?.from) || 0,
    to: Number(item?.to) || 0,
    content: String(item?.content ?? "").trim()
  }));

  const targetLanguage = normalizeChromeTranslatorLang(targetLang);
  if (!targetLanguage) {
    throw makeChromeTranslatorError(
      "invalid-target",
      `目标语种无效（${String(targetLang || "")}），无法使用 Chrome 内置翻译`
    );
  }

  if (!isChromeBuiltInTranslatorSupported(scope)) {
    throw makeChromeTranslatorError("unsupported", CHROME_TRANSLATOR_UNSUPPORTED_MESSAGE);
  }

  if (normalizedItems.length === 0) {
    return {
      mode: "cc-json",
      items: [],
      translations: [],
      sourceLanguage: "",
      targetLanguage
    };
  }

  const { sourceLanguage, isSameLanguage } = await resolveChromeTranslatorSourceLanguage({
    targetLanguage,
    items: normalizedItems,
    ...(sourceLang !== undefined ? { sourceLang } : {}),
    ...(trackLan !== undefined ? { trackLan } : {}),
    ...(selectedSubtitleLang !== undefined ? { selectedSubtitleLang } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(scope !== undefined ? { scope } : {})
  });

  if (isSameLanguage) {
    const translations: SubtitleBodyItem[] = normalizedItems.map((item, idx) => {
      if (item.content && item.to > item.from) {
        onCueReady?.({
          startIndex: idx,
          endIndex: idx,
          from: item.from,
          to: item.to,
          text: item.content,
          translation: item.content
        });
      }
      return { ...item };
    });
    return {
      mode: "cc-json",
      items: normalizedItems,
      translations,
      sourceLanguage,
      targetLanguage
    };
  }

  const translator = await pool.acquire({
    sourceLanguage,
    targetLanguage,
    ...(signal !== undefined ? { signal } : {}),
    ...(onDownloadProgress !== undefined ? { onDownloadProgress } : {}),
    ...(scope !== undefined ? { scope } : {})
  });

  const translations: SubtitleBodyItem[] = [];
  for (let i = 0; i < normalizedItems.length; i += 1) {
    throwIfAborted(signal);
    const item = normalizedItems[i];
    if (!item) {
      continue;
    }
    let translatedContent = "";

    if (!item.content) {
      translatedContent = "";
    } else if (isNonSpeechSegment(item.content)) {
      translatedContent = item.content;
    } else {
      const rawTranslated = await raceWithAbort(
        translator.translate(item.content, signal ? { signal } : undefined),
        signal
      );
      const cleaned = String(rawTranslated ?? "").trim();
      translatedContent = cleaned || (fallbackToOriginal ? item.content : "");
    }

    translations.push({
      from: item.from,
      to: item.to,
      content: translatedContent
    });

    if (translatedContent && item.to > item.from) {
      onCueReady?.({
        startIndex: i,
        endIndex: i,
        from: item.from,
        to: item.to,
        text: item.content,
        translation: translatedContent
      });
    }
  }

  return {
    mode: "cc-json",
    items: normalizedItems,
    translations,
    sourceLanguage,
    targetLanguage
  };
}

export async function probeChromeTranslatorPairAvailability(
  input: ChromeTranslatorPairAvailabilityInput
): Promise<ChromeTranslatorPairAvailabilityResult> {
  const { items, targetLang, sourceLang, trackLan, selectedSubtitleLang, signal, scope } = input;
  throwIfAborted(signal);

  const api = getChromeTranslatorApi(scope);
  if (!api) {
    return { available: false, reason: "unsupported" };
  }

  const targetLanguage = normalizeChromeTranslatorLang(targetLang);
  if (!targetLanguage) {
    return { available: false, reason: "invalid-target" };
  }

  try {
    const { sourceLanguage, isSameLanguage } = await resolveChromeTranslatorSourceLanguage({
      targetLanguage,
      items,
      ...(sourceLang !== undefined ? { sourceLang } : {}),
      ...(trackLan !== undefined ? { trackLan } : {}),
      ...(selectedSubtitleLang !== undefined ? { selectedSubtitleLang } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(scope !== undefined ? { scope } : {})
    });
    if (isSameLanguage) {
      return {
        available: true,
        availability: "available",
        sourceLanguage,
        targetLanguage
      };
    }
    const availability = await raceWithAbort(
      api.availability({ sourceLanguage, targetLanguage }),
      signal
    );
    if (isUnavailableStatus(availability)) {
      return {
        available: false,
        availability,
        sourceLanguage,
        targetLanguage,
        reason: "unavailable"
      };
    }
    return {
      available: true,
      availability,
      sourceLanguage,
      targetLanguage
    };
  } catch (error) {
    if (isAbortLikeError(error, signal)) {
      throw error;
    }
    return { available: false, targetLanguage, reason: "probe-error" };
  }
}
