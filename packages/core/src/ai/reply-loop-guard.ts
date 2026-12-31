export const DEFAULT_LOOP_WINDOW_CHARS = 1024;
export const DEFAULT_PHRASE_MIN_LEN = 20;
export const DEFAULT_PHRASE_MAX_LEN = 120;
export const DEFAULT_PHRASE_MIN_REPEATS = 4;
export const DEFAULT_LINE_MIN_REPEATS = 5;

export const REPLY_LOOP_RETRY_INSTRUCTION =
  "检测到上一次回复出现重复循环。请避免复读之前的句子或段落，直接给出简洁、不重复的回答。";

export const REPLY_LOOP_TRUNCATED_NOTICE =
  "检测到回复出现重复循环，已自动截断重复内容";

export type ReplyLoopChannel = "content" | "reasoning";
export type ReplyLoopTripKind = "phrase" | "line";

export interface ReplyLoopTrip {
  channel: ReplyLoopChannel;
  kind: ReplyLoopTripKind;
  repeatUnitLength: number;
  repeatCount: number;
  trimFromEnd: number;
}

export interface ReplyLoopGuardOptions {
  windowChars?: number;
  phraseMinLen?: number;
  phraseMaxLen?: number;
  phraseMinRepeats?: number;
  lineMinRepeats?: number;
}

export type ReplyLoopPushResult =
  | { tripped: false }
  | { tripped: true; trip: ReplyLoopTrip };

export interface ReplyLoopGuard {
  push(channel: ReplyLoopChannel, delta: string): ReplyLoopPushResult;
  isTripped(): boolean;
  getTrip(): ReplyLoopTrip | null;
  reset(): void;
}

const MARKDOWN_TABLE_SEPARATOR_RE = /^\|?(?:\s*:?-{1,}:?\s*\|)+\s*(?::?-{1,}:?\s*\|?)?$/;
const MARKDOWN_CODE_FENCE_RE = /^(?:`{3,}|~{3,})/;
const TIMESTAMP_TOKEN_RE = /\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?/g;
const MEANINGFUL_CHAR_RE = /[\p{L}\p{N}]/gu;
const LINE_MIN_MEANINGFUL_CHARS = 4;
const PHRASE_MIN_MEANINGFUL_CHARS = 8;

function countMeaningfulChars(text: string): number {
  const withoutTimestamps = text.replace(TIMESTAMP_TOKEN_RE, "");
  const matches = withoutTimestamps.match(MEANINGFUL_CHAR_RE);
  return matches ? matches.length : 0;
}

function isExemptLine(trimmedLine: string): boolean {
  if (!trimmedLine) return true;
  if (MARKDOWN_CODE_FENCE_RE.test(trimmedLine)) return true;
  if (MARKDOWN_TABLE_SEPARATOR_RE.test(trimmedLine)) return true;
  return countMeaningfulChars(trimmedLine) < LINE_MIN_MEANINGFUL_CHARS;
}

function isExemptPhrase(unit: string): boolean {
  if (!unit.trim()) return true;
  const lines = unit.split(/\r?\n/);
  if (lines.every((line) => isExemptLine(line.trim()))) {
    return true;
  }
  return countMeaningfulChars(unit) < PHRASE_MIN_MEANINGFUL_CHARS;
}

function matchesRepeatedSuffix(text: string, end: number, period: number): number {
  let count = 1;
  let offset = end - period;
  while (offset >= period) {
    let equal = true;
    for (let i = 0; i < period; i += 1) {
      if (text.charCodeAt(offset - period + i) !== text.charCodeAt(offset + i)) {
        equal = false;
        break;
      }
    }
    if (!equal) break;
    count += 1;
    offset -= period;
  }
  return count;
}

function detectPhraseAtEnd(
  text: string,
  end: number,
  phraseMinLen: number,
  phraseMaxLen: number,
  phraseMinRepeats: number
): { period: number; repeatCount: number; trimFromEnd: number } | null {
  const maxPeriod = Math.min(phraseMaxLen, Math.floor(end / phraseMinRepeats));
  if (maxPeriod < phraseMinLen) return null;
  for (let period = phraseMinLen; period <= maxPeriod; period += 1) {
    const repeatCount = matchesRepeatedSuffix(text, end, period);
    if (repeatCount < phraseMinRepeats) continue;
    const unit = text.slice(end - period, end);
    if (isExemptPhrase(unit)) continue;
    return {
      period,
      repeatCount,
      trimFromEnd: period * (repeatCount - 1) + (text.length - end)
    };
  }
  return null;
}

function detectPhraseLoop(
  text: string,
  phraseMinLen: number,
  phraseMaxLen: number,
  phraseMinRepeats: number
): { period: number; repeatCount: number; trimFromEnd: number } | null {
  const direct = detectPhraseAtEnd(text, text.length, phraseMinLen, phraseMaxLen, phraseMinRepeats);
  if (direct) return direct;
  let trimmedEnd = text.length;
  while (trimmedEnd > 0 && /\s/.test(text.charAt(trimmedEnd - 1))) {
    trimmedEnd -= 1;
  }
  if (trimmedEnd > 0 && trimmedEnd < text.length) {
    return detectPhraseAtEnd(text, trimmedEnd, phraseMinLen, phraseMaxLen, phraseMinRepeats);
  }
  return null;
}

interface LineSpan {
  normalized: string;
  contentEnd: number;
}

function collectLineSpans(text: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i < text.length && text.charCodeAt(i) !== 10) continue;
    const contentEnd = i > start && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
    const normalized = text.slice(start, contentEnd).trimEnd();
    spans.push({ normalized, contentEnd });
    start = i + 1;
  }
  return spans;
}

function detectLineLoop(
  text: string,
  lineMinRepeats: number
): { period: number; repeatCount: number; trimFromEnd: number } | null {
  const spans = collectLineSpans(text);
  let targetLine = "";
  let repeatCount = 0;
  let earliestMatchEnd = 0;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const span = spans[i];
    if (!span || !span.normalized.trimStart()) continue;
    if (isExemptLine(span.normalized.trimStart())) {
      break;
    }
    if (repeatCount === 0) {
      targetLine = span.normalized;
      repeatCount = 1;
      earliestMatchEnd = span.contentEnd;
      continue;
    }
    if (span.normalized !== targetLine) {
      break;
    }
    repeatCount += 1;
    earliestMatchEnd = span.contentEnd;
  }
  if (repeatCount < lineMinRepeats) return null;
  return {
    period: targetLine.length,
    repeatCount,
    trimFromEnd: text.length - earliestMatchEnd
  };
}

export function createReplyLoopGuard(options: ReplyLoopGuardOptions = {}): ReplyLoopGuard {
  const windowChars = options.windowChars ?? DEFAULT_LOOP_WINDOW_CHARS;
  const phraseMinLen = options.phraseMinLen ?? DEFAULT_PHRASE_MIN_LEN;
  const phraseMaxLen = options.phraseMaxLen ?? DEFAULT_PHRASE_MAX_LEN;
  const phraseMinRepeats = options.phraseMinRepeats ?? DEFAULT_PHRASE_MIN_REPEATS;
  const lineMinRepeats = options.lineMinRepeats ?? DEFAULT_LINE_MIN_REPEATS;

  const windows: Record<ReplyLoopChannel, string> = {
    content: "",
    reasoning: ""
  };
  let tripped: ReplyLoopTrip | null = null;

  return {
    push(channel: ReplyLoopChannel, delta: string): ReplyLoopPushResult {
      if (tripped) {
        return { tripped: true, trip: tripped };
      }
      if (!delta) {
        return { tripped: false };
      }
      const next = windows[channel] + delta;
      const sliced = next.length > windowChars ? next.slice(next.length - windowChars) : next;
      windows[channel] = sliced;

      const phraseHit = detectPhraseLoop(sliced, phraseMinLen, phraseMaxLen, phraseMinRepeats);
      if (phraseHit) {
        tripped = {
          channel,
          kind: "phrase",
          repeatUnitLength: phraseHit.period,
          repeatCount: phraseHit.repeatCount,
          trimFromEnd: phraseHit.trimFromEnd
        };
        return { tripped: true, trip: tripped };
      }

      const lineHit = detectLineLoop(sliced, lineMinRepeats);
      if (lineHit) {
        tripped = {
          channel,
          kind: "line",
          repeatUnitLength: lineHit.period,
          repeatCount: lineHit.repeatCount,
          trimFromEnd: lineHit.trimFromEnd
        };
        return { tripped: true, trip: tripped };
      }

      return { tripped: false };
    },
    isTripped(): boolean {
      return tripped !== null;
    },
    getTrip(): ReplyLoopTrip | null {
      return tripped;
    },
    reset(): void {
      windows.content = "";
      windows.reasoning = "";
      tripped = null;
    }
  };
}
