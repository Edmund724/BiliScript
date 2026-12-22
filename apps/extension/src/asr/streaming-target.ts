import {
  isAsrProviderType,
  isCustomStreamingAsrProvider,
  type AsrProvider,
  type AsrProviderType
} from "@biliscript/core/asr/asr-provider-normalize";
import {
  createStreamingProtocolDriver,
  resolveStreamingDefaults,
  supportsStreamingAsrType,
  validateStreamingUrl,
  type AsrStreamingLanguage,
  type AsrStreamingProtocol,
  type StreamingProtocolDriver
} from "@biliscript/core/asr/streaming";
import {
  TENCENT_ASR_REALTIME_DEFAULT_ENGINE,
  normalizeAsrStreamingLanguage
} from "@biliscript/core/settings/presets";
import { decodeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import type { AsrProbeTask } from "@biliscript/core/asr/protocol";

export interface StreamingTarget {
  providerId: string;
  presetId: string;
  name: string;
  type: AsrProviderType;
  streamingUrl: string;
  streamingModel: string;
  streamingLanguage: AsrStreamingLanguage;
  streamingProtocol: AsrStreamingProtocol;
  apiKey: string;
  tencent?: { appId: string; secretId: string; secretKey: string };
}

export type ResolvedLiveCaptionTarget =
  | { kind: "local" }
  | { kind: "streaming"; target: StreamingTarget; sourceLabel: string }
  | { kind: "failed"; message: string; canSwitch: boolean; retryable?: boolean };

export interface LiveCaptionTargetInput {
  platformId: string;
  providers: ReadonlyArray<AsrProvider & { hasSavedKey?: boolean }>;
  keys: Readonly<Record<string, string>>;
  cloudConfirmedProviderId?: string;
}

function resolveModel(type: string, rawModel: string): string {
  const trimmed = rawModel.trim();
  if (type === "tencent-asr") {
    if (!trimmed || trimmed === "auto") return TENCENT_ASR_REALTIME_DEFAULT_ENGINE;
    return trimmed;
  }
  return trimmed;
}

function validateStreamingTargetFields(
  streamingProtocol: AsrStreamingProtocol,
  streamingUrl: string,
  streamingModel: string
): string | null {
  const validation = validateStreamingUrl(streamingUrl);
  if (!validation.ok) return validation.error || "WebSocket 地址无效";
  if (streamingProtocol === "openai-realtime" && !streamingModel) {
    return "请填写流式模型名";
  }
  return null;
}

export function resolveLiveCaptionTarget(input: LiveCaptionTargetInput): ResolvedLiveCaptionTarget {
  const platformId = String(input.platformId || "").trim();
  if (!platformId || platformId === "local-sensevoice") {
    return { kind: "local" };
  }
  const provider = input.providers.find((item) => String(item.id || "").trim() === platformId);
  if (!provider) {
    return {
      kind: "failed",
      message: "直播字幕所选平台不存在，请在语音识别设置中重新选择。",
      canSwitch: true
    };
  }
  if (!supportsStreamingAsrType(provider.type)) {
    return {
      kind: "failed",
      message: "所选平台不支持流式识别，请在语音识别设置中改选流式平台。",
      canSwitch: true
    };
  }
  const isCloudPreset = provider.type === "tencent-asr" || provider.type === "dashscope-paraformer";
  if (
    isCloudPreset &&
    String(input.cloudConfirmedProviderId || "").trim() !== String(provider.id || "").trim()
  ) {
    return {
      kind: "failed",
      message: "该云端平台尚未确认计费与额度提示，请在语音识别设置中重新选择并确认。",
      canSwitch: true
    };
  }
  const defaults = resolveStreamingDefaults(provider.type, {
    streamingUrl: provider.streamingUrl,
    streamingModel: provider.streamingModel,
    streamingLanguage: provider.streamingLanguage,
    streamingProtocol: provider.streamingProtocol
  });
  const streamingModel = resolveModel(provider.type, defaults.streamingModel);
  const fieldError = validateStreamingTargetFields(
    defaults.streamingProtocol,
    defaults.streamingUrl,
    streamingModel
  );
  if (fieldError) {
    return { kind: "failed", message: fieldError, canSwitch: true };
  }
  const rawKey = String(input.keys[provider.id] || "").trim();
  const base: StreamingTarget = {
    providerId: provider.id,
    presetId: provider.presetId,
    name: provider.name || provider.id,
    type: provider.type,
    streamingUrl: defaults.streamingUrl,
    streamingModel,
    streamingLanguage: defaults.streamingLanguage,
    streamingProtocol: defaults.streamingProtocol,
    apiKey: ""
  };
  if (provider.type === "tencent-asr") {
    const creds = decodeTencentCredentials(rawKey);
    if (!creds.secretId || !creds.secretKey) {
      return {
        kind: "failed",
        message: "请先在语音识别设置中填写腾讯云 SecretId 和 SecretKey。",
        canSwitch: true
      };
    }
    if (!creds.appId) {
      return {
        kind: "failed",
        message: "腾讯云实时识别需要 AppID，请在语音识别设置中补填。",
        canSwitch: true
      };
    }
    return {
      kind: "streaming",
      sourceLabel: base.name,
      target: { ...base, tencent: { appId: creds.appId, secretId: creds.secretId, secretKey: creds.secretKey } }
    };
  }
  if (provider.type === "dashscope-paraformer" && !rawKey) {
    return {
      kind: "failed",
      message: "请先在语音识别设置中填写阿里云百炼 API Key。",
      canSwitch: true
    };
  }
  return {
    kind: "streaming",
    sourceLabel: base.name,
    target: { ...base, apiKey: rawKey }
  };
}

export function resolveStreamingProbeTarget(
  task: AsrProbeTask
): { ok: true; target: StreamingTarget } | { ok: false; error: string } {
  const type = String(task.type || "").trim();
  if (!isAsrProviderType(type) || !supportsStreamingAsrType(type)) {
    return { ok: false, error: "暂不支持的流式平台类型：" + type };
  }
  const defaults = resolveStreamingDefaults(type, {
    streamingUrl: task.streamingUrl,
    streamingModel: task.streamingModel || task.model,
    streamingLanguage: task.streamingLanguage,
    streamingProtocol: task.streamingProtocol
  });
  const streamingModel = resolveModel(type, defaults.streamingModel);
  const fieldError = validateStreamingTargetFields(
    defaults.streamingProtocol,
    defaults.streamingUrl,
    streamingModel
  );
  if (fieldError) return { ok: false, error: fieldError };
  const presetId = String(task.presetId || "").trim() || (isCustomStreamingAsrProvider({ type }) ? "custom-streaming" : type);
  const base: StreamingTarget = {
    providerId: "__asr-streaming-probe__",
    presetId,
    name: "流式测试连接",
    type,
    streamingUrl: defaults.streamingUrl,
    streamingModel,
    streamingLanguage: defaults.streamingLanguage,
    streamingProtocol: defaults.streamingProtocol,
    apiKey: ""
  };
  const rawKey = String(task.apiKey || "").trim();
  if (type === "tencent-asr") {
    const creds = decodeTencentCredentials(rawKey);
    if (!creds.secretId || !creds.secretKey) {
      return { ok: false, error: "请填写腾讯云 SecretId 和 SecretKey" };
    }
    if (!creds.appId) {
      return { ok: false, error: "腾讯云实时识别需要填写 AppID" };
    }
    return {
      ok: true,
      target: { ...base, tencent: { appId: creds.appId, secretId: creds.secretId, secretKey: creds.secretKey } }
    };
  }
  if (type === "dashscope-paraformer" && !rawKey) {
    return { ok: false, error: "请填写阿里云百炼 API Key" };
  }
  return { ok: true, target: { ...base, apiKey: rawKey } };
}

export async function createDriverForStreamingTarget(
  target: StreamingTarget,
  options: { nowMs?: number; nonce?: string } = {}
): Promise<StreamingProtocolDriver> {
  return createStreamingProtocolDriver({
    type: target.type,
    protocol: target.streamingProtocol,
    streamingUrl: target.streamingUrl,
    model: target.streamingModel,
    language: target.streamingLanguage,
    apiKey: target.apiKey,
    ...(target.tencent ? { tencent: target.tencent } : {}),
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
    ...(options.nonce !== undefined ? { nonce: options.nonce } : {})
  });
}

export function normalizeStreamingTaskLanguage(value: unknown): AsrStreamingLanguage {
  return normalizeAsrStreamingLanguage(value);
}
