import { bridgeAsrConfigHash, bridgeAsrConfigKey } from "../agent-bridge/asr-config.js";
import {
  ASR_MSG_PROGRESS,
  ASR_MSG_CHUNK_PLAN,
  ASR_MSG_CHUNK_QUEUED,
  ASR_MSG_SLICING_DONE,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_DONE,
  ASR_MSG_ERROR,
  ASR_MSG_PROBE_RESULT,
  formatFailedChunkRanges,
  isAsrFailureKind,
  normalizeAsrVideoMetadata,
  parseAsrRetryChunks,
  projectAsrFailureSummary
} from "../asr/protocol.js";
import type {
  AsrDecodePort,
  AsrDecodeSourceMode,
  AsrRetryChunk,
  AsrTriggerMode,
  AsrProbeTask,
  AsrProbeOutcome,
  AsrErrorMessage,
  AsrFailureSummary,
  AsrTranscribeArgs,
  AsrVideoMetadata,
  TranscriptionResult
} from "../asr/protocol.js";
import { buildChunkPlan, encodeWav } from "@biliscript/core/asr/chunker";
import { classifyAsrFailure } from "@biliscript/core/asr/failure-kind";
import { alignVadTranscript } from "@biliscript/core/asr/pipeline";
import {
  createTranscriptionEngine,
  resolveVadCloudScheduling,
  VAD_MAX_QUEUED_CHUNKS
} from "@biliscript/core/asr/engine";
import { createEnergyVadScorer, type VadFrameScorer } from "@biliscript/core/asr/energy-vad";
import {
  isTimestamplessTextResult,
  streamAsrAudioChunks,
  type WavChunk
} from "@biliscript/core/asr/vad-pipeline";
import type { SileroVadRunner } from "../asr/silero-vad.js";
import { TENCENT_ASR_AUTO_ENGINE, VAD_TIMESTAMP_HINT_LABEL } from "@biliscript/core/settings/presets";
import type { AsrAutoFallbackMode } from "@biliscript/core/settings/defaults";
import {
  shouldAutoTranscribeOnDemand,
  shouldAutoTranscribeOnVideoOpen
} from "@biliscript/core/settings/validators";
import { setTencentFlashExhaustedMonthMemory } from "../asr/tencent-flash-quota.js";
import { shouldBlockSiliconFlowAutoFallback } from "@biliscript/core/asr/siliconflow-billing-guard";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  type HostPermissionResult
} from "../core/host-permissions.js";
import { getErrorMessage, isRetryableNetworkError } from "@biliscript/core/shared/error-helpers";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  isAsrProviderType,
  isKnownTimestamplessAsrModel,
  isSiliconFlowSenseVoice,
  resolveActiveAsrProviderId,
  resolveAsrConcurrency,
  shouldProbeCloudTimestamps,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import type { OfflineAsrEngine } from "../asr/offline-asr-engine.js";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";
import { resolveStreamingProbeTarget } from "../asr/streaming-target.js";
import { testStreamingTargetConnection } from "../asr/streaming-probe.js";
import { createChunkRecovery, type AsrChunkRecovery } from "./asr-chunk-recovery.js";

export type { AsrChunkRecovery } from "./asr-chunk-recovery.js";

const ASR_ABORT_SENTINEL = Object.freeze({ asrAborted: true });
const ASR_PROBE_PROVIDER_ID = "__asr-probe__";

export type AsrAdapterFn = (args: AsrTranscribeArgs) => Promise<TranscriptionResult>;

export interface AsrRuntimeConfig {
  asrAutoFallback?: AsrAutoFallbackMode | boolean;
  activeAsrProviderId?: string;
  providers?: AsrProvider[];
  activeKey?: string;
  asrLanguage?: string;
  asrSiliconFlowPreBillingDismissed?: boolean;
  asrSiliconFlowPaidConfirmed?: boolean;
  tencentFlashExhaustedMonth?: string;
}

export type AsrAudioSourceRequest =
  | { readonly kind: "stream"; readonly port: AsrDecodePort }
  | { readonly kind: "url"; readonly urls: readonly string[] };

export interface AsrAudioDecoder {
  decode(bytes: Uint8Array): Promise<Float32Array>;
  close(): void;
}

export interface AsrProbeSessionPorts {
  readonly onTaskTerminal: (port: AsrDecodePort) => void;
  readonly checkPermissions: (provider: AsrProvider) => Promise<HostPermissionResult>;
  readonly resolveAdapter: (
    type: string,
    options?: { isolatedProbe?: boolean }
  ) => AsrAdapterFn | undefined;
  readonly loadOfflineRuntime?: () => Promise<OffscreenOfflineAsrRuntime>;
}

export interface AsrSessionPorts extends AsrProbeSessionPorts {
  readonly recovery?: AsrChunkRecovery;
  readonly loadRuntimeConfig: () => Promise<AsrRuntimeConfig>;
  readonly openAudioSource: (
    request: AsrAudioSourceRequest,
    isAborted: () => boolean
  ) => AsyncIterableIterator<{ segment: Uint8Array }>;
  readonly createAudioDecoder: () => AsrAudioDecoder;
  readonly loadSileroVadRunner?: () => Promise<SileroVadRunner>;
}

export interface AsrTask {
  recoveryId?: string;
  retryChunks?: AsrRetryChunk[];
  sourceMode?: AsrDecodeSourceMode;
  trigger?: AsrTriggerMode;
  audioUrl?: string;
  backupUrls?: string[];
  videoMeta?: AsrVideoMetadata;
}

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
  options: { manual?: boolean; trigger?: AsrTriggerMode } = {}
): AsrProvider & { apiKey: string } {
  const trigger: AsrTriggerMode = options.trigger ?? (options.manual ? "manual" : "auto");
  if (trigger === "auto" && !shouldAutoTranscribeOnVideoOpen(config.asrAutoFallback)) {
    throw makeAsrSkipError("ASR 自动回退未开启", "asr-disabled");
  }
  if (trigger === "on-demand" && !shouldAutoTranscribeOnDemand(config.asrAutoFallback)) {
    throw makeAsrSkipError("ASR 自动回退未开启", "asr-disabled");
  }
  const providers = config.providers || [];
  const activeId = resolveActiveAsrProviderId(providers, config.activeAsrProviderId);
  const activeProvider = providers.find((p) => p.id === activeId);
  if (!activeProvider) {
    throw makeAsrSkipError("没有激活的语音识别平台", "no-asr-config");
  }
  if (activeProvider.type === "custom-streaming") {
    throw makeAsrSkipError("自定义流式端点仅支持直播字幕，不能用于批量转写", "no-asr-config");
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
    ...(typeof raw.language === "string" ? { language: raw.language } : {}),
    ...(raw.streaming === true ? { streaming: true } : {}),
    ...(typeof raw.streamingUrl === "string" ? { streamingUrl: raw.streamingUrl } : {}),
    ...(typeof raw.streamingModel === "string" ? { streamingModel: raw.streamingModel } : {}),
    ...(typeof raw.streamingLanguage === "string" ? { streamingLanguage: raw.streamingLanguage } : {}),
    ...(typeof raw.streamingProtocol === "string" ? { streamingProtocol: raw.streamingProtocol } : {})
  };
}

export function createAsrProbeSession(ports: AsrProbeSessionPorts) {
  const { onTaskTerminal, loadOfflineRuntime } = ports;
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
      if (type === "builtin-offline") {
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
      if (task.streaming === true) {
        const resolved = resolveStreamingProbeTarget(task);
        if (!resolved.ok) {
          reply({ ok: false, error: resolved.error });
          return;
        }
        const target = resolved.target;
        const probeProvider: AsrProvider & { apiKey: string } = {
          id: ASR_PROBE_PROVIDER_ID,
          presetId: target.presetId,
          name: "probe",
          type: target.type,
          baseUrl: String(task.baseUrl || "").trim(),
          model: String(task.model || "").trim(),
          supportsTimestamps: true,
          enabled: true,
          apiKey: String(task.apiKey || "").trim(),
          streamingUrl: target.streamingUrl,
          streamingModel: target.streamingModel,
          streamingLanguage: target.streamingLanguage,
          streamingProtocol: target.streamingProtocol,
          supportsBatch: true,
          supportsStreaming: true
        };
        const probePermission = await ports.checkPermissions(probeProvider);
        if (disconnected) return;
        if (!probePermission.granted) {
          const failure = resolveAsrPermissionFailure(probePermission, probeProvider);
          reply({ ok: false, error: failure.message, kind: failure.kind });
          return;
        }
        const result = await testStreamingTargetConnection(target, abortController.signal);
        if (disconnected) return;
        reply(result);
        return;
      }
      if (!isAsrProviderType(type) || type === "builtin-offline") {
        reply({ ok: false, error: "暂不支持的平台类型：" + type });
        return;
      }
      const adapter = ports.resolveAdapter(type, { isolatedProbe: true });
      if (!adapter) {
        reply({ ok: false, error: "暂不支持的平台类型：" + type });
        return;
      }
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
      const probePermission = await ports.checkPermissions(provider);
      if (disconnected) return;
      if (!probePermission.granted) {
        const failure = resolveAsrPermissionFailure(probePermission, provider);
        reply({ ok: false, error: failure.message, kind: failure.kind });
        return;
      }
      await adapter({
        wavBlob: buildSilentProbeWavBlob(),
        provider,
        signal: abortController.signal
      });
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

function parseAsrTask(raw: unknown): AsrTask {
  if (!isRecord(raw)) return {};
  const recoveryId = typeof raw.recoveryId === "string" ? raw.recoveryId.trim() : "";
  if ("recoveryId" in raw && !recoveryId) throw new Error("转写任务编号无效，请重新打开文摘。");
  const videoMeta = normalizeAsrVideoMetadata(raw.videoMeta);
  const retryChunks = parseAsrRetryChunks(raw.retryChunks);
  if ("retryChunks" in raw && !retryChunks) {
    throw new Error("转写重试片段无效，请重新抓取字幕。");
  }
  return {
    ...(recoveryId ? { recoveryId } : {}),
    ...(retryChunks ? { retryChunks } : {}),
    ...(raw.sourceMode === "stream" || raw.sourceMode === "url" ? { sourceMode: raw.sourceMode } : {}),
    ...(raw.trigger === "auto" || raw.trigger === "on-demand" || raw.trigger === "manual"
      ? { trigger: raw.trigger }
      : {}),
    ...(typeof raw.audioUrl === "string" ? { audioUrl: raw.audioUrl } : {}),
    ...(Array.isArray(raw.backupUrls)
      ? { backupUrls: raw.backupUrls.filter((u): u is string => typeof u === "string") }
      : {}),
    ...(videoMeta ? { videoMeta } : {})
  };
}

function createChunk0ProbeLatch() {
  let settled = false;
  let settledResult: TranscriptionResult | null = null;
  let pendingResolve: ((result: TranscriptionResult | null) => void) | null = null;
  return {
    settle(result: TranscriptionResult | null): void {
      if (settled) {
        return;
      }
      settled = true;
      settledResult = result;
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve?.(result);
    },
    wait(): Promise<TranscriptionResult | null> {
      if (settled) {
        return Promise.resolve(settledResult);
      }
      return new Promise<TranscriptionResult | null>((resolve) => {
        pendingResolve = resolve;
      });
    }
  };
}

async function yieldForVad(channel: MessageChannel, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>(resolve => {
    const resume = () => {
      channel.port1.onmessage = null;
      signal.removeEventListener("abort", resume);
      resolve();
    };
    signal.addEventListener("abort", resume);
    channel.port1.onmessage = resume;
    channel.port2.postMessage(null);
  });
  signal.throwIfAborted();
}

export function createAsrDecodeSession(ports: AsrSessionPorts) {
  const { onTaskTerminal, loadOfflineRuntime, loadSileroVadRunner } = ports;
  return async function handleAsrDecodeTask(rawTask: unknown, port: AsrDecodePort, expectedConfigHash?: string): Promise<void> {
    let aborted = false;
    let retries = 0;
    let retryCode: AsrFailureSummary["kind"] | number | undefined;
    const abortController = new AbortController();
    const abortState: { fatal: boolean; failure: AsrFailureSummary | null } = {
      fatal: false,
      failure: null
    };
    let providerRef: AsrProvider | null = null;
    let skippedSegments = 0;
    const chunk0Probe = createChunk0ProbeLatch();
    const onDisconnect = () => {
      consumeRuntimeLastError();
      aborted = true;
      abortController.abort();
      chunk0Probe.settle(null);
      onTaskTerminal(port);
    };
    port.onDisconnect.addListener(onDisconnect);
    try {
      const task = parseAsrTask(rawTask);
      const sourceMode: AsrDecodeSourceMode = task.sourceMode === "stream" ? "stream" : "url";
      const trigger: AsrTriggerMode = task.trigger ?? "auto";
      const audioUrl = String(task.audioUrl || "").trim();
      if (sourceMode === "url" && !audioUrl) {
        throw new Error("asr-decode 任务参数不完整");
      }

      let runtimeConfig: AsrRuntimeConfig;
      let provider: AsrProvider & { apiKey: string };
      try {
        runtimeConfig = await ports.loadRuntimeConfig();
        provider = resolveAsrProvider(runtimeConfig, { trigger });
        if (expectedConfigHash !== undefined &&
            await bridgeAsrConfigHash(bridgeAsrConfigKey(provider, provider.language)) !== expectedConfigHash) {
          throw makeAsrSkipError("语音转写配置已变化，已停止本次转写，请确认配置后再试。", "asr-config-changed");
        }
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

      if (provider.type === "builtin-offline") {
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
        const decodePermission = await ports.checkPermissions(provider);
        if (!decodePermission.granted) {
          const failure = resolveAsrPermissionFailure(decodePermission, provider);
          throw Object.assign(new Error(failure.message), { kind: failure.kind });
        }

        adapter = ports.resolveAdapter(provider.type);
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
        if (loadSileroVadRunner) {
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

      const baseConcurrency = resolveAsrConcurrency(provider);
      const isBcut = provider.type === "bcut-asr";
      const senseVoice = isSiliconFlowSenseVoice(provider);
      const vadScheduling = resolveVadCloudScheduling(provider);
      const recovery = task.recoveryId
        ? await createChunkRecovery(task.recoveryId, ports.recovery, provider, task.videoMeta)
        : null;

      const engine = createTranscriptionEngine({
        onRetry: error => {
          retries += 1;
          const { status, kind } = summarizeFailure(error, provider);
          retryCode = typeof status === "number" ? status : kind;
        },
        transcribe: async (chunk, { onProgress }) => {
          try {
            if (recovery) abortController.signal.throwIfAborted();
            const cached = recovery?.read(chunk);
            if (cached) {
              if (chunk.index === 0) chunk0Probe.settle(cached);
              return cached;
            }
            let result: TranscriptionResult;
            if (offlineEngine) {
              onProgress();
              if (!chunk.pcm16k) {
                throw new Error("离线音频分片数据缺失");
              }
              const offlineResult = await offlineEngine.transcribeChunk(chunk.pcm16k, {
                ...(provider.language ? { language: provider.language } : {}),
                chunkOffsetSec: 0,
                signal: abortController.signal
              });
              result = {
                text: offlineResult.text,
                segments: offlineResult.segments.map((seg) => ({
                  start: seg.from,
                  end: seg.to,
                  text: seg.content
                }))
              };
            } else {
              if (!adapter) throw new Error("暂不支持的平台类型：" + provider.type);
              result = await adapter({
                wavBlob: chunk.wavBlob,
                startSec: chunk.startSec,
                durationSec: chunk.durationSec,
                provider,
                ...(task.videoMeta ? { videoMeta: task.videoMeta } : {}),
                signal: abortController.signal,
                onProgress
              });
              if (chunk.index === 0) chunk0Probe.settle(result);
            }
            if (recovery) {
              await recovery.save(chunk, result).catch(() => {
                safePostMessage(port, {
                  type: ASR_MSG_PROGRESS, checkpointFailed: true,
                  text: "转写进度保存失败，中断后可能需要重新转写。请检查本机存储空间。"
                });
              });
            }
            return result;
          } catch (error) {
            if (recovery && abortController.signal.aborted) throw error;
            if (chunk.index === 0 && (!isRetryableNetworkError(error) || aborted || abortState.fatal)) {
              chunk0Probe.settle(null);
            }
            if (!aborted && !abortState.fatal && (isBcut || !isRetryableNetworkError(error))) {
              abortState.fatal = true;
              abortState.failure = summarizeFailure(error, provider);
              abortController.abort(isBcut ? error : undefined);
            }
            throw error;
          }
        },
        isAborted: () => abortController.signal.aborted,
        ...(directVadMode ? vadScheduling : { concurrency: baseConcurrency }),
        ...(isBcut ? { retries: 0, maxPendingChunks: 1 } : {}),
        ...(offlineEngine ? { retries: 0 } : {}),
        onRateLimitDowngrade: () => {
          safePostMessage(port, {
            type: ASR_MSG_PROGRESS,
            text: `触发限流，已降级为串行并退避重试（${VAD_TIMESTAMP_HINT_LABEL}）…`
          });
        },
        onChunkError: (chunk) => {
          if (chunk.index === 0) {
            chunk0Probe.settle(null);
          }
        },
        onChunkResult: (chunk, result) => {
          if (recovery && abortController.signal.aborted) return;
          const { durationSec, ...rawAdapterResult } = result;
          port.postMessage({
            type: ASR_MSG_CHUNK_RESULT,
            index: chunk.index,
            startSec: chunk.startSec,
            durationSec,
            overlapLeadSec: chunk.overlapLeadSec ?? 0,
            result: alignVadTranscript(rawAdapterResult, chunk.speechRanges)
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

      const source = ports.openAudioSource(
        sourceMode === "stream" ? { kind: "stream", port } : { kind: "url", urls: [audioUrl, ...(task.backupUrls || [])] },
        sourceMode === "stream" ? () => aborted || abortState.fatal : () => aborted
      );
      const first = await source.next();
      if (first.done) {
        if (task.retryChunks) throw new Error("音频为空，无法重试原片段，请重新抓取字幕。");
        return;
      }
      const firstSegment = first.value.segment;
      safePostMessage(port, {
        type: ASR_MSG_CHUNK_PLAN,
        firstChunkSeconds: chunkPlan.firstChunkSeconds,
        chunkSeconds: chunkPlan.chunkSeconds
      });

      const decoder = ports.createAudioDecoder();
      let vadChannel: MessageChannel | undefined;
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
          return decoder.decode(seg);
        };
        const enqueueChunk = (chunk: WavChunk): boolean => {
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
        const enqueueWithBackpressure = async (chunk: WavChunk): Promise<boolean> => {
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

        const enqueue = (chunk: WavChunk) =>
          vadModeActive || isBcut || task.retryChunks ? enqueueWithBackpressure(chunk) : enqueueChunk(chunk);
        if (directVadMode && !task.retryChunks) {
          safePostMessage(port, {
            type: ASR_MSG_PROGRESS,
            text: `正在进行语音切片（${VAD_TIMESTAMP_HINT_LABEL}）…`
          });
        }
        const stream = await streamAsrAudioChunks(segmentSource(), {
          ...(task.retryChunks
            ? { mode: "retry", chunks: task.retryChunks }
            : directVadMode
              ? { mode: "vad", createScorer: createVadScorer, mergeShortChunks: senseVoice }
              : probeVadMode
                ? {
                    mode: "adaptive-vad",
                    plan: chunkPlan,
                    createScorer: createVadScorer,
                    onFirstChunkProbe: async () => {
                      const firstResult = await chunk0Probe.wait();
                      if (aborted || abortState.fatal) {
                        return false;
                      }
                      if (!isTimestamplessTextResult(firstResult)) {
                        return false;
                      }
                      vadModeActive = true;
                      engine.setAdaptiveMode(vadScheduling);
                      safePostMessage(port, {
                        type: ASR_MSG_PROGRESS,
                        text: `已切换 ${VAD_TIMESTAMP_HINT_LABEL}…`
                      });
                      return true;
                    }
                  }
                : { mode: "fixed", plan: chunkPlan }),
          ...(offlineEngine ? { skipWavEncode: true } : {}),
          vadScheduler: {
            frameInterval: 32,
            minElapsedMs: 5,
            yieldToEventLoop: () => yieldForVad(vadChannel ??= new MessageChannel(), abortController.signal)
          },
          decodeSegment: decodeSeg,
          onChunk: recovery ? async chunk => {
            stop();
            try {
              await recovery.prepare(chunk);
            } catch (error) {
              abortController.abort(error);
              throw error;
            }
            return enqueue(chunk);
          } : enqueue,
          decodeRetries: 1,
          skipFailedSegments: true,
          isAbortError: (error) => error === ASR_ABORT_SENTINEL
        });
        skippedSegments = stream.skippedSegments;
        totalDecodedDurationSec = stream.totalDurationSec;

        if (!aborted && !abortState.fatal) {
          safePostMessage(port, {
            type: ASR_MSG_SLICING_DONE,
            totalChunks: stream.totalChunks
          });
        }
      } finally {
        vadChannel?.port1.close();
        vadChannel?.port2.close();
        chunk0Probe.settle(null);
        decoder.close();
        if (task.retryChunks) await source.return?.();
      }
      if (aborted) return;

      const summary = await engine.close();
      if (aborted) return;
      if (isBcut) abortController.signal.throwIfAborted();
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
      const failures = summary.failures.map(({ chunk }) => chunk).sort((a, b) => a.index - b.index);
      if (failedSummary && failures.length) {
        failedSummary.failedRanges = formatFailedChunkRanges(failures);
      }
      const retryChunks = !summary.aborted && !summary.droppedByAbort && !skippedSegments
        ? parseAsrRetryChunks(failures)
        : null;
      port.postMessage({
        type: ASR_MSG_DONE,
        ...(retries && { retries, retryCode }),
        totalChunks: summary.acceptedChunks,
        skippedSegments,
        failedChunks: summary.failedChunks,
        ...(retryChunks ? { retryChunks } : {}),
        ...projectAsrFailureSummary(failedSummary)
      });
      onTaskTerminal(port);
    } catch (e) {
      if (aborted) {
        return;
      }
      if (abortState.fatal && providerRef?.type === "bcut-asr") {
        safePostMessage(port, {
          type: ASR_MSG_ERROR,
          error: getErrorMessage(abortController.signal.reason),
          kind: abortState.failure?.kind ?? "asr-unknown"
        });
        onTaskTerminal(port);
        return;
      }
      if (abortState.fatal) {
        safePostMessage(port, {
          type: ASR_MSG_DONE,
          ...(retries && { retries }),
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
        ...(retries && { retries }),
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
