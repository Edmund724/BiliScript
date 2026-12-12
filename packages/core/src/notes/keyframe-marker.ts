import { parseClock } from "../shared/clock-text.js";

export const DEFAULT_NOTE_KEYFRAME_CAPTION = "查看原片画面";

const FRAME_MARKER_LINE_RE =
  /^\s*\{\{\s*frame\s*:\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:\|\s*([\s\S]*?))?\s*\}\}\s*$/i;
const STREAMING_FRAME_MARKER_WITH_CLOCK_RE =
  /^\s*\{\{\s*frame\s*:\s*(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*\|\s*([\s\S]*?))?\s*(?:\}\}|\})?\s*$/i;
const STREAMING_FRAME_MARKER_PREFIX_RE =
  /^\s*\{\{(?:\s*(?:f(?:r(?:a(?:m(?:e(?:\s*(?::\s*[\d:]*)?)?)?)?)?)?)?)?$/i;

export interface ParsedNoteKeyframeMarkerLine {
  clock: string;
  seconds: number;
  caption: string;
  rawLine: string;
}

export type StreamingNoteKeyframeMarkerMatch =
  | { kind: "caption"; clock: string; seconds: number; caption: string }
  | { kind: "pending" };

function normalizeCaptionText(rawCaption: string | undefined): string {
  const cleaned = String(rawCaption ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || DEFAULT_NOTE_KEYFRAME_CAPTION;
}

export function parseNoteKeyframeMarkerLine(line: string): ParsedNoteKeyframeMarkerLine | null {
  const match = String(line ?? "").match(FRAME_MARKER_LINE_RE);
  if (!match) {
    return null;
  }
  const rawClock = match[1];
  if (!rawClock) {
    return null;
  }
  const clock = rawClock.trim();
  const seconds = parseClock(clock);
  if (seconds === null) {
    return null;
  }
  return {
    clock,
    seconds,
    caption: normalizeCaptionText(match[2]),
    rawLine: line
  };
}

export function parseStreamingNoteKeyframeMarkerLine(
  line: string
): StreamingNoteKeyframeMarkerMatch | null {
  const text = String(line ?? "");
  const withClock = text.match(STREAMING_FRAME_MARKER_WITH_CLOCK_RE);
  if (withClock?.[1]) {
    const clock = withClock[1].trim();
    const seconds = parseClock(clock);
    if (seconds !== null) {
      return {
        kind: "caption",
        clock,
        seconds,
        caption: normalizeCaptionText(withClock[2])
      };
    }
  }
  if (STREAMING_FRAME_MARKER_PREFIX_RE.test(text)) {
    return { kind: "pending" };
  }
  return null;
}
