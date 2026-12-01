import {
  MAX_AUDIO_BYTES,
  ASR_DECODE_TIMEOUT_MS,
  ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES,
  ASR_DOWNLOAD_LIMIT_MESSAGE,
  ASR_MSG_PROGRESS,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE,
  ASR_MSG_ERROR,
  ASR_MSG_PROBE_RESULT,
  ASR_MSG_STREAM_READY,
  ASR_MSG_STREAM_ACK,
  ASR_STREAM_INIT_ACTION,
  ASR_STREAM_CHUNK_ACTION,
  ASR_STREAM_END_ACTION,
  ASR_STREAM_ERROR_ACTION,
  isAsrFailureKind,
  projectAsrFailureSummary
} from "../asr/protocol.js";
import type {
  AsrDecodePort,
  AsrDecodeSourceMode,
  AsrTriggerMode,
  AsrProbeTask,
  AsrProbeOutcome,
  AsrErrorMessage,
  AsrFailureSummary
} from "../asr/protocol.js";
import { buildChunkPlan, encodeWav } from "../asr/chunker.js";
import { classifyAsrFailure } from "../asr/failure-kind.js";
import { streamWavChunks } from "../asr/stream-chunker.js";
import { createTranscriptionEngine } from "../asr/engine.js";
import { transcribe as transcribeOpenAi } from "../asr/adapters/openai-transcriptions.js";
import { transcribe as transcribeDeepSeek } from "../asr/adapters/deepseek-asr.js";
import {
  isFragmentedMp4,
  createAdtsExtractor,
  parseAudioSpecificConfig,
  parseTrexDefaultSampleSize
} from "../asr/adts.js";
import {
  checkHostPermissionFromOffscreen,
  HOST_INVALID_ORIGIN_HINT,
  HOST_PERMISSION_HINT
} from "../core/host-permissions.js";
import { ASR_CONCURRENCY } from "../shared/offscreen-constants.js";
import { base64ToBytes, concatBytes } from "../shared/bytes.js";
import { getErrorMessage, isRetryableNetworkError, withTimeout } from "../shared/error-helpers.js";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import { logWarn } from "../shared/logging.js";
import { extractMediaHost } from "../bilibili/media-cdn.js";
import { resolveActiveAsrProviderId, type AsrProvider } from "../asr/asr-provider-store.js";

const ASR_ABORT_SENTINEL = Object.freeze({ asrAborted: true });
const HEAD_PROBE_TIMEOUT_MS = 5000;
const MAX_DOWNLOAD_FAILURE_REASONS = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

function summarizeFailure(error: unknown, provider: AsrProvider | null): AsrFailureSummary {
  const errObj = isRecord(error) ? error : null;
  const kind = errObj && isAsrFailureKind(errObj.kind)
    ? errObj.kind
    : classifyAsrFailure({ source: "platform", body: getErrorMessage(error), provider });
  const summary: AsrFailureSummary = { kind };
  const status = errObj ? Number(errObj.status) : NaN;
  if (Number.isFinite(status)) {
    summary.status = status;
  }
  if (errObj && typeof errObj.detail === "string") {
    summary.detail = errObj.detail;
  }
  return summary;
}

const ASR_ADAPTERS = {
  "openai-transcriptions": { adapter: transcribeOpenAi, concurrency: ASR_CONCURRENCY },
  "deepseek-asr": { adapter: transcribeDeepSeek, concurrency: ASR_CONCURRENCY }
};

function getAsrAdapter(type: string) {
  if (type === "openai-transcriptions" || type === "deepseek-asr") {
    return ASR_ADAPTERS[type];
  }
  return undefined;
}

export interface AsrRuntimeConfig {
  asrAutoFallback?: boolean;
  activeAsrProviderId?: string;
  providers?: AsrProvider[];
  activeKey?: string;
  asrLanguage?: string;
}

function parseAsrProviderEntry(raw: unknown): AsrProvider | null {
  if (!isRecord(raw) || typeof raw.id !== "string") return null;
  const type = readStringField(raw, "type") ?? "";
  return {
    id: raw.id,
    presetId: readStringField(raw, "presetId") ?? "",
    name: readStringField(raw, "name") ?? "",
    type,
    baseUrl: readStringField(raw, "baseUrl") ?? "",
    model: readStringField(raw, "model") ?? "",
    supportsTimestamps: type === "deepseek-asr" ? false : raw.supportsTimestamps !== false,
    enabled: raw.enabled !== false,
    ...(typeof raw.apiKey === "string" ? { apiKey: raw.apiKey } : {}),
    ...(typeof raw.language === "string" ? { language: raw.language } : {})
  };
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
        .map((item) => parseAsrProviderEntry(item))
        .filter((item): item is AsrProvider => item !== null)
    : undefined;
  return {
    ok: true,
    config: {
      ...(typeof raw.asrAutoFallback === "boolean" ? { asrAutoFallback: raw.asrAutoFallback } : {}),
      ...(typeof raw.activeAsrProviderId === "string"
        ? { activeAsrProviderId: raw.activeAsrProviderId }
        : {}),
      ...(providers ? { providers } : {}),
      ...(typeof raw.activeKey === "string" ? { activeKey: raw.activeKey } : {}),
      ...(typeof raw.asrLanguage === "string" ? { asrLanguage: raw.asrLanguage } : {})
    }
  };
}

async function requestAsrRuntimeConfig(timeoutMs = 5000): Promise<AsrRuntimeConfig> {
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

export function makeAsrSkipError(cause: unknown, reason = ""): Error & { code: string; reason?: string } {
  const message =
    cause instanceof Error && cause.message
      ? cause.message
      : isRecord(cause) && typeof cause.message === "string" && cause.message
        ? cause.message
        : String(cause || "ASR 配置缺失");
  const error: Error & { code: string; reason?: string } = Object.assign(new Error(message), {
    code: "asr-skip",
    ...(reason ? { reason } : {})
  });
  return error;
}

export function resolveAsrProvider(
  config: AsrRuntimeConfig,
  options: { manual?: boolean } = {}
): AsrProvider {
  if (!options.manual && config.asrAutoFallback === false) {
    throw makeAsrSkipError("ASR 自动回退未开启", "asr-disabled");
  }
  const providers = config.providers || [];
  const activeId = resolveActiveAsrProviderId(providers, config.activeAsrProviderId);
  const activeProvider = providers.find((p) => p.id === activeId);
  if (!activeProvider) {
    throw makeAsrSkipError("没有激活的语音识别平台", "no-asr-config");
  }
  const provider = { ...activeProvider, apiKey: String(config.activeKey || "") };
  provider.language = config.asrLanguage || "auto";
  return provider;
}

export interface AsrTask {
  sourceMode?: AsrDecodeSourceMode;
  trigger?: AsrTriggerMode;
  audioUrl?: string;
  backupUrls?: string[];
}

export type { AsrDecodePort };

export interface CreateAsrDecodeHandlerDeps {
  onTaskTerminal: (port: chrome.runtime.Port) => void;
}

const ASR_PROBE_PROVIDER_ID = "__asr-probe__";

function buildSilentProbeWavBlob(): Blob {
  return encodeWav(new Float32Array(16000), 16000);
}

function parseAsrProbeTask(raw: unknown): AsrProbeTask {
  if (!isRecord(raw)) return {};
  return {
    ...(typeof raw.type === "string" ? { type: raw.type } : {}),
    ...(typeof raw.baseUrl === "string" ? { baseUrl: raw.baseUrl } : {}),
    ...(typeof raw.model === "string" ? { model: raw.model } : {}),
    ...(typeof raw.apiKey === "string" ? { apiKey: raw.apiKey } : {}),
    ...(typeof raw.language === "string" ? { language: raw.language } : {})
  };
}

function parseAsrTask(raw: unknown): AsrTask {
  if (!isRecord(raw)) return {};
  return {
    ...(raw.sourceMode === "stream" || raw.sourceMode === "url" ? { sourceMode: raw.sourceMode } : {}),
    ...(raw.trigger === "auto" || raw.trigger === "manual" ? { trigger: raw.trigger } : {}),
    ...(typeof raw.audioUrl === "string" ? { audioUrl: raw.audioUrl } : {}),
    ...(Array.isArray(raw.backupUrls)
      ? { backupUrls: raw.backupUrls.filter((u): u is string => typeof u === "string") }
      : {})
  };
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

function resolveAsrPermissionFailure(
  permission: { granted: boolean; status: "granted" | "denied" | "invalid-origin" },
  provider: AsrProvider
): { message: string; kind: ReturnType<typeof classifyAsrFailure> } {
  if (permission.status === "invalid-origin") {
    return { message: HOST_INVALID_ORIGIN_HINT, kind: "no-asr-config" };
  }
  return {
    message: HOST_PERMISSION_HINT,
    kind: classifyAsrFailure({
      source: "platform",
      body: HOST_PERMISSION_HINT,
      provider
    })
  };
}

export function createAsrProbeHandler({ onTaskTerminal }: CreateAsrDecodeHandlerDeps) {
  return async function handleAsrProbeTask(rawTask: unknown, port: AsrDecodePort): Promise<void> {
    const task = parseAsrProbeTask(rawTask);
    const reply = (payload: AsrProbeOutcome): void => {
      safePostMessage(port, { type: ASR_MSG_PROBE_RESULT, ...payload });
      onTaskTerminal(port);
    };
    try {
      const type = String(task.type || "").trim();
      const adapterEntry = getAsrAdapter(type);
      if (!adapterEntry) {
        reply({ ok: false, error: "暂不支持的平台类型：" + type });
        return;
      }
      const baseUrl = String(task.baseUrl || "").trim();
      if (!baseUrl) {
        reply({ ok: false, error: "请填写 baseUrl" });
        return;
      }
      const model = String(task.model || "").trim();
      if (type !== "deepseek-asr" && !model) {
        reply({ ok: false, error: "请填写模型名" });
        return;
      }
      const provider: AsrProvider = {
        id: ASR_PROBE_PROVIDER_ID,
        presetId: type === "deepseek-asr" ? "deepseek-asr" : "probe",
        name: "probe",
        type,
        baseUrl,
        model: type === "deepseek-asr" ? "" : model,
        supportsTimestamps: type !== "deepseek-asr",
        enabled: true,
        apiKey: String(task.apiKey || "").trim(),
        language: String(task.language || "auto")
      };
      const probePermission = await checkHostPermissionFromOffscreen(provider.baseUrl);
      if (!probePermission.granted) {
        const failure = resolveAsrPermissionFailure(probePermission, provider);
        reply({ ok: false, error: failure.message, kind: failure.kind });
        return;
      }
      await adapterEntry.adapter({ wavBlob: buildSilentProbeWavBlob(), provider });
      reply({ ok: true });
    } catch (error) {
      const errObj = isRecord(error) ? error : null;
      const status = errObj ? Number(errObj.status) : NaN;
      reply({
        ok: false,
        error: getErrorMessage(error),
        ...(errObj && isAsrFailureKind(errObj.kind) ? { kind: errObj.kind } : {}),
        ...(Number.isFinite(status) ? { status } : {})
      });
    }
  };
}

export function createAsrDecodeHandler({ onTaskTerminal }: CreateAsrDecodeHandlerDeps) {
  return async function handleAsrDecodeTask(rawTask: unknown, port: AsrDecodePort): Promise<void> {
    const task = parseAsrTask(rawTask);
    let aborted = false;
    const abortState: { fatal: boolean; failure: AsrFailureSummary | null } = {
      fatal: false,
      failure: null
    };
    let providerRef: AsrProvider | null = null;
    let skippedSegments = 0;
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      aborted = true;
      onTaskTerminal(port);
    });
    try {
      const sourceMode: AsrDecodeSourceMode = task.sourceMode === "stream" ? "stream" : "url";
      const manual = task.trigger === "manual";
      const audioUrl = String(task.audioUrl || "").trim();
      if (sourceMode === "url" && !audioUrl) {
        throw new Error("asr-decode 任务参数不完整");
      }

      let provider: AsrProvider;
      try {
        provider = resolveAsrProvider(await requestAsrRuntimeConfig(), { manual });
        providerRef = provider;
      } catch (error) {
        if (isRecord(error) && error.code === "asr-skip") {
          throw error;
        }
        logWarn("[BILISCRIPT] get-asr-runtime-config failed, skipping asr task", {
          error: getErrorMessage(error)
        });
        throw makeAsrSkipError(error);
      }

      const decodePermission = await checkHostPermissionFromOffscreen(provider.baseUrl);
      if (!decodePermission.granted) {
        const failure = resolveAsrPermissionFailure(decodePermission, provider);
        throw Object.assign(new Error(failure.message), { kind: failure.kind });
      }

      const adapterEntry = getAsrAdapter(provider.type);
      if (!adapterEntry) {
        throw new Error("暂不支持的平台类型：" + provider.type);
      }
      const chunkSeconds = buildChunkPlan(provider.type).chunkSeconds;

      const engine = createTranscriptionEngine({
        transcribe: async (chunk, { onProgress }) => {
          try {
            return await adapterEntry.adapter({
              wavBlob: chunk.wavBlob,
              startSec: chunk.startSec,
              durationSec: chunk.durationSec,
              provider,
              onProgress
            });
          } catch (error) {
            if (!aborted && !isRetryableNetworkError(error)) {
              abortState.fatal = true;
              abortState.failure = summarizeFailure(error, provider);
            }
            throw error;
          }
        },
        isAborted: () => aborted || abortState.fatal,
        concurrency: adapterEntry.concurrency,
        onChunkResult: (chunk, result) => {
          const { durationSec, ...adapterResult } = result;
          port.postMessage({
            type: ASR_MSG_CHUNK_RESULT,
            index: chunk.index,
            startSec: chunk.startSec,
            durationSec,
            overlapLeadSec: chunk.overlapLeadSec ?? 0,
            result: adapterResult
          });
        },
        onProgress: (text) => {
          safePostMessage(port, { type: ASR_MSG_PROGRESS, text });
        }
      });

      const source =
        sourceMode === "stream"
          ? streamPushedAudioSegments(port, () => aborted || abortState.fatal)
          : streamAudioSegments([audioUrl, ...(task.backupUrls || [])], () => aborted);
      const first = await source.next();
      if (first.done) {
        return;
      }
      const firstSegment = first.value.segment;

      const AudioCtor = resolveAudioContextCtor();
      if (!AudioCtor) {
        throw new Error("当前环境没有 AudioContext，无法解码");
      }
      const audioCtx = new AudioCtor();
      try {
        const stop = () => {
          if (aborted || abortState.fatal) throw ASR_ABORT_SENTINEL;
        };
        async function* segmentSource(): AsyncGenerator<Uint8Array, void, unknown> {
          yield firstSegment;
          for await (const item of source) {
            if (aborted) return;
            yield item.segment;
          }
        }
        const stream = await streamWavChunks(segmentSource(), {
          chunkSeconds,
          decodeSegment: (seg) => {
            stop();
            if (!(seg instanceof Uint8Array)) {
              throw new Error("无法识别的音频数据格式");
            }
            return resampleTo16kMono(audioCtx, seg);
          },
          onChunk: (chunk) => {
            stop();
            return engine.push(chunk);
          },
          decodeRetries: 1,
          skipFailedSegments: true,
          isAbortError: (error) => error === ASR_ABORT_SENTINEL
        });
        skippedSegments = stream.skippedSegments;
      } finally {
        audioCtx.close();
      }
      if (aborted) return;

      const summary = await engine.close();
      if (aborted) return;
      if (!(summary.acceptedChunks > 0)) {
        throw new Error("音频切片为空，无法转写");
      }
      const failedSummary = summary.representativeFailure
        ? summarizeFailure(summary.representativeFailure.error, provider)
        : null;
      port.postMessage({
        type: ASR_MSG_DONE,
        totalChunks: summary.acceptedChunks,
        skippedSegments,
        failedChunks: summary.failedChunks,
        ...projectAsrFailureSummary(failedSummary)
      });
      onTaskTerminal(port);
    } catch (e) {
      if (aborted) {
        return;
      }
      if (abortState.fatal) {
        safePostMessage(port, {
          type: ASR_MSG_DONE,
          totalChunks: 0,
          skippedSegments,
          failedChunks: 1,
          ...projectAsrFailureSummary(abortState.failure)
        });
        onTaskTerminal(port);
        return;
      }
      const errObj = isRecord(e) ? e : null;
      const errorMessage =
        e instanceof Error && e.message
          ? e.message
          : errObj && typeof errObj.message === "string" && errObj.message
            ? errObj.message
            : String(e);
      const code = errObj && typeof errObj.code === "string" && errObj.code ? errObj.code : undefined;
      const reason =
        errObj && typeof errObj.reason === "string" && errObj.reason ? errObj.reason : undefined;
      const payload: AsrErrorMessage = {
        type: ASR_MSG_ERROR,
        error: errorMessage,
        ...(code ? { code } : {}),
        ...(reason ? { reason } : {}),
        ...(code !== "asr-skip"
          ? {
              kind:
                errObj && isAsrFailureKind(errObj.kind)
                  ? errObj.kind
                  : classifyAsrFailure({
                      source: "media",
                      body: getErrorMessage(e),
                      provider: providerRef
                    })
            }
          : {})
      };
      safePostMessage(port, payload);
      onTaskTerminal(port);
    }
  };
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

  let totalBytes = 0;
  let extractor: ReturnType<typeof createAdtsExtractor> | null = null;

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
          if (!extractor) {
            throw new Error("音频解码失败：未收到有效的 fMP4 音轨数据");
          }
          for (const seg of extractor.flush()) {
            if (isAborted()) return;
            yield { segment: seg };
          }
          if (extractor.frameCount === 0) {
            throw new Error("音频解码失败：无法从 fMP4 提取音帧");
          }
          return;
        }
        case "init": {
          if (item.bytes.length === 0) {
            continue;
          }
          totalBytes += item.bytes.length;
          if (totalBytes > downloadCapBytes) {
            throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
          }
          const asc = parseAudioSpecificConfig(item.bytes) || {};
          const defaultSampleSize = parseTrexDefaultSampleSize(item.bytes);
          extractor = createAdtsExtractor({
            ...asc,
            defaultSampleSize,
            moofsPerSegment: STREAM_MOOFS_PER_SEGMENT
          });
          for (const seg of extractor.push(item.bytes)) {
            if (isAborted()) return;
            yield { segment: seg };
          }
          break;
        }
        case "chunk": {
          if (item.bytes.length === 0) {
            safePostMessage(port, { type: ASR_MSG_STREAM_ACK, seq: item.seq });
            continue;
          }
          totalBytes += item.bytes.length;
          if (totalBytes > downloadCapBytes) {
            throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
          }
          if (!extractor) {
            const asc = parseAudioSpecificConfig(item.bytes) || {};
            const defaultSampleSize = parseTrexDefaultSampleSize(item.bytes);
            extractor = createAdtsExtractor({
              ...asc,
              defaultSampleSize,
              moofsPerSegment: STREAM_MOOFS_PER_SEGMENT
            });
          }
          for (const seg of extractor.push(item.bytes)) {
            if (isAborted()) return;
            yield { segment: seg };
          }
          safePostMessage(port, { type: ASR_MSG_STREAM_ACK, seq: item.seq });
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
  const HEAD_PROBE_LIMIT = 1 << 22;
  let headDone = false;
  let totalBytes = 0;
  const failures: string[] = [];
  const overDownloadCap = (): boolean => totalBytes > downloadCapBytes;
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
      if (overDownloadCap()) {
        throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
      }
      if (isFragmentedMp4(raw)) {
        const extractor = createAdtsExtractor(parseAudioSpecificConfig(raw) || {});
        for (const seg of extractor.push(raw)) yield { segment: seg };
        for (const seg of extractor.flush()) yield { segment: seg };
        if (extractor.frameCount === 0) {
          throw new Error("音频解码失败：无法从 fMP4 提取音帧");
        }
      } else {
        throw new Error("音频解码失败：仅支持 fMP4 音轨");
      }
      return;
    }
    const reader = body.getReader();
    let yieldedAny = false;
    try {
      type AdtsExtractor = ReturnType<typeof createAdtsExtractor>;
      type Fmp4StreamState =
        | { kind: "probing"; head: Uint8Array | null }
        | { kind: "streaming"; extractor: AdtsExtractor };

      const initExtractor = (headBytes: Uint8Array): AdtsExtractor => {
        if (!isFragmentedMp4(headBytes)) {
          throw new Error("音频解码失败：仅支持 fMP4 音轨");
        }
        return createAdtsExtractor(parseAudioSpecificConfig(headBytes) || {});
      };

      let state: Fmp4StreamState = { kind: "probing", head: null };
      while (true) {
        if (isAborted()) {
          return;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value && value.length > 0)) continue;
        totalBytes += value.length;
        if (overDownloadCap()) {
          throw new Error(ASR_DOWNLOAD_LIMIT_MESSAGE);
        }
        if (state.kind === "probing") {
          const nextHead: Uint8Array = state.head ? concatBytes(state.head, value) : value;
          if (nextHead.length >= HEAD_PROBE_LIMIT) {
            const extractor = initExtractor(nextHead);
            state = { kind: "streaming", extractor };
            for (const seg of extractor.push(nextHead)) {
              yieldedAny = true;
              yield { segment: seg };
            }
          } else {
            state = { kind: "probing", head: nextHead };
          }
        } else {
          for (const seg of state.extractor.push(value)) {
            yieldedAny = true;
            yield { segment: seg };
          }
        }
      }
      let extractor: AdtsExtractor;
      if (state.kind === "probing") {
        if (!state.head) {
          recordFailure(url, "空响应");
          continue;
        }
        extractor = initExtractor(state.head);
        for (const seg of extractor.push(state.head)) {
          yieldedAny = true;
          yield { segment: seg };
        }
      } else {
        extractor = state.extractor;
      }
      for (const seg of extractor.flush()) {
        yieldedAny = true;
        yield { segment: seg };
      }
      if (extractor.frameCount === 0) {
        throw new Error("音频解码失败：无法从 fMP4 提取音帧");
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
