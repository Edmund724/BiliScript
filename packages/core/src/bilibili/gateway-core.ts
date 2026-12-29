import type { HttpStreamPort, HttpStreamRequest } from "../ports/http-stream.js";

export type JsonRequestOptions = Pick<HttpStreamRequest, "signal" | "timeoutMs">;
export type JsonTransport = (url: string, options?: JsonRequestOptions) => Promise<unknown>;

export type BiliJsonTransport = JsonTransport | HttpStreamPort;

export const VIDEO_TAGS_TIMEOUT_MS = 2500;

export const BILI_DEFAULT_REFERRER = "https://www.bilibili.com/" as const;
export const BILI_DM_VIEW_URL = "https://api.bilibili.com/x/v2/dm/view";
export const BILI_SUBTITLE_CDN = "https://aisubtitle.hdslb.com/bfs/";

export const BILI_JSON_REQUEST_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  "Cache-Control": "no-cache",
  Pragma: "no-cache"
});

export function isBiliUrl(url: unknown): boolean {
  try {
    const parsed = new URL(String(url || ""));
    const host = parsed.hostname;
    return host === "api.bilibili.com" || host.endsWith(".hdslb.com");
  } catch {
    return false;
  }
}

export function buildBiliJsonRequest(url: string): HttpStreamRequest {
  const isBiliRequest = isBiliUrl(url);
  if (isBiliRequest) {
    return {
      url,
      method: "GET",
      credentials: url.startsWith(`${BILI_DM_VIEW_URL}?`) || url.startsWith(BILI_SUBTITLE_CDN) ? "omit" : "include",
      headers: { ...BILI_JSON_REQUEST_HEADERS },
      referrer: BILI_DEFAULT_REFERRER
    };
  }
  return {
    url,
    method: "GET",
    credentials: "include"
  };
}

export function createHttpStreamJsonTransport(http: HttpStreamPort): JsonTransport {
  return async (url, options) => {
    const response = await http.request({ ...buildBiliJsonRequest(url), ...options });
    if (!response.ok) {
      await response.cancel();
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    }
    return response.json();
  };
}

export function resolveJsonTransport(transport: BiliJsonTransport): JsonTransport {
  if (typeof transport === "function") {
    return transport;
  }
  return createHttpStreamJsonTransport(transport);
}
