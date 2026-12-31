import {
  MAX_AUDIO_BYTES,
  ASR_DECODE_TIMEOUT_MS,
  ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES,
  ASR_DOWNLOAD_LIMIT_MESSAGE,
  ASR_MSG_STREAM_READY,
  ASR_MSG_STREAM_ACK,
  ASR_STREAM_INIT_ACTION,
  ASR_STREAM_CHUNK_ACTION,
  ASR_STREAM_END_ACTION,
  ASR_STREAM_ERROR_ACTION
} from "../asr/protocol.js";
import { chunkRecovery } from "../asr/recovery.js";
import type { AsrDecodePort } from "../asr/protocol.js";
import type { SileroVadRunner } from "../asr/silero-vad.js";
import { dictationArgs, dictationFailure, dictationText } from "@biliscript/core/asr/dictation";
import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import { streamAsrAudioChunks } from "@biliscript/core/asr/vad-pipeline";
import { mergeChunkResults } from "@biliscript/core/asr/pipeline";
import type { AsrChunkRecord } from "@biliscript/core/asr/protocol";
import { joinSubtitleText } from "@biliscript/core/subtitle/text-classification";
import type { OfflineAsrEngine } from "../asr/offline-asr-engine.js";
import { transcribe as transcribeOpenAi } from "@biliscript/core/asr/adapters/openai-transcriptions";
import { transcribe as transcribeDeepSeek } from "@biliscript/core/asr/adapters/deepseek-asr";
import { transcribeDashScopeParaformer } from "@biliscript/core/asr/adapters/dashscope-paraformer";
import { transcribeTencentAsr } from "@biliscript/core/asr/adapters/tencent-asr";
import { transcribeBcut } from "@biliscript/core/asr/adapters/bcut-asr";
import {
  defaultTencentFlashQuotaStore,
  normalizeTencentFlashExhaustedMonth,
  setTencentFlashExhaustedMonthMemory,
  type TencentFlashQuotaStore
} from "../asr/tencent-flash-quota.js";
import { resolveAsrProviderPermissionOrigins } from "../core/provider-handlers.js";
import { normalizeAsrAutoFallback } from "@biliscript/core/settings/validators";
import { createFmp4AdtsStream } from "@biliscript/core/asr/adts";
import { checkHostPermissionFromOffscreen, type HostPermissionResult } from "../core/host-permissions.js";
import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { getErrorMessage, withTimeout } from "@biliscript/core/shared/error-helpers";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";
import { safePostMessage, sendRuntimeMessagePromise } from "../shared/messaging.js";
import { extractMediaHost } from "@biliscript/core/bilibili/media-cdn";
import {
  isAsrProviderType,
  normalizeAsrProvider,
  type AsrProvider,
  type AsrProviderType
} from "@biliscript/core/asr/asr-provider-normalize";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";
import {
  createAsrDecodeSession,
  createAsrProbeSession,
  type AsrAdapterFn,
  type AsrAudioDecoder,
  type AsrAudioSourceRequest,
  type AsrRuntimeConfig
} from "./offscreen-asr-session.js";

export {
  makeAsrSkipError,
  resolveAsrProvider,
  type AsrRuntimeConfig,
  type AsrTask
} from "./offscreen-asr-session.js";
export type { AsrDecodePort };

const HEAD_PROBE_TIMEOUT_MS = 5000;
const MAX_DOWNLOAD_FAILURE_REASONS = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type CloudAsrProviderType = Exclude<AsrProviderType, "builtin-offline" | "custom-streaming">;

const offscreenAsrHttpPort = createBrowserHttpStreamPort();

const ASR_ADAPTERS: Record<CloudAsrProviderType, AsrAdapterFn> = {
  "bcut-asr": (args) => transcribeBcut(args, offscreenAsrHttpPort),
  "openai-transcriptions": (args) => transcribeOpenAi({ ...args, http: offscreenAsrHttpPort }),
  "deepseek-asr": (args) => transcribeDeepSeek({ ...args, http: offscreenAsrHttpPort }),
  "dashscope-paraformer": (args) =>
    transcribeDashScopeParaformer(args, { http: offscreenAsrHttpPort }),
  "tencent-asr": (args) =>
    transcribeTencentAsr(args, {
      http: offscreenAsrHttpPort,
      flashQuotaStore: defaultTencentFlashQuotaStore
    })
};

function getAsrAdapter(
  type: string,
  options?: { isolatedProbe?: boolean }
): AsrAdapterFn | undefined {
  if (!isAsrProviderType(type) || type === "builtin-offline" || type === "custom-streaming") {
    return undefined;
  }
  if (type === "tencent-asr" && options?.isolatedProbe) {
    return (args) => {
      setTencentFlashExhaustedMonthMemory(null);
      return transcribeTencentAsr(args, {
        http: offscreenAsrHttpPort,
        flashQuotaStore: ISOLATED_PROBE_TENCENT_FLASH_QUOTA_STORE
      });
    };
  }
  return ASR_ADAPTERS[type];
}

function parseAsrRuntimeConfigResponse(
  raw: unknown
): { ok: true; config: AsrRuntimeConfig } | { ok: false; error?: string } {
  if (!isRecord(raw) || raw.ok !== true) {
    const error = isRecord(raw) && typeof raw.error === "string" ? raw.error : undefined;
    return error !== undefined ? { ok: false, error } : { ok: false };
  }
  const providers: AsrProvider[] | undefined = Array.isArray(raw.providers)
    ? raw.providers
        .map((item) => normalizeAsrProvider(item))
        .filter((item): item is AsrProvider => item !== null)
    : undefined;
  const tencentFlashExhaustedMonth = normalizeTencentFlashExhaustedMonth(
    raw.tencentFlashExhaustedMonth
  );
  return {
    ok: true,
    config: {
      ...(raw.asrAutoFallback !== undefined
        ? { asrAutoFallback: normalizeAsrAutoFallback(raw.asrAutoFallback) }
        : {}),
      ...(typeof raw.activeAsrProviderId === "string"
        ? { activeAsrProviderId: raw.activeAsrProviderId }
        : {}),
      ...(providers ? { providers } : {}),
      ...(typeof raw.activeKey === "string" ? { activeKey: raw.activeKey } : {}),
      ...(typeof raw.asrLanguage === "string" ? { asrLanguage: raw.asrLanguage } : {}),
      ...(typeof raw.asrSiliconFlowPreBillingDismissed === "boolean"
        ? { asrSiliconFlowPreBillingDismissed: raw.asrSiliconFlowPreBillingDismissed }
        : {}),
      ...(typeof raw.asrSiliconFlowPaidConfirmed === "boolean"
        ? { asrSiliconFlowPaidConfirmed: raw.asrSiliconFlowPaidConfirmed }
        : {}),
      ...(tencentFlashExhaustedMonth ? { tencentFlashExhaustedMonth } : {})
    }
  };
}

export async function requestAsrRuntimeConfig(timeoutMs = 5000): Promise<AsrRuntimeConfig> {
  const rawResponse: unknown = await withTimeout(
    chrome.runtime.sendMessage({ type: "get-asr-runtime-config" }),
    timeoutMs,
    new Error("get-asr-runtime-config timeout")
  );
  const parsed = parseAsrRuntimeConfigResponse(rawResponse);
  if (!parsed.ok) {
    throw new Error(parsed.error || "get-asr-runtime-config failed");
  }
  return parsed.config;
}

export interface CreateAsrDecodeHandlerDeps {
  onTaskTerminal: (port: AsrDecodePort) => void;
  onLocalMediaDecode?: () => void;
  loadOfflineRuntime?: () => Promise<OffscreenOfflineAsrRuntime>;
  loadSileroVadRunner?: () => Promise<SileroVadRunner>;
}

function resolveAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof AudioContext === "function") {
    return AudioContext;
  }
  const webkitCtor: unknown = Reflect.get(globalThis, "webkitAudioContext");
  return isAudioContextConstructor(webkitCtor) ? webkitCtor : null;
}

function isAudioContextConstructor(value: unknown): value is new () => AudioContext {
  return typeof value === "function";
}

function createWebAudioDecoder(): AsrAudioDecoder {
  const AudioCtor = resolveAudioContextCtor();
  if (!AudioCtor) {
    throw new Error("当前环境没有 AudioContext，无法解码");
  }
  const audioCtx = new AudioCtor();
  return {
    decode: (bytes) => resampleTo16kMono(audioCtx, bytes),
    close: () => {
      audioCtx.close();
    }
  };
}

function openAudioSource(
  request: AsrAudioSourceRequest,
  isAborted: () => boolean
): AsyncGenerator<StreamAudioYield, void, unknown> {
  return request.kind === "stream"
    ? streamPushedAudioSegments(request.port, isAborted)
    : streamAudioSegments([...request.urls], isAborted);
}

const ISOLATED_PROBE_TENCENT_FLASH_QUOTA_STORE: TencentFlashQuotaStore = {
  getExhaustedMonth: async () => "",
  markExhaustedMonth: async () => {}
};

async function checkAsrProviderPermissions(provider: AsrProvider): Promise<HostPermissionResult> {
  const origins = resolveAsrProviderPermissionOrigins(provider);
  if (origins.length === 0) {
    return { granted: false, status: "invalid-origin" };
  }
  for (const origin of origins) {
    const permission = await checkHostPermissionFromOffscreen(origin);
    if (!permission.granted) {
      return permission;
    }
  }
  return { granted: true, status: "granted" };
}

export function createAsrProbeHandler(deps: CreateAsrDecodeHandlerDeps) {
  return createAsrProbeSession({
    ...deps,
    checkPermissions: checkAsrProviderPermissions,
    resolveAdapter: getAsrAdapter
  });
}

export function createAsrDecodeHandler(deps: CreateAsrDecodeHandlerDeps, config?: AsrRuntimeConfig) {
  return createAsrDecodeSession({
    ...deps,
    recovery: chunkRecovery,
    loadRuntimeConfig: config ? async () => config : requestAsrRuntimeConfig,
    checkPermissions: checkAsrProviderPermissions,
    resolveAdapter: getAsrAdapter,
    openAudioSource,
    createAudioDecoder: () => {
      const decoder = createWebAudioDecoder();
      try {
        deps.onLocalMediaDecode?.();
      } catch {
      }
      return decoder;
    }
  });
}

async function dictateOffline(engine: OfflineAsrEngine, pcm: Float32Array, signal: AbortSignal) {
  const records: AsrChunkRecord[] = [];
  await streamAsrAudioChunks([pcm], {
    mode: "fixed",
    plan: buildChunkPlan("builtin-offline"),
    skipWavEncode: true,
    decodeSegment: async () => pcm,
    async onChunk({ index, startSec, durationSec, overlapLeadSec, pcm16k }) {
      signal.throwIfAborted();
      if (!pcm16k) throw new Error("缺少录音数据");
      const { text, segments } = await engine.transcribeChunk(pcm16k, { language: "auto", signal });
      records.push({
        index, startSec, durationSec, overlapLeadSec,
        result: { text, segments: segments.map(({ from, to, content }) => ({ start: from, end: to, text: content })) }
      });
    }
  });
  const text = mergeChunkResults(records).reduce((out, item) => joinSubtitleText(out, item.content), "");
  return dictationText({ text });
}

export async function handleDictation(
  raw: unknown, signal: AbortSignal, loadOfflineRuntime: () => Promise<OffscreenOfflineAsrRuntime>
) {
  if (!isRecord(raw) || typeof raw.key !== "string" || typeof raw.pcmBase64 !== "string") {
    return { ok: false, error: "无法读取录音，请重新录音。" };
  }
  try {
    signal.throwIfAborted();
    const source = await sendRuntimeMessagePromise({ type: "dictation-runtime", key: raw.key });
    if (!source.ok) return source;
    signal.throwIfAborted();
    const { provider, tencentFlashExhaustedMonth } = source;
    const pcm = new Float32Array(base64ToBytes(raw.pcmBase64).buffer);
    const args = dictationArgs(provider, raw.key, pcm, signal);
    if (provider.type === "builtin-offline") {
      const engine = (await loadOfflineRuntime()).resolveEngine(provider.model);
      if (!engine || !await engine.isModelInstalled()) {
        return { ok: false, error: "本机离线语音模型不可用，请在语音识别设置中下载模型。" };
      }
      return { ok: true, text: await dictateOffline(engine, pcm, signal) };
    }
    if (provider.type === "tencent-asr") setTencentFlashExhaustedMonthMemory(tencentFlashExhaustedMonth);
    const adapter = getAsrAdapter(provider.type);
    if (!adapter) {
      return { ok: false, error: "语音识别服务不可用，请检查语音识别设置。" };
    }
    const result = await adapter(args);
    return { ok: true, text: dictationText(result) };
  } catch (error) {
    return { ok: false, error: dictationFailure(error) };
  }
}

interface StreamAudioYield {
  segment: Uint8Array;
}

type PushedStreamIncomingMessage =
  | { action: typeof ASR_STREAM_INIT_ACTION; dataBase64: string }
  | { action: typeof ASR_STREAM_CHUNK_ACTION; seq: number; dataBase64: string }
  | { action: typeof ASR_STREAM_END_ACTION }
  | { action: typeof ASR_STREAM_ERROR_ACTION; error: string; failureKind?: string };

function parsePushedStreamIncomingMessage(raw: unknown): PushedStreamIncomingMessage | null {
  if (!isRecord(raw) || typeof raw.action !== "string") return null;
  switch (raw.action) {
    case ASR_STREAM_INIT_ACTION:
      return { action: ASR_STREAM_INIT_ACTION, dataBase64: String(raw.dataBase64 || "") };
    case ASR_STREAM_CHUNK_ACTION:
      return {
        action: ASR_STREAM_CHUNK_ACTION,
        seq: Number(raw.seq) || 0,
        dataBase64: String(raw.dataBase64 || "")
      };
    case ASR_STREAM_END_ACTION:
      return { action: ASR_STREAM_END_ACTION };
    case ASR_STREAM_ERROR_ACTION:
      return {
        action: ASR_STREAM_ERROR_ACTION,
        error: String(raw.error || "音频流采集失败"),
        ...(typeof raw.kind === "string" && raw.kind ? { failureKind: raw.kind } : {})
      };
    default:
      return null;
  }
}

type PushedStreamQueueItem =
  | { kind: "init"; bytes: Uint8Array }
  | { kind: "chunk"; seq: number; bytes: Uint8Array }
  | { kind: "end" }
  | { kind: "error"; error: string; failureKind?: string };

const STREAM_MOOFS_PER_SEGMENT = 2;

export async function* streamPushedAudioSegments(
  port: AsrDecodePort,
  isAborted: () => boolean,
  { downloadCapBytes = ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES }: { downloadCapBytes?: number } = {}
): AsyncGenerator<StreamAudioYield, void, unknown> {
  const queue: PushedStreamQueueItem[] = [];
  let notify: (() => void) | null = null;
  let closed = false;

  const wake = () => {
    const fn = notify;
    notify = null;
    fn?.();
  };

  const enqueue = (item: PushedStreamQueueItem) => {
    if (closed) return;
    queue.push(item);
    wake();
  };

  const onMessage = (rawMsg: unknown) => {
    const msg = parsePushedStreamIncomingMessage(rawMsg);
    if (!msg) return;
    switch (msg.action) {
      case ASR_STREAM_INIT_ACTION:
        try {
          enqueue({ kind: "init", bytes: base64ToBytes(msg.dataBase64) });
        } catch (err) {
          enqueue({ kind: "error", error: `音频初始化段解码失败：${getErrorMessage(err)}` });
        }
        break;
      case ASR_STREAM_CHUNK_ACTION:
        try {
          enqueue({
            kind: "chunk",
            seq: msg.seq,
            bytes: base64ToBytes(msg.dataBase64)
          });
        } catch (err) {
          enqueue({ kind: "error", error: `音频分片解码失败：${getErrorMessage(err)}` });
        }
        break;
      case ASR_STREAM_END_ACTION:
        enqueue({ kind: "end" });
        break;
      case ASR_STREAM_ERROR_ACTION:
        enqueue({
          kind: "error",
          error: msg.error,
          ...(msg.failureKind ? { failureKind: msg.failureKind } : {})
        });
        break;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
      }
    }
  };

  const onDisconnect = () => {
    closed = true;
    wake();
  };

  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(onDisconnect);
  safePostMessage(port, { type: ASR_MSG_STREAM_READY });

  const stream = createFmp4AdtsStream({
    maxBytes: downloadCapBytes,
    moofsPerSegment: STREAM_MOOFS_PER_SEGMENT,
    requireFmp4Header: false,
    headProbeBytes: 0
  });

  try {
    while (true) {
      if (isAborted() || closed) return;
      const item = queue.shift();
      if (!item) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        continue;
      }
      switch (item.kind) {
        case "error": {
          const err: Error & { kind?: string } = Object.assign(
            new Error(item.error),
            item.failureKind ? { kind: item.failureKind } : {}
          );
          throw err;
        }
        case "end": {
          for (const seg of stream.flush()) {
            if (isAborted()) return;
            yield { segment: seg };
          }
          return;
        }
        case "init":
        case "chunk": {
          for (const seg of stream.push(item.bytes)) {
            if (isAborted()) return;
            yield { segment: seg };
          }
          if (item.kind === "chunk") {
            safePostMessage(port, { type: ASR_MSG_STREAM_ACK, seq: item.seq });
          }
          break;
        }
        default: {
          const _exhaustive: never = item;
          return _exhaustive;
        }
      }
    }
  } finally {
    closed = true;
    try {
      port.onMessage.removeListener(onMessage);
    } catch {
    }
    try {
      port.onDisconnect.removeListener(onDisconnect);
    } catch {
    }
  }
}

function formatDownloadAttemptFailure(url: string, detail: string): string {
  const host = extractMediaHost(url);
  const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 60) || "请求失败";
  return host ? `${host}: ${cleanDetail}` : cleanDetail;
}

function isNonRetryableAudioError(error: unknown): boolean {
  const message = getErrorMessage(error);
  return (
    message === ASR_DOWNLOAD_LIMIT_MESSAGE ||
    message === "视频过长" ||
    message.startsWith("音频解码失败")
  );
}

export async function* streamAudioSegments(
  urls: string[],
  isAborted: () => boolean,
  { downloadCapBytes = ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES }: { downloadCapBytes?: number } = {}
): AsyncGenerator<StreamAudioYield, void, unknown> {
  let headDone = false;
  let totalBytes = 0;
  const failures: string[] = [];
  const recordFailure = (url: string, detail: string): void => {
    if (failures.length < MAX_DOWNLOAD_FAILURE_REASONS) {
      failures.push(formatDownloadAttemptFailure(url, detail));
    }
  };
  for (const url of urls) {
    if (isAborted()) return;
    if (!headDone) {
      headDone = await probeSize(url);
    }
    if (isAborted()) return;
    let response: Response;
    try {
      response = await fetch(url, { method: "GET" });
    } catch (error) {
      recordFailure(url, getErrorMessage(error));
      continue;
    }
    if (!response.ok) {
      const status = Number(response.status);
      recordFailure(url, Number.isFinite(status) && status > 0 ? `HTTP ${status}` : "HTTP error");
      continue;
    }
    const stream = createFmp4AdtsStream({
      maxBytes: Math.max(0, downloadCapBytes - totalBytes),
      requireFmp4Header: true
    });
    const body = response.body;
    if (!(body && typeof body.getReader === "function")) {
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        recordFailure(url, getErrorMessage(error));
        continue;
      }
      if (raw.length === 0) {
        recordFailure(url, "空响应");
        continue;
      }
      totalBytes += raw.length;
      for (const seg of stream.push(raw)) {
        if (isAborted()) return;
        yield { segment: seg };
      }
      for (const seg of stream.flush()) {
        if (isAborted()) return;
        yield { segment: seg };
      }
      return;
    }
    const reader = body.getReader();
    let yieldedAny = false;
    let receivedBytes = 0;
    try {
      while (true) {
        if (isAborted()) {
          return;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value && value.length > 0)) continue;
        receivedBytes += value.length;
        totalBytes += value.length;
        for (const seg of stream.push(value)) {
          if (isAborted()) return;
          yieldedAny = true;
          yield { segment: seg };
        }
      }
      if (receivedBytes === 0) {
        recordFailure(url, "空响应");
        continue;
      }
      for (const seg of stream.flush()) {
        if (isAborted()) return;
        yieldedAny = true;
        yield { segment: seg };
      }
      return;
    } catch (error) {
      if (isAborted()) {
        return;
      }
      if (yieldedAny || isNonRetryableAudioError(error)) {
        throw error;
      }
      recordFailure(url, getErrorMessage(error));
      continue;
    } finally {
      try {
        reader.cancel();
      } catch {
      }
    }
  }
  throw new Error(
    failures.length > 0 ? `音频下载失败（${failures.join("；")}）` : "音频下载失败"
  );
}

async function probeSize(url: string): Promise<boolean> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), HEAD_PROBE_TIMEOUT_MS) : null;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "HEAD",
      ...(controller ? { signal: controller.signal } : {})
    });
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
  if (!response.ok) {
    return false;
  }
  const length = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > 0 && length > MAX_AUDIO_BYTES) {
    throw new Error("视频过长");
  }
  return true;
}

async function resampleTo16kMono(audioCtx: AudioContext, audioBytes: Uint8Array): Promise<Float32Array> {
  const targetRate = 16000;
  const decoded = await withTimeout(
    audioCtx.decodeAudioData(bytesToArrayBuffer(audioBytes)),
    ASR_DECODE_TIMEOUT_MS,
    new Error("音频解码超时")
  );
  if (!decoded) {
    throw new Error("音频解码失败：无法解码音频数据");
  }
  const outLength = Math.max(1, Math.round(decoded.duration * targetRate));
  const offline = new OfflineAudioContext(1, outLength, targetRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const mono = (await withTimeout(offline.startRendering(), ASR_DECODE_TIMEOUT_MS, new Error("音频解码超时"))).getChannelData(0);
  if (!(mono.length > 0)) {
    throw new Error("音频解码失败：解码结果为空采样");
  }
  return mono;
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
