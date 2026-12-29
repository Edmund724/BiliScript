import { isBridgePublicBiliUrl } from "@biliscript/core/bilibili/bridge-public";
import { isRecord } from "@biliscript/core/shared/record";
import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import type { AgentBridgeHostCallOptions } from "./host-protocol.js";

function needsBrowserSession(url: string, payload: unknown): boolean {
  if (!isRecord(payload)) return true;
  if (payload.code === -101 || payload.code === -403 || payload.code === -404) return true;
  const data = payload.data;
  if (isRecord(data) && data.is_upower_exclusive) return true;
  if (!url.startsWith("https://api.bilibili.com/x/player/")) return false;
  const tracks = isRecord(data) && isRecord(data.subtitle) ? data.subtitle.subtitles : undefined;
  return !Array.isArray(tracks) || !tracks.some(track => isRecord(track) && track.subtitle_url);
}

export function createPublicBiliTransport(
  request: (url: string, options?: AgentBridgeHostCallOptions) => Promise<unknown>
): JsonTransport {
  return async (url, options) => {
    if (!isBridgePublicBiliUrl(url)) return bgFetchJson(url, options);
    const payload = await request(url, options);
    if (!needsBrowserSession(url, payload)) return payload;
    try {
      return await bgFetchJson(url, options);
    } catch (error) {
      const data = isRecord(payload) && payload.code === 0 ? payload.data : null;
      if (!options?.signal?.aborted && isRecord(data) && !data.is_upower_exclusive &&
        (data.login_mid === 0 || data.login_mid === "0" || data.need_login_subtitle)) return payload;
      throw error;
    }
  };
}
