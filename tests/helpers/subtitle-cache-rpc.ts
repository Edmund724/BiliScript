import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";

export async function createSubtitleCacheReply() {
  const { createSubtitleCacheHandler } = await import("../../apps/extension/src/subtitle/subtitle-cache-handler.js");
  const route = createSubtitleCacheHandler();
  return (message: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => route(message, {}, resolve));
}
