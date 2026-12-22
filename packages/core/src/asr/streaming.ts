import { bytesToBase64 } from "../shared/bytes.js";
import {
  BAILIAN_ASR_REALTIME_DEFAULT_MODEL,
  BAILIAN_ASR_REALTIME_URL,
  CUSTOM_STREAMING_ASR_PRESET_ID,
  TENCENT_ASR_REALTIME_DEFAULT_ENGINE,
  TENCENT_ASR_REALTIME_URL,
  normalizeAsrStreamingLanguage,
  type AsrCustomStreamingProtocol,
  type AsrStreamingLanguage,
  type AsrStreamingProtocol
} from "../settings/presets.js";

export type { AsrCustomStreamingProtocol, AsrStreamingLanguage, AsrStreamingProtocol };

const SECRET_QUERY_PARAM_RE =
  /^(?:key|api[_-]?key|token|access[_-]?token|secret|secret[_-]?key|signature|sig|auth|authorization|password|passwd|pwd|x-api-key)$/i;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface StreamingUrlValidationResult {
  ok: boolean;
  url?: string;
  error?: string;
}

export function isLoopbackStreamingHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(String(hostname || "").trim().toLowerCase());
}

export function validateStreamingUrl(raw: unknown): StreamingUrlValidationResult {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, error: "请填写 WebSocket 地址" };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: "请输入合法的 WebSocket 地址" };
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return { ok: false, error: "WebSocket 地址需以 ws:// 或 wss:// 开头" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "WebSocket 地址缺少主机名" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "WebSocket 地址不能包含用户名或密码" };
  }
  if (parsed.hash) {
    return { ok: false, error: "WebSocket 地址不能包含 # 片段" };
  }
  for (const name of parsed.searchParams.keys()) {
    if (SECRET_QUERY_PARAM_RE.test(name)) {
      return { ok: false, error: `WebSocket 地址不能通过查询参数携带密钥（${name}）` };
    }
  }
  if (parsed.protocol === "ws:" && !isLoopbackStreamingHost(parsed.hostname)) {
    return { ok: false, error: "非回环地址必须使用 wss://" };
  }
  return { ok: true, url: parsed.toString().replace(/\/+$/, "") };
}

export function streamingPermissionOriginsFromUrl(raw: unknown): string[] {
  const text = String(raw ?? "").trim();
  if (!text) return [];
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return [];
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) return [];
  if (parsed.protocol === "wss:") {
    return [`https://${host}/*`, `wss://${host}/*`];
  }
  if (parsed.protocol === "ws:") {
    return [`http://${host}/*`, `ws://${host}/*`];
  }
  return [];
}

export function supportsStreamingAsrType(type: unknown): boolean {
  return type === "tencent-asr" || type === "dashscope-paraformer" || type === "custom-streaming";
}

export function supportsBatchAsrType(type: unknown): boolean {
  return type !== "custom-streaming";
}

export interface StreamingDefaults {
  streamingUrl: string;
  streamingModel: string;
  streamingLanguage: AsrStreamingLanguage;
  streamingProtocol: AsrStreamingProtocol;
  supportsBatch: boolean;
  supportsStreaming: boolean;
}

export function resolveStreamingProtocolForType(
  type: string,
  rawProtocol: unknown
): AsrStreamingProtocol {
  if (type === "tencent-asr") return "tencent-realtime";
  if (type === "dashscope-paraformer") return "bailian-realtime";
  return rawProtocol === "pcm-json" ? "pcm-json" : "openai-realtime";
}

export function resolveStreamingDefaults(
  type: string,
  raw: { streamingUrl?: unknown; streamingModel?: unknown; streamingLanguage?: unknown; streamingProtocol?: unknown } = {}
): StreamingDefaults {
  const isTencent = type === "tencent-asr";
  const isBailian = type === "dashscope-paraformer";
  const isCustom = type === "custom-streaming";
  const fallbackUrl = isTencent
    ? TENCENT_ASR_REALTIME_URL
    : isBailian
      ? BAILIAN_ASR_REALTIME_URL
      : "";
  const fallbackModel = isTencent
    ? TENCENT_ASR_REALTIME_DEFAULT_ENGINE
    : isBailian
      ? BAILIAN_ASR_REALTIME_DEFAULT_MODEL
      : "";
  const rawUrl = typeof raw.streamingUrl === "string" ? raw.streamingUrl.trim() : "";
  const rawModel = typeof raw.streamingModel === "string" ? raw.streamingModel.trim() : "";
  return {
    streamingUrl: isCustom ? rawUrl : fallbackUrl,
    streamingModel: rawModel || fallbackModel,
    streamingLanguage: normalizeAsrStreamingLanguage(raw.streamingLanguage),
    streamingProtocol: resolveStreamingProtocolForType(type, raw.streamingProtocol),
    supportsBatch: !isCustom,
    supportsStreaming: supportsStreamingAsrType(type)
  };
}

export function isCustomStreamingPresetId(value: unknown): boolean {
  return value === CUSTOM_STREAMING_ASR_PRESET_ID || value === "custom-streaming";
}

export interface TencentRealtimeUrlParams {
  baseUrl: string;
  appId: string;
  secretId: string;
  secretKey: string;
  engineModelType: string;
  voiceId: string;
  nowMs?: number;
  nonce?: string;
  expiredSec?: number;
}

export async function buildTencentRealtimeUrl(params: TencentRealtimeUrlParams): Promise<string> {
  const appId = String(params.appId || "").trim();
  const secretId = String(params.secretId || "").trim();
  const secretKey = String(params.secretKey || "").trim();
  const voiceId = String(params.voiceId || "").trim();
  if (!appId || !secretId || !secretKey) {
    throw new Error("腾讯云实时识别缺少 AppID、SecretId 或 SecretKey");
  }
  if (!voiceId) {
    throw new Error("腾讯云实时识别缺少 voice_id");
  }
  const base = validateStreamingUrl(params.baseUrl || TENCENT_ASR_REALTIME_URL);
  if (!base.ok || !base.url) {
    throw new Error(base.error || "腾讯云实时识别地址无效");
  }
  const parsed = new URL(base.url);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const pathWithAppId = basePath.endsWith(`/${appId}`) ? basePath : `${basePath}/${appId}`;
  const timestamp = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const nonce = String(params.nonce ?? Math.floor(1 + Math.random() * 1e9));
  const expired = timestamp + (params.expiredSec ?? 300);
  const queryParams: Record<string, string> = {
    engine_model_type: params.engineModelType || TENCENT_ASR_REALTIME_DEFAULT_ENGINE,
    expired: String(expired),
    needvad: "1",
    nonce,
    secretid: secretId,
    timestamp: String(timestamp),
    voice_format: "1",
    voice_id: voiceId
  };
  const sortedKeys = Object.keys(queryParams).sort();
  const canonicalQuery = sortedKeys
    .map((key) => `${key}=${queryParams[key] ?? ""}`)
    .join("&");
  const signHost = parsed.host;
  const signStr = `${signHost}${pathWithAppId}?${canonicalQuery}`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretKey),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const signatureBytes = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(signStr))
  );
  const signature = bytesToBase64(signatureBytes);
  const encodedQuery = sortedKeys
    .map((keyName) => `${encodeURIComponent(keyName)}=${encodeURIComponent(queryParams[keyName] ?? "")}`)
    .join("&");
  return `${parsed.protocol}//${parsed.host}${pathWithAppId}?${encodedQuery}&signature=${encodeURIComponent(signature)}`;
}

export type StreamingProtocolEvent =
  | { kind: "ready" }
  | { kind: "interim"; text: string; id?: string }
  | { kind: "final"; text: string; id?: string }
  | { kind: "error"; message: string; fatal: boolean; retryable?: boolean };

export interface StreamingProtocolDriver {
  readonly protocol: AsrStreamingProtocol;
  readonly url: string;
  readonly readyOnOpen: boolean;
  readonly authHeaderValue?: string;
  readonly authHeaderName?: string;
  buildInitialMessages(): string[];
  buildAudioMessage(pcm: Uint8Array): string | Uint8Array | Array<string | Uint8Array>;
  buildStopMessage(): string | null;
  handleMessage(data: string | Uint8Array): StreamingProtocolEvent[];
  drainOutgoing(): string[];
}

export interface StreamingDriverInput {
  type: string;
  protocol?: unknown;
  streamingUrl?: string;
  model?: string;
  language?: unknown;
  apiKey?: string;
  tencent?: { appId: string; secretId: string; secretKey: string };
  nowMs?: number;
  nonce?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodeText(data: string | Uint8Array): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function errorMessageFromRecord(obj: Record<string, unknown>, fallback: string): string {
  const error = readRecord(obj.error);
  const header = readRecord(obj.header);
  const message =
    readString(obj.message) ||
    readString(obj.error_message) ||
    readString(error?.message) ||
    readString(header?.error_message) ||
    readString(obj.msg);
  const code =
    readString(obj.code) ||
    readString(header?.error_code) ||
    readString(error?.code) ||
    readString(error?.type);
  if (message && code) return `${message}（${code}）`;
  return message || code || fallback;
}

function captionEvent(kind: "interim" | "final", text: string, id: string): StreamingProtocolEvent {
  return id ? { kind, text, id } : { kind, text };
}

function isTransientStreamingError(message: string): boolean {
  return /internal|server[_ ]?error|service unavailable|temporar|timeout|timed out|overload|try again|503|502|504/i.test(
    message
  );
}

function tencentErrorRetryable(code: unknown): boolean {
  const numeric = typeof code === "number" ? code : Number(code);
  return numeric === 4008 || numeric === 4009 || numeric === 5000 || numeric === 5001 || numeric === 5002;
}

function tencentErrorMessage(code: unknown, obj: Record<string, unknown>): string {
  const numeric = typeof code === "number" ? code : Number(code);
  switch (numeric) {
    case 4002:
      return "腾讯云实时识别鉴权失败，请检查 SecretId、SecretKey 与 AppID。";
    case 4003:
      return "腾讯云语音识别服务未开通，请先在腾讯云控制台开通。";
    case 4004:
      return "腾讯云语音识别资源包已耗尽，请检查额度。";
    case 4005:
      return "腾讯云账户已欠费，请充值后再试。";
    case 4006:
      return "腾讯云实时识别并发超限，请稍后重试。";
    case 4000:
      return "腾讯云实时识别音频发送过快，请稍后重试。";
    case 4001:
      return `腾讯云实时识别参数错误：${readString(obj.message) || "请检查流式识别引擎配置"}`;
    case 4007:
      return "腾讯云实时识别音频解码失败，请检查音频格式。";
    case 4010:
      return "腾讯云实时识别收到未知消息。";
    default:
      return errorMessageFromRecord(obj, "腾讯云实时识别返回错误");
  }
}

function createTencentDriver(url: string): StreamingProtocolDriver {
  let ready = false;
  const finalizedIds = new Set<string>();
  return {
    protocol: "tencent-realtime",
    url,
    readyOnOpen: false,
    buildInitialMessages: () => [],
    buildAudioMessage: (pcm) => pcm,
    buildStopMessage: () => JSON.stringify({ type: "end" }),
    drainOutgoing: () => [],
    handleMessage(data) {
      const obj = parseJsonRecord(decodeText(data));
      if (!obj) return [];
      const code = obj.code;
      if (code !== undefined && code !== 0 && code !== "0") {
        return [{
          kind: "error",
          message: tencentErrorMessage(code, obj),
          fatal: true,
          retryable: tencentErrorRetryable(code)
        }];
      }
      const events: StreamingProtocolEvent[] = [];
      if (!ready) {
        ready = true;
        events.push({ kind: "ready" });
      }
      const result = readRecord(obj.result);
      const sentenceText =
        readString(result?.voice_text_str) ||
        readString(result?.text) ||
        readString(obj.text);
      if (!sentenceText) return events;
      const index = result?.index;
      const id = typeof index === "number" || typeof index === "string" ? String(index) : "";
      if (id && finalizedIds.has(id)) return events;
      const sliceType = result?.slice_type ?? obj.slice_type;
      if (sliceType === 2 || sliceType === "2") {
        if (id) finalizedIds.add(id);
        events.push(captionEvent("final", sentenceText, id));
      } else {
        events.push(captionEvent("interim", sentenceText, id));
      }
      return events;
    }
  };
}

function createBailianDriver(url: string, model: string, language: AsrStreamingLanguage): StreamingProtocolDriver {
  const taskId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const finalizedSentenceIds = new Set<string>();
  const parameters: Record<string, unknown> = {
    format: "pcm",
    sample_rate: 16000
  };
  if (language !== "auto") {
    parameters.language_hints = [language === "zh" ? "zh" : "en"];
  }
  const runTask = JSON.stringify({
    header: {
      action: "run-task",
      task_id: taskId,
      streaming: "duplex"
    },
    payload: {
      task_group: "audio",
      task: "asr",
      function: "recognition",
      model: model || BAILIAN_ASR_REALTIME_DEFAULT_MODEL,
      parameters,
      input: {}
    }
  });
  const finishTask = JSON.stringify({
    header: {
      action: "finish-task",
      task_id: taskId,
      streaming: "duplex"
    },
    payload: { input: {} }
  });
  return {
    protocol: "bailian-realtime",
    url,
    readyOnOpen: false,
    buildInitialMessages: () => [runTask],
    buildAudioMessage: (pcm) => pcm,
    buildStopMessage: () => finishTask,
    drainOutgoing: () => [],
    handleMessage(data) {
      const obj = parseJsonRecord(decodeText(data));
      if (!obj) return [];
      const header = readRecord(obj.header);
      const event = readString(header?.event);
      if (event === "task-started") return [{ kind: "ready" }];
      if (event === "task-finished") return [];
      if (event === "task-failed" || event === "task-canceled" || event === "task-cancelled") {
        const message = errorMessageFromRecord(obj, "百炼实时识别会话失败");
        const code = readString(header?.error_code);
        return [{
          kind: "error",
          message,
          fatal: true,
          retryable: isTransientStreamingError(`${code} ${message}`)
        }];
      }
      if (event === "result-generated") {
        const payload = readRecord(obj.payload);
        const output = readRecord(payload?.output);
        const sentence = readRecord(output?.sentence);
        const text = readString(sentence?.text);
        if (!text) return [];
        const sentenceId = sentence?.sentence_id;
        const id =
          typeof sentenceId === "string" || typeof sentenceId === "number" ? String(sentenceId) : "";
        if (id && finalizedSentenceIds.has(id)) return [];
        if (sentence?.sentence_end === true) {
          if (id) finalizedSentenceIds.add(id);
          return [captionEvent("final", text, id)];
        }
        return [captionEvent("interim", text, id)];
      }
      return [];
    }
  };
}

const OPENAI_REALTIME_INPUT_RATE = 24000;
const OPENAI_COMMIT_INTERVAL_BYTES = 16000 * 2 * 8;

function resamplePcm16To24k(pcm: Uint8Array): Uint8Array {
  const inputSamples = Math.floor(pcm.byteLength / 2);
  if (inputSamples <= 0) return new Uint8Array(0);
  const outputSamples = Math.floor((inputSamples * OPENAI_REALTIME_INPUT_RATE) / 16000);
  const out = new Uint8Array(outputSamples * 2);
  const input = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const output = new DataView(out.buffer);
  for (let i = 0; i < outputSamples; i++) {
    const src = (i * 16000) / OPENAI_REALTIME_INPUT_RATE;
    const low = Math.floor(src);
    const high = Math.min(low + 1, inputSamples - 1);
    const frac = src - low;
    const sampleLow = input.getInt16(low * 2, true);
    const sampleHigh = input.getInt16(high * 2, true);
    const value = Math.round(sampleLow + (sampleHigh - sampleLow) * frac);
    output.setInt16(i * 2, Math.max(-32768, Math.min(32767, value)), true);
  }
  return out;
}

function createOpenAiRealtimeDriver(
  url: string,
  model: string,
  language: AsrStreamingLanguage
): StreamingProtocolDriver {
  const resolvedModel = model || "gpt-4o-transcribe";
  const transcription: Record<string, unknown> = { model: resolvedModel };
  if (language !== "auto") {
    transcription.language = language;
  }
  const supportsServerVad = !resolvedModel.startsWith("gpt-live-transcribe");
  const turnDetection = { type: "server_vad" };
  const gaUpdate = JSON.stringify({
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: OPENAI_REALTIME_INPUT_RATE },
          transcription,
          ...(supportsServerVad ? { turn_detection: turnDetection } : {})
        }
      }
    }
  });
  const betaUpdate = JSON.stringify({
    type: "transcription_session.update",
    session: {
      input_audio_format: "pcm16",
      input_audio_transcription: transcription,
      ...(supportsServerVad ? { turn_detection: turnDetection } : {})
    }
  });
  let ready = false;
  let fallbackSent = false;
  let draft = "";
  let currentItemId = "";
  let bytesSinceCommit = 0;
  const finalizedItemIds = new Set<string>();
  const outgoing: string[] = [];
  return {
    protocol: "openai-realtime",
    url,
    readyOnOpen: false,
    buildInitialMessages: () => [gaUpdate],
    buildAudioMessage: (pcm) => {
      const resampled = resamplePcm16To24k(pcm);
      const append = JSON.stringify({
        type: "input_audio_buffer.append",
        audio: bytesToBase64(resampled)
      });
      if (supportsServerVad) return append;
      bytesSinceCommit += resampled.byteLength;
      if (bytesSinceCommit < OPENAI_COMMIT_INTERVAL_BYTES) return append;
      bytesSinceCommit = 0;
      return [append, JSON.stringify({ type: "input_audio_buffer.commit" })];
    },
    buildStopMessage: () => JSON.stringify({ type: "input_audio_buffer.clear" }),
    drainOutgoing: () => outgoing.splice(0),
    handleMessage(data) {
      const obj = parseJsonRecord(decodeText(data));
      if (!obj) return [];
      const type = readString(obj.type);
      if (type === "session.updated" || type === "transcription_session.updated") {
        ready = true;
        return [{ kind: "ready" }];
      }
      if (type === "session.created" || type === "transcription_session.created") return [];
      if (type === "conversation.item.input_audio_transcription.delta") {
        const delta = readString(obj.delta);
        if (!delta) return [];
        const itemId = readString(obj.item_id);
        if (itemId && finalizedItemIds.has(itemId)) return [];
        if (itemId && itemId !== currentItemId) {
          currentItemId = itemId;
          draft = "";
        }
        draft += delta;
        return [captionEvent("interim", draft, itemId)];
      }
      if (type === "conversation.item.input_audio_transcription.completed") {
        const itemId = readString(obj.item_id);
        if (itemId && finalizedItemIds.has(itemId)) return [];
        if (itemId) {
          finalizedItemIds.add(itemId);
          if (currentItemId === itemId) currentItemId = "";
        }
        const transcript = readString(obj.transcript);
        const text = transcript || draft;
        draft = "";
        return text ? [captionEvent("final", text, itemId)] : [];
      }
      if (type === "conversation.item.input_audio_transcription.failed") {
        const itemId = readString(obj.item_id);
        if (itemId) finalizedItemIds.add(itemId);
        draft = "";
        return [{
          kind: "error",
          message: errorMessageFromRecord(obj, "实时转写失败"),
          fatal: true,
          retryable: false
        }];
      }
      if (type === "input_audio_buffer.speech_started") {
        draft = "";
        currentItemId = "";
        return [];
      }
      if (type === "error") {
        const message = errorMessageFromRecord(obj, "实时转写返回错误");
        if (
          !ready &&
          !fallbackSent &&
          /unknown.*type|unknown event|unsupported|session\.update|invalid.*session/i.test(message)
        ) {
          fallbackSent = true;
          outgoing.push(betaUpdate);
          return [];
        }
        return [{
          kind: "error",
          message,
          fatal: true,
          retryable: isTransientStreamingError(message)
        }];
      }
      return [];
    }
  };
}

function readSentenceId(obj: Record<string, unknown>): string {
  for (const key of ["id", "sentence_id", "sentenceId", "index"]) {
    const value = obj[key];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function createPcmJsonDriver(url: string, model: string, language: AsrStreamingLanguage): StreamingProtocolDriver {
  const start = JSON.stringify({
    type: "start",
    model: model || "",
    language,
    format: "pcm_s16le",
    sampleRate: 16000,
    channels: 1
  });
  const finalizedIds = new Set<string>();
  return {
    protocol: "pcm-json",
    url,
    readyOnOpen: false,
    buildInitialMessages: () => [start],
    buildAudioMessage: (pcm) => pcm,
    buildStopMessage: () => JSON.stringify({ type: "stop" }),
    drainOutgoing: () => [],
    handleMessage(data) {
      const obj = parseJsonRecord(decodeText(data));
      if (!obj) return [];
      const type = readString(obj.type);
      if (type === "ready") return [{ kind: "ready" }];
      if (type === "interim") {
        const text = readString(obj.text);
        if (!text) return [];
        const id = readSentenceId(obj);
        if (id && finalizedIds.has(id)) return [];
        return [captionEvent("interim", text, id)];
      }
      if (type === "final") {
        const text = readString(obj.text);
        if (!text) return [];
        const id = readSentenceId(obj);
        if (id && finalizedIds.has(id)) return [];
        if (id) finalizedIds.add(id);
        return [captionEvent("final", text, id)];
      }
      if (type === "error") {
        const message = readString(obj.message) || readString(obj.error) || "流式端点返回错误";
        return [{
          kind: "error",
          message,
          fatal: obj.fatal !== false,
          retryable:
            typeof obj.retryable === "boolean"
              ? obj.retryable
              : isTransientStreamingError(message)
        }];
      }
      return [];
    }
  };
}

export async function createStreamingProtocolDriver(input: StreamingDriverInput): Promise<StreamingProtocolDriver> {
  const defaults = resolveStreamingDefaults(input.type, {
    streamingUrl: input.streamingUrl,
    streamingModel: input.model,
    streamingLanguage: input.language,
    streamingProtocol: input.protocol
  });
  const language = defaults.streamingLanguage;
  const model = defaults.streamingModel;
  const apiKey = String(input.apiKey || "").trim();
  if (defaults.streamingProtocol === "tencent-realtime") {
    if (!input.tencent) {
      throw new Error("腾讯云实时识别缺少凭据");
    }
    const voiceId = `biliscript-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const url = await buildTencentRealtimeUrl({
      baseUrl: defaults.streamingUrl || TENCENT_ASR_REALTIME_URL,
      appId: input.tencent.appId,
      secretId: input.tencent.secretId,
      secretKey: input.tencent.secretKey,
      engineModelType: model,
      voiceId,
      ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
      ...(input.nonce !== undefined ? { nonce: input.nonce } : {})
    });
    return createTencentDriver(url);
  }
  const validation = validateStreamingUrl(defaults.streamingUrl);
  if (!validation.ok || !validation.url) {
    throw new Error(validation.error || "WebSocket 地址无效");
  }
  if (defaults.streamingProtocol === "bailian-realtime") {
    const driver = createBailianDriver(validation.url, model, language);
    return apiKey
      ? { ...driver, authHeaderName: "Authorization", authHeaderValue: `Bearer ${apiKey}` }
      : driver;
  }
  if (defaults.streamingProtocol === "pcm-json") {
    const driver = createPcmJsonDriver(validation.url, model, language);
    return apiKey
      ? { ...driver, authHeaderName: "Authorization", authHeaderValue: `Bearer ${apiKey}` }
      : driver;
  }
  const driver = createOpenAiRealtimeDriver(validation.url, model, language);
  return apiKey
    ? { ...driver, authHeaderName: "Authorization", authHeaderValue: `Bearer ${apiKey}` }
    : driver;
}

export function describeStreamingCloseError(code: number, reason: string): { message: string; retryable: boolean } {
  const cleanReason = reason.trim();
  if (code === 1008 || code === 4002 || code === 4401 || code === 4403) {
    return { message: "鉴权失败，请检查平台密钥或签名配置。", retryable: false };
  }
  if (code === 4003 || code === 4004 || code === 4005 || code === 4006 || code === 4029 || code === 4429 || code === 4432) {
    return { message: "平台额度或并发受限，请检查配额后重试。", retryable: false };
  }
  if (
    code === 1002 ||
    code === 1003 ||
    code === 1009 ||
    code === 1010 ||
    code === 4000 ||
    code === 4001 ||
    code === 4007
  ) {
    return { message: cleanReason || "平台协议错误，请检查流式配置。", retryable: false };
  }
  return {
    message: cleanReason ? `连接已断开：${cleanReason}` : "连接已断开，请检查网络后重试。",
    retryable: true
  };
}

export function describeStreamingErrorRetryable(message: string): boolean {
  return /timeout|timed out|network|fetch|连接|断开|重连|temporar|503|502|504/i.test(message);
}
