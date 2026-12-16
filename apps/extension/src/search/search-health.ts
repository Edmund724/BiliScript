import { RETIRED_SEARCH_PRESET_IDS } from "@biliscript/core/settings/presets";
import { createSerialQueue } from "../shared/serial-queue.js";

const healthWrites = createSerialQueue();
const RETIRED_HEALTH_PRESET_SET = new Set<string>(RETIRED_SEARCH_PRESET_IDS);

export interface SearchAttempt {
  ok: boolean;
  latencyMs: number;
}

export interface SearchProviderHealth {
  attempts: SearchAttempt[];
  consecutiveFailures: number;
  cooldownLevel: number;
  cooldownUntil: number;
}

export type SearchHealthMap = Record<string, SearchProviderHealth>;

export const SEARCH_HEALTH_KEY = "biliscript_search_health";
export const SEARCH_HEALTH_WINDOW = 20;
export const SEARCH_COOLDOWN_FAILURE_THRESHOLD = 3;
export const SEARCH_COOLDOWN_BASE_MS = 300_000;
export const SEARCH_COOLDOWN_MAX_MS = 3_600_000;

const finiteNumber = (value: unknown, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function clampNonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function normalizeCount(value: unknown): number {
  const count = finiteNumber(value, 0);
  return Number.isInteger(count) && count >= 0 ? count : 0;
}

function normalizeUntil(value: unknown): number {
  const until = finiteNumber(value, 0);
  return until > 0 ? until : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeAttempt(value: unknown): SearchAttempt | null {
  if (!isRecord(value)) return null;
  return { ok: value.ok === true, latencyMs: clampNonNegativeFinite(finiteNumber(value.latencyMs, 0)) };
}

export function normalizeSearchHealth(entry: unknown): SearchProviderHealth | null {
  if (!isRecord(entry) || !Array.isArray(entry.attempts)) return null;
  const attempts = entry.attempts
    .map(normalizeAttempt)
    .filter((attempt): attempt is SearchAttempt => attempt !== null)
    .slice(-SEARCH_HEALTH_WINDOW);
  return {
    attempts,
    consecutiveFailures: normalizeCount(entry.consecutiveFailures),
    cooldownLevel: normalizeCount(entry.cooldownLevel),
    cooldownUntil: normalizeUntil(entry.cooldownUntil)
  };
}

export function normalizeSearchHealthMap(raw: unknown): SearchHealthMap {
  const map: SearchHealthMap = {};
  if (!isRecord(raw)) return map;
  for (const [key, value] of Object.entries(raw)) {
    const presetId = key.trim();
    if (!presetId || RETIRED_HEALTH_PRESET_SET.has(presetId)) continue;
    const entry = normalizeSearchHealth(value);
    if (entry) map[presetId] = entry;
  }
  return map;
}

export interface ApplySearchAttemptInput {
  current: SearchProviderHealth | null | undefined;
  ok: boolean;
  latencyMs: number;
  now: number;
}

export function applySearchAttempt({
  current,
  ok,
  latencyMs,
  now
}: ApplySearchAttemptInput): SearchProviderHealth {
  const attempts = [
    ...(current?.attempts ?? []),
    { ok, latencyMs: clampNonNegativeFinite(latencyMs) }
  ].slice(-SEARCH_HEALTH_WINDOW);

  if (ok) {
    return { attempts, consecutiveFailures: 0, cooldownLevel: 0, cooldownUntil: 0 };
  }

  const consecutiveFailures = normalizeCount(current?.consecutiveFailures) + 1;
  const cooldownLevel = normalizeCount(current?.cooldownLevel);
  const cooldownUntil = normalizeUntil(current?.cooldownUntil);
  const at = Number.isFinite(now) ? now : 0;
  if (consecutiveFailures >= SEARCH_COOLDOWN_FAILURE_THRESHOLD && at >= cooldownUntil) {
    const level = cooldownLevel + 1;
    const duration = Math.min(SEARCH_COOLDOWN_BASE_MS * 2 ** (level - 1), SEARCH_COOLDOWN_MAX_MS);
    return { attempts, consecutiveFailures: 0, cooldownLevel: level, cooldownUntil: at + duration };
  }
  return { attempts, consecutiveFailures, cooldownLevel, cooldownUntil };
}

export function cooldownUntilByPresetId(
  health: SearchHealthMap | null | undefined,
  now: number
): Record<string, number> {
  const at = Number.isFinite(now) ? now : 0;
  const map: Record<string, number> = {};
  for (const [presetId, entry] of Object.entries(health ?? {})) {
    const until = normalizeUntil(entry?.cooldownUntil);
    if (until > at) map[presetId] = until;
  }
  return map;
}

export async function readStoredSearchHealth(): Promise<SearchHealthMap> {
  const raw = await chrome.storage.local.get(SEARCH_HEALTH_KEY);
  return normalizeSearchHealthMap(raw?.[SEARCH_HEALTH_KEY]);
}

export function readSearchHealth(): Promise<SearchHealthMap> {
  return readStoredSearchHealth().catch(() => ({}));
}

export interface RecordSearchAttemptInput {
  presetId: string;
  ok: boolean;
  latencyMs: number;
  now?: number;
}

export async function recordSearchAttempt({
  presetId,
  ok,
  latencyMs,
  now
}: RecordSearchAttemptInput): Promise<void> {
  const id = presetId.trim();
  if (!id || RETIRED_HEALTH_PRESET_SET.has(id)) return;
  const at = now !== undefined && Number.isFinite(now) ? now : Date.now();
  await healthWrites.enqueue(async () => {
    const map = await readStoredSearchHealth();
    map[id] = applySearchAttempt({ current: map[id], ok, latencyMs, now: at });
    await chrome.storage.local.set({ [SEARCH_HEALTH_KEY]: map });
  }).catch(() => {});
}
