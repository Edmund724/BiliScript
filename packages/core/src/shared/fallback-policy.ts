export const FIRST_RESPONSE_SECONDS = 15;

const labels = {
  "first-response": "首响超时",
  "rate-limit": "已达限速",
  balance: "余额不足",
  auth: "鉴权失败",
  timeout: "请求超时",
  connection: "连接中断",
  server: "服务端错误",
  other: "请求失败"
};

export type FailureKind = keyof typeof labels;

export function isFailureKind(value: unknown): value is FailureKind {
  return typeof value === "string" && Object.hasOwn(labels, value);
}

export function failureLabel(kind: FailureKind): string {
  return labels[kind];
}

export function classifyFailure(error: unknown): FailureKind {
  const status = Number(error && typeof error === "object" && "status" in error ? error.status : 0);
  if (status === 429) return "rate-limit";
  if (status === 402) return "balance";
  if (status === 401 || status === 403) return "auth";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500 && status < 600) return "server";
  if (status > 0) return "other";
  const message = error instanceof Error ? error.message : String(error);
  if ((error instanceof Error && error.name === "TimeoutError") || /timeout|timed out|超时/i.test(message)) return "timeout";
  if (/failed to fetch|fetch failed|load failed|network ?error|network request failed|connection (?:closed|reset|lost)|net::err_|ECONNRESET|连接中断|连接已断开/i.test(message)) return "connection";
  return "other";
}

export function parseRetryAfterMs(raw: string | null | undefined, now = Date.now()): number | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? Math.round(seconds * 1000) : Date.parse(value) - now;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}

export function cooldownMs(kind: FailureKind, level: number, retryAfterMs?: number): number {
  const minute = 60_000;
  if (kind === "balance") return 60 * minute;
  if (kind === "auth") return 10 * minute;
  const factor = 2 ** (level - 1);
  if (kind === "rate-limit" && retryAfterMs && Number.isFinite(retryAfterMs) && retryAfterMs > 0) return retryAfterMs;
  if (kind === "rate-limit" || kind === "first-response") return Math.min(factor, 30) * minute;
  return Math.min(5 * factor, 60) * minute;
}
