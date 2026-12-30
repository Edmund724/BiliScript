import { isRecord } from "@biliscript/core/shared/record";
import {
  normalizeTtsSettings, resolveTtsCredential, validateTtsProvider,
  type TtsCredentialSources, type TtsProvider, type TtsSettings
} from "@biliscript/core/shared/tts";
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

async function credentialSources(provider: TtsProvider): Promise<TtsCredentialSources> {
  const [ai, asr, live] = await Promise.all([
    getProviderStore("ai"),
    provider.kind === "sambert" ? getProviderStore("asr") : Promise.resolve(undefined),
    provider.kind === "moss" ? getProviderStore("live") : Promise.resolve(undefined)
  ]);
  return {
    ai: ai.providers.map(item => ({
      presetId: item.presetId, baseUrl: item.baseUrl, protocol: item.protocol,
      enabled: item.enabled, key: ai.keys[item.id] ?? ""
    })),
    ...(asr ? {
      asr: asr.providers.map(item => ({
        presetId: item.presetId, baseUrl: item.baseUrl,
        enabled: item.enabled, key: asr.keys[item.id] ?? ""
      }))
    } : {}),
    ...(live ? {
      live: live.providers.map(item => ({
        presetId: item.presetId, baseUrl: item.baseUrl,
        enabled: item.enabled, key: live.keys[item.id] ?? ""
      }))
    } : {})
  };
}

export async function resolveTtsKey(
  draft: TtsDraft,
  keys?: TtsKeys,
  options: { requireVoice?: boolean } = {}
): Promise<string> {
  const { provider, apiKey } = draft;
  if (options.requireVoice === false) {
    if (!provider.baseUrl.trim()) throw new Error("请填写朗读平台地址。");
    ttsOrigins(provider);
  } else {
    validateTtsProvider(provider);
  }
  for (const origin of ttsOrigins(provider)) {
    if (!await hasHostPermission(origin)) {
      throw new Error("语音平台缺少域名权限，请在语音合成设置中重新保存并授权。");
    }
  }
  const direct = apiKey.trim() || savedKey(keys ?? await readKeys(), provider);
  const key = resolveTtsCredential(provider, await credentialSources(provider), direct);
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
  let changedProvider: TtsProvider | undefined;
  if (update.action === "delete") {
    changedProvider = settings.providers.find(p => p.id === update.id);
    settings.providers = settings.providers.filter(p => p.id !== update.id);
    if (settings.activeId === update.id) settings.activeId = "";
    delete nextKeys[update.id];
  } else if (update.action === "save") {
    const { provider, apiKey } = update.draft;
    validateTtsProvider(provider);
    await resolveTtsKey(update.draft, keys);
    const index = settings.providers.findIndex(p => p.id === provider.id);
    changedProvider = index >= 0 ? settings.providers[index] : undefined;
    if (index >= 0) settings.providers[index] = provider;
    else settings.providers.push(provider);
    if (apiKey.trim()) {
      nextKeys[provider.id] = { endpoint: endpoint(provider), key: apiKey.trim() };
    } else if (!savedKey(keys, provider)) {
      delete nextKeys[provider.id];
    }
  } else {
    if (typeof update.rate === "number") settings.rate = update.rate;
    if (typeof update.voice === "string") settings.voice = update.voice;
    if (update.activeId !== undefined) {
      const requested = update.activeId.trim();
      settings.activeId = settings.providers.some(p => p.id === requested) ? requested : "";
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
  if (changedProvider) await releaseUnusedOrigins(changedProvider, normalized);
  return getTtsState();
}

let writes = Promise.resolve();
export function updateTtsSettings(update: TtsUpdate): Promise<TtsState> {
  const result = writes.then(() => commit(update));
  writes = result.then(() => {}, () => {});
  return result;
}
