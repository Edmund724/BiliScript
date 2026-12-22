import { BCUT_ASR_PRESET_ID, DEEPSEEK_ASR_PRESET_ID } from "../settings/presets.js";
import { formatAsrFailureNoticeMessage } from "../settings/asr-failure-notice.js";
import { normalizeAsrProvider, type AsrProvider } from "./asr-provider-normalize.js";
import { encodePcm16WavBytes, encodeWavBytes } from "./wav-encode.js";
import { readAsrFailureSummary, type AsrTranscribeArgs } from "./protocol.js";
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
      return Boolean(provider.model && (provider.presetId === "local-whisper" || provider.apiKey.trim()));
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

export function describeDictation(provider: AsrProvider) {
  const { type, id, model, name } = provider;
  const origin = type === "builtin-offline" ? "" : new URL(provider.baseUrl).origin;
  const key = JSON.stringify([type, id, origin, model]);
  let notice: string;
  switch (type) {
    case "builtin-offline":
      notice = "使用已安装的 SenseVoice 在本机转写，录音不会上传。";
      break;
    case "bcut-asr":
      notice = "录音将上传至必剪转写，无需密钥。此服务为实验功能，可能需要多等几秒。";
      break;
    case "deepseek-asr":
      notice = "录音将上传至 DeepSeek，使用已配置的官方密钥，按录音时长计费。";
      break;
    case "tencent-asr":
      notice = "录音将上传至腾讯云转写。极速版不可用时可能改用标准版，两者额度独立，超出额度可能计费。";
      break;
    case "dashscope-paraformer":
    case "openai-transcriptions":
      notice = `录音将发送至${name}（${origin}）转写，可能产生费用。`;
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
