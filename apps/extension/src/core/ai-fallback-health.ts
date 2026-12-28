import { cooldownMs, isFailureKind } from "@biliscript/core/shared/fallback-policy";
import { isRecord } from "@biliscript/core/shared/record";
import type { AiFallbackHealthMessage } from "../shared/messaging-protocol.js";
import { createSerialQueue } from "../shared/serial-queue.js";
import { AI_PROVIDER_KEYS_STORAGE } from "./ai-provider-store.js";
import {
  AI_COOLDOWNS_KEY, AI_FALLBACK_PREFS_KEY, aiCooldownKey, fallbackBaseUrl, normalizeAiFallbackPrefs, type AiCooldownMap
} from "./ai-fallback-prefs.js";

const writes = createSerialQueue();

function normalizeCooldowns(raw: unknown): AiCooldownMap {
  const result: AiCooldownMap = {};
  if (!isRecord(raw)) return result;
  for (const [key, item] of Object.entries(raw)) {
    if (!key.startsWith("[") || !isRecord(item) || !isFailureKind(item.failure) ||
        typeof item.level !== "number" || !Number.isSafeInteger(item.level) || item.level < (item.failure === "first-response" ? 0 : 1) ||
        typeof item.cooldownUntil !== "number" || !Number.isSafeInteger(item.cooldownUntil) ||
        item.cooldownUntil < Date.now() - 60 * 60_000) continue;
    result[key] = { failure: item.failure, cooldownUntil: item.cooldownUntil, level: item.level };
  }
  return result;
}

export async function readAiFallbackState() {
  const stored = await chrome.storage.local.get([AI_FALLBACK_PREFS_KEY, AI_COOLDOWNS_KEY]);
  const prefs = normalizeAiFallbackPrefs(stored[AI_FALLBACK_PREFS_KEY]);
  const cooldowns = prefs.enabled && prefs.expanded ? normalizeCooldowns(stored[AI_COOLDOWNS_KEY]) : {};
  return { ok: true as const, prefs, cooldowns };
}

export function recordAiFallbackHealth({ target, failure, retryAfterMs }: AiFallbackHealthMessage) {
  return writes.enqueue(async () => {
    if (typeof target?.providerId !== "string" || !target.providerId || typeof target.model !== "string" ||
        !target.model || !fallbackBaseUrl(target.baseUrl)) return { ok: false };
    const { prefs, cooldowns } = await readAiFallbackState();
    if (!prefs.enabled || !prefs.expanded) return { ok: false };
    const key = aiCooldownKey(target);
    const previous = cooldowns[key];
    const now = Date.now();
    if (failure === null) {
      if (!previous || previous.cooldownUntil > now) return { ok: true };
      delete cooldowns[key];
    } else {
      const initialLevel = failure === "first-response" ? 0 : 1;
      const level = previous?.failure === failure && previous.cooldownUntil <= now ? previous.level + 1 : initialLevel;
      const cooldownUntil = level === 0 ? now : now + cooldownMs(failure, level, retryAfterMs);
      if (previous && previous.cooldownUntil >= cooldownUntil && previous.cooldownUntil > now) return { ok: true };
      cooldowns[key] = { level, failure, cooldownUntil };
    }
    await chrome.storage.local.set({ [AI_COOLDOWNS_KEY]: cooldowns });
    return { ok: true };
  });
}

export async function resetChangedAiCooldowns(changes: Record<string, chrome.storage.StorageChange>) {
  const change = changes[AI_PROVIDER_KEYS_STORAGE];
  if (!change) return;
  const before = isRecord(change.oldValue) ? change.oldValue : {};
  const after = isRecord(change.newValue) ? change.newValue : {};
  const prefixes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => before[id] !== after[id]).map(id => "[" + JSON.stringify(id) + ",");
  if (!prefixes.length) return;
  await writes.enqueue(async () => {
    const raw = await chrome.storage.local.get(AI_COOLDOWNS_KEY);
    const cooldowns = normalizeCooldowns(raw[AI_COOLDOWNS_KEY]);
    const removed = Object.keys(cooldowns).filter(key => prefixes.some(prefix => key.startsWith(prefix)));
    if (!removed.length) return;
    for (const key of removed) delete cooldowns[key];
    await chrome.storage.local.set({ [AI_COOLDOWNS_KEY]: cooldowns });
  }).catch(() => {});
}
