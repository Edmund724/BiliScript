import type { LiveVoiceFallbackMessage, LiveVoiceFallbackResponse } from "../shared/messaging-protocol.js";
import { createSerialQueue } from "../shared/serial-queue.js";

export const LIVE_VOICE_FALLBACK_NOTICE_STORAGE = "liveVoiceFallbackNotice";
const notices = createSerialQueue();

export function handleLiveVoiceFallback(message: LiveVoiceFallbackMessage): Promise<LiveVoiceFallbackResponse> {
  return notices.enqueue(async () => {
    const storage = chrome.storage.session ?? chrome.storage.local;
    const key = LIVE_VOICE_FALLBACK_NOTICE_STORAGE;
    if (message.op === "record") {
      await storage.set({ [key]: true });
      return { ok: true, pending: true };
    }
    const pending = (await storage.get(key))[key] === true;
    if (pending) await storage.remove(key);
    return { ok: true, pending };
  });
}
