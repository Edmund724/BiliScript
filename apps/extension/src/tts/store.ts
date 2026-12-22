import { isRecord } from "@biliscript/core/shared/record";
import {
  normalizeTtsSettings, resolveTtsUrl, validateTtsProvider, type TtsProvider, type TtsSettings
} from "@biliscript/core/shared/tts";
import { BAILIAN_ASR_PRESET_ID, PRESETS, effectivePresetBaseUrl } from "@biliscript/core/settings/presets";
import { hasHostPermission, revokeOriginPermission, toPermissionMatchPattern } from "../core/host-permissions.js";
import { getProviderStore } from "../core/settings-snapshot.js";
import { playbackId, readTtsSettings, TTS_ACTIVE, TTS_SETTINGS, ttsOrigins, type TtsDraft, type TtsState, type TtsUpdate } from "./protocol.js";

export const TTS_KEYS = "ttsProviderKeys";
type TtsKeys = Record<string, { endpoint: string; key: string }>;

async function readKeys(): Promise<TtsKeys> {
  const raw = (await chrome.storage.local.get([TTS_KEYS]))[TTS_KEYS];
  if (!isRecord(raw)) return {};
  const entries = Object.entries(raw).filter((pair): pair is [string, TtsKeys[string]] =>
    isRecord(pair[1]) && typeof pair[1].endpoint === "string" && typeof pair[1].key === "string");
  return Object.fromEntries(entries);
}

function endpoint(provider: TtsProvider): string {
  return JSON.stringify([provider.kind, provider.baseUrl]);
}

function savedKey(keys: TtsKeys, provider: TtsProvider): string {
  const record = keys[provider.id];
  return record?.endpoint === endpoint(provider) ? record.key : "";
}

function official(baseUrl: string, host: string) {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && url.hostname === host;
  } catch {
    return false;
  }
}

async function linkedKey(provider: TtsProvider): Promise<string> {
  if (provider.kind === "azure" || provider.kind === "openai") return "";
  if (provider.kind === "sambert") {
    const asr = await getProviderStore("asr");
    const match = asr.providers.find(p => p.enabled && p.presetId === BAILIAN_ASR_PRESET_ID &&
      official(p.baseUrl, "dashscope.aliyuncs.com"));
    const key = match && asr.keys[match.id];
    if (key) return key;
  }
  const presetId = provider.kind === "sambert" ? "qwen" : provider.kind;
  const host = provider.kind === "sambert" ? "dashscope.aliyuncs.com" : new URL(resolveTtsUrl(provider)).hostname;
  const ai = await getProviderStore("ai");
  const preset = PRESETS.find(item => item.id === presetId);
  const match = ai.providers.find(p => p.enabled && p.presetId === presetId &&
    official(effectivePresetBaseUrl(p, preset), host));
  return match ? ai.keys[match.id] ?? "" : "";
}

export async function resolveTtsKey(draft: TtsDraft, keys?: TtsKeys): Promise<string> {
  const { provider, apiKey } = draft;
  validateTtsProvider(provider);
  for (const origin of ttsOrigins(provider)) {
    if (!await hasHostPermission(origin)) {
      throw new Error("语音平台缺少域名权限，请在语音合成设置中重新保存并授权。");
    }
  }
  const key = apiKey.trim() || savedKey(keys ?? await readKeys(), provider) || await linkedKey(provider);
  if (!key && provider.kind !== "openai") {
    throw new Error("当前语音平台没有可用的 API Key，请在语音合成设置中填写后重试。");
  }
  return key;
}

export async function getTtsState(): Promise<TtsState> {
  const [settings, keys] = await Promise.all([readTtsSettings(), readKeys()]);
  return { settings, saved: settings.providers.filter(p => savedKey(keys, p)).map(p => p.id) };
}

export async function releaseUnusedOrigins(previous: TtsProvider, settings: TtsSettings) {
  const current = settings.providers.flatMap(ttsOrigins).map(toPermissionMatchPattern);
  const origins = ttsOrigins(previous).filter(origin => !current.includes(toPermissionMatchPattern(origin)));
  if (!origins.length) return;
  const stores = await Promise.all([getProviderStore("ai"), getProviderStore("asr"), getProviderStore("search"), getProviderStore("live")]);
  const used = stores.flatMap(store => store.providers.map(p => toPermissionMatchPattern(p.baseUrl)));
  for (const origin of origins) {
    if (!used.includes(toPermissionMatchPattern(origin))) await revokeOriginPermission(origin);
  }
}

async function commit(update: TtsUpdate): Promise<TtsState> {
  const [settings, keys] = await Promise.all([readTtsSettings(), readKeys()]);
  const prior = settings.providers.find(p => p.id === settings.activeId);
  const nextKeys = { ...keys };
  const id = update.action === "delete" ? update.id : update.draft?.provider.id;
  const previous = settings.providers.find(p => p.id === id);
  if (update.action === "delete") {
    settings.providers = settings.providers.filter(p => p.id !== update.id);
    if (settings.activeId === update.id) settings.activeId = "";
    delete nextKeys[update.id];
  } else {
    settings.rate = update.rate;
    settings.voice = update.voice;
    settings.activeId = update.draft?.provider.id ?? "";
    if (update.draft) {
      const { provider, apiKey } = update.draft;
      await resolveTtsKey(update.draft, keys);
      if (previous) settings.providers[settings.providers.indexOf(previous)] = provider;
      else settings.providers.push(provider);
      if (apiKey.trim()) {
        nextKeys[provider.id] = { endpoint: endpoint(provider), key: apiKey.trim() };
      } else if (!savedKey(keys, provider)) {
        delete nextKeys[provider.id];
      }
    }
  }
  const normalized = normalizeTtsSettings(settings);
  if (normalized.activeId !== settings.activeId) throw new Error("语音平台配置无效，请检查设置。");
  const active = normalized.providers.find(p => p.id === normalized.activeId);
  await chrome.storage.local.set({ [TTS_KEYS]: nextKeys, [TTS_ACTIVE]: active ? playbackId(active) : "" });
  try {
    await chrome.storage.sync.set({ [TTS_SETTINGS]: { ...normalized, activeId: "" } });
  } catch {
    await chrome.storage.local.set({ [TTS_KEYS]: keys, [TTS_ACTIVE]: prior ? playbackId(prior) : "" });
    throw new Error("语音设置保存失败，请检查浏览器同步存储空间后重试。");
  }
  if (previous) await releaseUnusedOrigins(previous, normalized);
  return getTtsState();
}

let writes = Promise.resolve();
export function updateTtsSettings(update: TtsUpdate): Promise<TtsState> {
  const result = writes.then(() => commit(update));
  writes = result.then(() => {}, () => {});
  return result;
}
