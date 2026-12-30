import { base64ToBytes } from "./bytes.js";
import { isRecord } from "./record.js";
import { BAILIAN_API_KEY_URL, BAILIAN_ASR_PRESET_ID, PRESETS, effectivePresetBaseUrl } from "../settings/presets.js";
import { truncateUtf8ByBytes } from "../settings/validators.js";

export const MAX_TTS_INSTRUCTIONS_BYTES = 512;
export const MOSS_TTS_ORIGIN = "https://api.moss.cn";
export const MOSS_TTS_SPEECH_URL = `${MOSS_TTS_ORIGIN}/v1/audio/speech`;
export const MOSS_TTS_PUBLIC_VOICES_URL = `${MOSS_TTS_ORIGIN}/v1/audio/voices/public`;
export const MOSS_TTS_PRIVATE_VOICES_URL = `${MOSS_TTS_ORIGIN}/v1/audio/voices/private`;
export const MOSS_TTS_DEFAULT_MODEL = "moss-tts-2.0-flash-preview";
export const MOSS_VOICES_PAGE_SIZE = 150;
export const MOSS_VOICES_MAX_PAGES = 10;

export type TtsKind = "mimo" | "sambert" | "gemini" | "azure" | "moss" | "openai";

export interface TtsVoice {
  id: string;
  name: string;
  scope?: "public" | "private";
}

export interface TtsProvider {
  id: string;
  kind: TtsKind;
  name: string;
  baseUrl: string;
  model: string;
  voice: string;
  normalizeNumbers?: boolean;
  instructions?: string;
}

export interface TtsNormalizeOptions {
  normalizeNumbers?: boolean;
}

export interface TtsSettings {
  providers: TtsProvider[];
  activeId: string;
  rate: number;
  voice: string;
}

export interface TtsPreset extends Omit<TtsProvider, "id"> {
  id?: string;
  quota: string;
  voices: readonly string[];
  voiceLabels?: Readonly<Record<string, string>>;
  keyUrl: string;
  desktopOnly?: boolean;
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
  live?: readonly TtsCredentialSource[];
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
    kind: "moss", name: "MOSS", baseUrl: MOSS_TTS_SPEECH_URL,
    model: MOSS_TTS_DEFAULT_MODEL, voice: "", voices: [],
    quota: "新用户注册赠送 30 积分（30 天有效），moss-tts-2.0-flash-preview 约 ¥0.20 / 万字符",
    keyUrl: "https://platform.moss.cn/app/api-keys"
  },
  {
    kind: "openai", name: "自定义（OpenAI 兼容）", baseUrl: "",
    model: "", voice: "", voices: [],
    quota: "费用和文本处理方式由所填平台决定", keyUrl: ""
  },
  {
    id: "openai-omnivoice",
    kind: "openai",
    name: "本地 TTS（OmniVoice / OpenAI 兼容）",
    baseUrl: "http://127.0.0.1:8000/v1/audio/speech",
    model: "omnivoice",
    voice: "",
    voices: [],
    normalizeNumbers: true,
    desktopOnly: true,
    quota: "仅桌面扩展可用，需在本机运行 OmniVoice 或兼容服务；费用与隐私由本机服务决定",
    keyUrl: ""
  }
];

const LOOPBACK_TTS_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopbackTtsUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" &&
      LOOPBACK_TTS_HOSTS.has(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash &&
      url.pathname !== "/";
  } catch {
    return false;
  }
}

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
    const instructions = preset.kind === "openai"
      ? truncateUtf8ByBytes(clean(p.instructions), MAX_TTS_INSTRUCTIONS_BYTES)
      : "";
    providers.push({
      id, kind: preset.kind, name: clean(p.name), baseUrl: clean(p.baseUrl),
      model: clean(p.model), voice: clean(p.voice),
      ...(p.normalizeNumbers === true ? { normalizeNumbers: true } : {}),
      ...(instructions ? { instructions } : {})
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
    if (isLoopbackTtsUrl(value)) return url.href;
    if (url.protocol !== "https:" ||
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
  if (provider.kind === "moss") {
    const match = (sources.live ?? []).find(item =>
      item.enabled && item.presetId === "moss-live" &&
      officialTtsEndpoint(item.baseUrl, "api.moss.cn"));
    return match?.key ?? "";
  }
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
  if (!p.voice.trim() && p.kind !== "openai") throw new Error("请选择或填写朗读音色。");
  resolveTtsUrl(p);
  if (p.kind === "openai" && !p.model.trim()) throw new Error("请填写语音合成模型名称。");
  if (p.kind === "sambert" && !/^sambert-[a-z0-9-]+-v1$/.test(p.voice)) {
    throw new Error("请选择有效的 Sambert 音色。");
  }
  if (p.kind === "azure" && !/^[a-z]{2,3}-[A-Z]{2}-[a-zA-Z0-9-]+Neural$/.test(p.voice)) {
    throw new Error("请填写 Azure 神经网络音色名称，例如 zh-CN-XiaoxiaoNeural。");
  }
  if ((p.kind === "mimo" || p.kind === "gemini" || p.kind === "moss") &&
      p.model !== TTS_PRESETS.find(x => x.kind === p.kind)?.model) {
    throw new Error("朗读模型与平台不匹配，请重新选择预设。");
  }
}

export function mossVoicesPageUrl(scope: "public" | "private", cursor = ""): string {
  const base = scope === "private" ? MOSS_TTS_PRIVATE_VOICES_URL : MOSS_TTS_PUBLIC_VOICES_URL;
  return `${base}?limit=${MOSS_VOICES_PAGE_SIZE}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`;
}

export function parseMossVoicesResponse(
  raw: unknown,
  scope: "public" | "private"
): { voices: TtsVoice[]; nextCursor: string } {
  if (!isRecord(raw)) return { voices: [], nextCursor: "" };
  const rows = Array.isArray(raw.data) ? raw.data : Array.isArray(raw.items) ? raw.items : [];
  const voices: TtsVoice[] = [];
  for (const item of rows) {
    if (!isRecord(item)) continue;
    const id = clean(item.id ?? item.voice_id);
    if (!id) continue;
    const name = clean(item.name ?? item.display_name) || id;
    voices.push({ id, name, scope });
  }
  const nextCursor = clean(raw.next_cursor);
  return { voices, nextCursor };
}

export function mergeMossVoices(groups: ReadonlyArray<readonly TtsVoice[]>): TtsVoice[] {
  const seen = new Set<string>();
  const merged: TtsVoice[] = [];
  for (const group of groups) {
    for (const voice of group) {
      if (!voice.id || seen.has(voice.id)) continue;
      seen.add(voice.id);
      merged.push(voice);
    }
  }
  return merged;
}

const TTS_TIMESTAMP_TOKEN = "\\b\\d{1,3}[:：]\\d{2}(?:[:：]\\d{2})?\\b";
const TTS_RANGE_CONNECTOR = "\\s*(?:[-–—~～至到]|\\.{2,3}|…)\\s*";
const TTS_TIME_ITEM = `(?:${TTS_TIMESTAMP_TOKEN}(?:${TTS_RANGE_CONNECTOR}${TTS_TIMESTAMP_TOKEN})?)`;
const TTS_TIMESTAMP_PREFIX = "(?:(?:详见|参见|参考|见|时间戳[:：]?|at|see)\\s*)?";
const TTS_BRACKETED_TIMESTAMP_RE = new RegExp(
  `(?:[\\[【(（])\\s*${TTS_TIMESTAMP_PREFIX}${TTS_TIME_ITEM}\\s*(?:[\\]】)）])(?:\\s*[:：\\-–—~～]\\s*|\\s+)?`,
  "giu"
);
const TTS_BARE_TIMESTAMP_RE = new RegExp(
  `(?:^|(?<=[\\s\\p{P}\\p{S}]))${TTS_TIME_ITEM}(?:\\s*[:：\\-–—~～]\\s*|\\s+)?`,
  "gu"
);

const TTS_NON_VERBAL_TAGS = new Set([
  "laughter", "laugh", "chuckle", "giggle", "snicker",
  "sigh", "gasp", "cough", "sniff", "yawn", "sob", "cry",
  "whisper", "pause", "breath", "inhale", "exhale",
  "groan", "grunt", "scream", "cheer", "applause", "music", "silence",
  "clear-throat", "throat-clearing"
]);
const TTS_TAG_RE = /\[([a-z][a-z0-9_-]{0,31})\]/giu;
const TTS_ZH_DIGITS = "零一二三四五六七八九";
const TTS_ZH_SMALL_UNITS = ["", "十", "百", "千"];
const TTS_ZH_BIG_UNITS = ["", "万", "亿", "兆"];
const TTS_UNIT_SPEECH: ReadonlyArray<readonly [string, string, boolean]> = [
  ["Gbps", "吉比特每秒", true],
  ["Mbps", "兆比特每秒", true],
  ["kbps", "千比特每秒", true],
  ["GHz", "吉赫兹", true],
  ["MHz", "兆赫兹", true],
  ["kHz", "千赫兹", true],
  ["fps", "帧每秒", true],
  ["ms", "毫秒", true],
  ["TB", "太字节", false],
  ["GB", "吉字节", false],
  ["MB", "兆字节", false],
  ["KB", "千字节", false],
  ["kB", "千字节", false],
  ["Hz", "赫兹", true],
  ["px", "像素", true],
  ["dB", "分贝", false],
  ["km", "千米", true],
  ["cm", "厘米", true],
  ["mm", "毫米", true],
  ["kg", "千克", true]
];
const TTS_UNIT_RULES = TTS_UNIT_SPEECH.map(([unit, spoken, ci]) => ({
  re: new RegExp(`(?<![a-zA-Z0-9_])(\\d+(?:,\\d{3})*(?:\\.\\d+)?)\\s*${unit}(?![a-zA-Z0-9_])`, ci ? "giu" : "gu"),
  spoken
}));

function withPreservedNonVerbalTags(text: string, transform: (value: string) => string): string {
  const saved = new Map<string, string>();
  const masked = text.replace(TTS_TAG_RE, (full, name: string) => {
    if (!TTS_NON_VERBAL_TAGS.has(name.toLowerCase())) return full;
    const id = saved.size.toString(16).replace(/\d/g, (d) => String.fromCharCode(103 + Number(d)));
    const token = `\uE000${id}\uE001`;
    saved.set(token, full);
    return token;
  });
  const result = transform(masked);
  if (!saved.size) return result;
  return result.replace(/\uE000[a-p]+\uE001/g, (token) => saved.get(token) ?? "");
}

function readZhDigits(digits: string): string {
  let out = "";
  for (const ch of digits) {
    const code = ch.charCodeAt(0) - 48;
    out += code >= 0 && code <= 9 ? TTS_ZH_DIGITS[code] : ch;
  }
  return out;
}

function readZhSection(section: number): string {
  let out = "";
  let zero = false;
  let value = section;
  let unit = 0;
  while (value > 0) {
    const digit = value % 10;
    if (digit === 0) {
      if (out && !zero) {
        out = "零" + out;
        zero = true;
      }
    } else {
      out = (TTS_ZH_DIGITS[digit] ?? "") + (TTS_ZH_SMALL_UNITS[unit] ?? "") + out;
      zero = false;
    }
    value = Math.floor(value / 10);
    unit += 1;
  }
  return out;
}

function readZhInteger(raw: string): string {
  const digits = raw.replace(/,/g, "");
  if (!digits || !/^\d+$/.test(digits)) return raw;
  if (digits.length > 1 && digits.startsWith("0")) return readZhDigits(digits);
  if (digits === "0") return "零";
  if (digits.length > 16) return readZhDigits(digits);
  const groups: number[] = [];
  for (let end = digits.length; end > 0; end -= 4) {
    groups.push(Number(digits.slice(Math.max(0, end - 4), end)));
  }
  let out = "";
  let needZero = false;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i] ?? 0;
    if (group === 0) {
      if (out) needZero = true;
      continue;
    }
    const text = readZhSection(group);
    if (needZero || (out && group < 1000 && !text.startsWith("零"))) {
      out += "零";
    }
    out += text + (TTS_ZH_BIG_UNITS[i] ?? "");
    needZero = false;
  }
  if (out.startsWith("一十")) return out.slice(1);
  return out || "零";
}

function readZhDecimal(raw: string): string {
  const negative = raw.startsWith("-") || raw.startsWith("−");
  const unsigned = negative ? raw.slice(1) : raw;
  const dot = unsigned.indexOf(".");
  const prefix = negative ? "负" : "";
  if (dot < 0) return prefix + readZhInteger(unsigned);
  return `${prefix}${readZhInteger(unsigned.slice(0, dot))}点${readZhDigits(unsigned.slice(dot + 1))}`;
}

export function cleanTtsText(text: string): string {
  if (!text) return "";
  return withPreservedNonVerbalTags(text, (input) => {
    let out = input.replace(/\r\n?/g, "\n");
    out = out.replace(/<think>[\s\S]*?<\/think>/giu, "");
    out = out.replace(/```[\s\S]*?(?:```|$)/gu, "\n代码块，已跳过。\n");
    out = out.replace(/~~~[\s\S]*?(?:~~~|$)/gu, "\n代码块，已跳过。\n");
    out = out.replace(/!\[([^\]]*)\]\((?:[^()\n]|\([^()\n]*\))+\)/gu, "$1");
    out = out.replace(/\[([^\]]+)\]\((?:[^()\n]|\([^()\n]*\))+\)/gu, "$1");
    out = out.replace(/(?:https?:\/\/|www\.)[^\s<>"'\]）】]+/giu, (match) => {
      const trailing = match.match(/[.,;:!?，。！？；：]+$/u)?.[0] ?? "";
      return trailing;
    });
    out = out.replace(/\[\d+\]/gu, "");
    out = out.replace(/^#{1,6}[ \t]+/gmu, "");
    out = out.replace(/^(?:>[ \t]?)+/gmu, "");
    out = out.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gmu, "");
    out = out.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gmu, "");
    out = out.split("\n").map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
        return trimmed.slice(1, -1).split("|").map((cell) => cell.trim()).join(" ");
      }
      return line;
    }).join("\n");
    out = out.replace(/^[ \t]*[-*+][ \t]+/gmu, "");
    out = out.replace(/\*\*\*([^*\n]+)\*\*\*/gu, "$1");
    out = out.replace(/\*\*([^*\n]+)\*\*/gu, "$1");
    out = out.replace(/__([^_\n]+)__/gu, "$1");
    out = out.replace(/~~([^~\n]+)~~/gu, "$1");
    out = out.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/gu, "$1");
    out = out.replace(/(?<![\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, "$1");
    out = out.replace(/`([^`\n]+)`/gu, "$1");
    out = out.replace(/`/gu, "");
    out = out.replace(TTS_BRACKETED_TIMESTAMP_RE, "");
    out = out.replace(TTS_BARE_TIMESTAMP_RE, "");
    out = out.replace(/…{2,}/gu, "…");
    out = out.replace(/\.{3,}/gu, "…");
    out = out.replace(/([，,；;：:、！？!?。])\1+/gu, "$1");
    out = out.replace(/[，,]\s*。|。\s*[，,]/gu, "。");
    out = out.replace(/ +([，。！？；：,.!?;:])/gu, "$1");
    out = out.replace(/[\u00a0\t ]+/gu, " ");
    out = out.replace(/ *\n */gu, "\n");
    out = out.replace(/\n{3,}/gu, "\n\n");
    return out.trim();
  });
}

export function normalizeTtsNumbers(text: string): string {
  if (!text) return "";
  return withPreservedNonVerbalTags(text, (input) => {
    let out = input;
    out = out.replace(/(?<![\d.])(\d{4})年/gu, (_m, year: string) => `${readZhDigits(year)}年`);
    out = out.replace(/(?<![a-zA-Z0-9_])(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*%/gu, (_m, raw: string) => {
      const negative = raw.startsWith("-");
      const unsigned = negative ? raw.slice(1) : raw;
      return `${negative ? "负" : ""}百分之${readZhDecimal(unsigned)}`;
    });
    out = out.replace(/(?<![a-zA-Z0-9_])(\d+(?:\.\d+)?)\s*[xX×](?![a-zA-Z0-9_])/gu, (_m, raw: string) => {
      return `${readZhDecimal(raw)}倍`;
    });
    out = out.replace(/(?<![a-zA-Z0-9_])(360|480|720|1080|1440|2160)[pP](?![a-zA-Z0-9_])/gu, (_m, res: string) => {
      return `${readZhDigits(res)}P`;
    });
    for (const rule of TTS_UNIT_RULES) {
      out = out.replace(rule.re, (_m, raw: string) => `${readZhDecimal(raw)}${rule.spoken}`);
    }
    out = out.replace(/(?<![a-zA-Z0-9_.-])(-?\d+(?:,\d{3})*(?:\.\d+)?)(?![a-zA-Z0-9_-]|\.\d)/gu, (_m, raw: string) => {
      return readZhDecimal(raw);
    });
    return out;
  });
}

export function normalizeTtsText(text: string, options?: TtsNormalizeOptions): string {
  const cleaned = cleanTtsText(text);
  if (!cleaned) return "";
  return options?.normalizeNumbers === true ? normalizeTtsNumbers(cleaned) : cleaned;
}

export function splitTtsText(text: string, kind: TtsKind, options?: TtsNormalizeOptions): string[] {
  const cleaned = normalizeTtsText(text, options);
  const limit = kind === "gemini" ? 220 : 400;
  const chunks: string[] = [];
  let pending = "";
  let boundary = 0;
  for (const char of cleaned) {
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
  speedApplied: boolean;
}

export function clampOpenAiTtsSpeed(rate?: number): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 1;
  return Math.min(4, Math.max(0.25, rate));
}

export function ttsPlaybackRate(rate: number, speedApplied?: boolean): number {
  if (speedApplied === true) return 1;
  return typeof rate === "number" && Number.isFinite(rate) ? rate : 1;
}

export function buildTtsRequest(
  p: TtsProvider,
  key: string,
  text: string,
  taskId: string,
  rate = 1
): TtsRequest {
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
        url, format: "sambert", speedApplied: false, headers: { Authorization: "Bearer " + token },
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
        url, format: "audio", speedApplied: false,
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
        url, format: "gemini", speedApplied: false, headers: { ...headers, "x-goog-api-key": token },
        body: JSON.stringify({
          model, store: false, input: [{ type: "user_input", content: [{ type: "text", text }] }],
          response_format: { type: "audio", mime_type: "audio/wav" },
          generation_config: { speech_config: [{ voice }] }
        })
      };
    case "mimo":
      return {
        url, format: "mimo", speedApplied: false, headers: { ...headers, Authorization: "Bearer " + token },
        body: JSON.stringify({ model, messages: [{ role: "assistant", content: text }], audio: { format: "mp3", voice } })
      };
    case "moss":
      return {
        url, format: "audio", speedApplied: false, headers: { ...headers, Authorization: "Bearer " + token },
        body: JSON.stringify({
          model,
          input: text,
          voice_id: voice,
          response_format: "mp3",
          delivery_method: "audio"
        })
      };
    case "openai": {
      if (token) headers.Authorization = "Bearer " + token;
      const trimmedVoice = voice.trim();
      const trimmedInstructions = typeof p.instructions === "string" ? p.instructions.trim() : "";
      return {
        url, format: "audio", speedApplied: true, headers,
        body: JSON.stringify({
          model,
          input: text,
          ...(trimmedVoice ? { voice: trimmedVoice } : {}),
          ...(trimmedInstructions ? { instructions: trimmedInstructions } : {}),
          response_format: "mp3",
          speed: clampOpenAiTtsSpeed(rate)
        })
      };
    }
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
