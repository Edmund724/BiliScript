import { normalizeDeclaredThinkingLevels } from "@biliscript/core/ai/thinking-profiles";
import type { ThinkingLevel } from "@biliscript/core/ai/thinking-levels";
import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import type { StorageArea } from "@biliscript/core/shared/storage-area";

export const MAGPIE_THINKING_LEVELS_STORAGE = "magpieModelThinkingLevels";

export type MagpieThinkingLevelsMap = Record<string, Record<string, ThinkingLevel[]>>;

function normalizeMagpieGatewayKey(baseUrl: unknown): string {
  return normalizeBaseUrl(baseUrl).replace(/\/v1$/i, "");
}

function defaultStorage(): StorageArea | undefined {
  return typeof chrome !== "undefined" && chrome?.storage?.local ? chrome.storage.local : undefined;
}

export function normalizeMagpieThinkingLevelsMap(raw: unknown): MagpieThinkingLevelsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: MagpieThinkingLevelsMap = {};
  for (const [rawBaseUrl, models] of Object.entries(raw)) {
    const baseUrl = normalizeMagpieGatewayKey(rawBaseUrl);
    if (!baseUrl || !models || typeof models !== "object" || Array.isArray(models)) continue;
    const normalizedModels: Record<string, ThinkingLevel[]> = {};
    for (const [rawModelId, rawLevels] of Object.entries(models)) {
      const modelId = rawModelId.trim();
      if (!modelId) continue;
      const levels = normalizeDeclaredThinkingLevels(rawLevels);
      if (levels.length > 0) {
        normalizedModels[modelId] = levels;
      }
    }
    if (Object.keys(normalizedModels).length > 0) {
      out[baseUrl] = normalizedModels;
    }
  }
  return out;
}

export function lookupMagpieModelThinkingLevels(
  map: MagpieThinkingLevelsMap,
  baseUrl: unknown,
  model: unknown
): ThinkingLevel[] | undefined {
  const key = normalizeMagpieGatewayKey(baseUrl);
  const modelId = typeof model === "string" ? model.trim() : "";
  if (!key || !modelId) return undefined;
  const levels = map[key]?.[modelId];
  return levels && levels.length > 0 ? levels : undefined;
}

export async function readMagpieThinkingLevelsMap(storage: StorageArea | undefined = defaultStorage()): Promise<MagpieThinkingLevelsMap> {
  if (!storage) return {};
  try {
    const data = await storage.get([MAGPIE_THINKING_LEVELS_STORAGE]);
    return normalizeMagpieThinkingLevelsMap(data?.[MAGPIE_THINKING_LEVELS_STORAGE]);
  } catch {
    return {};
  }
}

export async function readMagpieModelThinkingLevels(
  baseUrl: unknown,
  model: unknown,
  storage: StorageArea | undefined = defaultStorage()
): Promise<ThinkingLevel[] | undefined> {
  const map = await readMagpieThinkingLevelsMap(storage);
  return lookupMagpieModelThinkingLevels(map, baseUrl, model);
}

export async function saveMagpieModelThinkingLevels(
  baseUrl: string,
  modelThinkingLevels: Readonly<Record<string, readonly ThinkingLevel[]>> | undefined,
  storage: StorageArea | undefined = defaultStorage()
): Promise<void> {
  const key = normalizeMagpieGatewayKey(baseUrl);
  if (!storage || !key) return;
  try {
    const next = await readMagpieThinkingLevelsMap(storage);
    const normalizedModels: Record<string, ThinkingLevel[]> = {};
    if (modelThinkingLevels) {
      for (const [rawModelId, rawLevels] of Object.entries(modelThinkingLevels)) {
        const modelId = rawModelId.trim();
        if (!modelId) continue;
        const levels = normalizeDeclaredThinkingLevels(rawLevels);
        if (levels.length > 0) {
          normalizedModels[modelId] = levels;
        }
      }
    }
    if (Object.keys(normalizedModels).length > 0) {
      next[key] = normalizedModels;
    } else {
      delete next[key];
    }
    await storage.set({ [MAGPIE_THINKING_LEVELS_STORAGE]: next });
  } catch {
    // 缓存写入失败不阻塞模型列表拉取，后续会回退到内置模型名规则。
  }
}
