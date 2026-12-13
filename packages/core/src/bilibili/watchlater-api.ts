import type { HttpStreamPort, HttpStreamRequest } from "../ports/http-stream.js";
import { BILI_DEFAULT_REFERRER } from "./gateway-core.js";

export const BILI_WATCHLATER_DELETE_API = "https://api.bilibili.com/x/v2/history/toview/del" as const;

const POS_INT_RE = /^[1-9]\d*$/;

export interface RemoveFromWatchLaterInput {
  readonly aid: string | number;
  readonly csrf: string;
  readonly signal?: AbortSignal;
}

export interface RemoveFromWatchLaterDeps {
  readonly http: HttpStreamPort;
}

export interface RemoveFromWatchLaterResult {
  readonly ok: true;
  readonly aid: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeWatchLaterAid(aid: unknown): string {
  const normalized = String(aid ?? "").trim();
  return POS_INT_RE.test(normalized) ? normalized : "";
}

export function extractBiliCsrfFromCookie(cookieString: unknown): string {
  if (typeof cookieString !== "string" || !cookieString) {
    return "";
  }
  const segments = cookieString.split(";");
  for (const segment of segments) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex < 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key !== "bili_jct") continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!rawValue) return "";
    try {
      return decodeURIComponent(rawValue).trim();
    } catch {
      return rawValue;
    }
  }
  return "";
}

export function buildWatchLaterDeleteBody(input: { readonly aid: string | number; readonly csrf: string }): string {
  const aid = normalizeWatchLaterAid(input.aid);
  if (!aid) {
    throw new Error("缺少有效的视频 aid，无法从稍后再看移除");
  }
  const csrf = String(input.csrf ?? "").trim();
  if (!csrf) {
    throw new Error("未检测到 B 站登录凭据（bili_jct），请登录后重试");
  }
  const params = new URLSearchParams();
  params.set("aid", aid);
  params.set("csrf", csrf);
  return params.toString();
}

export function buildWatchLaterDeleteRequest(input: RemoveFromWatchLaterInput): HttpStreamRequest {
  const body = buildWatchLaterDeleteBody(input);
  return {
    url: BILI_WATCHLATER_DELETE_API,
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
    },
    referrer: BILI_DEFAULT_REFERRER,
    body,
    ...(input.signal !== undefined ? { signal: input.signal } : {})
  };
}

export function parseWatchLaterDeleteResponse(payload: unknown): { readonly ok: true } {
  if (!isPlainRecord(payload)) {
    throw new Error("稍后再看移除接口返回格式异常");
  }
  const code = Number(payload.code);
  if (!Number.isFinite(code)) {
    throw new Error("稍后再看移除接口返回状态码缺失");
  }
  if (code === 0) {
    return { ok: true };
  }
  if (code === -101) {
    throw new Error("未登录 B 站账号，无法从稍后再看移除");
  }
  if (code === -111) {
    throw new Error("B 站登录状态校验失败，请刷新页面后重试");
  }
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  throw new Error(message ? `从稍后再看移除失败（${code}）：${message}` : `从稍后再看移除失败（${code}）`);
}

export async function removeFromBiliWatchLater(
  input: RemoveFromWatchLaterInput,
  deps: RemoveFromWatchLaterDeps
): Promise<RemoveFromWatchLaterResult> {
  const aid = normalizeWatchLaterAid(input.aid);
  const request = buildWatchLaterDeleteRequest(input);
  const response = await deps.http.request(request);
  if (!response.ok) {
    throw new Error(`稍后再看移除请求失败（HTTP ${response.status}）`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("稍后再看移除接口返回了无效 JSON");
  }
  parseWatchLaterDeleteResponse(payload);
  return { ok: true, aid };
}
