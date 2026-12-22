import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { reviewPictureSubtitles, reviewWindows, type ReviewMode } from "@biliscript/core/subtitle/speech-review";

export interface SpeechToken {
  readonly startSec: number;
  readonly endSec: number;
  readonly text: string;
  readonly hasLeadingBoundary?: boolean;
}

export interface SpeechChunk {
  readonly startSec: number;
  readonly durationSec: number;
  readonly overlapLeadSec: number;
  readonly transcribe: () => Promise<readonly SpeechToken[]>;
}

export interface SpeechWindow {
  readonly from: number;
  readonly to: number;
}

export interface SpeechSessionOptions {
  readonly lines: readonly SubtitleBodyItem[];
  readonly duration: number;
  readonly mode: ReviewMode;
  readonly windows?: readonly SpeechWindow[];
  readonly signal: AbortSignal;
  readonly progress: (seconds: number, duration: number) => void;
  readonly transcribeWindow: (
    window: SpeechWindow,
    onChunk: (chunk: SpeechChunk) => Promise<void>
  ) => Promise<void>;
}

export type SpeechSessionResult = { kind: "done"; lines: SubtitleBodyItem[] } | { kind: "miss" };

export async function runSpeechSession(options: SpeechSessionOptions): Promise<SpeechSessionResult> {
  const { lines, duration, mode, signal, progress, transcribeWindow } = options;
  const windows = options.windows ?? reviewWindows(lines, duration, mode);
  const total = windows.reduce((sum, window) => sum + window.to - window.from, 0);
  const tokens: SubtitleBodyItem[] = [];
  let completed = 0;
  for (const window of windows) {
    signal.throwIfAborted();
    await transcribeWindow(window, async chunk => {
      signal.throwIfAborted();
      if (!chunk.startSec) progress(completed, total);
      const chunkTokens = await chunk.transcribe();
      signal.throwIfAborted();
      const offset = window.from + chunk.startSec;
      const seam = offset + chunk.overlapLeadSec / 2;
      while (tokens.length && (tokens.at(-1)?.from ?? 0) >= seam) tokens.pop();
      for (const token of chunkTokens) {
        const from = offset + token.startSec;
        if (from < seam || from >= window.to) continue;
        tokens.push({
          from,
          to: Math.min(window.to, offset + token.endSec),
          content: (token.hasLeadingBoundary ? " " : "") + token.text
        });
      }
      progress(Math.min(total, completed + chunk.startSec + chunk.durationSec), total);
    });
    completed += window.to - window.from;
  }
  signal.throwIfAborted();
  const reviewed = reviewPictureSubtitles(lines, tokens, duration, mode, "token");
  return reviewed.some(line => line.speechReview) ? { kind: "done", lines: reviewed } : { kind: "miss" };
}
