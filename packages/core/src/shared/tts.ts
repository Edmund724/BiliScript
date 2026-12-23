import { base64ToBytes } from "./bytes.js";
import { isRecord } from "./record.js";
import { BAILIAN_API_KEY_URL, BAILIAN_ASR_PRESET_ID, PRESETS, effectivePresetBaseUrl } from "../settings/presets.js";

export type TtsKind = "mimo" | "sambert" | "gemini" | "azure" | "openai";

export interface TtsProvider {
  id: string;
  kind: TtsKind;
  name: string;
  baseUrl: string;
  model: string;
  voice: string;
}

export interface TtsSettings {
  providers: TtsProvider[];
  activeId: string;
  rate: number;
  voice: string;
}

export interface TtsPreset extends Omit<TtsProvider, "id"> {
  quota: string;
  voices: readonly string[];
  voiceLabels?: Readonly<Record<string, string>>;
  keyUrl: string;
}

export interface TtsCredentialSource {
  presetId: string;
  baseUrl: string;
  protocol?: string | undefined;
  enabled: boolean;
  key: string;
}

export interface TtsCredentialSources {
  ai: readonly TtsCredentialSource[];
  asr?: readonly TtsCredentialSource[];
}

export const TTS_PRESETS: readonly TtsPreset[] = [
  {
    kind: "mimo", name: "小米 MiMo", baseUrl: "https://api.xiaomimimo.com/v1/chat/completions",
    model: "mimo-v2.5-tts", voice: "mimo_default",
    voices: ["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"],
    voiceLabels: { mimo_default: "MiMo-默认" },
    quota: "限时免费，活动结束后可能计费", keyUrl: "https://mimo.mi.com/platform/console"
  },
  {
    kind: "sambert", name: "阿里云百炼 Sambert", baseUrl: "", model: "sambert",
    voice: "sambert-zhichu-v1",
    voices: ["sambert-zhichu-v1", "sambert-zhiqi-v1", "sambert-zhijia-v1", "sambert-zhide-v1",
      "sambert-zhinan-v1", "sambert-zhiru-v1", "sambert-zhimiao-emo-v1"],
    quota: "北京地域每主账号每模型每月免费 3 万字符，超出后计费", keyUrl: BAILIAN_API_KEY_URL
  },
  {
    kind: "gemini", name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/interactions",
    model: "gemini-3.8-flash-lite-tts", voice: "Kore",
    voices: ["Kore", "Puck", "Zephyr", "Aoede", "Charon", "Fenrir", "Leda"],
    quota: "免费层每日请求额度按太平洋时间零点刷新，付费项目按量计费", keyUrl: "https://aistudio.google.com/apikey"
  },
  {
    kind: "azure", name: "Azure Speech", baseUrl: "eastasia", model: "neural", voice: "zh-CN-XiaoxiaoNeural",
    voices: ["zh-CN-XiaoxiaoNeural", "zh-CN-YunxiNeural", "zh-CN-XiaoyiNeural",
      "zh-HK-HiuMaanNeural", "zh-TW-HsiaoChenNeural", "en-US-JennyNeural", "ja-JP-NanamiNeural"],
    quota: "F0 免费层每月 50 万字符，付费资源按量计费", keyUrl: "https://portal.azure.com/"
  },
  {
    kind: "openai", name: "自定义（OpenAI 兼容）", baseUrl: "https://api.openai.com/v1/audio/speech",
    model: "tts-1", voice: "alloy", voices: [],
    quota: "费用和文本处理方式由所填平台决定", keyUrl: ""
  }
];

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function ttsVoiceLabel(preset: TtsPreset | undefined, voice: string): string {
  return preset?.voiceLabels?.[voice] ?? voice;
}

export function normalizeTtsSettings(raw: unknown): TtsSettings {
  const input = isRecord(raw) ? raw : {};
  const providers: TtsProvider[] = [];
  for (const p of Array.isArray(input.providers) ? input.providers : []) {
    if (!isRecord(p)) continue;
    const preset = TTS_PRESETS.find(x => x.kind === p.kind);
    const id = clean(p.id);
    if (!preset || !id || providers.some(x => x.id === id)) continue;
    providers.push({
      id, kind: preset.kind, name: clean(p.name), baseUrl: clean(p.baseUrl),
      model: clean(p.model), voice: clean(p.voice)
    });
  }
  const rate = typeof input.rate === "number" && Number.isFinite(input.rate)
    ? Math.min(2, Math.max(0.5, input.rate)) : 1;
  return {
    providers, rate, voice: clean(input.voice),
    activeId: providers.find(p => p.id === input.activeId)?.id ?? ""
  };
}

export function resolveTtsUrl(p: TtsProvider): string {
  const value = p.baseUrl.trim();
  if (p.kind === "azure") {
    if (!/^[a-z][a-z0-9]{1,40}$/.test(value)) throw new Error("请输入 Azure 语音资源的区域名，例如 eastasia。");
    return "https://" + value + ".tts.speech.microsoft.com/cognitiveservices/v1";
  }
  if (p.kind === "sambert") {
    if (value && !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(value)) throw new Error("请填写百炼北京地域的业务空间 ID，使用通用地址时请留空。");
    const host = value ? value + ".cn-beijing.maas.aliyuncs.com" : "dashscope.aliyuncs.com";
    return "wss://" + host + "/api-ws/v1/inference";
  }
  if (p.kind === "openai") {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("请填写完整的语音合成接口地址，包含 /audio/speech 路径。");
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.search || url.hash || url.pathname === "/") {
      throw new Error("请填写不含凭据和查询参数的 HTTPS 语音合成接口地址，仅本机允许 HTTP。");
    }
    return url.href;
  }
  const preset = TTS_PRESETS.find(x => x.kind === p.kind);
  if (!preset || value !== preset.baseUrl) throw new Error("官方朗读平台地址无效，请重新添加平台。");
  return preset.baseUrl;
}

function officialTtsEndpoint(baseUrl: string, host: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && url.hostname === host;
  } catch {
    return false;
  }
}

function ttsEndpointHost(provider: TtsProvider): string {
  try {
    return new URL(resolveTtsUrl(provider)).hostname;
  } catch {
    return "";
  }
}

export function resolveTtsCredential(
  provider: TtsProvider,
  sources: TtsCredentialSources,
  directKey = ""
): string {
  if (directKey) return directKey;
  if (provider.kind === "azure" || provider.kind === "openai" || provider.kind === "mimo") return "";
  if (provider.kind === "sambert") {
    const asr = (sources.asr ?? []).find(item =>
      item.enabled && item.presetId === BAILIAN_ASR_PRESET_ID &&
      officialTtsEndpoint(item.baseUrl, "dashscope.aliyuncs.com"));
    if (asr?.key) return asr.key;
  }
  const presetId = provider.kind === "sambert" ? "qwen" : provider.kind;
  const host = provider.kind === "sambert" ? "dashscope.aliyuncs.com" : ttsEndpointHost(provider);
  if (!host) return "";
  const preset = PRESETS.find(item => item.id === presetId);
  const match = sources.ai.find(item =>
    item.enabled && item.presetId === presetId &&
    officialTtsEndpoint(effectivePresetBaseUrl(item, preset), host));
  return match?.key ?? "";
}

export function validateTtsProvider(p: TtsProvider): void {
  if (!p.name.trim()) throw new Error("请填写朗读平台名称。");
  if (!p.voice.trim()) throw new Error("请选择或填写朗读音色。");
  resolveTtsUrl(p);
  if (p.kind === "openai" && !p.model.trim()) throw new Error("请填写语音合成模型名称。");
  if (p.kind === "sambert" && !/^sambert-[a-z0-9-]+-v1$/.test(p.voice)) {
    throw new Error("请选择有效的 Sambert 音色。");
  }
  if (p.kind === "azure" && !/^[a-z]{2,3}-[A-Z]{2}-[a-zA-Z0-9-]+Neural$/.test(p.voice)) {
    throw new Error("请填写 Azure 神经网络音色名称，例如 zh-CN-XiaoxiaoNeural。");
  }
  if ((p.kind === "mimo" || p.kind === "gemini") &&
      p.model !== TTS_PRESETS.find(x => x.kind === p.kind)?.model) {
    throw new Error("朗读模型与平台不匹配，请重新选择预设。");
  }
}

export function splitTtsText(text: string, kind: TtsKind): string[] {
  const limit = kind === "gemini" ? 220 : 400;
  const chunks: string[] = [];
  let pending = "";
  let boundary = 0;
  for (const char of text.trim()) {
    if (pending.length + char.length > limit) {
      const cut = boundary >= limit / 3 ? boundary : pending.length;
      const part = pending.slice(0, cut).trim();
      if (part) chunks.push(part);
      pending = pending.slice(cut);
      boundary = 0;
    }
    pending += char;
    if (/[。！？；.!?;\n]/u.test(char)) boundary = pending.length;
  }
  if (pending.trim()) chunks.push(pending.trim());
  return chunks;
}

export interface TtsRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  format: "sambert" | "audio" | "mimo" | "gemini";
}

export function buildTtsRequest(p: TtsProvider, key: string, text: string, taskId: string): TtsRequest {
  validateTtsProvider(p);
  const url = resolveTtsUrl(p);
  const { model, voice } = p;
  if (!text.trim()) throw new Error("没有可朗读的文字，请重新选择。");
  const token = key.trim();
  if (!token && p.kind !== "openai") throw new Error("未配置朗读平台密钥，请在语音合成设置中填写 API Key。");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  switch (p.kind) {
    case "sambert":
      return {
        url, format: "sambert", headers: { Authorization: "Bearer " + token },
        body: JSON.stringify({
          header: { action: "run-task", task_id: taskId, streaming: "out" },
          payload: {
            task_group: "audio", task: "tts", function: "SpeechSynthesizer", model: voice,
            input: { text }, parameters: { text_type: "PlainText", format: "mp3", sample_rate: 24000 }
          }
        })
      };
    case "azure": {
      const language = voice.split("-").slice(0, 2).join("-");
      const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return {
        url, format: "audio",
        headers: {
          "Content-Type": "application/ssml+xml",
          "Ocp-Apim-Subscription-Key": token,
          "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3"
        },
        body: '<speak version="1.0" xml:lang="' + language + '"><voice name="' + voice + '">' +
          escaped + "</voice></speak>"
      };
    }
    case "gemini":
      return {
        url, format: "gemini", headers: { ...headers, "x-goog-api-key": token },
        body: JSON.stringify({
          model, store: false, input: [{ type: "user_input", content: [{ type: "text", text }] }],
          response_format: { type: "audio", mime_type: "audio/wav" },
          generation_config: { speech_config: [{ voice }] }
        })
      };
    case "mimo":
      return {
        url, format: "mimo", headers: { ...headers, Authorization: "Bearer " + token },
        body: JSON.stringify({ model, messages: [{ role: "assistant", content: text }], audio: { format: "mp3", voice } })
      };
    case "openai":
      if (token) headers.Authorization = "Bearer " + token;
      return { url, format: "audio", headers, body: JSON.stringify({ model, input: text, voice, response_format: "mp3" }) };
    default: {
      const _exhaustive: never = p.kind;
      return _exhaustive;
    }
  }
}

function readEncodedAudio(format: "gemini" | "mimo", data: unknown): string {
  if (!isRecord(data)) return "";
  if (format === "mimo") {
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    const message = isRecord(choice) ? choice.message : null;
    const audio = isRecord(message) ? message.audio : null;
    return isRecord(audio) ? clean(audio.data) : "";
  }
  if (!Array.isArray(data.steps)) return "";
  for (const step of data.steps) {
    if (!isRecord(step) || step.type !== "model_output" || !Array.isArray(step.content)) continue;
    const audio = step.content.find((item: unknown) => isRecord(item) && item.type === "audio");
    if (isRecord(audio)) return clean(audio.data);
  }
  return "";
}

export function decodeTtsAudio(format: TtsRequest["format"], bytes: Uint8Array): Uint8Array {
  const invalid = "语音平台未返回有效音频，请核对模型与音色，或切换为系统朗读。";
  let audio = bytes;
  if (format === "mimo" || format === "gemini") {
    try {
      audio = base64ToBytes(readEncodedAudio(format, JSON.parse(new TextDecoder().decode(bytes))));
    } catch {
      throw new Error(invalid);
    }
  }
  const tag = String.fromCharCode(...audio.subarray(0, 4));
  const mp3 = tag.startsWith("ID3") || (audio[0] === 255 && (Number(audio[1]) & 224) === 224);
  if (audio.length < 12 || (!mp3 && tag !== "RIFF")) throw new Error(invalid);
  return audio;
}

export function ttsError(status: number): string {
  if (status === 401 || status === 403) return "朗读平台拒绝了请求，请检查 API Key、模型权限和剩余额度。";
  if (status === 429) return "朗读请求超出平台限额，请稍后重试或改用系统朗读。";
  if (status === 400 || status === 404) return "语音合成请求无效，请检查平台地址、模型和音色。";
  return "语音合成失败，请检查网络后重试或改用系统朗读。";
}
