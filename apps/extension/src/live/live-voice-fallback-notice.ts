import { sendRuntimeMessage } from "../shared/messaging.js";

export const LIVE_VOICE_FALLBACK_NOTICE_TEXT = "所选音色已不可用，伴看已回退默认音色。";

export async function takeLiveVoiceFallbackNotice(): Promise<boolean> {
  const reply = await sendRuntimeMessage({ type: "live-voice-fallback", op: "take" }).catch(() => null);
  return reply?.ok === true && reply.pending;
}
