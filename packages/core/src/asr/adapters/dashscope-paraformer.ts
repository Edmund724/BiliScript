import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "../../ports/http-stream.js";
import { BAILIAN_ASR_BASE_URL } from "../../settings/presets.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import { logWarn } from "../../shared/logging.js";
import type { AsrProvider } from "../asr-provider-normalize.js";
import { classifyAsrFailure, type AsrFailureKind } from "../failure-kind.js";
import { blobToUint8Array, encodeMultipartFormData, type MultipartPart } from "../multipart.js";
import {
  makeAsrTranscriptionError,
  type AsrTranscribeArgs,
  type AsrTranscriptionError,
  type TranscriptSegment,
  type TranscriptWord,
  type TranscriptionResult
} from "../protocol.js";

export const DEFAULT_DASHSCOPE_MODEL = "paraformer-v2" as const;
export const DEFAULT_DASHSCOPE_POLL_INTERVALS_MS: readonly number[] = [500, 800, 1000];
export const DEFAULT_DASHSCOPE_MAX_POLL_WAIT_MS = 5 * 60 * 1000;

export interface DashScopeParaformerOptions {
  http: HttpStreamPort;
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  now?: () => number;
  maxWaitMs?: number;
  pollIntervalsMs?: readonly number[];
  randomId?: () => string;
}

interface DashScopeUploadPolicy {
  policy: string;
  signature: string;
  uploadDir: string;
  uploadHost: string;
  ossAccessKeyId: string;
  xOssObjectAcl?: string;
  xOssForbidOverwrite?: string;
}

interface DashScopeErrorInfo {
  code: string;
  message: string;
}

const QUOTA_MARKERS = [
  "arrearage",
  "freequota",
  "free_quota",
  "allocationquota",
  "freetieronly",
  "insufficient_quota",
  "insufficient quota",
  "insufficientbalance",
  "quota exceeded",
  "欠费",
  "免费额度",
  "余额不足",
  "额度不足",
  "额度已用完",
  "用完即停"
] as const;

const RATELIMIT_MARKERS = [
  "throttl",
  "limitexceeded",
  "requestlimitexceeded",
  "rate_limit",
  "rate limit",
  "too many requests",
  "qps",
  "rpm",
  "限流",
  "频率"
] as const;

const AUTH_MARKERS = [
  "invalidapikey",
  "invalid_api_key",
  "invalid api-key",
  "invalid api key",
  "unauthorized",
  "accessdenied",
  "workspace",
  "region mismatch",
  "different region",
  "wrong region",
  "地域",
  "forbidden",
  "signaturedoesnotmatch",
  "invalidaccesskeyid"
] as const;

const CONFIG_MARKERS = [
  "modelnotfound",
  "nosuchmodel",
  "model does not exist",
  "model not found",
  "模型不存在"
] as const;

const MEDIA_MARKERS = [
  "invalidfile",
  "audiodecodefailed",
  "unsupportedformat",
  "unsupported media",
  "decode_error",
  "格式",
  "format"
] as const;

const SERVER_MARKERS = [
  "internalerror",
  "serviceunavailable",
  "systemerror",
  "file_download_failed",
  "taskfailed",
  "server_error"
] as const;

const NO_VALID_FRAGMENT_CODE = "SUCCESS_WITH_NO_VALID_FRAGMENT";

function isNoValidFragmentCode(code: string, message: string): boolean {
  return (
    code.toUpperCase() === NO_VALID_FRAGMENT_CODE ||
    message.toUpperCase().includes(NO_VALID_FRAGMENT_CODE)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmedString(record: Record<string, unknown> | null, key: string): string {
  if (!record) {
    return "";
  }
  const value = record[key];
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function includesAnyMarker(haystack: string, markers: readonly string[]): boolean {
  return markers.some((marker) => haystack.includes(marker));
}

function makeAbortError(): Error {
  const error = new Error("已停止生成");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    throw makeAbortError();
  }
}

function waitWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function normalizeDashScopeBaseUrl(baseUrl?: string): string {
  const trimmed = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    return BAILIAN_ASR_BASE_URL;
  }
  const withoutApiV1 = trimmed.replace(/\/api\/v1$/i, "").replace(/\/+$/, "");
  return withoutApiV1 || BAILIAN_ASR_BASE_URL;
}

export function buildDashScopeLanguageHints(language?: string): string[] | undefined {
  const normalized = String(language || "").trim().toLowerCase();
  if (normalized === "zh" || normalized === "en") {
    return [normalized];
  }
  return undefined;
}

function extractDashScopeErrorInfo(rawBody: string): DashScopeErrorInfo {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return { code: "", message: "" };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainObject(parsed)) {
      return { code: "", message: trimmed.slice(0, 200) };
    }
    const output = isPlainObject(parsed.output) ? parsed.output : null;
    const code = readTrimmedString(parsed, "code") || readTrimmedString(output, "code");
    const message = readTrimmedString(parsed, "message") || readTrimmedString(output, "message");
    return { code, message };
  } catch {
    const xmlCode = /<Code>([^<]+)<\/Code>/i.exec(trimmed)?.[1]?.trim() || "";
    const xmlMessage = /<Message>([^<]+)<\/Message>/i.exec(trimmed)?.[1]?.trim() || "";
    if (xmlCode || xmlMessage) {
      return { code: xmlCode, message: xmlMessage };
    }
    return { code: "", message: trimmed.slice(0, 200) };
  }
}

function formatDetailSnippet(code: string, message: string, rawBody: string): string {
  const parts: string[] = [];
  if (code) {
    parts.push(code);
  }
  if (message && message !== code) {
    parts.push(message);
  }
  const joined = parts.join(": ") || rawBody.trim();
  return joined.slice(0, 200);
}

function classifyDashScopeFailureKind({
  provider,
  status,
  code,
  message,
  rawBody,
  fallbackKind,
  treat404AsConfig = true
}: {
  provider: AsrProvider;
  status?: number;
  code?: string;
  message?: string;
  rawBody?: string;
  fallbackKind?: AsrFailureKind;
  treat404AsConfig?: boolean;
}): AsrFailureKind {
  const structured = [code || "", message || ""].filter(Boolean).join(" ").toLowerCase();
  const combined = [structured, rawBody || ""].filter(Boolean).join(" ").toLowerCase();
  if (combined && includesAnyMarker(combined, QUOTA_MARKERS)) {
    return "asr-quota";
  }
  if (status === 429 || (combined && includesAnyMarker(combined, RATELIMIT_MARKERS))) {
    return "asr-ratelimit";
  }
  if (status === 401 || status === 403) {
    return "asr-auth";
  }
  if (status === 402) {
    return "asr-quota";
  }
  if (status !== undefined && status >= 500) {
    return "asr-server";
  }
  if (status === 404) {
    return treat404AsConfig ? "no-asr-config" : (fallbackKind ?? "asr-server");
  }
  if (structured && includesAnyMarker(structured, AUTH_MARKERS)) {
    return "asr-auth";
  }
  if (combined && includesAnyMarker(combined, CONFIG_MARKERS)) {
    return "no-asr-config";
  }
  if (status === 413 || status === 415 || (combined && includesAnyMarker(combined, MEDIA_MARKERS))) {
    return "asr-media";
  }
  if (combined && includesAnyMarker(combined, SERVER_MARKERS)) {
    return "asr-server";
  }
  if (fallbackKind) {
    return fallbackKind;
  }
  return classifyAsrFailure({
    source: "platform",
    ...(status !== undefined ? { status } : {}),
    body: structured || combined,
    provider
  });
}

function buildDashScopeError({
  provider,
  status,
  code = "",
  message = "",
  rawBody = "",
  fallbackKind,
  fallbackMessage,
  treat404AsConfig = true
}: {
  provider: AsrProvider;
  status?: number;
  code?: string;
  message?: string;
  rawBody?: string;
  fallbackKind?: AsrFailureKind;
  fallbackMessage: string;
  treat404AsConfig?: boolean;
}): AsrTranscriptionError {
  const kind = classifyDashScopeFailureKind({
    provider,
    ...(status !== undefined ? { status } : {}),
    code,
    message,
    rawBody,
    ...(fallbackKind !== undefined ? { fallbackKind } : {}),
    treat404AsConfig
  });
  const detail = formatDetailSnippet(code, message, rawBody) || fallbackMessage;
  let userMessage: string;
  switch (kind) {
    case "asr-auth":
      userMessage = `阿里云百炼鉴权失败，请确认使用华北2（北京）地域 API Key${detail ? `（${detail}）` : ""}`;
      break;
    case "asr-quota":
      userMessage = `阿里云百炼免费额度已用完或账户欠费，请检查控制台额度与「免费额度用完即停」设置${detail ? `（${detail}）` : ""}`;
      break;
    case "asr-ratelimit":
      userMessage = `阿里云百炼触发限流，请稍后重试${detail ? `（${detail}）` : ""}`;
      break;
    case "no-asr-config":
    case "asr-network":
    case "asr-media":
    case "asr-server":
    case "asr-unknown":
      userMessage = detail ? `${fallbackMessage}：${detail}` : fallbackMessage;
      break;
    default: {
      const _exhaustive: never = kind;
      userMessage = _exhaustive;
      break;
    }
  }
  return makeAsrTranscriptionError(userMessage, {
    ...(status !== undefined ? { status } : {}),
    detail,
    kind
  });
}

async function requestOrThrow(
  http: HttpStreamPort,
  req: Omit<HttpStreamRequest, "signal">,
  provider: AsrProvider,
  signal?: AbortSignal | null
): Promise<HttpStreamResponse> {
  throwIfAborted(signal);
  try {
    return await http.request({
      ...req,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw makeAbortError();
    }
    const message = getErrorMessage(error);
    const classified = classifyAsrFailure({
      source: "platform",
      body: message,
      provider
    });
    const kind: AsrFailureKind = classified === "asr-unknown" ? "asr-network" : classified;
    if (typeof error === "object" && error !== null) {
      Object.assign(error, { kind });
    }
    throw error;
  }
}

async function readResponseTextSafely(response: HttpStreamResponse): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

async function parseJsonResponse(
  response: HttpStreamResponse,
  stepLabel: string
): Promise<Record<string, unknown>> {
  const raw = await readResponseTextSafely(response);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed)) {
      return parsed;
    }
  } catch {
  }
  throw makeAsrTranscriptionError(`${stepLabel}响应不是合法 JSON`, {
    status: -1,
    detail: "响应体不是合法 JSON",
    kind: "asr-unknown"
  });
}

async function requestUploadPolicy({
  http,
  origin,
  model,
  apiKey,
  provider,
  signal
}: {
  http: HttpStreamPort;
  origin: string;
  model: string;
  apiKey: string;
  provider: AsrProvider;
  signal?: AbortSignal | null;
}): Promise<DashScopeUploadPolicy> {
  const url = `${origin}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(model)}`;
  const response = await requestOrThrow(
    http,
    {
      url,
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json"
      }
    },
    provider,
    signal
  );

  if (!response.ok) {
    const raw = await readResponseTextSafely(response);
    logWarn("[BILISCRIPT] dashscope upload policy rejected", { status: response.status, body: raw });
    const info = extractDashScopeErrorInfo(raw);
    throw buildDashScopeError({
      provider,
      status: response.status,
      code: info.code,
      message: info.message,
      rawBody: raw,
      fallbackMessage: "阿里云百炼获取临时上传凭证失败"
    });
  }

  const payload = await parseJsonResponse(response, "阿里云百炼上传凭证");
  const data = isPlainObject(payload.data) ? payload.data : null;
  if (!data) {
    const code = readTrimmedString(payload, "code");
    const message = readTrimmedString(payload, "message");
    throw buildDashScopeError({
      provider,
      code,
      message,
      fallbackKind: "asr-server",
      fallbackMessage: "阿里云百炼临时上传凭证缺少 data 字段"
    });
  }

  const policy = readTrimmedString(data, "policy");
  const signature = readTrimmedString(data, "signature");
  const uploadDir = readTrimmedString(data, "upload_dir");
  const uploadHost = readTrimmedString(data, "upload_host");
  const ossAccessKeyId = readTrimmedString(data, "oss_access_key_id");
  const xOssObjectAcl = readTrimmedString(data, "x_oss_object_acl");
  const xOssForbidOverwrite = readTrimmedString(data, "x_oss_forbid_overwrite");

  if (!policy || !signature || !uploadDir || !uploadHost || !ossAccessKeyId) {
    throw makeAsrTranscriptionError("阿里云百炼临时上传凭证缺少必要字段", {
      detail: "dashscope upload policy missing required fields",
      kind: "asr-server"
    });
  }

  return {
    policy,
    signature,
    uploadDir,
    uploadHost,
    ossAccessKeyId,
    ...(xOssObjectAcl ? { xOssObjectAcl } : {}),
    ...(xOssForbidOverwrite ? { xOssForbidOverwrite } : {})
  };
}

async function uploadWavToTemporaryOss({
  http,
  uploadPolicy,
  wavBlob,
  provider,
  signal,
  now,
  randomId
}: {
  http: HttpStreamPort;
  uploadPolicy: DashScopeUploadPolicy;
  wavBlob: Blob;
  provider: AsrProvider;
  signal?: AbortSignal | null;
  now: () => number;
  randomId: () => string;
}): Promise<string> {
  const filename = `chunk-${now()}-${randomId()}.wav`;
  const cleanDir = uploadPolicy.uploadDir.replace(/^\/+|\/+$/g, "");
  const key = cleanDir ? `${cleanDir}/${filename}` : filename;

  const parts: MultipartPart[] = [
    { name: "OSSAccessKeyId", value: uploadPolicy.ossAccessKeyId },
    { name: "Signature", value: uploadPolicy.signature },
    { name: "policy", value: uploadPolicy.policy }
  ];
  if (uploadPolicy.xOssObjectAcl) {
    parts.push({ name: "x-oss-object-acl", value: uploadPolicy.xOssObjectAcl });
  }
  if (uploadPolicy.xOssForbidOverwrite) {
    parts.push({ name: "x-oss-forbid-overwrite", value: uploadPolicy.xOssForbidOverwrite });
  }
  parts.push(
    { name: "key", value: key },
    { name: "success_action_status", value: "200" },
    {
      name: "file",
      filename,
      contentType: wavBlob.type || "audio/wav",
      bytes: await blobToUint8Array(wavBlob)
    }
  );
  const multipart = encodeMultipartFormData(parts);

  const response = await requestOrThrow(
    http,
    {
      url: uploadPolicy.uploadHost,
      method: "POST",
      headers: {
        "Content-Type": multipart.contentType
      },
      body: multipart.body
    },
    provider,
    signal
  );

  if (!response.ok) {
    const raw = await readResponseTextSafely(response);
    logWarn("[BILISCRIPT] dashscope temp oss upload rejected", { status: response.status, body: raw });
    const info = extractDashScopeErrorInfo(raw);
    throw buildDashScopeError({
      provider,
      status: response.status,
      code: info.code,
      message: info.message,
      rawBody: raw,
      fallbackKind: "asr-server",
      fallbackMessage: "阿里云百炼临时 OSS 上传失败",
      treat404AsConfig: false
    });
  }

  await response.cancel();
  return `oss://${key}`;
}

async function submitTranscriptionTask({
  http,
  origin,
  model,
  ossUrl,
  language,
  apiKey,
  provider,
  signal
}: {
  http: HttpStreamPort;
  origin: string;
  model: string;
  ossUrl: string;
  language?: string;
  apiKey: string;
  provider: AsrProvider;
  signal?: AbortSignal | null;
}): Promise<string> {
  const languageHints = buildDashScopeLanguageHints(language);
  const requestBody: {
    model: string;
    input: { file_urls: string[] };
    parameters?: { language_hints: string[] };
  } = {
    model,
    input: { file_urls: [ossUrl] },
    ...(languageHints ? { parameters: { language_hints: languageHints } } : {})
  };

  const response = await requestOrThrow(
    http,
    {
      url: `${origin}/api/v1/services/audio/asr/transcription`,
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-DashScope-Async": "enable",
        "X-DashScope-OssResourceResolve": "enable"
      },
      body: JSON.stringify(requestBody)
    },
    provider,
    signal
  );

  if (!response.ok) {
    const raw = await readResponseTextSafely(response);
    logWarn("[BILISCRIPT] dashscope transcription submit rejected", { status: response.status, body: raw });
    const info = extractDashScopeErrorInfo(raw);
    throw buildDashScopeError({
      provider,
      status: response.status,
      code: info.code,
      message: info.message,
      rawBody: raw,
      fallbackMessage: "阿里云百炼提交转写任务失败"
    });
  }

  const payload = await parseJsonResponse(response, "阿里云百炼任务提交");
  const output = isPlainObject(payload.output) ? payload.output : null;
  const taskId = readTrimmedString(output, "task_id");
  if (!taskId) {
    const code = readTrimmedString(payload, "code") || readTrimmedString(output, "code");
    const message = readTrimmedString(payload, "message") || readTrimmedString(output, "message");
    throw buildDashScopeError({
      provider,
      code,
      message,
      fallbackKind: "asr-server",
      fallbackMessage: "阿里云百炼未返回 task_id"
    });
  }

  return taskId;
}

async function pollTranscriptionTask({
  http,
  origin,
  taskId,
  apiKey,
  provider,
  signal,
  onProgress,
  sleep,
  now,
  maxWaitMs,
  pollIntervalsMs
}: {
  http: HttpStreamPort;
  origin: string;
  taskId: string;
  apiKey: string;
  provider: AsrProvider;
  signal?: AbortSignal | null;
  onProgress?: () => void;
  sleep: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  now: () => number;
  maxWaitMs: number;
  pollIntervalsMs: readonly number[];
}): Promise<string | null> {
  const url = `${origin}/api/v1/tasks/${encodeURIComponent(taskId)}`;
  const startedAt = now();
  let attempt = 0;

  while (true) {
    throwIfAborted(signal);
    const intervalMs = pollIntervalsMs[Math.min(attempt, pollIntervalsMs.length - 1)] ?? 1000;
    await sleep(intervalMs, signal);
    throwIfAborted(signal);
    attempt += 1;

    const response = await requestOrThrow(
      http,
      {
        url,
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json"
        }
      },
      provider,
      signal
    );

    if (!response.ok) {
      const raw = await readResponseTextSafely(response);
      logWarn("[BILISCRIPT] dashscope task poll rejected", { status: response.status, body: raw });
      const info = extractDashScopeErrorInfo(raw);
      throw buildDashScopeError({
        provider,
        status: response.status,
        code: info.code,
        message: info.message,
        rawBody: raw,
        fallbackMessage: "阿里云百炼查询转写任务失败"
      });
    }

    const payload = await parseJsonResponse(response, "阿里云百炼任务轮询");
    const output = isPlainObject(payload.output) ? payload.output : null;
    const taskStatus = readTrimmedString(output, "task_status").toUpperCase();

    if (taskStatus === "PENDING" || taskStatus === "RUNNING") {
      onProgress?.();
      if (now() - startedAt >= maxWaitMs) {
        throw makeAsrTranscriptionError("阿里云百炼语音转写等待超时", {
          detail: `dashscope task ${taskId} exceeded ${maxWaitMs}ms`,
          kind: "asr-network"
        });
      }
      continue;
    }

    if (taskStatus === "SUCCEEDED") {
      const rawResults = output && Array.isArray(output.results) ? output.results : [];
      if (rawResults.length === 0) {
        return null;
      }
      const firstResult = isPlainObject(rawResults[0]) ? rawResults[0] : null;
      if (!firstResult) {
        return null;
      }
      const subtaskStatus = readTrimmedString(firstResult, "subtask_status").toUpperCase();
      if (subtaskStatus === "FAILED") {
        const code = readTrimmedString(firstResult, "code") || readTrimmedString(output, "code");
        const message = readTrimmedString(firstResult, "message") || readTrimmedString(output, "message");
        if (isNoValidFragmentCode(code, message)) {
          return null;
        }
        throw buildDashScopeError({
          provider,
          code,
          message,
          fallbackKind: "asr-server",
          fallbackMessage: "阿里云百炼子任务转写失败"
        });
      }
      const transcriptionUrl = readTrimmedString(firstResult, "transcription_url");
      return transcriptionUrl || null;
    }

    if (taskStatus === "FAILED" || taskStatus === "CANCELED" || taskStatus === "UNKNOWN") {
      const firstResult =
        output && Array.isArray(output.results) && isPlainObject(output.results[0])
          ? output.results[0]
          : null;
      const code =
        readTrimmedString(output, "code") ||
        readTrimmedString(firstResult, "code") ||
        readTrimmedString(payload, "code") ||
        taskStatus;
      const message =
        readTrimmedString(output, "message") ||
        readTrimmedString(firstResult, "message") ||
        readTrimmedString(payload, "message");
      if (taskStatus === "FAILED" && isNoValidFragmentCode(code, message)) {
        return null;
      }
      throw buildDashScopeError({
        provider,
        code,
        message,
        fallbackKind: "asr-server",
        fallbackMessage: "阿里云百炼转写任务失败"
      });
    }

    const code = readTrimmedString(payload, "code") || readTrimmedString(output, "code");
    const message = readTrimmedString(payload, "message") || readTrimmedString(output, "message");
    throw buildDashScopeError({
      provider,
      code,
      message,
      fallbackKind: "asr-server",
      fallbackMessage: "阿里云百炼任务状态响应异常"
    });
  }
}

function collectWordsFromList(rawWords: unknown, target: TranscriptWord[]): void {
  if (!Array.isArray(rawWords)) {
    return;
  }
  for (const item of rawWords) {
    if (!isPlainObject(item)) {
      continue;
    }
    const beginMs = Number(item.begin_time);
    const endMs = Number(item.end_time);
    const rawWord =
      typeof item.text === "string"
        ? item.text
        : typeof item.word === "string"
          ? item.word
          : "";
    const baseWord = rawWord.trim();
    const rawPunctuation =
      typeof item.punctuation === "string"
        ? item.punctuation
        : typeof item.punc === "string"
          ? item.punc
          : "";
    const punctuation = rawPunctuation.trim();
    if (!baseWord) {
      if (punctuation && target.length > 0) {
        const prev = target[target.length - 1];
        if (prev && !prev.word.endsWith(punctuation)) {
          prev.word = `${prev.word}${punctuation}`;
        }
      }
      continue;
    }
    if (!Number.isFinite(beginMs) || !Number.isFinite(endMs)) {
      continue;
    }
    const word = punctuation && !baseWord.endsWith(punctuation) ? `${baseWord}${punctuation}` : baseWord;
    const start = Math.max(0, beginMs / 1000);
    const end = Math.max(start, endMs / 1000);
    target.push({ word, start, end });
  }
}

export function normalizeDashScopeTranscriptPayload(payload: unknown): TranscriptionResult {
  if (!isPlainObject(payload)) {
    return { text: "" };
  }
  const transcripts = Array.isArray(payload.transcripts) ? payload.transcripts : [];
  if (transcripts.length === 0) {
    return { text: "" };
  }

  const segments: TranscriptSegment[] = [];
  const words: TranscriptWord[] = [];
  const transcriptTexts: string[] = [];
  const fallbackSentenceTexts: string[] = [];

  for (const entry of transcripts) {
    if (!isPlainObject(entry)) {
      continue;
    }
    const entryText = readTrimmedString(entry, "text");
    if (entryText) {
      transcriptTexts.push(entryText);
    }
    const sentences = Array.isArray(entry.sentences) ? entry.sentences : [];
    let collectedWordsInSentences = false;
    for (const sentence of sentences) {
      if (!isPlainObject(sentence)) {
        continue;
      }
      const sentenceText = readTrimmedString(sentence, "text");
      if (sentenceText) {
        fallbackSentenceTexts.push(sentenceText);
      }
      const beginMs = Number(sentence.begin_time);
      const endMs = Number(sentence.end_time);
      if (sentenceText && Number.isFinite(beginMs) && Number.isFinite(endMs)) {
        const start = Math.max(0, beginMs / 1000);
        const end = Math.max(start, endMs / 1000);
        segments.push({ start, end, text: sentenceText });
      }
      if (Array.isArray(sentence.words) && sentence.words.length > 0) {
        collectedWordsInSentences = true;
        collectWordsFromList(sentence.words, words);
      }
    }
    if (!collectedWordsInSentences && Array.isArray(entry.words)) {
      collectWordsFromList(entry.words, words);
    }
  }

  const text =
    transcriptTexts.length > 0
      ? transcriptTexts.join(" ").trim()
      : fallbackSentenceTexts.join(" ").trim();

  return {
    text,
    ...(segments.length > 0 ? { segments } : {}),
    ...(words.length > 0 ? { words } : {})
  };
}

async function fetchTranscriptionResult({
  http,
  transcriptionUrl,
  provider,
  signal
}: {
  http: HttpStreamPort;
  transcriptionUrl: string;
  provider: AsrProvider;
  signal?: AbortSignal | null;
}): Promise<TranscriptionResult> {
  const response = await requestOrThrow(
    http,
    {
      url: transcriptionUrl,
      method: "GET"
    },
    provider,
    signal
  );

  if (!response.ok) {
    const raw = await readResponseTextSafely(response);
    logWarn("[BILISCRIPT] dashscope transcription result fetch rejected", {
      status: response.status,
      body: raw
    });
    const info = extractDashScopeErrorInfo(raw);
    throw buildDashScopeError({
      provider,
      status: response.status,
      code: info.code,
      message: info.message,
      rawBody: raw,
      fallbackKind: "asr-server",
      fallbackMessage: "阿里云百炼下载转写结果失败",
      treat404AsConfig: false
    });
  }

  const raw = await readResponseTextSafely(response);
  if (!raw.trim()) {
    return { text: "" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw makeAsrTranscriptionError("阿里云百炼转写结果不是合法 JSON", {
      status: -1,
      detail: "响应体不是合法 JSON",
      kind: "asr-unknown"
    });
  }

  return normalizeDashScopeTranscriptPayload(parsed);
}

export async function transcribeDashScopeParaformer(
  args: AsrTranscribeArgs,
  options: DashScopeParaformerOptions
): Promise<TranscriptionResult> {
  const { wavBlob, provider, signal, onProgress } = args;
  const abortSignal: AbortSignal | null = signal ?? null;
  throwIfAborted(abortSignal);

  const apiKey = String(provider?.apiKey || "").trim();
  if (!apiKey) {
    throw makeAsrTranscriptionError("请先配置阿里云百炼（华北2·北京地域）API Key", {
      detail: "阿里云百炼（华北2·北京地域）API Key 未配置",
      kind: "asr-auth"
    });
  }

  const origin = normalizeDashScopeBaseUrl(provider?.baseUrl);
  const model = String(provider?.model || "").trim() || DEFAULT_DASHSCOPE_MODEL;
  const sleep = options.sleep ?? waitWithAbort;
  const now = options.now ?? Date.now;
  const maxWaitMs =
    typeof options.maxWaitMs === "number" && Number.isFinite(options.maxWaitMs) && options.maxWaitMs > 0
      ? options.maxWaitMs
      : DEFAULT_DASHSCOPE_MAX_POLL_WAIT_MS;
  const pollIntervalsMs =
    options.pollIntervalsMs && options.pollIntervalsMs.length > 0
      ? options.pollIntervalsMs
      : DEFAULT_DASHSCOPE_POLL_INTERVALS_MS;
  const randomId = options.randomId ?? (() => Math.random().toString(36).slice(2, 8));

  const uploadPolicy = await requestUploadPolicy({
    http: options.http,
    origin,
    model,
    apiKey,
    provider,
    signal: abortSignal
  });

  const ossUrl = await uploadWavToTemporaryOss({
    http: options.http,
    uploadPolicy,
    wavBlob,
    provider,
    signal: abortSignal,
    now,
    randomId
  });

  const taskId = await submitTranscriptionTask({
    http: options.http,
    origin,
    model,
    ossUrl,
    ...(provider.language !== undefined ? { language: provider.language } : {}),
    apiKey,
    provider,
    signal: abortSignal
  });
  onProgress?.();

  const transcriptionUrl = await pollTranscriptionTask({
    http: options.http,
    origin,
    taskId,
    apiKey,
    provider,
    signal: abortSignal,
    ...(onProgress ? { onProgress } : {}),
    sleep,
    now,
    maxWaitMs,
    pollIntervalsMs
  });

  if (!transcriptionUrl) {
    onProgress?.();
    return { text: "" };
  }

  const result = await fetchTranscriptionResult({
    http: options.http,
    transcriptionUrl,
    provider,
    signal: abortSignal
  });
  onProgress?.();
  return result;
}
