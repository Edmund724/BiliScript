import type { CapturedVideoFrame, VideoFrameCaptureRequest } from "@biliscript/core/ai/types";

export interface PlayerTarget {
  clipKey: string;
  pageIndex?: number;
  seconds?: number;
  autoplay?: boolean;
}

export interface PlaybackState {
  seconds: number;
  paused: boolean;
  rate: number;
}

export interface PlayerAdvanceResult {
  readonly triggered: boolean;
  readonly reason?: "no-next-button" | "player-unavailable";
}

export interface PlayerBridge {
  seek(target: PlayerTarget): Promise<void>;
  getPlaybackState?(clipKey: string): Promise<PlaybackState>;
  setPlaybackRate?(clipKey: string, rate: number): Promise<void>;
  captureFrames?(clipKey: string, request: VideoFrameCaptureRequest): Promise<CapturedVideoFrame[]>;
  canAdvanceToNextVideo?(): Promise<boolean>;
  advanceToNextVideo?(): Promise<PlayerAdvanceResult>;
}
