import { withTimeout } from "@biliscript/core/shared/error-helpers";
import type { TencentAsrFlashQuotaMessage } from "../shared/messaging-protocol.js";

export const TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE = "tencentAsrFlashExhaustedMonth";

const YEAR_MONTH_RE = /^\d{4}-\d{2}$/;
const QUOTA_SYNC_TIMEOUT_MS = 3000;

export interface TencentFlashQuotaStore {
  getExhaustedMonth: () => Promise<string>;
  markExhaustedMonth: (month: string) => Promise<void>;
}

let memoryExhaustedMonth: string | null = null;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

export function formatLocalYearMonth(nowMs: number = Date.now()): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const date = new Date(safeMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function normalizeTencentFlashExhaustedMonth(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  return YEAR_MONTH_RE.test(trimmed) ? trimmed : "";
}

export function isTencentFlashMonthExhausted(
  exhaustedMonth: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  const normalized = normalizeTencentFlashExhaustedMonth(exhaustedMonth);
  return Boolean(normalized && normalized === formatLocalYearMonth(nowMs));
}

export function hasLocalStorageAccess(): boolean {
  return (
    typeof chrome !== "undefined" &&
    Boolean(chrome?.storage?.local) &&
    typeof chrome.storage.local.get === "function"
  );
}

export function setTencentFlashExhaustedMonthMemory(month: string | null): void {
  if (month === null) {
    memoryExhaustedMonth = null;
    return;
  }
  memoryExhaustedMonth = normalizeTencentFlashExhaustedMonth(month);
}

export function getTencentFlashExhaustedMonthMemory(): string | null {
  return memoryExhaustedMonth;
}

export function resetTencentFlashExhaustedMonthMemory(): void {
  memoryExhaustedMonth = null;
}

export async function readTencentFlashExhaustedMonthFromStorage(): Promise<string> {
  if (!hasLocalStorageAccess()) {
    return "";
  }
  try {
    const raw = await chrome.storage.local.get([TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]);
    return normalizeTencentFlashExhaustedMonth(raw?.[TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]);
  } catch {
    return "";
  }
}

export async function writeTencentFlashExhaustedMonthToStorage(month: string): Promise<void> {
  const normalized = normalizeTencentFlashExhaustedMonth(month);
  if (!normalized) {
    await clearTencentFlashExhaustedMonthFromStorage();
    return;
  }
  if (!hasLocalStorageAccess() || typeof chrome.storage.local.set !== "function") {
    return;
  }
  try {
    await chrome.storage.local.set({ [TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]: normalized });
  } catch {
  }
}

export async function clearTencentFlashExhaustedMonthFromStorage(): Promise<void> {
  if (!hasLocalStorageAccess()) {
    return;
  }
  try {
    if (typeof chrome.storage.local.remove === "function") {
      await chrome.storage.local.remove(TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE);
    } else if (typeof chrome.storage.local.set === "function") {
      await chrome.storage.local.set({ [TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]: "" });
    }
  } catch {
  }
}

async function notifyBackgroundTencentFlashQuota(
  message: TencentAsrFlashQuotaMessage
): Promise<void> {
  if (typeof chrome === "undefined" || typeof chrome?.runtime?.sendMessage !== "function") {
    return;
  }
  try {
    await withTimeout(
      new Promise<void>((resolve) => {
        let settled = false;
        const done = (): void => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const maybePromise: unknown = chrome.runtime.sendMessage(message, () => {
            void chrome.runtime?.lastError;
            done();
          });
          if (isPromiseLike(maybePromise)) {
            void Promise.resolve(maybePromise).then(done, done);
          }
        } catch {
          done();
        }
      }),
      QUOTA_SYNC_TIMEOUT_MS,
      new Error("tencent-asr-flash-quota timeout")
    );
  } catch {
  }
}

export async function getTencentFlashExhaustedMonth(): Promise<string> {
  if (memoryExhaustedMonth !== null) {
    return memoryExhaustedMonth;
  }
  if (!hasLocalStorageAccess()) {
    return "";
  }
  const stored = await readTencentFlashExhaustedMonthFromStorage();
  memoryExhaustedMonth = stored;
  return stored;
}

export async function markTencentFlashExhaustedMonth(month: string): Promise<void> {
  const normalized = normalizeTencentFlashExhaustedMonth(month);
  if (!normalized) {
    return;
  }
  memoryExhaustedMonth = normalized;
  if (hasLocalStorageAccess()) {
    await writeTencentFlashExhaustedMonthToStorage(normalized);
    return;
  }
  await notifyBackgroundTencentFlashQuota({
    type: "tencent-asr-flash-quota",
    op: "set",
    month: normalized
  });
}

export async function clearTencentFlashExhaustedMonth(): Promise<void> {
  memoryExhaustedMonth = "";
  if (hasLocalStorageAccess()) {
    await clearTencentFlashExhaustedMonthFromStorage();
    return;
  }
  await notifyBackgroundTencentFlashQuota({
    type: "tencent-asr-flash-quota",
    op: "clear"
  });
}

export const defaultTencentFlashQuotaStore: TencentFlashQuotaStore = {
  getExhaustedMonth: getTencentFlashExhaustedMonth,
  markExhaustedMonth: markTencentFlashExhaustedMonth
};
