import { isNonNullObject } from "../shared/record.js";
import { getErrorMessage, isRetryableNetworkError, retryAsync } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { sleep } from "../shared/utils.js";
import {
  ASR_CONCURRENCY,
  isSiliconFlowSenseVoice,
  resolveAsrConcurrency,
  type AsrProvider
} from "./asr-provider-normalize.js";
import type { VadSpeechSegment } from "./vad-segmenter.js";
import {
  ASR_MAX_PENDING_CHUNKS,
  type TranscriptSegment,
  type TranscriptWord,
  type TranscriptionResult
} from "./protocol.js";

export const DEFAULT_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 500;
export const VAD_CLOUD_CONCURRENCY = 8;
export const VAD_CLOUD_REQUEST_INTERVAL_MS = 50;
export const VAD_CLOUD_RETRIES = 3;
export const VAD_MAX_QUEUED_CHUNKS = 16;
export const SILICONFLOW_SENSEVOICE_SCHEDULING = {
  concurrency: VAD_CLOUD_CONCURRENCY,
  adaptiveRateLimit: "retry-only"
} as const;
export const RATE_LIMIT_INITIAL_BACKOFF_MS = 1000;
export const RATE_LIMIT_MAX_BACKOFF_MS = 16000;

export interface CloudAsrVadScheduling {
  concurrency: number;
  requestIntervalMs?: number;
  adaptiveRateLimit: boolean | "retry-only";
  retries: number;
}

export function resolveVadCloudScheduling(provider: AsrProvider): CloudAsrVadScheduling {
  if (isSiliconFlowSenseVoice(provider)) {
    return { ...SILICONFLOW_SENSEVOICE_SCHEDULING, retries: VAD_CLOUD_RETRIES };
  }
  return {
    concurrency: Math.min(resolveAsrConcurrency(provider), VAD_CLOUD_CONCURRENCY),
    requestIntervalMs: VAD_CLOUD_REQUEST_INTERVAL_MS,
    adaptiveRateLimit: true,
    retries: VAD_CLOUD_RETRIES
  };
}

export type AsrTranscribeSegment = TranscriptSegment;
export type AsrTranscribeWord = TranscriptWord;
export type AsrTranscribeResult = TranscriptionResult;

export interface TranscribeChunk {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
  wavBlob: Blob;
  pcm16k?: Float32Array;
  speechRanges?: readonly Pick<VadSpeechSegment, "startSample" | "endSample">[];
}

export type TranscribeFn = (
  chunk: TranscribeChunk,
  ctx: { onProgress: () => void }
) => Promise<AsrTranscribeResult>;

export interface TranscribeChunkOptions {
  onRetry?: (error: unknown) => void;
  chunk: TranscribeChunk;
  transcribe: TranscribeFn;
  onProgress?: (text: string) => void;
  retries?: number;
  retryDelayMs?: number;
}

export interface AdaptiveEnginePatch {
  concurrency?: number;
  requestIntervalMs?: number;
  adaptiveRateLimit?: boolean | "retry-only";
  retries?: number;
}

export interface RateLimitDowngradeEvent {
  concurrency: number;
  backoffMs: number;
  attempt: number;
}

export interface TranscriptionEngineOptions {
  onRetry?: (error: unknown) => void;
  transcribe: TranscribeFn;
  isAborted?: () => boolean;
  onChunkResult?: (chunk: TranscribeChunk, result: AsrTranscribeResult & { durationSec: number }) => void;
  onChunkError?: (chunk: TranscribeChunk, error: unknown) => void;
  onProgress?: (text: string) => void;
  concurrency?: number;
  maxPendingChunks?: number;
  retries?: number;
  retryDelayMs?: number;
  requestIntervalMs?: number;
  adaptiveRateLimit?: boolean | "retry-only";
  rateLimitInitialBackoffMs?: number;
  rateLimitMaxBackoffMs?: number;
  sleepFor?: (ms: number) => Promise<void>;
  now?: () => number;
  onRateLimitDowngrade?: (event: RateLimitDowngradeEvent) => void;
}

export interface TranscriptionEngineFailure {
  chunk: TranscribeChunk;
  error: unknown;
}

export interface TranscriptionEngineSummary {
  acceptedChunks: number;
  completedChunks: number;
  failedChunks: number;
  droppedByAbort: number;
  failures: TranscriptionEngineFailure[];
  representativeFailure: TranscriptionEngineFailure | null;
  aborted: boolean;
}

export interface QueueSlotOptions {
  maxQueued?: number;
  signal?: AbortSignal | null;
}

export interface TranscriptionEngine {
  push(chunk: TranscribeChunk): boolean;
  waitForQueueSlot(options?: QueueSlotOptions): Promise<boolean>;
  close(): Promise<TranscriptionEngineSummary>;
  setAdaptiveMode(patch: AdaptiveEnginePatch): void;
  getActiveConcurrency(): number;
}

export function isRateLimitError(error: unknown): boolean {
  if (!isNonNullObject(error)) {
    return false;
  }
  const status = Number(error.status);
  if (Number.isFinite(status) && status === 429) {
    return true;
  }
  return error.kind === "asr-ratelimit";
}

function readRetryAfterMs(error: unknown): number | undefined {
  if (!isNonNullObject(error)) {
    return undefined;
  }
  const raw = Number(error.retryAfterMs);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

export async function transcribeChunk({
  chunk,
  transcribe,
  onProgress,
  onRetry,
  retries = DEFAULT_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS
}: TranscribeChunkOptions): Promise<AsrTranscribeResult & { durationSec: number }> {
  if (typeof transcribe !== "function") {
    throw new Error("transcribeChunk 需要注入 transcribe 函数");
  }
  const task = () =>
    transcribe(chunk, {
      onProgress: () => onProgress?.(`语音识别中 ${chunk.index + 1} 片…`)
    });
  const result = await retryAsync(task, retries, retryDelayMs, onRetry);
  return { ...result, durationSec: chunk.durationSec };
}

export function createTranscriptionEngine({
  transcribe,
  isAborted,
  onChunkResult,
  onChunkError,
  onRetry,
  onProgress,
  concurrency = ASR_CONCURRENCY,
  maxPendingChunks = ASR_MAX_PENDING_CHUNKS,
  retries = DEFAULT_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  requestIntervalMs = 0,
  adaptiveRateLimit = false,
  rateLimitInitialBackoffMs = RATE_LIMIT_INITIAL_BACKOFF_MS,
  rateLimitMaxBackoffMs = RATE_LIMIT_MAX_BACKOFF_MS,
  sleepFor = sleep,
  now = Date.now,
  onRateLimitDowngrade
}: TranscriptionEngineOptions): TranscriptionEngine {
  if (typeof transcribe !== "function") {
    throw new Error("createTranscriptionEngine 需要注入 transcribe 函数");
  }
  const aborted: () => boolean = typeof isAborted === "function" ? isAborted : () => false;
  let activeLimit = Number(concurrency) > 0 ? Math.floor(Number(concurrency)) : ASR_CONCURRENCY;
  const maxPending = Number(maxPendingChunks) > 0 ? Math.floor(Number(maxPendingChunks)) : Infinity;
  let activeRetries = Math.max(0, Math.floor(Number(retries) || 0));
  let activeIntervalMs = Math.max(0, Number(requestIntervalMs) || 0);
  let activeAdaptiveRateLimit = adaptiveRateLimit;
  const initialBackoffMs = Math.max(10, Number(rateLimitInitialBackoffMs) || RATE_LIMIT_INITIAL_BACKOFF_MS);
  const maxBackoffMs = Math.max(initialBackoffMs, Number(rateLimitMaxBackoffMs) || RATE_LIMIT_MAX_BACKOFF_MS);

  const queue: TranscribeChunk[] = [];
  const failures: TranscriptionEngineFailure[] = [];
  let inFlight = 0;
  let closed = false;
  let closePromise: Promise<TranscriptionEngineSummary> | null = null;
  let closeResolve: ((summary: TranscriptionEngineSummary) => void) | null = null;
  let acceptedChunks = 0;
  let completedChunks = 0;
  let failedChunks = 0;
  let droppedByAbort = 0;
  let pacingNotBeforeMs = 0;
  let rateLimitCooldownUntilMs = 0;
  let pacingScheduled = false;
  let pacingFloorMs = 0;
  const capacityWaiters = new Set<{ maxQueued: number; settle: (available: boolean) => void }>();

  function notifyCapacityWaiters(): void {
    if (capacityWaiters.size === 0) {
      return;
    }
    const stopped = closed || aborted();
    for (const waiter of [...capacityWaiters]) {
      if (stopped) {
        capacityWaiters.delete(waiter);
        waiter.settle(false);
      } else if (queue.length < waiter.maxQueued) {
        capacityWaiters.delete(waiter);
        waiter.settle(true);
      }
    }
  }

  function buildSummary(): TranscriptionEngineSummary {
    return {
      acceptedChunks,
      completedChunks,
      failedChunks,
      droppedByAbort,
      failures,
      representativeFailure: pickRepresentativeFailure(),
      aborted: aborted()
    };
  }

  function pickRepresentativeFailure(): TranscriptionEngineFailure | null {
    if (failures.length === 0) {
      return null;
    }
    return failures.find((failure) => !isRetryableNetworkError(failure.error)) ?? failures[0] ?? null;
  }

  function effectiveNow(): number {
    return Math.max(now(), pacingFloorMs);
  }

  function scheduleDrainAfter(delayMs: number, readyAtMs: number): void {
    if (pacingScheduled) {
      return;
    }
    pacingScheduled = true;
    void sleepFor(Math.max(1, Math.ceil(delayMs))).finally(() => {
      pacingScheduled = false;
      if (readyAtMs > pacingFloorMs) {
        pacingFloorMs = readyAtMs;
      }
      drain();
      settleIfDone();
    });
  }

  function drain(): void {
    while (inFlight < activeLimit && queue.length > 0) {
      if (aborted()) {
        droppedByAbort += queue.length;
        queue.length = 0;
        notifyCapacityWaiters();
        break;
      }
      const gateUntil = Math.max(pacingNotBeforeMs, rateLimitCooldownUntilMs);
      const currentMs = effectiveNow();
      if (gateUntil > currentMs) {
        scheduleDrainAfter(gateUntil - currentMs, gateUntil);
        break;
      }
      const chunk = queue.shift();
      if (!chunk) {
        break;
      }
      notifyCapacityWaiters();
      if (activeIntervalMs > 0) {
        pacingNotBeforeMs = currentMs + activeIntervalMs;
      }
      inFlight += 1;
      void runChunk(chunk);
    }
  }

  function settleIfDone(): void {
    if (!closeResolve || inFlight > 0 || queue.length > 0) {
      return;
    }
    const resolve = closeResolve;
    closeResolve = null;
    resolve(buildSummary());
  }

  async function executeWithAdaptiveBackoff(
    chunk: TranscribeChunk
  ): Promise<AsrTranscribeResult & { durationSec: number }> {
    const maxAttempts = activeRetries;
    let rateLimitHits = 0;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      if (aborted()) {
        throw new Error("ASR 任务已中止");
      }
      if (attempt === 0) {
        const waitMs = Math.max(0, rateLimitCooldownUntilMs - effectiveNow());
        if (waitMs > 0) {
          const targetReady = rateLimitCooldownUntilMs;
          await sleepFor(waitMs);
          if (targetReady > pacingFloorMs) {
            pacingFloorMs = targetReady;
          }
          if (aborted()) {
            throw new Error("ASR 任务已中止");
          }
        }
      }
      if (attempt > 0) onRetry?.(lastError);
      try {
        const result = await transcribe(chunk, {
          onProgress: () => onProgress?.(`语音识别中 ${chunk.index + 1} 片…`)
        });
        return { ...result, durationSec: chunk.durationSec };
      } catch (error) {
        lastError = error;
        const rateLimited = isRateLimitError(error);
        const errRecord = isNonNullObject(error) ? error : null;
        const retryable = isRetryableNetworkError(error) || errRecord?.retryable === true;
        if (rateLimited && activeAdaptiveRateLimit) {
          const expDelay = Math.min(maxBackoffMs, initialBackoffMs * Math.pow(2, rateLimitHits));
          const headerDelay = readRetryAfterMs(error);
          const backoffMs =
            headerDelay !== undefined
              ? Math.min(maxBackoffMs, Math.max(initialBackoffMs, headerDelay))
              : expDelay;
          rateLimitHits += 1;
          if (activeAdaptiveRateLimit === "retry-only") {
            if (attempt >= maxAttempts || aborted()) throw error;
            await sleepFor(backoffMs);
            continue;
          }
          activeLimit = 1;
          const targetUntil = effectiveNow() + backoffMs;
          rateLimitCooldownUntilMs = Math.max(rateLimitCooldownUntilMs, targetUntil);
          onRateLimitDowngrade?.({
            concurrency: 1,
            backoffMs,
            attempt: rateLimitHits
          });
          if (attempt >= maxAttempts || aborted()) {
            throw error;
          }
          await sleepFor(backoffMs);
          if (targetUntil > pacingFloorMs) {
            pacingFloorMs = targetUntil;
          }
          continue;
        }
        if (!retryable || attempt >= maxAttempts || aborted()) {
          throw error;
        }
        const normalDelay = Math.min(retryDelayMs * Math.pow(2, Math.max(0, attempt - 1)), 5000);
        await sleepFor(normalDelay);
      }
    }
    throw lastError ?? new Error("Unknown transcription error");
  }

  async function runChunk(chunk: TranscribeChunk): Promise<void> {
    try {
      const result = activeAdaptiveRateLimit
        ? await executeWithAdaptiveBackoff(chunk)
        : await transcribeChunk({ chunk, transcribe, retries: activeRetries, retryDelayMs, ...(onRetry ? { onRetry } : {}) });
      completedChunks += 1;
      onProgress?.(`语音识别已完成 ${completedChunks} 片…`);
      deliver(chunk, result);
    } catch (error) {
      failedChunks += 1;
      failures.push({ chunk, error });
      try {
        onChunkError?.(chunk, error);
      } catch {
      }
      logWarn("[BILISCRIPT] asr chunk transcription failed, skipping", {
        chunkIndex: chunk?.index,
        error: getErrorMessage(error)
      });
    } finally {
      inFlight -= 1;
      drain();
      settleIfDone();
    }
  }

  function deliver(chunk: TranscribeChunk, result: AsrTranscribeResult & { durationSec: number }): void {
    if (typeof onChunkResult !== "function") {
      return;
    }
    try {
      onChunkResult(chunk, result);
    } catch {
    }
  }

  function push(chunk: TranscribeChunk): boolean {
    if (closed || aborted()) {
      return false;
    }
    if (queue.length >= maxPending) {
      return false;
    }
    acceptedChunks += 1;
    queue.push(chunk);
    drain();
    return true;
  }

  function waitForQueueSlot(options: QueueSlotOptions = {}): Promise<boolean> {
    if (closed || aborted() || options.signal?.aborted) {
      return Promise.resolve(false);
    }
    const rawLimit =
      typeof options.maxQueued === "number" && options.maxQueued > 0
        ? Math.floor(options.maxQueued)
        : maxPending;
    const effectiveLimit = Math.max(1, Math.min(maxPending, rawLimit));
    if (queue.length < effectiveLimit) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const signal = options.signal ?? null;
      let done = false;
      const cleanup = () => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };
      const finish = (available: boolean) => {
        if (done) {
          return;
        }
        done = true;
        capacityWaiters.delete(waiter);
        cleanup();
        resolve(available);
      };
      const waiter = { maxQueued: effectiveLimit, settle: finish };
      const onAbort = () => {
        finish(false);
      };
      capacityWaiters.add(waiter);
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      if (closed || aborted() || signal?.aborted) {
        finish(false);
      } else if (queue.length < effectiveLimit) {
        finish(true);
      }
    });
  }

  function close(): Promise<TranscriptionEngineSummary> {
    if (closePromise) {
      return closePromise;
    }
    closed = true;
    notifyCapacityWaiters();
    closePromise = new Promise((resolve) => {
      closeResolve = resolve;
      drain();
      settleIfDone();
    });
    return closePromise;
  }

  function setAdaptiveMode(patch: AdaptiveEnginePatch): void {
    if (typeof patch.concurrency === "number" && patch.concurrency > 0) {
      const nextCap = Math.floor(patch.concurrency);
      activeLimit = Math.min(activeLimit, nextCap);
    }
    if (typeof patch.requestIntervalMs === "number" && patch.requestIntervalMs >= 0) {
      activeIntervalMs = patch.requestIntervalMs;
    }
    if (typeof patch.adaptiveRateLimit === "boolean" || patch.adaptiveRateLimit === "retry-only") {
      activeAdaptiveRateLimit = patch.adaptiveRateLimit;
    }
    if (typeof patch.retries === "number" && patch.retries >= 0) {
      activeRetries = Math.floor(patch.retries);
    }
  }

  function getActiveConcurrency(): number {
    return activeLimit;
  }

  return { push, waitForQueueSlot, close, setAdaptiveMode, getActiveConcurrency };
}
