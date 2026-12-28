import type { FailureKind } from "@biliscript/core/shared/fallback-policy";
import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import { isRecord } from "@biliscript/core/shared/record";
import { buildModelOptionValue } from "@biliscript/core/shared/selected-provider";

export const AI_FALLBACK_PREFS_KEY = "aiRateLimitFallback";

export interface AiFallbackTarget {
  providerId: string;
  model: string;
  baseUrl: string;
}

export const AI_COOLDOWNS_KEY = "aiModelCooldowns";
export type AiCooldownMap = Record<string, { failure: FailureKind; cooldownUntil: number; level: number }>;

export function aiCooldownKey({ providerId, baseUrl, model }: AiFallbackTarget): string {
  return JSON.stringify([providerId, normalizeBaseUrl(baseUrl), model]);
}

export interface AiFallbackPrefs {
  expanded?: boolean;
  enabled: boolean;
  targets: AiFallbackTarget[];
}

export function fallbackBaseUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const baseUrl = normalizeBaseUrl(value);
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.username || url.password || url.search || url.hash ? null : baseUrl;
  } catch {
    return null;
  }
}

export function normalizeAiFallbackPrefs(value: unknown): AiFallbackPrefs {
  if (!isRecord(value) || !Array.isArray(value.targets)) return { enabled: false, targets: [] };
  const targets: AiFallbackTarget[] = [];
  const seen = new Set<string>();
  for (const target of value.targets) {
    if (!isRecord(target)) continue;
    const providerId = typeof target.providerId === "string" ? target.providerId.trim() : "";
    const model = typeof target.model === "string" ? target.model.trim() : "";
    const baseUrl = fallbackBaseUrl(target.baseUrl);
    if (!providerId || !model || !baseUrl) continue;
    const key = buildModelOptionValue(providerId, model);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ providerId, model, baseUrl });
  }
  return { enabled: value.enabled === true, ...(value.expanded === true ? { expanded: true } : {}), targets };
}

export async function loadAiFallbackPrefs(): Promise<AiFallbackPrefs> {
  try {
    const stored = await chrome.storage.local.get(AI_FALLBACK_PREFS_KEY);
    return normalizeAiFallbackPrefs(stored[AI_FALLBACK_PREFS_KEY]);
  } catch {
    return { enabled: false, targets: [] };
  }
}

export async function saveAiFallbackPrefs(prefs: AiFallbackPrefs): Promise<void> {
  await chrome.storage.local.set({ [AI_FALLBACK_PREFS_KEY]: normalizeAiFallbackPrefs(prefs) });
}
