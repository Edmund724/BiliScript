export const SMART_SEARCH_ACTIVE_ID = "__smart__";

export const DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS = 5;

export type SearchMode = "single" | "smart";

export function isSmartSearchActive(activeId: string | null | undefined): boolean {
  const id = String(activeId ?? "").trim();
  return id === "" || id === SMART_SEARCH_ACTIVE_ID;
}

export function resolveSearchMode(activeId: string | null | undefined): SearchMode {
  return isSmartSearchActive(activeId) ? "smart" : "single";
}

export function normalizeWebSearchMaxToolCalls(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS;
  }
  return Math.max(1, Math.min(20, Math.round(parsed)));
}
