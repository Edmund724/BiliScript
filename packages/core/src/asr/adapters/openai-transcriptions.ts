import type { HttpStreamPort, HttpStreamResponse } from "../../ports/http-stream.js";
import { bytesToBase64 } from "../../shared/bytes.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import { logWarn } from "../../shared/logging.js";
import {
  isGroqAsrProvider,
  isKnownTimestamplessAsrModel,
  isOpenRouterAsrProvider,
  type AsrProvider
} from "../asr-provider-normalize.js";
import { classifyAsrFailure, type AsrFailureKind } from "../failure-kind.js";
import {
  blobToUint8Array,
  encodeMultipartFormData,
  type EncodedMultipartBody,
  type MultipartPart
} from "../multipart.js";
import {
  makeAsrTranscriptionError,
  type AsrTranscriptionError,
  type TranscriptSegment,
  type TranscriptWord,
  type TranscriptionResult
} from "../protocol.js";

export { isOpenRouterAsrProvider };
export type { TranscriptSegment, TranscriptWord, TranscriptionResult } from "../protocol.js";

export interface TranscribeArgs {
  wavBlob: Blob;
  startSec?: number;
  durationSec?: number;
  provider: AsrProvider;
  http: HttpStreamPort;
  signal?: AbortSignal | null;
  onProgress?: () => void;
}

interface PostTranscriptionResult {
  status: number;
  detail: string;
  raw: string;
  text: string;
  retryAfterMs?: number;
  segments?: TranscriptSegment[];
  words?: TranscriptWord[];
}

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  target: string
): string | null {
  const lowerTarget = target.toLowerCase();
  const direct = headers[lowerTarget];
  if (typeof direct === "string") {
    return direct;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      return value;
    }
  }
  return null;
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : undefined;
  }
  return undefined;
}

const GROQ_RATELIMIT_MARKERS = [
  "audio seconds per",
  "tokens per minute",
  "tokens per day",
  "requests per minute",
  "requests per day"
];

const HARD_QUOTA_MARKERS = [
  "insufficient_quota",
  "insufficient quota",
  "quota exceeded",
  "billing"
];

const URL_PARSE_ERROR_MARKERS = ["invalid url", "failed to parse url"];

function makeTranscriptionError(
  message: string,
  {
    status,
    detail,
    kind,
    retryAfterMs
  }: { status?: number; detail: string; kind: AsrFailureKind; retryAfterMs?: number }
): AsrTranscriptionError {
  return makeAsrTranscriptionError(message, {
    ...(status !== undefined ? { status } : {}),
    detail,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    kind
  });
}

function classifyPlatformFailure(
  provider: AsrProvider,
  status: number | null | undefined,
  body: string
): AsrFailureKind {
  const kind = classifyAsrFailure({
    source: "platform",
    ...(status !== undefined ? { status } : {}),
    body,
    provider
  });
  if (status === 429 && kind === "asr-quota") {
    const lower = body.toLowerCase();
    const hasHardQuota = HARD_QUOTA_MARKERS.some((marker) => lower.includes(marker));
    if (!hasHardQuota && GROQ_RATELIMIT_MARKERS.some((marker) => lower.includes(marker))) {
      return "asr-ratelimit";
    }
  }
  return kind;
}

function formatFetchFailureDetail(
  provider: AsrProvider,
  kind: AsrFailureKind,
  rawDetail: string
): string {
  if (kind === "asr-network" && isGroqAsrProvider(provider)) {
    const suffix = rawDetail ? `：${rawDetail.slice(0, 160)}` : "";
    return `Groq 需国外网络环境，当前无法连接${suffix}`;
  }
  if (kind === "asr-network" && isOpenRouterAsrProvider(provider)) {
    const suffix = rawDetail ? `：${rawDetail.slice(0, 160)}` : "";
    return `OpenRouter 需国外网络环境，当前无法连接${suffix}`;
  }
  return rawDetail.slice(0, 200);
}

const OPENROUTER_AUDIO_BALANCE_RE = /at\s+least\s+(\$\d+(?:\.\d+)?)\s+in\s+balance\s+for\s+audio/i;

function extractOpenRouterErrorMessage(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const err = parsed.error;
      if (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string") {
        return err.message;
      }
      if (typeof err === "string") {
        return err;
      }
    }
  } catch {
  }
  return raw;
}

function formatHttpFailure(
  provider: AsrProvider,
  status: number,
  raw: string,
  fallbackDetail: string
): { message: string; detail: string } {
  if (status === 402 && isOpenRouterAsrProvider(provider)) {
    const rawMessage = extractOpenRouterErrorMessage(raw || fallbackDetail);
    const match = OPENROUTER_AUDIO_BALANCE_RE.exec(rawMessage);
    const detail = match
      ? `OpenRouter 音频接口需余额及 Key 额度 ≥ ${match[1]}（免费模型不扣费），请检查余额或调高 Key 限额`
      : "OpenRouter 余额或 Key 额度不足（音频接口通常需 ≥ $0.50），请检查余额或 Key 限额";
    return {
      message: `HTTP 402：${detail}`,
      detail
    };
  }
  return {
    message: `HTTP ${status}${fallbackDetail ? `: ${fallbackDetail}` : ""}`,
    detail: fallbackDetail
  };
}

function logPlatformFailure(status: number, raw: string): void {
  logWarn("[BILISCRIPT] asr platform rejected transcription request", { status, body: raw });
}

export function normalizeTranscriptionLanguage(language?: string): "zh" | "en" | undefined {
  const normalized = String(language || "").trim().toLowerCase().replace(/_/g, "-");
  if (!normalized || normalized === "auto") {
    return undefined;
  }
  if (normalized === "zh" || normalized === "chinese" || normalized.startsWith("zh-")) {
    return "zh";
  }
  if (normalized === "en" || normalized === "english" || normalized.startsWith("en-")) {
    return "en";
  }
  return undefined;
}

export function buildTranscriptionUrl(baseUrl: string): string {
  const normalized = String(baseUrl || "").trim().replace(/\/+$/, "");
  return `${normalized}/audio/transcriptions`;
}

export async function buildTranscriptionMultipart(
  wavBlob: Blob,
  provider: AsrProvider,
  responseFormat: string,
  boundary?: string
): Promise<EncodedMultipartBody> {
  const bytes = await blobToUint8Array(wavBlob);
  const parts: MultipartPart[] = [
    {
      name: "file",
      filename: "chunk.wav",
      contentType: wavBlob.type || "audio/wav",
      bytes
    },
    { name: "model", value: provider?.model || "" },
    { name: "response_format", value: responseFormat || "verbose_json" }
  ];
  const language = normalizeTranscriptionLanguage(provider?.language);
  if (language) {
    parts.push({ name: "language", value: language });
  }
  return encodeMultipartFormData(parts, boundary);
}

export interface OpenRouterTranscriptionPayload {
  model: string;
  input_audio: {
    data: string;
    format: "wav";
  };
  response_format?: string;
  language?: "zh" | "en";
}

export async function buildOpenRouterTranscriptionPayload(
  wavBlob: Blob,
  provider: AsrProvider,
  responseFormat?: string
): Promise<OpenRouterTranscriptionPayload> {
  const audioBase64 = bytesToBase64(await blobToUint8Array(wavBlob));
  const language = normalizeTranscriptionLanguage(provider?.language);
  return {
    model: provider?.model || "",
    input_audio: {
      data: audioBase64,
      format: "wav"
    },
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(language ? { language } : {})
  };
}

function normalizeSegments(segments: unknown): TranscriptSegment[] | undefined {
  if (!Array.isArray(segments) || segments.length === 0) {
    return undefined;
  }
  const normalized: TranscriptSegment[] = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== "object") {
      continue;
    }
    const start = "start" in seg ? Number(seg.start) : NaN;
    const end = "end" in seg ? Number(seg.end) : NaN;
    const text = "text" in seg ? String(seg.text || "").trim() : "";
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
      continue;
    }
    normalized.push({ start, end, text });
  }
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeWords(words: unknown): TranscriptWord[] | undefined {
  if (!Array.isArray(words) || words.length === 0) {
    return undefined;
  }
  const normalized: TranscriptWord[] = [];
  for (const item of words) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const start = "start" in item ? Number(item.start) : NaN;
    const end = "end" in item ? Number(item.end) : NaN;
    const word = "word" in item ? String(item.word ?? "").trim() : "";
    if (!Number.isFinite(start) || !Number.isFinite(end) || !word) {
      continue;
    }
    normalized.push({ word, start, end });
  }
  return normalized.length > 0 ? normalized : undefined;
}

async function postTranscription({
  wavBlob,
  provider,
  http,
  signal,
  responseFormat
}: {
  wavBlob: Blob;
  provider: AsrProvider;
  http: HttpStreamPort;
  signal?: AbortSignal | null;
  responseFormat?: string;
}): Promise<PostTranscriptionResult> {
  const baseUrl = String(provider?.baseUrl || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw makeTranscriptionError("平台 baseUrl 未配置", {
      detail: "平台 baseUrl 未配置",
      kind: classifyPlatformFailure(provider, undefined, "平台 baseUrl 未配置")
    });
  }
  const openRouterMode = isOpenRouterAsrProvider(provider);
  const headers: Record<string, string> = {};
  const apiKey = String(provider?.apiKey || "").trim();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  let body: string | Uint8Array;
  if (openRouterMode) {
    headers["Content-Type"] = "application/json";
    headers["Accept"] = "application/json";
    const payload = await buildOpenRouterTranscriptionPayload(wavBlob, provider, responseFormat);
    body = JSON.stringify(payload);
  } else {
    const multipart = await buildTranscriptionMultipart(
      wavBlob,
      provider,
      responseFormat || "verbose_json"
    );
    headers["Content-Type"] = multipart.contentType;
    body = multipart.body;
  }

  let response: HttpStreamResponse;
  try {
    response = await http.request({
      url: buildTranscriptionUrl(baseUrl),
      method: "POST",
      headers,
      body,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted) {
      const abortError = new Error("已停止生成");
      abortError.name = "AbortError";
      throw abortError;
    }
    const rawDetail = getErrorMessage(error);
    const classified = classifyPlatformFailure(provider, undefined, rawDetail);
    const lowerRaw = rawDetail.toLowerCase();
    const isUrlParseError = URL_PARSE_ERROR_MARKERS.some((marker) => lowerRaw.includes(marker));
    const kind: AsrFailureKind =
      classified === "asr-unknown" && !isUrlParseError ? "asr-network" : classified;
    const detail = formatFetchFailureDetail(provider, kind, rawDetail);
    if (typeof error === "object" && error !== null) {
      Object.assign(error, { kind, detail });
      throw error;
    }
    throw makeTranscriptionError(detail, { detail, kind });
  }

  if (!response.ok) {
    let raw = "";
    try {
      raw = await response.text();
    } catch {
    }
    const detail = raw.slice(0, 200);
    const retryAfterMs =
      response.status === 429
        ? parseRetryAfterMs(readHeaderCaseInsensitive(response.headers, "retry-after"))
        : undefined;
    logPlatformFailure(response.status, raw);
    return {
      status: response.status,
      detail,
      raw,
      text: "",
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
    };
  }

  try {
    const data: unknown = await response.json();
    const record = typeof data === "object" && data !== null ? data : null;
    const segments = normalizeSegments(record && "segments" in record ? record.segments : undefined);
    const words = normalizeWords(record && "words" in record ? record.words : undefined);
    const rawText = record && "text" in record ? record.text : undefined;
    return {
      status: 0,
      detail: "",
      raw: "",
      text: String(rawText || "").trim(),
      ...(segments !== undefined ? { segments } : {}),
      ...(words !== undefined ? { words } : {})
    };
  } catch {
    return { status: -1, detail: "响应体不是合法 JSON", raw: "", text: "" };
  }
}

export async function transcribe({
  wavBlob,
  provider,
  http,
  signal,
  onProgress
}: TranscribeArgs): Promise<TranscriptionResult> {
  const skipVerboseJson =
    provider.supportsTimestamps === false || isKnownTimestamplessAsrModel(provider);
  if (!skipVerboseJson) {
    const first = await postTranscription({
      wavBlob,
      provider,
      http,
      ...(signal !== undefined ? { signal } : {}),
      responseFormat: "verbose_json"
    });
    if (first.status === 0) {
      onProgress?.();
      return {
        text: first.text,
        ...(first.segments ? { segments: first.segments } : {}),
        ...(first.words ? { words: first.words } : {})
      };
    }

    if (first.status > 0 && first.status !== 400 && first.status !== 422) {
      const formatted = formatHttpFailure(provider, first.status, first.raw, first.detail);
      throw makeTranscriptionError(formatted.message, {
        status: first.status,
        detail: formatted.detail,
        ...(first.retryAfterMs !== undefined ? { retryAfterMs: first.retryAfterMs } : {}),
        kind: classifyPlatformFailure(provider, first.status, first.raw)
      });
    }
  }

  const second = await postTranscription({
    wavBlob,
    provider,
    http,
    ...(signal !== undefined ? { signal } : {}),
    ...(isOpenRouterAsrProvider(provider) ? {} : { responseFormat: "json" })
  });
  if (second.status === 0) {
    onProgress?.();
    return {
      text: second.text,
      ...(second.segments ? { segments: second.segments } : {}),
      ...(second.words ? { words: second.words } : {})
    };
  }

  const secondFormatted =
    second.status > 0
      ? formatHttpFailure(provider, second.status, second.raw, second.detail)
      : { message: second.detail || "转写请求失败", detail: second.detail };
  const err = makeTranscriptionError(secondFormatted.message, {
    status: second.status,
    detail: secondFormatted.detail,
    ...(second.retryAfterMs !== undefined ? { retryAfterMs: second.retryAfterMs } : {}),
    kind: classifyPlatformFailure(provider, second.status, second.raw || second.detail)
  });
  if (second.status > 0) {
    logPlatformFailure(second.status, second.raw);
  }
  throw err;
}
