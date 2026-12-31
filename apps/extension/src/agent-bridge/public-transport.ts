import { mapSubtitleTracks } from "@biliscript/core/bilibili/native-payload";
import { isBridgePublicBiliUrl, isBridgePublicSubtitleUrl, publicDmUrl } from "@biliscript/core/bilibili/bridge-public";
import { isRecord } from "@biliscript/core/shared/record";
import { bgFetchJson, type JsonTransport } from "../bilibili/bg-transport.js";
import type { AgentBridgeHostInvoker } from "./host-client.js";
import type { AgentBridgeHostCallOptions } from "./host-protocol.js";

function needsBrowserSession(url: string, payload: unknown): boolean {
  if (!isRecord(payload)) return true;
  if (payload.code === -404) return new URL(url).pathname !== "/x/polymer/web-dynamic/v1/opus/detail";
  if (payload.code === -101 || payload.code === -403) return true;
  const data = payload.data;
  if (isRecord(data) && data.is_upower_exclusive) return true;
  if (!url.startsWith("https://api.bilibili.com/x/player/")) return false;
  const tracks = isRecord(data) && isRecord(data.subtitle) ? data.subtitle.subtitles : undefined;
  if (!Array.isArray(tracks) || !tracks.length) return true;
  const normalized = mapSubtitleTracks(tracks);
  if (normalized.length !== tracks.length || normalized.some(track => !isBridgePublicSubtitleUrl(track.subtitleUrl))) {
    throw new Error("宿主机返回的公开字幕地址无效，请在 B 站打开视频后重试。");
  }
  return false;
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

export function createPublicBiliAccess(invoke: AgentBridgeHostInvoker["invokeHost"]) {
  return {
    transport: createPublicBiliTransport((url, options) =>
      invoke("bili.publicJson", {
        url,
        ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
      }, options)
    ),
    readPublicTrack: (aid: string, cid: string, trackPath: string) =>
      invoke("bili.publicJson", { url: publicDmUrl(aid, cid), trackPath })
  };
}
