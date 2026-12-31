import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import { createProviderStore } from "../core/provider-store.js";
import type { LiveProviderType } from "./live-protocol-constants.js";
import { LIVE_PROVIDERS_STORAGE, LIVE_PROVIDER_KEYS_STORAGE } from "./live-provider-storage-keys.js";

export type { LiveProviderType };

export { LIVE_PROVIDERS_STORAGE, LIVE_PROVIDER_KEYS_STORAGE };
export const MOSS_LIVE_DEFAULT_BASE_URL = "https://api.moss.cn";
const LEGACY_MOSS_LIVE_HOST = "api.mosi.cn";
export const DEFAULT_LIVE_MODEL = "moss-live-1.0";
export const GEMINI_LIVE_DEFAULT_MODEL = "gemini-3.8-live";
export const GEMINI_LIVE_FALLBACK_MODELS = [
  GEMINI_LIVE_DEFAULT_MODEL,
  "gemini-2.5-flash-native-audio-preview-12-2025"
] as const;

function isLiveProviderType(value: string): value is LiveProviderType {
  return value === "moss-live" || value === "gemini-live";
}

export interface LiveProvider {
  id: string;
  presetId: string;
  name: string;
  type: LiveProviderType;
  baseUrl: string;
  model: string;
  enabled: boolean;
  apiKey?: string;
  liveGeminiNativeSearch?: boolean;
  voiceId?: string;
}

export interface LiveVoice {
  id: string;
  name: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isGeminiLiveProvider(value: { type?: unknown; presetId?: unknown }): boolean {
  return value.type === "gemini-live" || value.presetId === "gemini-live";
}

function migrateLegacyMossLiveBaseUrl(baseUrl: unknown): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return MOSS_LIVE_DEFAULT_BASE_URL;
  try {
    const parsed = new URL(normalized);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === LEGACY_MOSS_LIVE_HOST &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password
    ) {
      parsed.hostname = "api.moss.cn";
      return normalizeBaseUrl(parsed.toString()) || MOSS_LIVE_DEFAULT_BASE_URL;
    }
  } catch {
  }
  return normalized;
}

export function normalizeLiveProvider(item: unknown): LiveProvider | null {
  if (!isObjectRecord(item)) return null;
  const id = String(item.id || "").trim();
  if (!id) return null;
  const presetId = String(item.presetId || "").trim();
  const type = String(item.type || "").trim() || (presetId === "gemini-live" ? "gemini-live" : "moss-live");
  if (!isLiveProviderType(type)) return null;
  const gemini = type === "gemini-live";
  const voiceId = String(item.voiceId || "").trim();
  return {
    id,
    presetId: presetId || (gemini ? "gemini-live" : "moss-live"),
    name: String(item.name || "").trim() || (gemini ? "Gemini Live" : "MOSS Live"),
    type,
    baseUrl: gemini
      ? normalizeBaseUrl(item.baseUrl) || "https://generativelanguage.googleapis.com"
      : migrateLegacyMossLiveBaseUrl(item.baseUrl),
    model: String(item.model || "").trim() || (gemini ? GEMINI_LIVE_DEFAULT_MODEL : DEFAULT_LIVE_MODEL),
    enabled: item.enabled !== false,
    ...(gemini && typeof item.liveGeminiNativeSearch === "boolean" ? { liveGeminiNativeSearch: item.liveGeminiNativeSearch } : {}),
    ...(voiceId ? { voiceId } : {})
  };
}

export function resolveActiveLiveProviderId(
  providers: ReadonlyArray<{ id?: string | null }> | null | undefined,
  activeId?: string | null
): string {
  const list = Array.isArray(providers) ? providers : [];
  const trimmed = String(activeId || "").trim();
  if (trimmed && list.some((p) => String(p?.id || "").trim() === trimmed)) {
    return trimmed;
  }
  return String(list[0]?.id || "").trim();
}

export interface LiveProviderPreset {
  id: string;
  name: string;
  type: LiveProviderType;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
  note?: string;
}

export const LIVE_PROVIDER_PRESETS: readonly LiveProviderPreset[] = [
  {
    id: "moss-live",
    name: "MOSS Live",
    type: "moss-live",
    baseUrl: MOSS_LIVE_DEFAULT_BASE_URL,
    model: DEFAULT_LIVE_MODEL,
    requiresKey: true,
    note: "MOSS Live 1.0 全双工实时语音伴看"
  },
  {
    id: "gemini-live",
    name: "Gemini Live",
    type: "gemini-live",
    baseUrl: "https://generativelanguage.googleapis.com",
    model: GEMINI_LIVE_DEFAULT_MODEL,
    requiresKey: false,
    note: "Gemini Live 全双工实时音画伴看"
  }
];

const providerStore = createProviderStore<LiveProvider>({
  listStorageKey: LIVE_PROVIDERS_STORAGE,
  keysStorageKey: LIVE_PROVIDER_KEYS_STORAGE,
  normalizeProvider: normalizeLiveProvider
});

export const liveProviderStore = {
  ...providerStore,
  saveProviders: (items: unknown[]) =>
    providerStore.saveProviders(
      items.map((item) => {
        if (!isObjectRecord(item) || !isGeminiLiveProvider(item)) return item;
        const { apiKey: _apiKey, ...withoutKey } = item;
        return withoutKey;
      })
    )
};
