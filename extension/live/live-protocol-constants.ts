export type LiveProviderType = "moss-live" | "gemini-live";

export const DEFAULT_MOSS_LIVE_WS_URL = "wss://api.mosi.cn/v1/realtime?model=moss-live-1.0";
export const DEFAULT_GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

export function resolveMossLiveWsUrl(baseUrl?: string, model?: string): string {
  const rawUrl = String(baseUrl || "").trim() || "https://api.mosi.cn";
  const selectedModel = String(model || "").trim() || "moss-live-1.0";
  try {
    const parsed = new URL(rawUrl);
    const wsProtocol = parsed.protocol === "http:" ? "ws:" : "wss:";
    const host = parsed.host;
    let path = parsed.pathname;
    if (!path || path === "/") {
      path = "/v1/realtime";
    } else if (path.endsWith("/realtime")) {
    } else if (path.endsWith("/v1")) {
      path = path + "/realtime";
    } else {
      path = path.replace(/\/+$/, "") + "/v1/realtime";
    }
    return `${wsProtocol}//${host}${path}?model=${encodeURIComponent(selectedModel)}`;
  } catch {
    return `wss://api.mosi.cn/v1/realtime?model=${encodeURIComponent(selectedModel)}`;
  }
}

export function resolveGeminiLiveWsUrl(baseUrl?: string): string {
  const rawUrl = String(baseUrl || "").trim() || "https://generativelanguage.googleapis.com";
  try {
    const parsed = new URL(rawUrl);
    const wsProtocol = parsed.protocol === "http:" || parsed.protocol === "ws:" ? "ws:" : "wss:";
    const host = parsed.host || "generativelanguage.googleapis.com";
    return `${wsProtocol}//${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`;
  } catch {
    return DEFAULT_GEMINI_LIVE_WS_URL;
  }
}

export function resolveMossLivePermissionOrigins(
  baseUrl?: string,
  model?: string,
  providerType?: "moss-live" | "gemini-live" | string
): [string, string] {
  const rawUrl = String(baseUrl || "").trim();
  const isGeminiType = providerType === "gemini-live";
  if (isGeminiType || rawUrl) {
    try {
      const fallbackUrl = isGeminiType ? "https://generativelanguage.googleapis.com" : "https://api.mosi.cn";
      const parsed = new URL(rawUrl || fallbackUrl);
      if (isGeminiType || parsed.hostname.toLowerCase() === "generativelanguage.googleapis.com") {
        const isHttp = parsed.protocol === "http:" || parsed.protocol === "ws:";
        const httpProtocol = isHttp ? "http:" : "https:";
        const wsProtocol = isHttp ? "ws:" : "wss:";
        return [`${httpProtocol}//${parsed.host}`, `${wsProtocol}//${parsed.host}`];
      }
    } catch {
      if (isGeminiType) {
        return ["https://generativelanguage.googleapis.com", "wss://generativelanguage.googleapis.com"];
      }
    }
  }
  const effectiveUrl = rawUrl || "https://api.mosi.cn";
  return [effectiveUrl, resolveMossLiveWsUrl(effectiveUrl, model)];
}

export const resolveLivePermissionOrigins = resolveMossLivePermissionOrigins;
