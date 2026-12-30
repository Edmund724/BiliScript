import {
  MOSS_VOICES_MAX_PAGES, TTS_PRESETS, buildTtsRequest, decodeTtsAudio, isLoopbackTtsUrl,
  mergeMossVoices, mossVoicesPageUrl, normalizeTtsSettings, parseMossVoicesResponse,
  resolveTtsCredential, resolveTtsUrl, splitTtsText, ttsError, validateTtsProvider,
  type TtsCredentialSources, type TtsProvider, type TtsSettings, type TtsVoice
} from "@biliscript/core/shared/tts";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { concatByteArrays } from "@biliscript/core/shared/bytes";
import { saveSpeech, settingsSnapshot, speechSnapshot } from "./mobile-settings";
import type { Providers } from "./providers";
import { describeProvider, diagnosticHttp } from "./diagnostics";

const MAX_BYTES = 16 * 1024 * 1024;
const MOBILE_TTS_PRESETS = TTS_PRESETS.filter(preset => !preset.desktopOnly);
const DESKTOP_ONLY_ERROR = "此配置仅桌面扩展可用";

function isDesktopOnlyProvider(provider: TtsProvider): boolean {
  return provider.kind === "openai" && isLoopbackTtsUrl(provider.baseUrl);
}
declare function __sambert(request: string): Promise<Uint8Array>;
declare function __speechAudio(bytes: Uint8Array): void;
declare const __speechMeta: ((meta: string) => void) | undefined;

type Saved = TtsSettings & { volume: number; keys: Record<string, string> };
export type TtsDraft = { provider: TtsProvider; apiKey?: string };
type Edit = {
  provider?: TtsProvider;
  apiKey?: string;
  remove?: string;
  activeId?: string;
  rate?: number;
  volume?: number;
  voice?: string;
};

function load() {
  const { revision, value } = speechSnapshot<Saved>();
  const saved = { ...normalizeTtsSettings(value), volume: value?.volume ?? 1, keys: value?.keys ?? {} };
  return { revision, saved };
}

function credentialSources(): TtsCredentialSources {
  const { value: config } = settingsSnapshot<Providers>();
  return {
    ai: (config?.ai ?? []).map(row => ({
      presetId: row.presetId, baseUrl: row.baseUrl, protocol: row.protocol,
      enabled: row.enabled === true, key: row.apiKey
    })),
    asr: (config?.asr ?? []).map(row => ({
      presetId: row.presetId, baseUrl: row.baseUrl, enabled: row.enabled === true, key: row.apiKey
    }))
  };
}

function credential(provider: TtsProvider, saved: Saved, sources: TtsCredentialSources) {
  return resolveTtsCredential(provider, sources, saved.keys[provider.id]);
}

function mobileOpenAiUrlError(baseUrl: string): string | null {
  const trimmed = baseUrl.trim();
  if (isLoopbackTtsUrl(trimmed)) return DESKTOP_ONLY_ERROR;
  if (!trimmed.startsWith("https://")) return "请输入 HTTPS 语音合成地址。";
  return null;
}

export async function speechSettings(edit: Edit) {
  const { revision, saved } = load();
  const sources = credentialSources();
  if (edit.provider) {
    const p = edit.provider;
    const old = saved.providers.find(row => row.id === p.id);
    if (p.id && !old) return { error: "朗读平台已删除，请重新添加。" };
    p.id = old?.id ?? crypto.randomUUID();
    try {
      validateTtsProvider(p);
    } catch (e) {
      return { error: (e as Error).message };
    }
    if (p.kind === "openai") {
      const urlError = mobileOpenAiUrlError(p.baseUrl);
      if (urlError) return { error: urlError };
    }
    if (old && (p.kind !== old.kind || p.baseUrl !== old.baseUrl)) delete saved.keys[p.id];
    if (edit.apiKey?.trim()) saved.keys[p.id] = edit.apiKey.trim();
    if (p.kind !== "openai" && !credential(p, saved, sources)) {
      return { error: "缺少可用凭据，请填写朗读平台的 API Key。" };
    }
    if (old) saved.providers[saved.providers.indexOf(old)] = p;
    else saved.providers.push(p);
  }
  if (edit.remove) {
    saved.providers = saved.providers.filter(row => row.id !== edit.remove);
    delete saved.keys[edit.remove];
    if (saved.activeId === edit.remove) saved.activeId = "";
  }
  if (edit.activeId !== undefined) {
    if (edit.activeId && saved.providers.some(row => row.id === edit.activeId && isDesktopOnlyProvider(row))) {
      return { error: DESKTOP_ONLY_ERROR };
    }
    saved.activeId = edit.activeId;
  }
  if (edit.rate !== undefined) saved.rate = edit.rate;
  if (edit.voice !== undefined) saved.voice = edit.voice;
  if (edit.volume !== undefined) saved.volume = Math.max(0, Math.min(1, edit.volume));
  const settings = normalizeTtsSettings(saved);
  if (Object.keys(edit).length) saveSpeech(revision, { ...settings, volume: saved.volume, keys: saved.keys });
  const active = settings.providers.find(row => row.id === settings.activeId);
  return {
    ...settings,
    activeId: active && isDesktopOnlyProvider(active) ? "" : settings.activeId,
    volume: saved.volume,
    presets: MOBILE_TTS_PRESETS,
    providers: settings.providers.map(row => ({
      ...row,
      hasKey: Boolean(credential(row, saved, sources)),
      ...(isDesktopOnlyProvider(row) ? { desktopOnly: true } : {})
    }))
  };
}

export async function prepareSpeech(text: string) {
  const { saved } = load();
  const p = saved.providers.find(row => row.id === saved.activeId);
  if (!p || isDesktopOnlyProvider(p)) {
    return { id: "", rate: saved.rate, volume: saved.volume, voice: saved.voice, chunks: [] };
  }
  return { id: saved.activeId, rate: saved.rate, volume: saved.volume, voice: saved.voice,
    chunks: splitTtsText(text, p.kind, { normalizeNumbers: p.normalizeNumbers === true }) };
}

async function synthesize(
  http: HttpStreamPort,
  provider: TtsProvider,
  key: string,
  text: string,
  rate = 1
) {
  describeProvider({ presetId: `tts-${provider.kind}`, baseUrl: provider.baseUrl, model: provider.model });
  const effectiveRate = typeof __speechMeta === "function" ? rate : 1;
  const request = buildTtsRequest(provider, key, text, crypto.randomUUID(), effectiveRate);
  if (request.format === "sambert") {
    const audio = await __sambert(JSON.stringify(request));
    if (typeof __speechMeta === "function") {
      __speechMeta(JSON.stringify({ speedApplied: request.speedApplied }));
    }
    __speechAudio(audio);
    return "";
  }
  const { url, headers, body, format } = request;
  const response = await diagnosticHttp(http).request({
    url, headers, body, method: "POST", credentials: "omit", redirect: "error", timeoutMs: 45000
  });
  if (!response.ok) {
    await response.cancel();
    return ttsError(response.status);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.stream) {
    size += part.length;
    if (size > MAX_BYTES) return "音频过长，请缩短朗读内容后重试。";
    parts.push(part);
  }
  const audio = decodeTtsAudio(format, concatByteArrays(parts));
  if (typeof __speechMeta === "function") {
    __speechMeta(JSON.stringify({ speedApplied: request.speedApplied }));
  }
  __speechAudio(audio);
  return "";
}

export async function synthesizeSpeech(
  http: HttpStreamPort,
  id: string,
  text: string,
  rate?: number
) {
  const { saved } = load();
  const provider = saved.providers.find(p => p.id === id);
  if (!provider) return "朗读平台已变更，请重新朗读。";
  if (isDesktopOnlyProvider(provider)) return DESKTOP_ONLY_ERROR;
  if (saved.activeId !== id) return "朗读平台已变更，请重新朗读。";
  const key = credential(provider, saved, credentialSources());
  if (!key && provider.kind !== "openai") return "请在语音合成设置中填写 API Key。";
  return synthesize(http, provider, key, text, rate ?? saved.rate);
}

export async function previewSpeechDraft(
  http: HttpStreamPort,
  draft: TtsDraft,
  text: string,
  rate?: number
) {
  const raw = draft?.provider;
  if (!raw || typeof raw !== "object") return "朗读平台配置无效，请检查填写内容。";
  const instructions = typeof raw.instructions === "string" ? raw.instructions.trim() : "";
  const provider: TtsProvider = {
    id: typeof raw.id === "string" ? raw.id.trim() : "",
    kind: raw.kind,
    name: typeof raw.name === "string" ? raw.name.trim() : "",
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "",
    model: typeof raw.model === "string" ? raw.model.trim() : "",
    voice: typeof raw.voice === "string" ? raw.voice.trim() : "",
    ...(raw.normalizeNumbers === true ? { normalizeNumbers: true } : {}),
    ...(instructions ? { instructions } : {})
  };
  try {
    validateTtsProvider(provider);
  } catch (e) {
    return (e as Error).message;
  }
  if (provider.kind === "openai") {
    const urlError = mobileOpenAiUrlError(provider.baseUrl);
    if (urlError) return urlError;
  }
  const { saved } = load();
  const sources = credentialSources();
  const old = saved.providers.find(row => row.id === provider.id);
  const savedKey = old && old.kind === provider.kind && old.baseUrl === provider.baseUrl
    ? saved.keys[provider.id] ?? ""
    : "";
  const directKey = typeof draft.apiKey === "string" ? draft.apiKey.trim() : "";
  const key = resolveTtsCredential(provider, sources, directKey || savedKey);
  if (!key && provider.kind !== "openai") return "当前语音平台没有可用的 API Key，请在语音合成设置中填写后重试。";
  return synthesize(http, provider, key, text, rate ?? saved.rate);
}

async function fetchMossVoiceScope(
  http: HttpStreamPort,
  key: string,
  scope: "public" | "private"
): Promise<{ ok: true; voices: TtsVoice[] } | { ok: false; status: number; error: string }> {
  const headers = { Accept: "application/json", Authorization: "Bearer " + key };
  const collected: TtsVoice[] = [];
  let cursor = "";
  for (let page = 0; page < MOSS_VOICES_MAX_PAGES; page += 1) {
    const response = await diagnosticHttp(http).request({
      url: mossVoicesPageUrl(scope, cursor),
      headers,
      method: "GET",
      credentials: "omit",
      redirect: "error",
      timeoutMs: 30000
    });
    if (!response.ok) {
      await response.cancel();
      return { ok: false, status: response.status, error: ttsError(response.status) };
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.stream) {
      size += part.length;
      if (size > MAX_BYTES) return { ok: false, status: 500, error: "音色列表响应过大，请重试。" };
      parts.push(part);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(concatByteArrays(parts)));
    } catch {
      return { ok: false, status: 500, error: "音色列表返回内容无效，请重试。" };
    }
    const result = parseMossVoicesResponse(parsed, scope);
    collected.push(...result.voices);
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return { ok: true, voices: collected };
}

export async function listSpeechVoices(
  http: HttpStreamPort,
  draft: TtsDraft
): Promise<{ voices?: TtsVoice[]; error?: string }> {
  const raw = draft?.provider;
  if (!raw || typeof raw !== "object" || raw.kind !== "moss") {
    return { error: "仅 MOSS 平台支持拉取音色列表。" };
  }
  const provider: TtsProvider = {
    id: typeof raw.id === "string" ? raw.id.trim() : "",
    kind: "moss",
    name: typeof raw.name === "string" ? raw.name.trim() : "",
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "",
    model: typeof raw.model === "string" ? raw.model.trim() : "",
    voice: typeof raw.voice === "string" ? raw.voice.trim() : ""
  };
  try {
    resolveTtsUrl(provider);
  } catch (e) {
    return { error: (e as Error).message };
  }
  const { saved } = load();
  const sources = credentialSources();
  const old = saved.providers.find(row => row.id === provider.id);
  const savedKey = old && old.kind === provider.kind && old.baseUrl === provider.baseUrl
    ? saved.keys[provider.id] ?? ""
    : "";
  const directKey = typeof draft.apiKey === "string" ? draft.apiKey.trim() : "";
  const key = resolveTtsCredential(provider, sources, directKey || savedKey);
  if (!key) return { error: "请先填写 MOSS API Key 后再拉取音色。" };
  describeProvider({ presetId: "tts-moss", baseUrl: provider.baseUrl, model: provider.model });
  const [priv, pub] = await Promise.all([
    fetchMossVoiceScope(http, key, "private"),
    fetchMossVoiceScope(http, key, "public")
  ]);
  if (!priv.ok && !pub.ok) return { error: priv.error || pub.error };
  if ((!priv.ok && (priv.status === 401 || priv.status === 403)) ||
      (!pub.ok && (pub.status === 401 || pub.status === 403))) {
    return { error: ttsError(401) };
  }
  return {
    voices: mergeMossVoices([priv.ok ? priv.voices : [], pub.ok ? pub.voices : []])
  };
}
