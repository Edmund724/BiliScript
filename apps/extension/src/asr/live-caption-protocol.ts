export const LIVE_CAPTION_PORT = "biliscript-live-caption";
export const MAX_PENDING_CAPTION_PACKETS = 16;

export interface LiveCaptionGate {
  readonly url: string;
  readonly roomId: string;
}
