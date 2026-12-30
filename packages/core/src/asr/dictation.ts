import {
  ASR_PROVIDER_PRESETS,
  BCUT_ASR_PRESET_ID,
  DEEPSEEK_ASR_PRESET_ID,
  MAGPIE_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID
} from "../settings/presets.js";
import { formatAsrFailureNoticeMessage } from "../settings/asr-failure-notice.js";
import { isKeylessAsrProvider, normalizeAsrProvider, type AsrProvider } from "./asr-provider-normalize.js";
import { encodePcm16WavBytes, encodeWavBytes } from "./wav-encode.js";
import { readAsrFailureSummary, type AsrTranscribeArgs } from "./protocol.js";
import { formatAsrSpacing } from "./spacing.js";
import { hasValidTencentCredentials } from "./tencent-credentials.js";
import { VAD_SAMPLE_RATE } from "./vad-segmenter.js";

export const DICTATION_MAX_SECONDS = 120;
type Provider = AsrTranscribeArgs["provider"];

class DictationError extends Error {}

function available(provider: Provider, offlineAvailable: boolean): boolean {
  if (!provider.enabled) return false;
  switch (provider.type) {
    case "builtin-offline": return offlineAvailable;
    case "bcut-asr": return true;
    case "tencent-asr": return hasValidTencentCredentials(provider.apiKey);
    case "openai-transcriptions":
      return Boolean(provider.model && (isKeylessAsrProvider(provider) || provider.apiKey.trim()));
    case "dashscope-paraformer":
    case "deepseek-asr": return Boolean(provider.apiKey.trim());
    case "custom-streaming": return false;
    default: {
      const _exhaustive: never = provider.type;
      return _exhaustive;
    }
  }
}

export function resolveDictationProvider(
  active: Provider | null, deepSeekKey: string, offlineAvailable: boolean
): Provider {
  if (active && available(active, offlineAvailable)) return active;
  const apiKey = deepSeekKey.trim();
  const id = apiKey ? DEEPSEEK_ASR_PRESET_ID : BCUT_ASR_PRESET_ID;
  const provider = normalizeAsrProvider({ id, type: id });
  if (!provider) throw new DictationError("语音输入服务不可用，请检查语音识别设置。");
  return { ...provider, apiKey };
}

function dictationRecipient(provider: AsrProvider, origin: string): string {
  const preset = ASR_PROVIDER_PRESETS.find(item => item.id === provider.presetId && item.type === provider.type);
  if (preset?.id === MAGPIE_ASR_PRESET_ID) return "Magpie";
  if (!preset?.baseUrl || new URL(preset.baseUrl).origin !== origin) return new URL(origin).host;
  if (preset.id === SILICONFLOW_ASR_PRESET_ID) return "硅基流动";
  if (preset.type === "tencent-asr") return "腾讯云";
  return preset.name.replace(/（.*$/, "");
}

export function describeDictation(provider: AsrProvider) {
  const { type, id, model } = provider;
  const origin = type === "builtin-offline" ? "" : new URL(provider.baseUrl).origin;
  const key = JSON.stringify([type, id, origin, model]);
  let notice: string;
  switch (type) {
    case "builtin-offline":
      notice = "录音会在本机转成文字，不会上传。";
      break;
    case "bcut-asr":
      notice = "录音将发送给必剪转成文字。";
      break;
    case "deepseek-asr":
      notice = "录音将发送给 DeepSeek 转成文字，按录音时长收费。";
      break;
    case "tencent-asr":
    case "dashscope-paraformer":
    case "openai-transcriptions":
      notice = formatAsrSpacing(`录音将发送给${dictationRecipient(provider, origin)}转成文字，可能收费。`, "", "");
      break;
    case "custom-streaming":
      notice = "自定义流式端点仅支持直播字幕，不能用于批量转写。";
      break;
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
  return { key, notice, maxSeconds: DICTATION_MAX_SECONDS };
}

export function dictationArgs(
  provider: Provider, key: string, pcm: Float32Array | Uint8Array, signal: AbortSignal
): AsrTranscribeArgs {
  signal.throwIfAborted();
  if (describeDictation(provider).key !== key) {
    throw new DictationError("语音识别服务已变更，请重新确认后录音。");
  }
  const samples = pcm instanceof Float32Array ? pcm.length : pcm.byteLength / Int16Array.BYTES_PER_ELEMENT;
  if (!Number.isInteger(samples) || !samples || samples > DICTATION_MAX_SECONDS * VAD_SAMPLE_RATE) {
    throw new DictationError(`录音不完整或超过 ${DICTATION_MAX_SECONDS} 秒，请重新录音。`);
  }
  const wav = pcm instanceof Float32Array
    ? encodeWavBytes(pcm, VAD_SAMPLE_RATE)
    : encodePcm16WavBytes(pcm, VAD_SAMPLE_RATE);
  return {
    provider: { ...provider, language: "auto", supportsTimestamps: false },
    wavBlob: new Blob([wav], { type: "audio/wav" }),
    ...(pcm instanceof Float32Array ? { pcm16k: pcm } : {}),
    durationSec: samples / VAD_SAMPLE_RATE,
    signal
  };
}

export function dictationText(result: { text?: string }): string {
  const text = result.text?.trim();
  if (!text) throw new DictationError("未识别到语音，请靠近麦克风重新录音。");
  return text;
}

export function dictationFailure(error: unknown): string {
  if (error instanceof DictationError) return error.message;
  const kind = readAsrFailureSummary(error)?.kind;
  switch (kind) {
    case "asr-auth":
    case "asr-quota":
    case "asr-ratelimit":
      return formatAsrFailureNoticeMessage(kind);
    case "no-asr-config": return "语音识别服务不可用，请检查语音识别设置。";
    case "asr-network": return "无法连接语音识别服务，请检查网络后重试。";
    case "asr-media": return "语音识别服务无法读取录音，请重新录音。";
    default: return "语音转写失败，请稍后重试或检查语音识别设置。";
  }
}
