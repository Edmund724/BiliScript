import {
  MAX_AUDIO_BYTES,
  ASR_DECODE_TIMEOUT_MS,
  ASR_MAX_CUMULATIVE_DOWNLOAD_BYTES,
  ASR_DOWNLOAD_LIMIT_MESSAGE,
  ASR_MSG_PROGRESS,
  ASR_MSG_CHUNK_PLAN,
  ASR_MSG_CHUNK_QUEUED,
  ASR_MSG_SLICING_DONE,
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
  formatFailedChunkRanges,
  isAsrFailureKind,
  normalizeAsrVideoMetadata,
  projectAsrFailureSummary
} from "../asr/protocol.js";
import type {
  AsrDecodePort,
  AsrDecodeSourceMode,
  AsrTriggerMode,
  AsrProbeTask,
  AsrProbeOutcome,
  AsrErrorMessage,
  AsrFailureSummary,
  AsrTranscribeArgs,
  AsrVideoMetadata,
  TranscriptionResult
} from "../asr/protocol.js";
import { buildChunkPlan, encodeWav, streamWavChunks } from "../asr/chunker.js";
import { classifyAsrFailure } from "../asr/failure-kind.js";
import {
  createTranscriptionEngine,
  VAD_CLOUD_CONCURRENCY,
  VAD_CLOUD_REQUEST_INTERVAL_MS,
  VAD_CLOUD_RETRIES
} from "../asr/engine.js";
import { createEnergyVadScorer, type VadFrameScorer } from "../asr/energy-vad.js";
import {
  isTimestamplessTextResult,
  streamAdaptiveCloudChunks,
  streamVadWavChunks
} from "../asr/vad-pipeline.js";
import type { SileroVadRunner } from "../asr/silero-vad.js";
import { TENCENT_ASR_AUTO_ENGINE, VAD_TIMESTAMP_HINT_LABEL } from "../core/presets.js";
import { transcribe as transcribeOpenAi } from "../asr/adapters/openai-transcriptions.js";
import { transcribe as transcribeDeepSeek } from "../asr/adapters/deepseek-asr.js";
import { transcribeDashScopeParaformer } from "../asr/adapters/dashscope-paraformer.js";
import { transcribeTencentAsr } from "../asr/adapters/tencent-asr.js";
import { decodeTencentCredentials } from "../asr/tencent-credentials.js";
import {
  normalizeTencentFlashExhaustedMonth,
  setTencentFlashExhaustedMonthMemory,
  type TencentFlashQuotaStore
} from "../asr/tencent-flash-quota.js";
import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import { shouldBlockSiliconFlowAutoFallback } from "../asr/siliconflow-billing-guard.js";
import { createFmp4AdtsStream } from "../asr/adts.js";
import {
  checkHostPermissionFromOffscreen,
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  type HostPermissionResult
} from "../core/host-permissions.js";
import { base64ToBytes } from "../shared/bytes.js";
import { getErrorMessage, isRetryableNetworkError, withTimeout } from "../shared/error-helpers.js";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import { logWarn } from "../shared/logging.js";
import { extractMediaHost } from "../bilibili/media-cdn.js";
import {
  isAsrProviderType,
  isKnownTimestamplessAsrModel,
  isTencentAsrProvider,
  normalizeAsrProvider,
  resolveActiveAsrProviderId,
  resolveAsrConcurrency,
  shouldProbeCloudTimestamps,
  type AsrProvider,
  type AsrProviderType
} from "../asr/asr-provider-normalize.js";
import type { OfflineAsrEngine } from "../asr/offline-asr-engine.js";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";

const ASR_ABORT_SENTINEL = Object.freeze({ asrAborted: true });
const HEAD_PROBE_TIMEOUT_MS = 5000;
const MAX_DOWNLOAD_FAILURE_REASONS = 4;
const VAD_MAX_QUEUED_CHUNKS = 16;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

type AsrAdapterFn = (args: AsrTranscribeArgs) => Promise<TranscriptionResult>;

type CloudAsrProviderType = Exclude<AsrProviderType, "builtin-offline">;

const ASR_ADAPTERS: Record<CloudAsrProviderType, AsrAdapterFn> = {
  "openai-transcriptions": transcribeOpenAi,
  "deepseek-asr": transcribeDeepSeek,
  "dashscope-paraformer": transcribeDashScopeParaformer,
  "tencent-asr": transcribeTencentAsr
};

function getAsrAdapter(type: string): AsrAdapterFn | undefined {
  if (isAsrProviderType(type) && type !== "builtin-offline") {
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
  asrSiliconFlowPreBillingDismissed?: boolean;
  asrSiliconFlowPaidConfirmed?: boolean;
  tencentFlashExhaustedMonth?: string;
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
      ...(typeof raw.asrAutoFallback === "boolean" ? { asrAutoFallback: raw.asrAutoFallback } : {}),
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
): AsrProvider & { apiKey: string } {
  if (!options.manual && config.asrAutoFallback === false) {
    throw makeAsrSkipError("ASR 自动回退未开启", "asr-disabled");
  }
  const providers = config.providers || [];
  const activeId = resolveActiveAsrProviderId(providers, config.activeAsrProviderId);
  const activeProvider = providers.find((p) => p.id === activeId);
  if (!activeProvider) {
    throw makeAsrSkipError("没有激活的语音识别平台", "no-asr-config");
  }
  const provider: AsrProvider & { apiKey: string } = {
    ...activeProvider,
    apiKey: String(config.activeKey || ""),
    language: config.asrLanguage || "auto"
  };
  if (shouldBlockSiliconFlowAutoFallback(provider, config)) {
    throw makeAsrSkipError(
      "硅基流动语音转写模型已转为按量计费，已阻止转写",
      "asr-siliconflow-paid-blocked"
    );
  }
  return provider;
}

export interface AsrTask {
  sourceMode?: AsrDecodeSourceMode;
  trigger?: AsrTriggerMode;
  audioUrl?: string;
  backupUrls?: string[];
  videoMeta?: AsrVideoMetadata;
}

export type { AsrDecodePort };

export interface CreateAsrDecodeHandlerDeps {
  onTaskTerminal: (port: AsrDecodePort) => void;
  loadOfflineRuntime?: () => Promise<OffscreenOfflineAsrRuntime>;
  loadSileroVadRunner?: () => Promise<SileroVadRunner>;
}

const ASR_PROBE_PROVIDER_ID = "__asr-probe__";

function formatOfflineSelfTestMessage(threads?: number): string {
  return typeof threads === "number" && threads > 1
    ? `本地自检通过（后端：WASM 多线程 · ${threads} 线程）`
    : "本地自检通过（后端：WASM 单线程）";
}

function buildSilentProbeWavBlob(): Blob {
  return encodeWav(new Float32Array(16000), 16000);
}

function parseAsrProbeTask(raw: unknown): AsrProbeTask {
  if (!isRecord(raw)) return {};
  return {
    ...(typeof raw.presetId === "string" ? { presetId: raw.presetId } : {}),
    ...(typeof raw.type === "string" ? { type: raw.type } : {}),
    ...(typeof raw.baseUrl === "string" ? { baseUrl: raw.baseUrl } : {}),
    ...(typeof raw.model === "string" ? { model: raw.model } : {}),
    ...(typeof raw.apiKey === "string" ? { apiKey: raw.apiKey } : {}),
    ...(typeof raw.language === "string" ? { language: raw.language } : {})
  };
}

function parseAsrTask(raw: unknown): AsrTask {
  if (!isRecord(raw)) return {};
  const videoMeta = normalizeAsrVideoMetadata(raw.videoMeta);
  return {
    ...(raw.sourceMode === "stream" || raw.sourceMode === "url" ? { sourceMode: raw.sourceMode } : {}),
    ...(raw.trigger === "auto" || raw.trigger === "manual" ? { trigger: raw.trigger } : {}),
    ...(typeof raw.audioUrl === "string" ? { audioUrl: raw.audioUrl } : {}),
    ...(Array.isArray(raw.backupUrls)
      ? { backupUrls: raw.backupUrls.filter((u): u is string => typeof u === "string") }
      : {}),
    ...(videoMeta ? { videoMeta } : {})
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
  permission: Extract<HostPermissionResult, { granted: false }>,
  provider: AsrProvider
): { message: string; kind: ReturnType<typeof classifyAsrFailure> } {
  if (permission.status === "ipc-error") {
    return { message: HOST_IPC_ERROR_HINT, kind: "asr-unknown" };
  }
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

const ISOLATED_PROBE_TENCENT_FLASH_QUOTA_STORE: TencentFlashQuotaStore = {
  getExhaustedMonth: async () => "",
  markExhaustedMonth: async () => {}
};

async function checkAsrProviderPermissions(provider: AsrProvider): Promise<HostPermissionResult> {
  const includeTencentFlash = isTencentAsrProvider(provider)
    ? Boolean(decodeTencentCredentials(provider.apiKey).appId)
    : undefined;
  const origins = resolveAsrPermissionOrigins({
    baseUrl: provider.baseUrl,
    presetId: provider.presetId,
    type: provider.type,
    ...(includeTencentFlash !== undefined ? { includeTencentFlash } : {})
  });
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

export function createAsrProbeHandler({
  onTaskTerminal,
  loadOfflineRuntime
}: CreateAsrDecodeHandlerDeps) {
  return async function handleAsrProbeTask(rawTask: unknown, port: AsrDecodePort): Promise<void> {
    const task = parseAsrProbeTask(rawTask);
    const abortController = new AbortController();
    let disconnected = false;
    const onDisconnect = () => {
      consumeRuntimeLastError();
      disconnected = true;
      abortController.abort();
      onTaskTerminal(port);
    };
    port.onDisconnect.addListener(onDisconnect);
    const reply = (payload: AsrProbeOutcome): void => {
      if (disconnected) return;
      safePostMessage(port, { type: ASR_MSG_PROBE_RESULT, ...payload });
      onTaskTerminal(port);
    };
    try {
      const type = String(task.type || "").trim();
      if (
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        type === "builtin-offline"
      ) {
        if (!loadOfflineRuntime) {
          reply({ ok: false, error: "当前浏览器不支持内置离线语音模型" });
          return;
        }
        const runtime = await loadOfflineRuntime();
        if (disconnected) return;
        const modelId = String(task.model || "").trim() || undefined;
        const offlineEngine = runtime.resolveEngine(modelId);
        if (!offlineEngine) {
          reply({ ok: false, error: "未找到可用的离线语音引擎" });
          return;
        }
        const selfTestResult = await offlineEngine.selfTest({
          language: String(task.language || "auto"),
          signal: abortController.signal
        });
        if (disconnected) return;
        runtime.notifyBackendUsed(offlineEngine.modelId, selfTestResult.backend);
        const threads = selfTestResult.threads ?? offlineEngine.getRuntimeInfo?.().threads;
        reply({
          ok: true,
          backend: selfTestResult.backend,
          message: formatOfflineSelfTestMessage(threads)
        });
        return;
      }
      if (!isAsrProviderType(type) || type === "builtin-offline") {
        reply({ ok: false, error: "暂不支持的平台类型：" + type });
        return;
      }
      const adapter = ASR_ADAPTERS[type];
      const baseUrl = String(task.baseUrl || "").trim();
      if (!baseUrl) {
        reply({ ok: false, error: "请填写 baseUrl" });
        return;
      }
      const model =
        String(task.model || "").trim() ||
        (type === "tencent-asr" ? TENCENT_ASR_AUTO_ENGINE : "");
      if (type !== "deepseek-asr" && !model) {
        reply({ ok: false, error: "请填写模型名" });
        return;
      }
      const rawPresetId = String(task.presetId || "").trim();
      const provider: AsrProvider & { apiKey: string } = {
        id: ASR_PROBE_PROVIDER_ID,
        presetId: rawPresetId || (type === "deepseek-asr" ? "deepseek-asr" : "probe"),
        name: "probe",
        type,
        baseUrl,
        model: type === "deepseek-asr" ? "" : model,
        supportsTimestamps: type !== "deepseek-asr",
        enabled: true,
        apiKey: String(task.apiKey || "").trim(),
        language: String(task.language || "auto")
      };
      const probePermission = await checkAsrProviderPermissions(provider);
      if (disconnected) return;
      if (!probePermission.granted) {
        const failure = resolveAsrPermissionFailure(probePermission, provider);
        reply({ ok: false, error: failure.message, kind: failure.kind });
        return;
      }
      if (type === "tencent-asr") {
        setTencentFlashExhaustedMonthMemory(null);
        await transcribeTencentAsr(
          {
            wavBlob: buildSilentProbeWavBlob(),
            provider,
            signal: abortController.signal
          },
          {
            flashQuotaStore: ISOLATED_PROBE_TENCENT_FLASH_QUOTA_STORE
          }
        );
      } else {
        await adapter({
          wavBlob: buildSilentProbeWavBlob(),
          provider,
          signal: abortController.signal
        });
      }
      reply({ ok: true });
    } catch (error) {
      if (disconnected) return;
      const errObj = isRecord(error) ? error : null;
      const status = errObj ? Number(errObj.status) : NaN;
      reply({
        ok: false,
        error: getErrorMessage(error),
        ...(errObj && isAsrFailureKind(errObj.kind) ? { kind: errObj.kind } : {}),
        ...(Number.isFinite(status) ? { status } : {})
      });
    } finally {
      try {
        port.onDisconnect.removeListener(onDisconnect);
      } catch {
      }
    }
  };
}

export function createAsrDecodeHandler({
  onTaskTerminal,
  loadOfflineRuntime,
  loadSileroVadRunner
}: CreateAsrDecodeHandlerDeps) {
  return async function handleAsrDecodeTask(rawTask: unknown, port: AsrDecodePort): Promise<void> {
    const task = parseAsrTask(rawTask);
    let aborted = false;
    const abortController = new AbortController();
    const abortState: { fatal: boolean; failure: AsrFailureSummary | null } = {
      fatal: false,
      failure: null
    };
    let providerRef: AsrProvider | null = null;
    let skippedSegments = 0;
    let settleEarlyProbe: (() => void) | null = null;
    const onDisconnect = () => {
      consumeRuntimeLastError();
      aborted = true;
      abortController.abort();
      settleEarlyProbe?.();
      onTaskTerminal(port);
    };
    port.onDisconnect.addListener(onDisconnect);
    try {
      const sourceMode: AsrDecodeSourceMode = task.sourceMode === "stream" ? "stream" : "url";
      const manual = task.trigger === "manual";
      const audioUrl = String(task.audioUrl || "").trim();
      if (sourceMode === "url" && !audioUrl) {
        throw new Error("asr-decode 任务参数不完整");
      }

      let runtimeConfig: AsrRuntimeConfig;
      let provider: AsrProvider & { apiKey: string };
      try {
        runtimeConfig = await requestAsrRuntimeConfig();
        provider = resolveAsrProvider(runtimeConfig, { manual });
        providerRef = provider;
        if (provider.type === "tencent-asr") {
          setTencentFlashExhaustedMonthMemory(runtimeConfig.tencentFlashExhaustedMonth ?? "");
        }
      } catch (error) {
        if (isRecord(error) && error.code === "asr-skip") {
          throw error;
        }
        logWarn("[BILISCRIPT] get-asr-runtime-config failed, skipping asr task", {
          error: getErrorMessage(error)
        });
        throw makeAsrSkipError(error);
      }

      let offlineEngine: OfflineAsrEngine | null = null;
      let adapter: AsrAdapterFn | undefined;

      if (
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        provider.type === "builtin-offline"
      ) {
        if (!loadOfflineRuntime) {
          throw new Error("当前浏览器不支持内置离线语音转写");
        }
        const runtime = await loadOfflineRuntime();
        offlineEngine = runtime.resolveEngine(provider.model);
        if (!offlineEngine) {
          throw new Error("未找到可用的离线语音引擎");
        }
        const installed = await offlineEngine.isModelInstalled();
        if (!installed) {
          throw Object.assign(new Error("离线语音模型尚未下载，请先在设置页下载模型"), {
            kind: "no-asr-config"
          });
        }
        if (typeof offlineEngine.warmUp === "function") {
          void offlineEngine.warmUp({ signal: abortController.signal }).catch(() => {});
        }
      } else {
        const decodePermission = await checkAsrProviderPermissions(provider);
        if (!decodePermission.granted) {
          const failure = resolveAsrPermissionFailure(decodePermission, provider);
          throw Object.assign(new Error(failure.message), { kind: failure.kind });
        }

        adapter = getAsrAdapter(provider.type);
        if (!adapter) {
          throw new Error("暂不支持的平台类型：" + provider.type);
        }
      }
      const chunkPlan = buildChunkPlan(provider.type);
      const isCloudAsr = !offlineEngine;
      const directVadMode =
        isCloudAsr &&
        (provider.supportsTimestamps === false || isKnownTimestamplessAsrModel(provider));
      const probeVadMode = isCloudAsr && !directVadMode && shouldProbeCloudTimestamps(provider);
      let vadModeActive = directVadMode;

      const createVadScorer = async (): Promise<VadFrameScorer> => {
        if (
          !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
          loadSileroVadRunner
        ) {
          try {
            const runner = await loadSileroVadRunner();
            return await runner.createScorer({ signal: abortController.signal });
          } catch (error) {
            if (aborted || abortState.fatal || abortController.signal.aborted) {
              throw error;
            }
            logWarn("[BILISCRIPT] Silero VAD init failed, falling back to energy VAD", {
              error: getErrorMessage(error)
            });
          }
        }
        return createEnergyVadScorer();
      };

      let chunk0ProbeResolve: ((result: TranscriptionResult | null) => void) | null = null;
      let chunk0ProbeSettled = false;
      let chunk0ProbeResult: TranscriptionResult | null = null;
      const settleChunk0Probe = (result: TranscriptionResult | null): void => {
        if (chunk0ProbeSettled) {
          return;
        }
        chunk0ProbeSettled = true;
        chunk0ProbeResult = result;
        const resolve = chunk0ProbeResolve;
        chunk0ProbeResolve = null;
        resolve?.(result);
      };
      settleEarlyProbe = () => settleChunk0Probe(null);
      const awaitChunk0Probe = (): Promise<TranscriptionResult | null> => {
        if (chunk0ProbeSettled) {
          return Promise.resolve(chunk0ProbeResult);
        }
        return new Promise<TranscriptionResult | null>((resolve) => {
          chunk0ProbeResolve = resolve;
        });
      };

      const baseConcurrency = resolveAsrConcurrency(provider);
      const initialConcurrency = directVadMode
        ? Math.min(baseConcurrency, VAD_CLOUD_CONCURRENCY)
        : baseConcurrency;

      const engine = createTranscriptionEngine({
        transcribe: async (chunk, { onProgress }) => {
          try {
            if (
              !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
              offlineEngine
            ) {
              onProgress();
              if (!chunk.pcm16k) {
                throw new Error("离线音频分片数据缺失");
              }
              const offlineResult = await offlineEngine.transcribeChunk(chunk.pcm16k, {
                ...(provider.language ? { language: provider.language } : {}),
                chunkOffsetSec: 0,
                signal: abortController.signal
              });
              return {
                text: offlineResult.text,
                segments: offlineResult.segments.map((seg) => ({
                  start: seg.from,
                  end: seg.to,
                  text: seg.content
                }))
              };
            }
            if (!adapter) {
              throw new Error("暂不支持的平台类型：" + provider.type);
            }
            const adapterResult = await adapter({
              wavBlob: chunk.wavBlob,
              startSec: chunk.startSec,
              durationSec: chunk.durationSec,
              provider,
              ...(task.videoMeta ? { videoMeta: task.videoMeta } : {}),
              signal: abortController.signal,
              onProgress
            });
            if (chunk.index === 0) {
              settleChunk0Probe(adapterResult);
            }
            return adapterResult;
          } catch (error) {
            if (chunk.index === 0 && (!isRetryableNetworkError(error) || aborted || abortState.fatal)) {
              settleChunk0Probe(null);
            }
            if (!aborted && !abortState.fatal && !isRetryableNetworkError(error)) {
              abortState.fatal = true;
              abortState.failure = summarizeFailure(error, provider);
              abortController.abort();
            }
            throw error;
          }
        },
        isAborted: () => aborted || abortState.fatal,
        concurrency: initialConcurrency,
        ...(directVadMode
          ? {
              requestIntervalMs: VAD_CLOUD_REQUEST_INTERVAL_MS,
              adaptiveRateLimit: true,
              retries: VAD_CLOUD_RETRIES
            }
          : {}),
        ...(!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        offlineEngine
          ? { retries: 0 }
          : {}),
        onRateLimitDowngrade: () => {
          safePostMessage(port, {
            type: ASR_MSG_PROGRESS,
            text: `触发限流，已降级为串行并退避重试（${VAD_TIMESTAMP_HINT_LABEL}）…`
          });
        },
        onChunkError: (chunk) => {
          if (chunk.index === 0) {
            settleChunk0Probe(null);
          }
        },
        onChunkResult: (chunk, result) => {
          const { durationSec, ...rawAdapterResult } = result;
          const useDirectSegmentSpan = vadModeActive && (directVadMode || chunk.index > 0);
          const trimmedText = String(rawAdapterResult.text || "").trim();
          const hasTimestamps =
            (Array.isArray(rawAdapterResult.segments) && rawAdapterResult.segments.length > 0) ||
            (Array.isArray(rawAdapterResult.words) && rawAdapterResult.words.length > 0);
          const adapterResult =
            useDirectSegmentSpan && trimmedText && !hasTimestamps
              ? {
                  ...rawAdapterResult,
                  segments: [{ start: 0, end: durationSec, text: trimmedText }]
                }
              : rawAdapterResult;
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
          const decorated =
            vadModeActive && !text.includes(VAD_TIMESTAMP_HINT_LABEL)
              ? `${VAD_TIMESTAMP_HINT_LABEL} · ${text}`
              : text;
          safePostMessage(port, { type: ASR_MSG_PROGRESS, text: decorated });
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
      safePostMessage(port, {
        type: ASR_MSG_CHUNK_PLAN,
        firstChunkSeconds: chunkPlan.firstChunkSeconds,
        chunkSeconds: chunkPlan.chunkSeconds
      });

      const AudioCtor = resolveAudioContextCtor();
      if (!AudioCtor) {
        throw new Error("当前环境没有 AudioContext，无法解码");
      }
      const audioCtx = new AudioCtor();
      let totalDecodedDurationSec = 0;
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
        const decodeSeg = (seg: unknown): Promise<Float32Array> => {
          stop();
          if (!(seg instanceof Uint8Array)) {
            throw new Error("无法识别的音频数据格式");
          }
          return resampleTo16kMono(audioCtx, seg);
        };
        const enqueueChunk = (chunk: {
          index: number;
          startSec: number;
          durationSec: number;
          overlapLeadSec?: number;
          wavBlob: Blob;
          pcm16k?: Float32Array;
        }): boolean => {
          stop();
          const accepted = engine.push(chunk);
          if (accepted) {
            safePostMessage(port, {
              type: ASR_MSG_CHUNK_QUEUED,
              index: chunk.index,
              startSec: chunk.startSec,
              durationSec: chunk.durationSec,
              overlapLeadSec: chunk.overlapLeadSec ?? 0
            });
          }
          return accepted;
        };

        const enqueueVadChunk = async (chunk: {
          index: number;
          startSec: number;
          durationSec: number;
          overlapLeadSec?: number;
          wavBlob: Blob;
          pcm16k?: Float32Array;
        }): Promise<boolean> => {
          stop();
          const hasSlot = await engine.waitForQueueSlot({
            maxQueued: VAD_MAX_QUEUED_CHUNKS,
            signal: abortController.signal
          });
          stop();
          if (!hasSlot) {
            return false;
          }
          return enqueueChunk(chunk);
        };

        let totalSlicedChunks = 0;
        if (directVadMode) {
          safePostMessage(port, {
            type: ASR_MSG_PROGRESS,
            text: `正在进行语音切片（${VAD_TIMESTAMP_HINT_LABEL}）…`
          });
          const vadStream = await streamVadWavChunks(segmentSource(), {
            createScorer: createVadScorer,
            decodeSegment: decodeSeg,
            onChunk: enqueueVadChunk,
            decodeRetries: 1,
            skipFailedSegments: true,
            isAbortError: (error) => error === ASR_ABORT_SENTINEL
          });
          skippedSegments = vadStream.skippedSegments;
          totalSlicedChunks = vadStream.totalChunks;
          totalDecodedDurationSec = vadStream.totalDurationSec;
        } else if (probeVadMode && chunkPlan.chunkSeconds > 0) {
          const adaptiveStream = await streamAdaptiveCloudChunks(segmentSource(), {
            chunkSeconds: chunkPlan.chunkSeconds,
            firstChunkSeconds: chunkPlan.firstChunkSeconds,
            createScorer: createVadScorer,
            decodeSegment: decodeSeg,
            onChunk: (chunk) => (vadModeActive ? enqueueVadChunk(chunk) : enqueueChunk(chunk)),
            onFirstChunkProbe: async () => {
              const firstResult = await awaitChunk0Probe();
              if (aborted || abortState.fatal) {
                return false;
              }
              if (!isTimestamplessTextResult(firstResult)) {
                return false;
              }
              vadModeActive = true;
              engine.setAdaptiveMode({
                concurrency: Math.min(baseConcurrency, VAD_CLOUD_CONCURRENCY),
                requestIntervalMs: VAD_CLOUD_REQUEST_INTERVAL_MS,
                adaptiveRateLimit: true,
                retries: VAD_CLOUD_RETRIES
              });
              safePostMessage(port, {
                type: ASR_MSG_PROGRESS,
                text: `已切换 ${VAD_TIMESTAMP_HINT_LABEL}…`
              });
              return true;
            },
            decodeRetries: 1,
            skipFailedSegments: true,
            isAbortError: (error) => error === ASR_ABORT_SENTINEL
          });
          skippedSegments = adaptiveStream.skippedSegments;
          totalSlicedChunks = adaptiveStream.totalChunks;
          totalDecodedDurationSec = adaptiveStream.totalDurationSec;
        } else {
          const stream = await streamWavChunks(segmentSource(), {
            chunkSeconds: chunkPlan.chunkSeconds,
            firstChunkSeconds: chunkPlan.firstChunkSeconds,
            ...(!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
            offlineEngine
              ? { skipWavEncode: true }
              : {}),
            decodeSegment: decodeSeg,
            onChunk: enqueueChunk,
            decodeRetries: 1,
            skipFailedSegments: true,
            isAbortError: (error) => error === ASR_ABORT_SENTINEL
          });
          skippedSegments = stream.skippedSegments;
          totalSlicedChunks = stream.totalChunks;
          totalDecodedDurationSec = stream.totalDurationSec;
        }

        if (!aborted && !abortState.fatal) {
          safePostMessage(port, {
            type: ASR_MSG_SLICING_DONE,
            totalChunks: totalSlicedChunks
          });
        }
      } finally {
        settleChunk0Probe(null);
        audioCtx.close();
      }
      if (aborted) return;

      const summary = await engine.close();
      if (aborted) return;
      if (!(summary.acceptedChunks > 0)) {
        if (vadModeActive && totalDecodedDurationSec > 0) {
          port.postMessage({
            type: ASR_MSG_DONE,
            totalChunks: 0,
            skippedSegments,
            failedChunks: 0
          });
          onTaskTerminal(port);
          return;
        }
        throw new Error("音频切片为空，无法转写");
      }
      const failedSummary = summary.representativeFailure
        ? summarizeFailure(summary.representativeFailure.error, provider)
        : null;
      if (failedSummary && summary.failures.length > 0) {
        const failedRanges = formatFailedChunkRanges(summary.failures.map((f) => f.chunk));
        if (failedRanges.length > 0) {
          failedSummary.failedRanges = failedRanges;
        }
      }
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
    } finally {
      try {
        port.onDisconnect.removeListener(onDisconnect);
      } catch {
      }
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
