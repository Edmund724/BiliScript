import type { HttpStreamPort, HttpStreamResponse } from "../../ports/http-stream.js";
import {
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_DEFAULT_HOST,
  TENCENT_ASR_FLASH_BASE_URL,
  TENCENT_ASR_FLASH_HOST
} from "../../settings/presets.js";
import { bytesToBase64 } from "../../shared/bytes.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import { logWarn } from "../../shared/logging.js";
import { classifyAsrFailure, type AsrFailureKind } from "../failure-kind.js";
import { blobToUint8Array } from "../multipart.js";
import {
  makeAsrTranscriptionError,
  type AsrTranscribeArgs,
  type TranscriptSegment,
  type TranscriptWord,
  type TranscriptionResult
} from "../protocol.js";
import { decodeTencentCredentials } from "../tencent-credentials.js";
import {
  inferTencentEngineFromMetadata,
  isTencentFreeEngine,
  resolveTencentFreeEngine,
  type TencentFreeEngine
} from "../tencent-engine-router.js";
import {
  createMemoryTencentFlashQuotaStore,
  formatLocalYearMonth,
  isTencentFlashMonthExhausted,
  type TencentFlashQuotaStore
} from "../tencent-flash-quota.js";

export {
  TENCENT_ASR_DEFAULT_HOST,
  TENCENT_ASR_FLASH_HOST,
  inferTencentEngineFromMetadata,
  isTencentFreeEngine,
  resolveTencentFreeEngine,
  type TencentFreeEngine
};

export const TENCENT_ASR_SERVICE = "asr" as const;
export const TENCENT_ASR_VERSION = "2019-06-14" as const;
export const TENCENT_ASR_CONTENT_TYPE = "application/json; charset=utf-8" as const;
export const TENCENT_ASR_FLASH_CONTENT_TYPE = "application/octet-stream" as const;
export const TENCENT_ASR_MAX_BASE64_BYTES = 5 * 1024 * 1024;
export const TENCENT_ASR_DEFAULT_POLL_DELAYS_MS: readonly number[] = [500, 800, 1000];
export const TENCENT_ASR_QUOTA_ERROR_MESSAGE =
  "腾讯云语音识别免费额度已用完，请前往腾讯云控制台查看额度或切换其他免费平台";
export const TENCENT_FLASH_AUTH_ERROR_MESSAGE =
  "腾讯云极速版鉴权失败，请核对账号信息中的 APPID（非账号 ID/UIN）与 SecretId / SecretKey";
export const TENCENT_FLASH_APPID_FORMAT_ERROR_MESSAGE =
  "腾讯云 APPID 格式无效，请填写账号信息中的纯数字 APPID（非账号 ID/UIN）";

const TENCENT_ASR_DEFAULT_MAX_POLL_ATTEMPTS = 300;
const TENCENT_RES_TEXT_FORMAT_2_ENGINES: ReadonlySet<TencentFreeEngine> = new Set<TencentFreeEngine>([
  "16k_zh",
  "16k_zh-PY",
  "16k_en",
  "16k_yue",
  "16k_zh-TW"
]);
const TENCENT_STANDARD_ONLY_ENGINES: ReadonlySet<TencentFreeEngine> = new Set<TencentFreeEngine>([
  "16k_zh-TW",
  "16k_zh_medical"
]);
const TENCENT_APPID_RE = /^\d+$/;
const TENCENT_RESULT_LINE_RE =
  /^\[(\d+:\d+(?::\d+)?(?:\.\d+)?)\s*,\s*(\d+:\d+(?::\d+)?(?:\.\d+)?)(?:\s*,\s*[^\]]+)?\]\s*(.*)$/;
const TENCENT_LINE_TIMESTAMP_PREFIX_RE =
  /^\[\d+:\d+(?::\d+)?(?:\.\d+)?\s*,\s*\d+:\d+(?::\d+)?(?:\.\d+)?(?:\s*,\s*[^\]]+)?\]\s*/;
const TENCENT_QUOTA_ERROR_RE =
  /UserHasNoFreeAmount|NoFreeAmount|Arrearage|InsufficientBalance|ResourceInsufficient|欠费|免费额度|余额不足/i;
const TENCENT_AUTH_ERROR_RE = /^AuthFailure(?:\.|$)/i;
const TENCENT_RATELIMIT_ERROR_RE = /^(?:RequestLimitExceeded|LimitExceeded)(?:\.|$)/i;
const TENCENT_SERVER_ERROR_RE = /^(?:InternalError|FailedOperation\.ServiceIsolate)(?:\.|$)/i;
const TENCENT_FLASH_AUTH_ERROR_RE =
  /AuthFailure|Signature|InvalidSecretId|InvalidAppId|invalid\s+appid|appid\s*(?:invalid|error|mismatch|does\s+not\s+match|not\s+found|非法|错误|无效|不匹配)|鉴权|签名|密钥/i;
const TENCENT_FLASH_FALLBACK_QUOTA_RE =
  /UserHasNoFreeAmount|NoFreeAmount|UserNotRegistered|ServiceNotActivated|ResourceInsufficient|Arrearage|InsufficientBalance|资源包耗尽|免费额度|额度已用完|未开通/i;
const TENCENT_FLASH_RATELIMIT_ERROR_RE = /RequestLimitExceeded|LimitExceeded|并发|频率|限流/i;

const textEncoder = new TextEncoder();

export interface TencentTc3SignInput {
  secretId: string;
  secretKey: string;
  action: string;
  payload: string;
  timestamp: number;
  host?: string;
  service?: string;
  version?: string;
}

export interface TencentTc3Headers {
  Authorization: string;
  "Content-Type": string;
  Host: string;
  "X-TC-Action": string;
  "X-TC-Timestamp": string;
  "X-TC-Version": string;
}

export interface TencentTc3SignResult {
  authorization: string;
  signature: string;
  utcDate: string;
  credentialScope: string;
  canonicalRequest: string;
  stringToSign: string;
  headers: TencentTc3Headers;
}

export interface TencentFlashSignInput {
  appId: string;
  secretId: string;
  secretKey: string;
  engineType: string;
  voiceFormat?: string;
  timestamp: number;
  firstChannelOnly?: 0 | 1;
  wordInfo?: 0 | 1 | 2;
  host?: string;
}

export interface TencentFlashHeaders {
  Authorization: string;
  "Content-Type": string;
}

export interface TencentFlashSignResult {
  authorization: string;
  signSource: string;
  queryString: string;
  requestUrl: string;
  headers: TencentFlashHeaders;
}

export interface TencentAsrRuntimeOptions {
  http: HttpStreamPort;
  nowSeconds?: () => number;
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  pollDelaysMs?: readonly number[];
  maxPollAttempts?: number;
  flashQuotaStore?: TencentFlashQuotaStore;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveTencentResTextFormat(engine: TencentFreeEngine): 0 | 2 {
  return TENCENT_RES_TEXT_FORMAT_2_ENGINES.has(engine) ? 2 : 0;
}

export function isTencentFlashSupportedEngine(engine: TencentFreeEngine): boolean {
  return !TENCENT_STANDARD_ONLY_ENGINES.has(engine);
}

export function resolveTencentFlashWordInfo(engine: TencentFreeEngine): 0 | 2 {
  return TENCENT_RES_TEXT_FORMAT_2_ENGINES.has(engine) ? 2 : 0;
}

export function isValidTencentAppId(appId: string): boolean {
  return TENCENT_APPID_RE.test(appId.trim());
}

function createAbortError(): Error {
  const error = new Error("已停止生成");
  error.name = "AbortError";
  return error;
}

function assertNotAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function utf8ToBuffer(text: string): ArrayBuffer {
  const encoded = textEncoder.encode(text);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  return copy.buffer;
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < view.length; i += 1) {
    out += (view[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8ToBuffer(text));
  return toHex(digest);
}

async function hmacSha256(keyBytes: ArrayBuffer, message: ArrayBuffer): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, message);
}

async function hmacSha1(keyBytes: ArrayBuffer, message: ArrayBuffer): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, message);
}

export async function signTencentFlashRequest(
  input: TencentFlashSignInput
): Promise<TencentFlashSignResult> {
  const host = String(input.host || TENCENT_ASR_FLASH_HOST).trim().toLowerCase() || TENCENT_ASR_FLASH_HOST;
  const appId = String(input.appId || "").trim();
  const voiceFormat = String(input.voiceFormat || "wav").trim() || "wav";
  const firstChannelOnly = input.firstChannelOnly ?? 1;
  const wordInfo = input.wordInfo ?? 2;
  const ts = Math.floor(input.timestamp);
  const params: Record<string, string> = {
    engine_type: String(input.engineType || "").trim(),
    first_channel_only: String(firstChannelOnly),
    secretid: String(input.secretId || "").trim(),
    timestamp: String(ts),
    voice_format: voiceFormat,
    word_info: String(wordInfo)
  };
  const sortedKeys = Object.keys(params).sort();
  const queryString = sortedKeys.map((key) => `${key}=${params[key] ?? ""}`).join("&");
  const encodedQueryString = sortedKeys
    .map((key) => `${key}=${encodeURIComponent(params[key] ?? "")}`)
    .join("&");
  const signSource = `POST${host}/asr/flash/v1/${appId}?${queryString}`;
  const signatureBytes = await hmacSha1(utf8ToBuffer(input.secretKey), utf8ToBuffer(signSource));
  const authorization = bytesToBase64(new Uint8Array(signatureBytes));
  const requestUrl = `https://${host}/asr/flash/v1/${appId}?${encodedQueryString}`;

  return {
    authorization,
    signSource,
    queryString,
    requestUrl,
    headers: {
      Authorization: authorization,
      "Content-Type": TENCENT_ASR_FLASH_CONTENT_TYPE
    }
  };
}

export async function signTencentTc3Request(
  input: TencentTc3SignInput
): Promise<TencentTc3SignResult> {
  const host = String(input.host || TENCENT_ASR_DEFAULT_HOST).trim().toLowerCase() || TENCENT_ASR_DEFAULT_HOST;
  const service = String(input.service || TENCENT_ASR_SERVICE).trim() || TENCENT_ASR_SERVICE;
  const version = String(input.version || TENCENT_ASR_VERSION).trim() || TENCENT_ASR_VERSION;
  const action = String(input.action || "").trim();
  const ts = Math.floor(input.timestamp);
  const utcDate = new Date(ts * 1000).toISOString().slice(0, 10);
  const hashedPayload = await sha256Hex(input.payload);
  const canonicalHeaders = `content-type:${TENCENT_ASR_CONTENT_TYPE}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;
  const credentialScope = `${utcDate}/${service}/tc3_request`;
  const hashedCanonicalRequest = await sha256Hex(canonicalRequest);
  const stringToSign = `TC3-HMAC-SHA256\n${ts}\n${credentialScope}\n${hashedCanonicalRequest}`;

  const secretDate = await hmacSha256(utf8ToBuffer(`TC3${input.secretKey}`), utf8ToBuffer(utcDate));
  const secretService = await hmacSha256(secretDate, utf8ToBuffer(service));
  const secretSigning = await hmacSha256(secretService, utf8ToBuffer("tc3_request"));
  const signature = toHex(await hmacSha256(secretSigning, utf8ToBuffer(stringToSign)));
  const authorization = `TC3-HMAC-SHA256 Credential=${input.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    authorization,
    signature,
    utcDate,
    credentialScope,
    canonicalRequest,
    stringToSign,
    headers: {
      Authorization: authorization,
      "Content-Type": TENCENT_ASR_CONTENT_TYPE,
      Host: host,
      "X-TC-Action": action,
      "X-TC-Timestamp": String(ts),
      "X-TC-Version": version
    }
  };
}

function defaultSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseEndpoint(baseUrl: string | null | undefined): { endpointUrl: string; host: string } {
  const raw = String(baseUrl || TENCENT_ASR_BASE_URL).trim();
  if (!raw) {
    throw makeAsrTranscriptionError("腾讯云 ASR API 地址未配置", {
      detail: "empty baseUrl",
      kind: "no-asr-config"
    });
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase() || TENCENT_ASR_DEFAULT_HOST;
    return {
      endpointUrl: `${parsed.origin}/`,
      host
    };
  } catch {
    throw makeAsrTranscriptionError("腾讯云 ASR API 地址无效", {
      detail: raw,
      kind: "no-asr-config"
    });
  }
}

function classifyTencentApiError(
  code: string,
  message: string,
  provider: AsrTranscribeArgs["provider"],
  httpStatus: number
): { message: string; kind: AsrFailureKind; detail: string } {
  const detail = [code, message].filter(Boolean).join(": ").slice(0, 200);
  const combined = `${code} ${message}`;
  if (TENCENT_QUOTA_ERROR_RE.test(combined)) {
    return {
      message: TENCENT_ASR_QUOTA_ERROR_MESSAGE,
      kind: "asr-quota",
      detail
    };
  }
  if (TENCENT_AUTH_ERROR_RE.test(code)) {
    return {
      message: "腾讯云 API 密钥（SecretId / SecretKey）无效或签名错误",
      kind: "asr-auth",
      detail
    };
  }
  if (TENCENT_RATELIMIT_ERROR_RE.test(code)) {
    return {
      message: message || "腾讯云语音识别请求频率超限，请稍后重试",
      kind: "asr-ratelimit",
      detail
    };
  }
  if (TENCENT_SERVER_ERROR_RE.test(code)) {
    return {
      message: message || "腾讯云语音识别服务暂时不可用",
      kind: "asr-server",
      detail
    };
  }
  const kind = classifyAsrFailure({
    source: "platform",
    status: httpStatus,
    body: combined,
    provider
  });
  return {
    message: message || code || `腾讯云语音识别请求失败（HTTP ${httpStatus}）`,
    kind,
    detail
  };
}

function extractTencentResponseError(record: Record<string, unknown>): { code: string; message: string } | null {
  const response = isPlainRecord(record.Response) ? record.Response : null;
  const error = response && isPlainRecord(response.Error) ? response.Error : null;
  if (!error) return null;
  const code = typeof error.Code === "string" ? error.Code.trim() : "";
  const message = typeof error.Message === "string" ? error.Message.trim() : "";
  if (!code && !message) return null;
  return { code, message };
}

async function callTencentAction({
  action,
  body,
  endpointUrl,
  host,
  secretId,
  secretKey,
  provider,
  signal,
  http,
  nowSeconds
}: {
  action: "CreateRecTask" | "DescribeTaskStatus";
  body: Record<string, unknown>;
  endpointUrl: string;
  host: string;
  secretId: string;
  secretKey: string;
  provider: AsrTranscribeArgs["provider"];
  signal?: AbortSignal | null;
  http: HttpStreamPort;
  nowSeconds: () => number;
}): Promise<Record<string, unknown>> {
  assertNotAborted(signal);
  const payload = JSON.stringify(body);
  const signed = await signTencentTc3Request({
    secretId,
    secretKey,
    action,
    payload,
    timestamp: nowSeconds(),
    host
  });

  let response: HttpStreamResponse;
  try {
    response = await http.request({
      url: endpointUrl,
      method: "POST",
      headers: {
        Authorization: signed.headers.Authorization,
        "Content-Type": signed.headers["Content-Type"],
        Host: signed.headers.Host,
        "X-TC-Action": signed.headers["X-TC-Action"],
        "X-TC-Timestamp": signed.headers["X-TC-Timestamp"],
        "X-TC-Version": signed.headers["X-TC-Version"]
      },
      body: payload,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const detail = getErrorMessage(error, "网络请求失败");
    throw makeAsrTranscriptionError(`腾讯云 ASR 网络请求失败：${detail}`, {
      detail,
      kind: "asr-network"
    });
  }

  let rawText = "";
  try {
    rawText = await response.text();
  } catch {
  }

  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    logWarn("[BILISCRIPT] tencent asr http error", { action, status: response.status, body: rawText.slice(0, 200) });
    if (isPlainRecord(parsed)) {
      const apiError = extractTencentResponseError(parsed);
      if (apiError) {
        const classified = classifyTencentApiError(apiError.code, apiError.message, provider, response.status);
        throw makeAsrTranscriptionError(classified.message, {
          status: response.status,
          detail: classified.detail,
          kind: classified.kind
        });
      }
    }
    const detail = rawText.slice(0, 200);
    throw makeAsrTranscriptionError(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`, {
      status: response.status,
      detail,
      kind: classifyAsrFailure({
        source: "platform",
        status: response.status,
        body: rawText,
        provider
      })
    });
  }

  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.Response)) {
    throw makeAsrTranscriptionError("腾讯云语音识别响应格式无效", {
      status: response.status,
      detail: rawText.slice(0, 200) || "invalid response json",
      kind: "asr-server"
    });
  }

  const apiError = extractTencentResponseError(parsed);
  if (apiError) {
    logWarn("[BILISCRIPT] tencent asr api error", { action, code: apiError.code, message: apiError.message });
    const classified = classifyTencentApiError(apiError.code, apiError.message, provider, response.status);
    throw makeAsrTranscriptionError(classified.message, {
      status: response.status,
      detail: classified.detail,
      kind: classified.kind
    });
  }

  return parsed.Response;
}

function clampSeconds(sec: number, maxDurationSec?: number): number {
  const nonNegative = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  if (maxDurationSec !== undefined && Number.isFinite(maxDurationSec) && maxDurationSec > 0) {
    return Math.min(nonNegative, maxDurationSec);
  }
  return nonNegative;
}

function appendJoinedText(base: string, piece: string): string {
  if (!base) return piece;
  if (!piece) return base;
  if (/[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(piece)) {
    return `${base} ${piece}`;
  }
  return `${base}${piece}`;
}

function joinSegmentTexts(segments: readonly TranscriptSegment[]): string {
  let out = "";
  for (const segment of segments) {
    const piece = segment.text.trim();
    if (!piece) continue;
    out = appendJoinedText(out, piece);
  }
  return out;
}

function parseTencentTimestampSeconds(raw: string): number | null {
  const parts = raw.trim().split(":");
  if (parts.length === 2) {
    const minutes = Number(parts[0]);
    const seconds = Number(parts[1]);
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || minutes < 0 || seconds < 0) {
      return null;
    }
    return Math.round((minutes * 60 + seconds) * 1000) / 1000;
  }
  if (parts.length === 3) {
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    const seconds = Number(parts[2]);
    if (
      !Number.isFinite(hours) ||
      !Number.isFinite(minutes) ||
      !Number.isFinite(seconds) ||
      hours < 0 ||
      minutes < 0 ||
      seconds < 0
    ) {
      return null;
    }
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000) / 1000;
  }
  return null;
}

function parseTencentResultLines(
  rawResult: unknown,
  maxDurationSec?: number
): TranscriptSegment[] {
  if (typeof rawResult !== "string" || !rawResult.trim()) {
    return [];
  }
  const segments: TranscriptSegment[] = [];
  for (const rawLine of rawResult.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = TENCENT_RESULT_LINE_RE.exec(line);
    if (!match) {
      const prev = segments[segments.length - 1];
      if (prev) {
        prev.text = appendJoinedText(prev.text, line);
      }
      continue;
    }
    const startRaw = match[1];
    const endRaw = match[2];
    const text = (match[3] ?? "").trim();
    if (!startRaw || !endRaw || !text) continue;
    const startSec = parseTencentTimestampSeconds(startRaw);
    const endSec = parseTencentTimestampSeconds(endRaw);
    if (startSec === null || endSec === null) continue;
    const segStart = clampSeconds(startSec, maxDurationSec);
    const segEnd = Math.max(segStart, clampSeconds(endSec, maxDurationSec));
    segments.push({ start: segStart, end: segEnd, text });
  }
  return segments;
}

function parsePlainResultFallback(rawResult: unknown): string {
  if (typeof rawResult !== "string") return "";
  const lines = rawResult
    .split(/\r?\n/)
    .map((line) => line.trim().replace(TENCENT_LINE_TIMESTAMP_PREFIX_RE, "").trim())
    .filter(Boolean);
  return lines.join(" ").trim();
}

function parseTencentResultDetail(
  data: Record<string, unknown>,
  durationSec?: number
): TranscriptionResult {
  const maxDurationSec =
    durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : undefined;
  const rawDetails = Array.isArray(data.ResultDetail) ? data.ResultDetail : [];
  const segments: TranscriptSegment[] = [];
  const words: TranscriptWord[] = [];

  for (const entry of rawDetails) {
    if (!isPlainRecord(entry)) continue;
    const rawText =
      typeof entry.FinalSentence === "string"
        ? entry.FinalSentence
        : typeof entry.SliceSentence === "string"
          ? entry.SliceSentence
          : "";
    const text = rawText.trim();
    const startMs = Number(entry.StartMs);
    const endMs = Number(entry.EndMs);
    if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      continue;
    }
    const safeStartMs = Math.max(0, startMs);
    const safeEndMs = Math.max(safeStartMs, endMs);
    const segStart = clampSeconds(safeStartMs / 1000, maxDurationSec);
    const segEnd = Math.max(segStart, clampSeconds(safeEndMs / 1000, maxDurationSec));
    segments.push({ start: segStart, end: segEnd, text });

    if (Array.isArray(entry.Words) && entry.Words.length > 0) {
      const parsedWords: Array<{ word: string; rawStart: number; rawEnd: number }> = [];
      let minRawStart = Infinity;
      let maxRawEnd = -Infinity;
      for (const wordItem of entry.Words) {
        if (!isPlainRecord(wordItem)) continue;
        const word = typeof wordItem.Word === "string" ? wordItem.Word.trim() : "";
        const rawStart = Number(wordItem.OffsetStartMs);
        const rawEnd = Number(wordItem.OffsetEndMs);
        if (!word || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
          continue;
        }
        parsedWords.push({ word, rawStart, rawEnd });
        if (rawStart < minRawStart) minRawStart = rawStart;
        if (rawEnd > maxRawEnd) maxRawEnd = rawEnd;
      }

      const wordsAreAbsolute =
        safeStartMs > 0 &&
        parsedWords.length > 0 &&
        minRawStart >= safeStartMs &&
        maxRawEnd <= safeEndMs + 200 &&
        safeStartMs + maxRawEnd > safeEndMs + 200;

      for (const item of parsedWords) {
        const absStartMs = wordsAreAbsolute ? item.rawStart : safeStartMs + item.rawStart;
        const absEndMs = wordsAreAbsolute ? item.rawEnd : safeStartMs + item.rawEnd;
        const clampedStartMs = Math.max(safeStartMs, Math.min(safeEndMs, absStartMs));
        const clampedEndMs = Math.max(clampedStartMs, Math.min(safeEndMs, absEndMs));
        const wordStart = clampSeconds(clampedStartMs / 1000, maxDurationSec);
        const wordEnd = Math.max(wordStart, clampSeconds(clampedEndMs / 1000, maxDurationSec));
        words.push({ word: item.word, start: wordStart, end: wordEnd });
      }
    }
  }

  if (segments.length > 0) {
    return {
      text: joinSegmentTexts(segments),
      segments,
      ...(words.length > 0 ? { words } : {})
    };
  }

  const lineSegments = parseTencentResultLines(data.Result, maxDurationSec);
  if (lineSegments.length > 0) {
    return {
      text: joinSegmentTexts(lineSegments),
      segments: lineSegments
    };
  }

  return {
    text: parsePlainResultFallback(data.Result)
  };
}

function parseTencentFlashResult(
  payload: Record<string, unknown>,
  durationSec?: number
): TranscriptionResult {
  const maxDurationSec =
    durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : undefined;
  const rawChannels = Array.isArray(payload.flash_result) ? payload.flash_result : [];
  const primaryChannel = rawChannels.find(
    (entry) => isPlainRecord(entry) && Number(entry.channel_id) === 0
  );
  const channels = primaryChannel ? [primaryChannel] : rawChannels;
  const segments: TranscriptSegment[] = [];
  const words: TranscriptWord[] = [];
  const fallbackTexts: string[] = [];

  for (const channel of channels) {
    if (!isPlainRecord(channel)) continue;
    if (typeof channel.text === "string" && channel.text.trim()) {
      fallbackTexts.push(channel.text.trim());
    }
    const rawSentences = Array.isArray(channel.sentence_list) ? channel.sentence_list : [];
    for (const sentence of rawSentences) {
      if (!isPlainRecord(sentence)) continue;
      const text = typeof sentence.text === "string" ? sentence.text.trim() : "";
      const startMs = Number(sentence.start_time);
      const endMs = Number(sentence.end_time);
      if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        continue;
      }
      const safeStartMs = Math.max(0, startMs);
      const safeEndMs = Math.max(safeStartMs, endMs);
      const segStart = clampSeconds(safeStartMs / 1000, maxDurationSec);
      const segEnd = Math.max(segStart, clampSeconds(safeEndMs / 1000, maxDurationSec));
      segments.push({ start: segStart, end: segEnd, text });

      if (Array.isArray(sentence.word_list) && sentence.word_list.length > 0) {
        const parsedWords: Array<{ word: string; rawStart: number; rawEnd: number }> = [];
        let minRawStart = Infinity;
        let maxRawEnd = -Infinity;
        for (const wordItem of sentence.word_list) {
          if (!isPlainRecord(wordItem)) continue;
          const word = typeof wordItem.word === "string" ? wordItem.word.trim() : "";
          const rawStart = Number(wordItem.start_time);
          const rawEnd = Number(wordItem.end_time);
          if (!word || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
            continue;
          }
          parsedWords.push({ word, rawStart, rawEnd });
          if (rawStart < minRawStart) minRawStart = rawStart;
          if (rawEnd > maxRawEnd) maxRawEnd = rawEnd;
        }

        const sentenceSpanMs = safeEndMs - safeStartMs;
        const wordsAreRelative =
          safeStartMs > 0 &&
          parsedWords.length > 0 &&
          minRawStart < safeStartMs &&
          maxRawEnd <= sentenceSpanMs + 200;

        for (const item of parsedWords) {
          const absStartMs = wordsAreRelative ? safeStartMs + item.rawStart : item.rawStart;
          const absEndMs = wordsAreRelative ? safeStartMs + item.rawEnd : item.rawEnd;
          const clampedStartMs = Math.max(safeStartMs, Math.min(safeEndMs, absStartMs));
          const clampedEndMs = Math.max(clampedStartMs, Math.min(safeEndMs, absEndMs));
          const wordStart = clampSeconds(clampedStartMs / 1000, maxDurationSec);
          const wordEnd = Math.max(wordStart, clampSeconds(clampedEndMs / 1000, maxDurationSec));
          words.push({ word: item.word, start: wordStart, end: wordEnd });
        }
      }
    }
  }

  if (segments.length > 0) {
    return {
      text: joinSegmentTexts(segments),
      segments,
      ...(words.length > 0 ? { words } : {})
    };
  }

  return {
    text: fallbackTexts.join(" ").trim()
  };
}

type TencentFlashErrorDecision =
  | { fallbackToStandard: true; detail: string }
  | { fallbackToStandard: false; message: string; kind: AsrFailureKind; detail: string };

function classifyTencentFlashError(
  code: number | null,
  message: string,
  httpStatus: number,
  provider: AsrTranscribeArgs["provider"]
): TencentFlashErrorDecision {
  const codeText = code !== null ? String(code) : "";
  const detail = [codeText, message].filter(Boolean).join(": ").slice(0, 200);
  const combined = [codeText, message].filter(Boolean).join(" ");

  if (httpStatus === 401 || httpStatus === 403 || code === 4002) {
    return {
      fallbackToStandard: false,
      message: TENCENT_FLASH_AUTH_ERROR_MESSAGE,
      kind: "asr-auth",
      detail
    };
  }

  if (code === 4004 || code === 4003) {
    return {
      fallbackToStandard: true,
      detail
    };
  }

  if (code === 4006 || httpStatus === 429) {
    return {
      fallbackToStandard: false,
      message: message || "腾讯云极速版语音识别并发超限，请稍后重试",
      kind: "asr-ratelimit",
      detail
    };
  }

  if (code === 4007 || httpStatus === 413 || httpStatus === 415) {
    return {
      fallbackToStandard: false,
      message: message || "腾讯云极速版音频解码失败",
      kind: "asr-media",
      detail
    };
  }

  if (httpStatus >= 500 || (code !== null && code >= 5000)) {
    return {
      fallbackToStandard: false,
      message: message || "腾讯云语音识别服务暂时不可用",
      kind: "asr-server",
      detail
    };
  }

  if (TENCENT_FLASH_AUTH_ERROR_RE.test(message)) {
    return {
      fallbackToStandard: false,
      message: TENCENT_FLASH_AUTH_ERROR_MESSAGE,
      kind: "asr-auth",
      detail
    };
  }

  if (TENCENT_FLASH_FALLBACK_QUOTA_RE.test(message)) {
    return {
      fallbackToStandard: true,
      detail
    };
  }

  if (TENCENT_FLASH_RATELIMIT_ERROR_RE.test(message)) {
    return {
      fallbackToStandard: false,
      message: message || "腾讯云极速版语音识别并发超限，请稍后重试",
      kind: "asr-ratelimit",
      detail
    };
  }

  const kind = classifyAsrFailure({
    source: "platform",
    status: httpStatus,
    body: combined,
    provider: {
      type: provider?.type,
      baseUrl: TENCENT_ASR_FLASH_BASE_URL
    }
  });
  return {
    fallbackToStandard: false,
    message: message || (codeText ? `腾讯云极速版请求失败（错误码 ${codeText}）` : `HTTP ${httpStatus}`),
    kind,
    detail
  };
}

function readFlashCode(record: Record<string, unknown>): number | null {
  if (typeof record.code === "number" && Number.isFinite(record.code)) {
    return record.code;
  }
  if (typeof record.code === "string" && record.code.trim() !== "") {
    const parsed = Number(record.code);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

type TencentFlashAttemptResult =
  | { ok: true; result: TranscriptionResult }
  | { ok: false; fallbackToStandard: true; detail: string };

async function transcribeTencentFlashAsr({
  rawBytes,
  durationSec,
  appId,
  secretId,
  secretKey,
  engineModelType,
  timestamp,
  provider,
  signal,
  onProgress,
  http
}: {
  rawBytes: Uint8Array;
  durationSec?: number;
  appId: string;
  secretId: string;
  secretKey: string;
  engineModelType: TencentFreeEngine;
  timestamp: number;
  provider: AsrTranscribeArgs["provider"];
  signal?: AbortSignal | null;
  onProgress?: () => void;
  http: HttpStreamPort;
}): Promise<TencentFlashAttemptResult> {
  assertNotAborted(signal);
  const signed = await signTencentFlashRequest({
    appId,
    secretId,
    secretKey,
    engineType: engineModelType,
    voiceFormat: "wav",
    timestamp,
    firstChannelOnly: 1,
    wordInfo: resolveTencentFlashWordInfo(engineModelType)
  });

  onProgress?.();

  let response: HttpStreamResponse;
  try {
    response = await http.request({
      url: signed.requestUrl,
      method: "POST",
      headers: {
        Authorization: signed.headers.Authorization,
        "Content-Type": signed.headers["Content-Type"]
      },
      body: rawBytes,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const detail = getErrorMessage(error, "网络请求失败");
    throw makeAsrTranscriptionError(`腾讯云极速版 ASR 网络请求失败：${detail}`, {
      detail,
      kind: "asr-network"
    });
  }

  let rawText = "";
  try {
    rawText = await response.text();
  } catch {
  }

  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    logWarn("[BILISCRIPT] tencent flash asr http error", {
      status: response.status,
      body: rawText.slice(0, 200)
    });
    if (isPlainRecord(parsed)) {
      const code = readFlashCode(parsed);
      const message = typeof parsed.message === "string" ? parsed.message.trim() : "";
      const decision = classifyTencentFlashError(code, message, response.status, provider);
      if (decision.fallbackToStandard) {
        return { ok: false, fallbackToStandard: true, detail: decision.detail };
      }
      throw makeAsrTranscriptionError(decision.message, {
        status: response.status,
        detail: decision.detail,
        kind: decision.kind
      });
    }
    const decision = classifyTencentFlashError(null, rawText.slice(0, 200), response.status, provider);
    if (decision.fallbackToStandard) {
      return { ok: false, fallbackToStandard: true, detail: decision.detail };
    }
    throw makeAsrTranscriptionError(decision.message, {
      status: response.status,
      detail: decision.detail || `HTTP ${response.status}`,
      kind: decision.kind
    });
  }

  if (!isPlainRecord(parsed)) {
    throw makeAsrTranscriptionError("腾讯云极速版语音识别响应格式无效", {
      status: response.status,
      detail: rawText.slice(0, 200) || "invalid flash response json",
      kind: "asr-server"
    });
  }

  const code = readFlashCode(parsed);
  if (code === null) {
    throw makeAsrTranscriptionError("腾讯云极速版语音识别响应缺少状态码", {
      status: response.status,
      detail: rawText.slice(0, 200) || "missing flash response code",
      kind: "asr-server"
    });
  }

  if (code !== 0) {
    const message = typeof parsed.message === "string" ? parsed.message.trim() : "";
    logWarn("[BILISCRIPT] tencent flash asr api error", { code, message });
    const decision = classifyTencentFlashError(code, message, response.status, provider);
    if (decision.fallbackToStandard) {
      return { ok: false, fallbackToStandard: true, detail: decision.detail };
    }
    throw makeAsrTranscriptionError(decision.message, {
      status: response.status,
      detail: decision.detail,
      kind: decision.kind
    });
  }

  onProgress?.();
  return {
    ok: true,
    result: parseTencentFlashResult(parsed, durationSec)
  };
}

async function transcribeTencentStandardAsr({
  rawBytes,
  durationSec,
  endpointUrl,
  host,
  secretId,
  secretKey,
  engineModelType,
  provider,
  signal,
  onProgress,
  http,
  nowSeconds,
  sleep,
  pollDelaysMs,
  maxPollAttempts
}: {
  rawBytes: Uint8Array;
  durationSec?: number;
  endpointUrl: string;
  host: string;
  secretId: string;
  secretKey: string;
  engineModelType: TencentFreeEngine;
  provider: AsrTranscribeArgs["provider"];
  signal?: AbortSignal | null;
  onProgress?: () => void;
  http: HttpStreamPort;
  nowSeconds: () => number;
  sleep: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  pollDelaysMs: readonly number[];
  maxPollAttempts: number;
}): Promise<TranscriptionResult> {
  assertNotAborted(signal);
  const dataLen = rawBytes.byteLength;
  const estimatedBase64Len = Math.ceil(dataLen / 3) * 4;
  if (estimatedBase64Len > TENCENT_ASR_MAX_BASE64_BYTES) {
    throw makeAsrTranscriptionError("音频分片 Base64 体积超出腾讯云直传 5MB 上限", {
      detail: `base64Bytes=${estimatedBase64Len}`,
      kind: "asr-media"
    });
  }

  const base64Data = bytesToBase64(rawBytes);
  if (base64Data.length > TENCENT_ASR_MAX_BASE64_BYTES) {
    throw makeAsrTranscriptionError("音频分片 Base64 体积超出腾讯云直传 5MB 上限", {
      detail: `base64Bytes=${base64Data.length}`,
      kind: "asr-media"
    });
  }

  const createResponse = await callTencentAction({
    action: "CreateRecTask",
    body: {
      EngineModelType: engineModelType,
      ChannelNum: 1,
      ResTextFormat: resolveTencentResTextFormat(engineModelType),
      SourceType: 1,
      Data: base64Data,
      DataLen: dataLen
    },
    endpointUrl,
    host,
    secretId,
    secretKey,
    provider,
    ...(signal !== undefined ? { signal } : {}),
    http,
    nowSeconds
  });

  const createData = isPlainRecord(createResponse.Data) ? createResponse.Data : null;
  const taskId = createData ? Number(createData.TaskId) : NaN;
  if (!Number.isFinite(taskId)) {
    throw makeAsrTranscriptionError("腾讯云语音识别未返回有效 TaskId", {
      detail: "missing TaskId",
      kind: "asr-server"
    });
  }

  onProgress?.();

  for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
    assertNotAborted(signal);
    const statusResponse = await callTencentAction({
      action: "DescribeTaskStatus",
      body: { TaskId: taskId },
      endpointUrl,
      host,
      secretId,
      secretKey,
      provider,
      ...(signal !== undefined ? { signal } : {}),
      http,
      nowSeconds
    });

    const statusData = isPlainRecord(statusResponse.Data) ? statusResponse.Data : null;
    const status = statusData ? Number(statusData.Status) : NaN;
    if (status === 2 && statusData) {
      onProgress?.();
      return parseTencentResultDetail(statusData, durationSec);
    }
    if (status === 3) {
      const errorMsg =
        statusData && typeof statusData.ErrorMsg === "string" ? statusData.ErrorMsg.trim() : "";
      const classified = classifyTencentApiError("", errorMsg || "腾讯云语音识别任务失败", provider, 200);
      throw makeAsrTranscriptionError(classified.message, {
        status: 200,
        detail: errorMsg || "task failed",
        kind: classified.kind
      });
    }
    if (status === 0 || status === 1) {
      onProgress?.();
      const delayIndex = Math.min(attempt, pollDelaysMs.length - 1);
      const delayMs = pollDelaysMs[delayIndex] ?? 1000;
      await sleep(delayMs, signal);
      continue;
    }

    throw makeAsrTranscriptionError("腾讯云语音识别返回了未知任务状态", {
      detail: `Status=${String(statusData?.Status)}`,
      kind: "asr-server"
    });
  }

  throw makeAsrTranscriptionError("腾讯云语音识别任务轮询超时", {
    detail: `TaskId=${taskId}`,
    kind: "asr-network"
  });
}

export async function transcribeTencentAsr(
  { wavBlob, durationSec, provider, videoMeta, signal, onProgress }: AsrTranscribeArgs,
  options: TencentAsrRuntimeOptions
): Promise<TranscriptionResult> {
  assertNotAborted(signal);

  const { secretId, secretKey, appId } = decodeTencentCredentials(provider?.apiKey);
  if (!secretId || !secretKey) {
    throw makeAsrTranscriptionError("腾讯云 ASR 缺少 SecretId 或 SecretKey，请在设置中完整填写 API 密钥", {
      detail: "missing secretId or secretKey",
      kind: "asr-auth"
    });
  }

  const normalizedAppId = (appId ?? "").trim();
  if (normalizedAppId && !isValidTencentAppId(normalizedAppId)) {
    throw makeAsrTranscriptionError(TENCENT_FLASH_APPID_FORMAT_ERROR_MESSAGE, {
      detail: "invalid appId format",
      kind: "asr-auth"
    });
  }

  const engineModelType = resolveTencentFreeEngine(provider?.model, videoMeta);
  const { endpointUrl, host } = parseEndpoint(provider?.baseUrl);

  const rawBytes = await blobToUint8Array(wavBlob);
  const nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const sleep = options.sleep ?? defaultSleep;
  const pollDelaysMs =
    options.pollDelaysMs && options.pollDelaysMs.length > 0
      ? options.pollDelaysMs
      : TENCENT_ASR_DEFAULT_POLL_DELAYS_MS;
  const maxPollAttempts =
    options.maxPollAttempts && options.maxPollAttempts > 0
      ? options.maxPollAttempts
      : TENCENT_ASR_DEFAULT_MAX_POLL_ATTEMPTS;
  const flashQuotaStore = options.flashQuotaStore ?? createMemoryTencentFlashQuotaStore();

  if (normalizedAppId && isTencentFlashSupportedEngine(engineModelType)) {
    const flashTimestamp = nowSeconds();
    const nowMs = flashTimestamp * 1000;
    const exhaustedMonth = await flashQuotaStore.getExhaustedMonth();
    if (!isTencentFlashMonthExhausted(exhaustedMonth, nowMs)) {
      const flashAttempt = await transcribeTencentFlashAsr({
        rawBytes,
        ...(durationSec !== undefined ? { durationSec } : {}),
        appId: normalizedAppId,
        secretId,
        secretKey,
        engineModelType,
        timestamp: flashTimestamp,
        provider,
        ...(signal !== undefined ? { signal } : {}),
        ...(onProgress !== undefined ? { onProgress } : {}),
        http: options.http
      });
      if (flashAttempt.ok) {
        return flashAttempt.result;
      }
      const currentMonth = formatLocalYearMonth(nowMs);
      logWarn("[BILISCRIPT] tencent flash asr fallback to standard", {
        engineModelType,
        month: currentMonth,
        detail: flashAttempt.detail
      });
      await flashQuotaStore.markExhaustedMonth(currentMonth);
    }
  }

  return transcribeTencentStandardAsr({
    rawBytes,
    ...(durationSec !== undefined ? { durationSec } : {}),
    endpointUrl,
    host,
    secretId,
    secretKey,
    engineModelType,
    provider,
    ...(signal !== undefined ? { signal } : {}),
    ...(onProgress !== undefined ? { onProgress } : {}),
    http: options.http,
    nowSeconds,
    sleep,
    pollDelaysMs,
    maxPollAttempts
  });
}
