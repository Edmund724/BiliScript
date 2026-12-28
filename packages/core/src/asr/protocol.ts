import { isRecord } from "../shared/record.js";
import type { AsrProvider } from "./asr-provider-normalize.js";
import type { AsrFailureKind } from "./failure-kind.js";
import { VAD_SAMPLE_RATE } from "./vad-segmenter.js";

export interface AsrVideoMetadata {
  title?: string;
  description?: string;
}

export function normalizeAsrVideoMetadata(raw: unknown): AsrVideoMetadata | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  if (!title && !description) {
    return undefined;
  }
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {})
  };
}

export interface AsrTranscribeArgs {
  wavBlob: Blob;
  pcm16k?: Float32Array;
  startSec?: number;
  durationSec?: number;
  provider: AsrProvider & { apiKey: string; language?: string };
  videoMeta?: AsrVideoMetadata;
  signal?: AbortSignal | null;
  onProgress?: () => void;
}

export type AsrTranscriptionError = Error & {
  status?: number;
  detail?: string;
  kind?: AsrFailureKind;
  retryAfterMs?: number;
};

export function makeAsrTranscriptionError(
  message: string,
  {
    status,
    detail,
    kind,
    retryAfterMs
  }: { status?: number; detail?: string; kind: AsrFailureKind; retryAfterMs?: number }
): AsrTranscriptionError {
  return Object.assign(new Error(message), {
    ...(status !== undefined ? { status } : {}),
    ...(detail !== undefined ? { detail } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    kind
  });
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptionResult {
  text: string;
  segments?: TranscriptSegment[];
  words?: TranscriptWord[];
  _asrDiag?: unknown;
}

export interface AsrChunkResult extends Omit<TranscriptionResult, "text"> {
  text?: string;
  durationSec?: number;
}

export interface AsrChunkQueuedMeta {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
}

export interface AsrRetryChunk extends AsrChunkQueuedMeta {
  speechRanges?: readonly { startSample: number; endSample: number }[];
}

export function parseAsrRetryChunks(raw: unknown): AsrRetryChunk[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const chunks: AsrRetryChunk[] = [];
  let previousIndex = -1;
  let previousStart = -1;
  let previousEnd = 0;
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const { index, startSec, durationSec, overlapLeadSec = 0, speechRanges } = item;
    if (
      typeof index !== "number" || !Number.isSafeInteger(index) || index <= previousIndex ||
      typeof startSec !== "number" || startSec < 0 ||
      typeof durationSec !== "number" || durationSec <= 0 ||
      typeof overlapLeadSec !== "number" || !Number.isFinite(overlapLeadSec) || overlapLeadSec < 0
    ) return null;
    const start = Math.round(startSec * VAD_SAMPLE_RATE);
    const end = start + Math.round(durationSec * VAD_SAMPLE_RATE);
    const lead = Math.round(overlapLeadSec * VAD_SAMPLE_RATE);
    if (!Number.isSafeInteger(end) || start <= previousStart || start + lead >= end || start + lead < previousEnd) return null;
    const chunk: AsrRetryChunk = { index, startSec, durationSec, overlapLeadSec };
    if (speechRanges !== undefined) {
      if (!Array.isArray(speechRanges) || !speechRanges.length) return null;
      const ranges: { startSample: number; endSample: number }[] = [];
      let cursor = start;
      for (const range of speechRanges) {
        if (!isRecord(range)) return null;
        const { startSample, endSample } = range;
        if (
          typeof startSample !== "number" || !Number.isSafeInteger(startSample) || startSample < cursor ||
          typeof endSample !== "number" || !Number.isSafeInteger(endSample) || endSample <= startSample || endSample > end
        ) return null;
        ranges.push({ startSample, endSample });
        cursor = endSample;
      }
      if (ranges[0]?.startSample !== start || cursor !== end) return null;
      chunk.speechRanges = ranges;
    }
    chunks.push(chunk);
    previousIndex = index;
    previousStart = start;
    previousEnd = end;
  }
  return chunks;
}

export interface AsrChunkRecord {
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
  result: AsrChunkResult | null;
}

const ASR_FAILURE_KIND_SET: ReadonlySet<string> = new Set<AsrFailureKind>([
  "no-asr-config",
  "asr-auth",
  "asr-quota",
  "asr-ratelimit",
  "asr-network",
  "asr-media",
  "asr-server",
  "asr-unknown"
]);

export function isAsrFailureKind(value: unknown): value is AsrFailureKind {
  return typeof value === "string" && ASR_FAILURE_KIND_SET.has(value);
}

export function parseAsrChunkResult(raw: unknown): AsrChunkResult | null {
  if (!isRecord(raw)) {
    return null;
  }
  const out: AsrChunkResult = {};
  if (typeof raw.text === "string") {
    out.text = raw.text;
  } else if (raw.text !== undefined && raw.text !== null) {
    out.text = String(raw.text);
  }
  if (Array.isArray(raw.segments)) {
    const segments: TranscriptSegment[] = [];
    for (const item of raw.segments) {
      if (!isRecord(item)) continue;
      const start = Number(item.start);
      const end = Number(item.end);
      const text = typeof item.text === "string" ? item.text : String(item.text ?? "");
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      segments.push({ start, end, text });
    }
    if (segments.length > 0) {
      out.segments = segments;
    }
  }
  if (Array.isArray(raw.words)) {
    const words: TranscriptWord[] = [];
    for (const item of raw.words) {
      if (!isRecord(item)) continue;
      const start = Number(item.start);
      const end = Number(item.end);
      const word = typeof item.word === "string" ? item.word.trim() : String(item.word ?? "").trim();
      if (!word || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      words.push({ word, start, end });
    }
    if (words.length > 0) {
      out.words = words;
    }
  }
  if (raw._asrDiag !== undefined) {
    out._asrDiag = raw._asrDiag;
  }
  const durationSec = Number(raw.durationSec);
  if (raw.durationSec !== undefined && Number.isFinite(durationSec)) {
    out.durationSec = durationSec;
  }
  return out;
}

export interface AsrFailureSummary {
  kind: AsrFailureKind;
  status?: number | string | null;
  detail?: string | number | null;
  failedRanges?: string[];
}

export interface AsrFailureFields {
  failedKind?: AsrFailureKind;
  failedStatus?: number | string | null;
  failedDetail?: string | number | null;
  failedRanges?: string[];
}

function formatClockSec(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatAsrTimeRange(startSec: number, durationSec: number): string {
  const start = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const end = Math.max(start, start + Math.max(0, Number.isFinite(durationSec) ? durationSec : 0));
  return `${formatClockSec(start)}-${formatClockSec(end)}`;
}

export function formatFailedChunkRanges(
  chunks: ReadonlyArray<{ startSec: number; durationSec: number }>,
  maxItems = 8
): string[] {
  const out: string[] = [];
  for (const chunk of chunks) {
    if (out.length >= maxItems) {
      break;
    }
    out.push(formatAsrTimeRange(chunk.startSec, chunk.durationSec));
  }
  return out;
}

function parseFailedRanges(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const ranges = raw
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
  return ranges.length > 0 ? ranges : undefined;
}

export function readAsrFailureSummary(raw: unknown): AsrFailureSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const rawKind = raw.failedKind !== undefined ? raw.failedKind : raw.kind;
  if (typeof rawKind !== "string" || rawKind === "") {
    return null;
  }
  const kind: AsrFailureKind = isAsrFailureKind(rawKind) ? rawKind : "asr-unknown";
  const summary: AsrFailureSummary = { kind };
  const status = raw.failedStatus !== undefined ? raw.failedStatus : raw.status;
  if (typeof status === "number" || typeof status === "string" || status === null) {
    summary.status = status;
  }
  const detail = raw.failedDetail !== undefined ? raw.failedDetail : raw.detail;
  if (typeof detail === "string" || typeof detail === "number" || detail === null) {
    summary.detail = detail;
  }
  const failedRanges = parseFailedRanges(raw.failedRanges);
  if (failedRanges !== undefined) {
    summary.failedRanges = failedRanges;
  }
  return summary;
}

export function projectAsrFailureSummary(summary: AsrFailureSummary | null | undefined): AsrFailureFields {
  if (!summary) {
    return {};
  }
  return {
    failedKind: summary.kind,
    ...(summary.status !== undefined ? { failedStatus: summary.status } : {}),
    ...(summary.detail !== undefined ? { failedDetail: summary.detail } : {}),
    ...(summary.failedRanges && summary.failedRanges.length > 0
      ? { failedRanges: summary.failedRanges }
      : {})
  };
}

export interface AsrAttemptOutcome extends AsrFailureFields {
  totalChunks: number;
  failedChunks: number;
  elapsedMs: number;
}

export const ASR_DECODE_PORT_NAME = "asr-decode" as const;
export const ASR_DECODE_ACTION = "asr-decode" as const;

export const ASR_STREAM_INIT_ACTION = "asr-stream-init" as const;
export const ASR_STREAM_CHUNK_ACTION = "asr-stream-chunk" as const;
export const ASR_STREAM_END_ACTION = "asr-stream-end" as const;
export const ASR_STREAM_ERROR_ACTION = "asr-stream-error" as const;

export type AsrDecodeSourceMode = "url" | "stream";
export type AsrTriggerMode = "auto" | "on-demand" | "manual";

export const ASR_TASK_PREPARE = "asr-decode-prepare" as const;
export const ASR_TASK_CLEANUP = "asr-decode-cleanup" as const;

export type AsrTaskType = typeof ASR_TASK_PREPARE | typeof ASR_TASK_CLEANUP;

export const ASR_MSG_PROGRESS = "progress" as const;
export const ASR_MSG_CHUNK_PLAN = "chunk-plan" as const;
export const ASR_MSG_CHUNK_QUEUED = "chunk-queued" as const;
export const ASR_MSG_SLICING_DONE = "slicing-done" as const;
export const ASR_MSG_CHUNK_RESULT = "chunk-result" as const;
export const ASR_MSG_DONE = "done" as const;
export const ASR_MSG_ERROR = "error" as const;
export const ASR_MSG_STREAM_READY = "stream-ready" as const;
export const ASR_MSG_STREAM_ACK = "stream-ack" as const;

export type AsrPortMessageType =
  | typeof ASR_MSG_PROGRESS
  | typeof ASR_MSG_CHUNK_PLAN
  | typeof ASR_MSG_CHUNK_QUEUED
  | typeof ASR_MSG_SLICING_DONE
  | typeof ASR_MSG_CHUNK_RESULT
  | typeof ASR_MSG_DONE
  | typeof ASR_MSG_ERROR
  | typeof ASR_MSG_STREAM_READY
  | typeof ASR_MSG_STREAM_ACK;

export type AsrProgressMessage = { type: typeof ASR_MSG_PROGRESS; text: string };
export type AsrChunkPlanMessage = {
  type: typeof ASR_MSG_CHUNK_PLAN;
  firstChunkSeconds: number;
  chunkSeconds: number;
};
export type AsrChunkQueuedMessage = {
  type: typeof ASR_MSG_CHUNK_QUEUED;
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
};
export type AsrSlicingDoneMessage = {
  type: typeof ASR_MSG_SLICING_DONE;
  totalChunks: number;
};
export type AsrStreamReadyMessage = { type: typeof ASR_MSG_STREAM_READY };
export type AsrStreamAckMessage = { type: typeof ASR_MSG_STREAM_ACK; seq: number };
export type AsrChunkResultMessage = {
  type: typeof ASR_MSG_CHUNK_RESULT;
  index: number;
  startSec: number;
  durationSec: number;
  overlapLeadSec?: number;
  result: AsrChunkResult | null;
};
export interface AsrDoneMessage extends AsrFailureFields {
  type: typeof ASR_MSG_DONE;
  retryCode?: AsrFailureKind | number;
  retries?: number;
  totalChunks: number;
  skippedSegments: number;
  failedChunks: number;
  retryChunks?: AsrRetryChunk[];
}
export type AsrErrorMessage = {
  type: typeof ASR_MSG_ERROR;
  retries?: number;
  error: string;
  code?: string;
  reason?: string;
  kind?: AsrFailureKind;
};

export type AsrPortMessage =
  | AsrProgressMessage
  | AsrChunkPlanMessage
  | AsrChunkQueuedMessage
  | AsrSlicingDoneMessage
  | AsrStreamReadyMessage
  | AsrStreamAckMessage
  | AsrChunkResultMessage
  | AsrDoneMessage
  | AsrErrorMessage;

export function parseAsrPortMessage(raw: unknown): AsrPortMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return null;
  }
  switch (raw.type) {
    case ASR_MSG_STREAM_READY:
      return { type: ASR_MSG_STREAM_READY };
    case ASR_MSG_STREAM_ACK:
      return { type: ASR_MSG_STREAM_ACK, seq: Number(raw.seq) || 0 };
    case ASR_MSG_PROGRESS:
      return { type: ASR_MSG_PROGRESS, text: String(raw.text || "") };
    case ASR_MSG_CHUNK_PLAN:
      return {
        type: ASR_MSG_CHUNK_PLAN,
        firstChunkSeconds: Math.max(0, Number(raw.firstChunkSeconds) || 0),
        chunkSeconds: Math.max(0, Number(raw.chunkSeconds) || 0)
      };
    case ASR_MSG_CHUNK_QUEUED: {
      const hasOverlap =
        raw.overlapLeadSec !== undefined && Number.isFinite(Number(raw.overlapLeadSec));
      return {
        type: ASR_MSG_CHUNK_QUEUED,
        index: Math.max(0, Math.floor(Number(raw.index) || 0)),
        startSec: Math.max(0, Number(raw.startSec) || 0),
        durationSec: Math.max(0, Number(raw.durationSec) || 0),
        ...(hasOverlap ? { overlapLeadSec: Math.max(0, Number(raw.overlapLeadSec)) } : {})
      };
    }
    case ASR_MSG_SLICING_DONE:
      return {
        type: ASR_MSG_SLICING_DONE,
        totalChunks: Math.max(0, Math.floor(Number(raw.totalChunks) || 0))
      };
    case ASR_MSG_CHUNK_RESULT: {
      const hasOverlap =
        raw.overlapLeadSec !== undefined && Number.isFinite(Number(raw.overlapLeadSec));
      return {
        type: ASR_MSG_CHUNK_RESULT,
        index: Number(raw.index) || 0,
        startSec: Number(raw.startSec) || 0,
        durationSec: Number(raw.durationSec) || 0,
        ...(hasOverlap ? { overlapLeadSec: Math.max(0, Number(raw.overlapLeadSec)) } : {}),
        result: parseAsrChunkResult(raw.result)
      };
    }
    case ASR_MSG_DONE: {
      const retryChunks = raw.skippedSegments === 0 ? parseAsrRetryChunks(raw.retryChunks) : null;
      return {
        type: ASR_MSG_DONE,
        ...(isAsrFailureKind(raw.retryCode) ||
          (typeof raw.retryCode === "number" && Number.isInteger(raw.retryCode) && raw.retryCode >= 100 && raw.retryCode < 600)
          ? { retryCode: raw.retryCode } : {}),
        ...(typeof raw.retries === "number" && Number.isSafeInteger(raw.retries) && raw.retries > 0 ? { retries: raw.retries } : {}),
        totalChunks: Number(raw.totalChunks) || 0,
        skippedSegments: Number(raw.skippedSegments) || 0,
        failedChunks: Number(raw.failedChunks) || 0,
        ...(retryChunks && retryChunks.length === raw.failedChunks ? { retryChunks } : {}),
        ...projectAsrFailureSummary(readAsrFailureSummary(raw))
      };
    }
    case ASR_MSG_ERROR:
      return {
        type: ASR_MSG_ERROR,
        ...(typeof raw.retries === "number" && Number.isSafeInteger(raw.retries) && raw.retries > 0 ? { retries: raw.retries } : {}),
        error: typeof raw.error === "string" && raw.error ? raw.error : "音频转写失败",
        ...(typeof raw.code === "string" && raw.code ? { code: raw.code } : {}),
        ...(typeof raw.reason === "string" && raw.reason ? { reason: raw.reason } : {}),
        ...(isAsrFailureKind(raw.kind) ? { kind: raw.kind } : {})
      };
    default:
      return null;
  }
}

export const ASR_PROBE_ACTION = "asr-probe" as const;

export const ASR_MSG_PROBE_RESULT = "probe-result" as const;

export type AsrProbeTask = {
  presetId?: string;
  type?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  language?: string;
  streaming?: boolean;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
};

export type AsrProbeOutcome =
  | {
      ok: true;
      message?: string;
      backend?: "wasm";
    }
  | {
      ok: false;
      error?: string;
      kind?: AsrFailureKind;
      status?: number;
    };

export type AsrProbeResultMessage = AsrProbeOutcome & {
  type: typeof ASR_MSG_PROBE_RESULT;
};

export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
export const ASR_DECODE_TIMEOUT_MS = 10 * 60 * 1000;

export const ASR_PROBE_TIMEOUT_MS = 30 * 1000;

export const ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES = MAX_AUDIO_BYTES;

export const ASR_DOWNLOAD_LIMIT_MESSAGE = "音频下载量超出上限（>200MB），已停止下载" as const;

export const ASR_MAX_PENDING_CHUNKS = 100;

export const ASR_PENDING_CHUNKS_LIMIT_MESSAGE =
  "待处理转写分片超出内存上限，已停止新增转写任务，请稍后重试或缩短视频" as const;

export const ASR_OFFSCREEN_REJECTION_MESSAGE = "仅接受 offscreen 文档发送" as const;
