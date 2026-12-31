import type { QuizProgressStore } from "@biliscript/core/ai/quiz-progress";
import type {
  VideoPlayerControlCommand,
  VideoPlayerControlResult
} from "@biliscript/core/shared/video-player-control";

export interface VideoRangeSegment {
  from: number;
  to: number;
  label?: string;
  id?: string;
}

export type VideoRangeStopReason =
  | "user-exit"
  | "user-seek"
  | "video-change"
  | "panel-close"
  | "replaced"
  | "completed"
  | "command-clear"
  | "seek-outside"
  | "video-unavailable";

export type VideoPlayerRangeSessionState =
  | { mode: "idle" }
  | { mode: "ab-loop"; from: number; to: number; label?: string; rangeLabel: string; videoKey: string }
  | {
      mode: "sequence";
      segments: readonly VideoRangeSegment[];
      activeIndex: number;
      from: number;
      to: number;
      label?: string;
      rangeLabel: string;
      paused: boolean;
      videoKey: string;
    };

export interface StartRangeSequenceOptions {
  startIndex?: number;
  onSegmentChange?: (index: number, segment: VideoRangeSegment) => void;
  onComplete?: () => void;
  onStop?: (reason: VideoRangeStopReason) => void;
}

export interface VideoPlayerController {
  executeCommand(command: VideoPlayerControlCommand): Promise<VideoPlayerControlResult>;
  startAbLoop(range: { from: number; to: number; label?: string; minSpanSeconds?: number }): Promise<VideoPlayerControlResult>;
  clearAbLoop(reason?: VideoRangeStopReason): boolean;
  startRangeSequence(
    segments: readonly VideoRangeSegment[],
    options?: StartRangeSequenceOptions
  ): Promise<VideoPlayerControlResult>;
  jumpToSequenceIndex(index: number): Promise<VideoPlayerControlResult>;
  stopRangeSession(reason?: VideoRangeStopReason): boolean;
  getRangeState(): VideoPlayerRangeSessionState;
  subscribeRangeState(
    listener: (state: VideoPlayerRangeSessionState, reason?: VideoRangeStopReason) => void
  ): () => void;
  handleVideoContextChanged(nextVideoKey?: string): void;
  dispose(reason?: VideoRangeStopReason): void;
}

export interface WidgetHost {
  quizProgress?: QuizProgressStore;
  hydrateWidget?(root: ParentNode): void;
  canSeekDiagram?(seconds: number): boolean;
  getDiagramSeekLimit?(): number | null;
  getController?(): VideoPlayerController | null;
  seek?(seconds: number): boolean | Promise<boolean>;
  canQuoteWidgetState?(): boolean;
  quoteWidgetState?(block: Element, state: Record<string, number | boolean | string>): void;
}

export let widgetHost: WidgetHost | undefined;

export function setWidgetHost(host: WidgetHost | undefined): void {
  widgetHost = host;
}
