export const TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE = "tencentAsrFlashExhaustedMonth";

const YEAR_MONTH_RE = /^\d{4}-\d{2}$/;

export interface TencentFlashQuotaStore {
  getExhaustedMonth: () => Promise<string>;
  markExhaustedMonth: (month: string) => Promise<void>;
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

export function createMemoryTencentFlashQuotaStore(
  initialMonth = ""
): TencentFlashQuotaStore {
  let month = normalizeTencentFlashExhaustedMonth(initialMonth);
  return {
    async getExhaustedMonth(): Promise<string> {
      return month;
    },
    async markExhaustedMonth(nextMonth: string): Promise<void> {
      const normalized = normalizeTencentFlashExhaustedMonth(nextMonth);
      if (normalized) {
        month = normalized;
      }
    }
  };
}
