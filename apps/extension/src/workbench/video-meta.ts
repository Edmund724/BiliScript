import { normalizeBiliCoverUrl } from "@biliscript/core/bilibili/video-api";
import { isRecord } from "@biliscript/core/shared/record";
import { sendRuntimeMessage } from "../shared/messaging.js";

export interface BiliVideoSummary {
  title: string;
  coverUrl?: string;
}

export function parseBiliVideoSummary(payload: unknown): BiliVideoSummary | null {
  if (!isRecord(payload) || payload.code !== 0 || !isRecord(payload.data)) return null;
  const title = typeof payload.data.title === "string" ? payload.data.title.trim() : "";
  const coverUrl = normalizeBiliCoverUrl(payload.data.pic);
  return title ? { title, ...(coverUrl ? { coverUrl } : {}) } : null;
}

export async function fetchBiliVideoSummary(bvid: string): Promise<BiliVideoSummary | null> {
  try {
    const response = await sendRuntimeMessage({
      type: "fetch-json",
      url: "https://api.bilibili.com/x/web-interface/view?bvid=" + encodeURIComponent(bvid)
    });
    return response.ok ? parseBiliVideoSummary(response.data) : null;
  } catch {
    return null;
  }
}
