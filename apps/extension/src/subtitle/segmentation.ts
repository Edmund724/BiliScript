import {
  isMilliseconds,
  isSeconds,
  msToSeconds,
  secondsToMs,
  type Milliseconds,
  type Seconds
} from "../shared/brand.js";
import { getSharedZhWordSegmenter } from "../shared/text-primitives.js";
import type { SubtitleTrackOrigin } from "../shared/video-dto.js";
import { classifySubtitleTrack, type SubtitleTrackKind } from "./selection.js";
import { isNonSpeechSegment, isNoSpaceLanguage, joinSubtitleText } from "./text-classification.js";

export type SubtitleSegmentationStrategy = "auto" | "rule" | "stats" | "off";

export interface AtomicSubtitleEvent {
  text: string;
  startMs: number;
  endMs: number;
  isNonSpeech?: boolean;
}

export interface BrandedAtomicSubtitleEvent extends AtomicSubtitleEvent {
  startMs: Milliseconds;
  endMs: Milliseconds;
}

export interface CoarseWordTimestamp {
  word?: unknown;
  text?: unknown;
  start?: unknown;
  end?: unknown;
  startMs?: unknown;
  endMs?: unknown;
}

export interface CoarseSubtitleInput {
  from?: unknown;
  to?: unknown;
  content?: unknown;
  words?: CoarseWordTimestamp[];
}

export interface SubtitleOutputItem {
  from: number;
  to: number;
  content: string;
}

export interface BrandedSubtitleOutputItem extends SubtitleOutputItem {
  from: Seconds;
  to: Seconds;
}

export interface MergeRuleOptions {
  pauseTimeoutMs?: number;
  maxWords?: number;
  maxCjkChars?: number;
  maxDurationMs?: number;
  longSentenceThreshold?: number;
  usePause?: boolean;
  lang?: string;
}

export interface StatsBreakOptions {
  maxDurationMs?: number;
  scoreThreshold?: number;
  minWords?: number;
  minCjkChars?: number;
  minDurationMs?: number;
  lang?: string;
}

export interface SegmentTrackDecisionInput {
  strategy: SubtitleSegmentationStrategy;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  trackKind?: SubtitleTrackKind;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  items: readonly CoarseSubtitleInput[];
}

export interface SegmentSubtitlesOptions {
  strategy?: SubtitleSegmentationStrategy;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  trackKind?: SubtitleTrackKind;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  lang?: string;
  ruleOptions?: MergeRuleOptions;
  statsOptions?: StatsBreakOptions;
}

const SENTENCE_END_RE = /[。！？.!?…]["'”’」』）\])]*$/u;
const COMMA_END_RE = /[,，、]["'”’」』）\])]*$/u;
const STATS_CLAUSE_END_RE = /[，、；：,;]["'”’」』）\])]*$/u;
const CJK_INTERNAL_SPLIT_PUNCT_RE = /([，、；：,]+)/u;

export const EN_PAUSE_WORDS: ReadonlySet<string> = new Set([
  "actually",
  "also",
  "although",
  "and",
  "anyway",
  "as",
  "basically",
  "because",
  "but",
  "eventually",
  "frankly",
  "honestly",
  "hopefully",
  "however",
  "if",
  "instead",
  "it's",
  "just",
  "let's",
  "like",
  "literally",
  "maybe",
  "meanwhile",
  "nevertheless",
  "nonetheless",
  "now",
  "okay",
  "or",
  "otherwise",
  "perhaps",
  "personally",
  "probably",
  "right",
  "since",
  "so",
  "suddenly",
  "that's",
  "then",
  "there's",
  "therefore",
  "though",
  "thus",
  "unless",
  "until",
  "well",
  "while"
]);

export const ZH_PAUSE_WORDS: readonly string[] = [
  "换句话说",
  "也就是说",
  "实际上",
  "接下来",
  "比如说",
  "但是",
  "不过",
  "所以",
  "因此",
  "其实",
  "另外",
  "而且",
  "甚至",
  "相反",
  "同时",
  "那么",
  "比如",
  "因为",
  "如果",
  "虽然",
  "尽管"
];

const ZH_PAUSE_BOUNDARY_RE = new RegExp(`(${ZH_PAUSE_WORDS.join("|")})`, "gu");

const DEFAULT_PAUSE_TIMEOUT_MS = 1000;
const DEFAULT_MAX_WORDS = 15;
const DEFAULT_MAX_CJK_CHARS = 30;
const DEFAULT_RULE_MAX_DURATION_MS = 10000;
const DEFAULT_EN_LONG_SENTENCE_THRESHOLD = 100;
const DEFAULT_CJK_LONG_SENTENCE_THRESHOLD = 42;

const DEFAULT_STATS_MAX_DURATION_MS = 7000;
const DEFAULT_STATS_SCORE_THRESHOLD = 1.2;
const DEFAULT_STATS_MIN_WORDS = 4;
const DEFAULT_STATS_MIN_CJK_CHARS = 6;
const DEFAULT_STATS_MIN_DURATION_MS = 500;

const CJK_MAX_ATOMIC_CHARS = 8;
const CJK_TARGET_ATOMIC_CHARS = 6;

function toNonNegativeSeconds(raw: unknown): Seconds {
  const n = Number(raw ?? 0);
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  if (!isSeconds(safe)) {
    throw new RangeError("invalid seconds");
  }
  return safe;
}

function toNonNegativeMs(raw: unknown): Milliseconds {
  const n = Number(raw ?? 0);
  const safe = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (!isMilliseconds(safe)) {
    throw new RangeError("invalid ms");
  }
  return safe;
}

const clampMs = toNonNegativeMs;

function secToMs(sec: unknown): Milliseconds {
  return secondsToMs(toNonNegativeSeconds(sec));
}

function msToSec(ms: Milliseconds): Seconds {
  return ms > 0 ? msToSeconds(ms) : toNonNegativeSeconds(0);
}

function countWesternWords(text: string): number {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return 0;
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  let count = 0;
  for (const token of tokens) {
    if (/[\p{L}\p{N}]/u.test(token)) {
      count += 1;
    }
  }
  return count;
}

function countCompactChars(text: string): number {
  return String(text ?? "").replace(/\s+/g, "").length;
}

function normalizeEnglishTokenForPause(token: string): string {
  return String(token ?? "")
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^[^a-z']+|[^a-z']+$/g, "");
}

function isPauseWord(text: string, isCjk: boolean): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return false;
  }
  if (isCjk) {
    return ZH_PAUSE_WORDS.some((word) => trimmed.startsWith(word));
  }
  const firstToken = trimmed.split(/\s+/)[0] ?? "";
  return EN_PAUSE_WORDS.has(normalizeEnglishTokenForPause(firstToken));
}

function computeEffectiveEndMs(
  startMs: Milliseconds,
  rawEndMs: Milliseconds,
  nextStartMs: Milliseconds | null
): Milliseconds {
  const safeEnd = rawEndMs >= startMs ? rawEndMs : startMs;
  if (nextStartMs !== null && safeEnd > nextStartMs && nextStartMs > startMs) {
    return safeEnd <= nextStartMs ? safeEnd : nextStartMs;
  }
  return safeEnd;
}

function distributeTimeWindow(
  pieces: readonly string[],
  startMs: Milliseconds,
  endMs: Milliseconds
): BrandedAtomicSubtitleEvent[] {
  const cleaned = pieces.map((piece) => piece.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return [];
  }
  const safeEnd = endMs >= startMs ? endMs : startMs;
  if (cleaned.length === 1) {
    const text = cleaned[0];
    if (text === undefined) {
      return [];
    }
    return [
      {
        text,
        startMs,
        endMs: safeEnd,
        ...(isNonSpeechSegment(text) ? { isNonSpeech: true } : {})
      }
    ];
  }

  const totalDuration = safeEnd - startMs;
  const weights = cleaned.map((piece) => Math.max(1, piece.length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const out: BrandedAtomicSubtitleEvent[] = [];
  let cursorStart: Milliseconds = startMs;
  let accumulatedWeight = 0;

  for (const [i, piece] of cleaned.entries()) {
    accumulatedWeight += weights[i] ?? 1;
    const cursorEnd: Milliseconds =
      i === cleaned.length - 1
        ? safeEnd
        : clampMs(Math.max(cursorStart, startMs + Math.round((totalDuration * accumulatedWeight) / totalWeight)));
    out.push({
      text: piece,
      startMs: cursorStart,
      endMs: cursorEnd,
      ...(isNonSpeechSegment(piece) ? { isNonSpeech: true } : {})
    });
    cursorStart = cursorEnd;
  }

  return out;
}

function segmentCjkWords(text: string): string[] {
  const wordSegmenter = getSharedZhWordSegmenter();
  if (!wordSegmenter) {
    return Array.from(text);
  }
  const words: string[] = [];
  for (const seg of wordSegmenter.segment(text)) {
    if (seg.segment) {
      words.push(seg.segment);
    }
  }
  return words.length > 0 ? words : Array.from(text);
}

function splitLongCjkPiece(piece: string): string[] {
  if (piece.length <= CJK_MAX_ATOMIC_CHARS) {
    return [piece];
  }

  const words = segmentCjkWords(piece);
  const out: string[] = [];
  let current = "";

  for (const word of words) {
    if (word.length > CJK_MAX_ATOMIC_CHARS) {
      if (current) {
        out.push(current);
        current = "";
      }
      const chars = Array.from(word);
      for (let i = 0; i < chars.length; i += CJK_TARGET_ATOMIC_CHARS) {
        out.push(chars.slice(i, i + CJK_TARGET_ATOMIC_CHARS).join(""));
      }
      continue;
    }

    if (current && current.length + word.length > CJK_TARGET_ATOMIC_CHARS) {
      out.push(current);
      current = word;
    } else {
      current += word;
    }
  }

  if (current) {
    out.push(current);
  }

  return out;
}

function splitCjkTextIntoFragments(text: string): string[] {
  const spaceGroups = text.split(/\s+/).filter(Boolean);
  const punctClauses: string[] = [];

  for (const group of spaceGroups) {
    const parts = group.split(CJK_INTERNAL_SPLIT_PUNCT_RE).filter(Boolean);
    for (const part of parts) {
      if (/^[，、；：,]+$/u.test(part) && punctClauses.length > 0) {
        punctClauses[punctClauses.length - 1] += part;
      } else {
        punctClauses.push(part);
      }
    }
  }

  const pauseSplit: string[] = [];
  for (const clause of punctClauses) {
    const matches = [...clause.matchAll(ZH_PAUSE_BOUNDARY_RE)];
    if (matches.length === 0) {
      pauseSplit.push(clause);
      continue;
    }
    let lastIndex = 0;
    for (const match of matches) {
      const idx = match.index ?? 0;
      if (idx > lastIndex) {
        const before = clause.slice(lastIndex, idx);
        if (before) {
          pauseSplit.push(before);
        }
        lastIndex = idx;
      }
    }
    const tail = clause.slice(lastIndex);
    if (tail) {
      pauseSplit.push(tail);
    }
  }

  const fragments: string[] = [];
  for (const piece of pauseSplit) {
    fragments.push(...splitLongCjkPiece(piece));
  }

  return fragments.filter(Boolean);
}

function hasInternalPauseConjunction(text: string): boolean {
  for (const word of ZH_PAUSE_WORDS) {
    const idx = text.indexOf(word);
    if (idx > 0 || (idx === 0 && text.length > word.length + 2)) {
      return true;
    }
  }
  return false;
}

function resolveWordTimestamps(
  words: CoarseWordTimestamp[],
  parentStartMs: Milliseconds,
  parentEndMs: Milliseconds
): BrandedAtomicSubtitleEvent[] {
  const out: BrandedAtomicSubtitleEvent[] = [];
  for (const item of words) {
    const wordText = String(item?.word ?? item?.text ?? "").trim();
    if (!wordText) {
      continue;
    }
    const rawStartMs: Milliseconds = Number.isFinite(Number(item?.startMs))
      ? clampMs(Number(item.startMs))
      : secToMs(item?.start);
    const rawEndMs: Milliseconds = Number.isFinite(Number(item?.endMs))
      ? clampMs(Number(item.endMs))
      : secToMs(item?.end);

    const startMs = clampMs(Math.max(parentStartMs, Math.min(parentEndMs, rawStartMs)));
    const endMs = clampMs(Math.max(startMs, Math.min(parentEndMs, rawEndMs)));
    out.push({
      text: wordText,
      startMs,
      endMs,
      ...(isNonSpeechSegment(wordText) ? { isNonSpeech: true } : {})
    });
  }
  return out;
}

export function toAtomicSubtitleEvents(items: readonly CoarseSubtitleInput[]): BrandedAtomicSubtitleEvent[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  const out: BrandedAtomicSubtitleEvent[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = String(item?.content ?? "").trim();
    if (!text) {
      continue;
    }
    const startMs = secToMs(item?.from);
    const rawEndMs = secToMs(item?.to);
    const nextStartMs = i + 1 < items.length ? secToMs(items[i + 1]?.from) : null;
    const endMs = computeEffectiveEndMs(startMs, rawEndMs, nextStartMs);
    out.push({
      text,
      startMs,
      endMs,
      ...(isNonSpeechSegment(text) ? { isNonSpeech: true } : {})
    });
  }
  return out;
}

export function fromAtomicSubtitleEvents(events: readonly AtomicSubtitleEvent[]): BrandedSubtitleOutputItem[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }
  const out: BrandedSubtitleOutputItem[] = [];
  for (const ev of events) {
    const content = String(ev?.text ?? "").trim();
    if (!content) {
      continue;
    }
    const startMs = toNonNegativeMs(ev.startMs);
    const rawEndMs = toNonNegativeMs(ev.endMs);
    const endMs = rawEndMs >= startMs ? rawEndMs : startMs;
    out.push({
      from: msToSec(startMs),
      to: msToSec(endMs),
      content
    });
  }
  return out;
}

export function expandCoarseEvents(
  items: readonly CoarseSubtitleInput[],
  lang?: string
): BrandedAtomicSubtitleEvent[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const out: BrandedAtomicSubtitleEvent[] = [];
  const langIsNoSpace = isNoSpaceLanguage(lang);

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = String(item?.content ?? "").trim();
    if (!text) {
      continue;
    }
    const startMs = secToMs(item?.from);
    const rawEndMs = secToMs(item?.to);
    const nextStartMs = i + 1 < items.length ? secToMs(items[i + 1]?.from) : null;
    const effectiveEndMs = computeEffectiveEndMs(startMs, rawEndMs, nextStartMs);

    if (isNonSpeechSegment(text)) {
      out.push({
        text,
        startMs,
        endMs: effectiveEndMs,
        isNonSpeech: true
      });
      continue;
    }

    if (Array.isArray(item?.words) && item.words.length > 0) {
      const wordEvents = resolveWordTimestamps(item.words, startMs, effectiveEndMs);
      if (wordEvents.length > 0) {
        out.push(...wordEvents);
        continue;
      }
    }

    const isCjk = langIsNoSpace || isNoSpaceLanguage(text);
    if (!isCjk) {
      const tokens = text.split(/\s+/).filter(Boolean);
      if (tokens.length > 3) {
        out.push(...distributeTimeWindow(tokens, startMs, effectiveEndMs));
        continue;
      }
      out.push({ text, startMs, endMs: effectiveEndMs });
      continue;
    }

    const compactLen = countCompactChars(text);
    const hasInternalSeparator = /[，、；：,\s]/u.test(text.slice(0, -1));
    const isCoarseCjk =
      (compactLen > 6 && (hasInternalSeparator || hasInternalPauseConjunction(text))) ||
      compactLen > DEFAULT_MAX_CJK_CHARS;

    if (isCoarseCjk) {
      const fragments = splitCjkTextIntoFragments(text);
      if (fragments.length > 1) {
        out.push(...distributeTimeWindow(fragments, startMs, effectiveEndMs));
        continue;
      }
    }

    out.push({ text, startMs, endMs: effectiveEndMs });
  }

  return out;
}

function joinEventBuffer(events: readonly AtomicSubtitleEvent[], lang?: string): string {
  let acc = "";
  for (const ev of events) {
    acc = joinSubtitleText(acc, ev.text, lang);
  }
  return acc;
}

function measureBuffer(events: readonly AtomicSubtitleEvent[], lang?: string): {
  joinedText: string;
  isCjk: boolean;
  wordCount: number;
  cjkChars: number;
} {
  const joinedText = joinEventBuffer(events, lang);
  const isCjk = isNoSpaceLanguage(lang) || isNoSpaceLanguage(joinedText);
  return {
    joinedText,
    isCjk,
    wordCount: isCjk ? 0 : countWesternWords(joinedText),
    cjkChars: isCjk ? countCompactChars(joinedText) : 0
  };
}

function mergeSubtitlesByRuleInternal(
  events: readonly AtomicSubtitleEvent[],
  options: MergeRuleOptions,
  allowSecondaryResplit: boolean
): BrandedAtomicSubtitleEvent[] {
  const pauseTimeoutMs = options.pauseTimeoutMs ?? DEFAULT_PAUSE_TIMEOUT_MS;
  const maxWords = options.maxWords ?? DEFAULT_MAX_WORDS;
  const maxCjkChars = options.maxCjkChars ?? DEFAULT_MAX_CJK_CHARS;
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_RULE_MAX_DURATION_MS;
  const usePause = options.usePause === true;
  const lang = options.lang;

  const result: BrandedAtomicSubtitleEvent[] = [];
  let buffer: BrandedAtomicSubtitleEvent[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) {
      return;
    }
    const { joinedText, isCjk } = measureBuffer(buffer, lang);
    const threshold =
      options.longSentenceThreshold ??
      (isCjk ? DEFAULT_CJK_LONG_SENTENCE_THRESHOLD : DEFAULT_EN_LONG_SENTENCE_THRESHOLD);

    if (allowSecondaryResplit && !usePause && joinedText.length > threshold && buffer.length > 1) {
      const resplit = mergeSubtitlesByRuleInternal(
        buffer,
        { ...options, usePause: true },
        false
      );
      result.push(...resplit);
      buffer = [];
      return;
    }

    const firstBuf = buffer[0];
    const lastBuf = buffer[buffer.length - 1];
    if (!firstBuf || !lastBuf) {
      buffer = [];
      return;
    }
    result.push({
      text: joinedText,
      startMs: firstBuf.startMs,
      endMs: lastBuf.endMs
    });
    buffer = [];
  };

  for (const rawEv of events) {
    const text = String(rawEv?.text ?? "").trim();
    if (!text) {
      continue;
    }
    const startMs = toNonNegativeMs(rawEv.startMs);
    const rawEndMs = toNonNegativeMs(rawEv.endMs);
    const ev: BrandedAtomicSubtitleEvent = {
      text,
      startMs,
      endMs: rawEndMs >= startMs ? rawEndMs : startMs,
      ...(rawEv.isNonSpeech || isNonSpeechSegment(text) ? { isNonSpeech: true } : {})
    };

    if (ev.isNonSpeech) {
      flushBuffer();
      result.push(ev);
      continue;
    }

    const firstBuf = buffer[0];
    const prev = buffer[buffer.length - 1];
    if (firstBuf && prev) {
      const gapMs = ev.startMs - prev.endMs;
      const durationMs = ev.endMs - firstBuf.startMs;
      const { isCjk, wordCount, cjkChars } = measureBuffer(buffer, lang);
      const reachedLimit = isCjk ? cjkChars >= maxCjkChars : wordCount >= maxWords;

      const shouldFlush =
        SENTENCE_END_RE.test(prev.text) ||
        gapMs > pauseTimeoutMs ||
        durationMs > maxDurationMs ||
        (COMMA_END_RE.test(prev.text) && reachedLimit) ||
        (usePause && (reachedLimit || (buffer.length >= 2 && isPauseWord(ev.text, isCjk))));

      if (shouldFlush) {
        flushBuffer();
      }
    }

    buffer.push(ev);
  }

  flushBuffer();
  return result;
}

export function mergeSubtitlesByRule(
  events: readonly AtomicSubtitleEvent[],
  options: MergeRuleOptions = {}
): BrandedAtomicSubtitleEvent[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }
  return mergeSubtitlesByRuleInternal(events, options, true);
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const midVal = sorted[mid];
  if (midVal === undefined) {
    return 0;
  }
  if (sorted.length % 2 === 1) {
    return midVal;
  }
  const prevVal = sorted[mid - 1] ?? midVal;
  return (prevVal + midVal) / 2;
}

export function breakSubtitlesByStats(
  events: readonly AtomicSubtitleEvent[],
  options: StatsBreakOptions = {}
): BrandedAtomicSubtitleEvent[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  const maxDurationMs = options.maxDurationMs ?? DEFAULT_STATS_MAX_DURATION_MS;
  const scoreThreshold = options.scoreThreshold ?? DEFAULT_STATS_SCORE_THRESHOLD;
  const minWords = options.minWords ?? DEFAULT_STATS_MIN_WORDS;
  const minCjkChars = options.minCjkChars ?? DEFAULT_STATS_MIN_CJK_CHARS;
  const minDurationMs = options.minDurationMs ?? DEFAULT_STATS_MIN_DURATION_MS;
  const lang = options.lang;

  const normalized: BrandedAtomicSubtitleEvent[] = [];
  for (const rawEv of events) {
    const text = String(rawEv?.text ?? "").trim();
    if (!text) {
      continue;
    }
    const startMs = toNonNegativeMs(rawEv.startMs);
    const rawEndMs = toNonNegativeMs(rawEv.endMs);
    const endMs = rawEndMs >= startMs ? rawEndMs : startMs;
    normalized.push({
      text,
      startMs,
      endMs,
      ...(rawEv.isNonSpeech || isNonSpeechSegment(text) ? { isNonSpeech: true } : {})
    });
  }

  if (normalized.length === 0) {
    return [];
  }

  const positiveGaps: number[] = [];
  for (let i = 1; i < normalized.length; i += 1) {
    const prev = normalized[i - 1];
    const curr = normalized[i];
    if (!prev || !curr || prev.isNonSpeech || curr.isNonSpeech) {
      continue;
    }
    const gap = curr.startMs - prev.endMs;
    if (gap > 0) {
      positiveGaps.push(gap);
    }
  }

  const median = computeMedian(positiveGaps);
  const mad = computeMedian(positiveGaps.map((gap) => Math.abs(gap - median)));
  const scale = mad > 0 ? 1.4826 * mad : Math.max(100, median * 0.5);

  const result: BrandedAtomicSubtitleEvent[] = [];
  let buffer: BrandedAtomicSubtitleEvent[] = [];

  const flushBuffer = () => {
    const firstBuf = buffer[0];
    const lastBuf = buffer[buffer.length - 1];
    if (!firstBuf || !lastBuf) {
      buffer = [];
      return;
    }
    result.push({
      text: joinEventBuffer(buffer, lang),
      startMs: firstBuf.startMs,
      endMs: lastBuf.endMs
    });
    buffer = [];
  };

  for (const curr of normalized) {
    if (curr.isNonSpeech) {
      flushBuffer();
      result.push(curr);
      continue;
    }

    const firstBuf = buffer[0];
    const prev = buffer[buffer.length - 1];
    if (firstBuf && prev) {
      const totalDurationWithCurr = curr.endMs - firstBuf.startMs;

      if (totalDurationWithCurr > maxDurationMs) {
        flushBuffer();
      } else {
        const gapMs = curr.startMs - prev.endMs;
        const pauseScore =
          gapMs > 0 && positiveGaps.length > 0
            ? Math.max(0, (gapMs - median) / scale)
            : 0;

        let punctScore = 0;
        if (SENTENCE_END_RE.test(prev.text)) {
          punctScore = 2.5;
        } else if (STATS_CLAUSE_END_RE.test(prev.text)) {
          punctScore = 1.0;
        }

        const { isCjk, wordCount, cjkChars } = measureBuffer(buffer, lang);
        const hintScore = isCjk
          ? (isPauseWord(curr.text, true) ? 0.5 : 0)
          : (/^[A-Z]/u.test(curr.text) ? 0.5 : 0);

        const totalScore = pauseScore + punctScore + hintScore;
        const bufferDurationMs = prev.endMs - firstBuf.startMs;
        const meetsMinLength =
          bufferDurationMs >= minDurationMs &&
          (isCjk ? cjkChars >= minCjkChars : wordCount >= minWords);

        if (totalScore >= scoreThreshold && meetsMinLength) {
          flushBuffer();
        }
      }
    }

    buffer.push(curr);
  }

  flushBuffer();
  return result;
}

export function hasNormalPunctuationDensity(items: readonly CoarseSubtitleInput[]): boolean {
  if (!Array.isArray(items) || items.length === 0) {
    return true;
  }
  let cueCount = 0;
  let punctuatedCues = 0;
  let totalChars = 0;
  let punctCount = 0;

  for (const item of items) {
    const text = String(item?.content ?? "").trim();
    if (!text || isNonSpeechSegment(text)) {
      continue;
    }
    cueCount += 1;
    totalChars += text.length;
    const matches = text.match(/[。！？.!?…，、；：,;]/gu);
    if (matches && matches.length > 0) {
      punctuatedCues += 1;
      punctCount += matches.length;
    }
  }

  if (cueCount === 0) {
    return true;
  }
  if (cueCount < 10 && totalChars < 150) {
    return true;
  }
  return punctuatedCues / cueCount >= 0.15 || (totalChars > 0 && punctCount / totalChars >= 0.01);
}

export function shouldSegmentTrack({
  strategy,
  selectedSubtitleId = "",
  selectedSubtitleLang = "",
  trackLan = "",
  trackKind,
  origin,
  kind,
  source,
  items
}: SegmentTrackDecisionInput): boolean {
  if (strategy === "off" || !Array.isArray(items) || items.length === 0) {
    return false;
  }
  if (strategy === "rule" || strategy === "stats") {
    return true;
  }

  const resolvedKind =
    trackKind ??
    classifySubtitleTrack({
      id: selectedSubtitleId,
      lan: trackLan || selectedSubtitleLang,
      subtitleUrl: "",
      origin,
      kind,
      source
    });

  if (resolvedKind === "asr" || resolvedKind === "bili-ai" || resolvedKind === "youtube-auto") {
    return true;
  }

  const langLower = String(selectedSubtitleLang || "").trim().toLowerCase();
  if (langLower.startsWith("ai-") || langLower.startsWith("asr-")) {
    return true;
  }

  return !hasNormalPunctuationDensity(items);
}

export function segmentSubtitles(
  items: readonly CoarseSubtitleInput[],
  options: SegmentSubtitlesOptions = {}
): BrandedSubtitleOutputItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  const strategy = options.strategy ?? "auto";
  const effectiveLang = options.lang ?? options.trackLan ?? options.selectedSubtitleLang;

  if (
    !shouldSegmentTrack({
      strategy,
      ...(options.selectedSubtitleId !== undefined ? { selectedSubtitleId: options.selectedSubtitleId } : {}),
      ...(options.selectedSubtitleLang !== undefined ? { selectedSubtitleLang: options.selectedSubtitleLang } : {}),
      ...(options.trackLan !== undefined ? { trackLan: options.trackLan } : {}),
      ...(options.trackKind !== undefined ? { trackKind: options.trackKind } : {}),
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
      ...(options.kind !== undefined ? { kind: options.kind } : {}),
      ...(options.source !== undefined ? { source: options.source } : {}),
      items
    })
  ) {
    return items.map((item) => ({
      from: toNonNegativeSeconds(item?.from),
      to: toNonNegativeSeconds(item?.to),
      content: String(item?.content ?? "")
    }));
  }

  const atomicEvents = expandCoarseEvents(items, effectiveLang);
  const segmentedEvents =
    strategy === "stats"
      ? breakSubtitlesByStats(atomicEvents, {
          ...options.statsOptions,
          ...(effectiveLang !== undefined ? { lang: effectiveLang } : {})
        })
      : mergeSubtitlesByRule(atomicEvents, {
          ...options.ruleOptions,
          ...(effectiveLang !== undefined ? { lang: effectiveLang } : {})
        });

  return fromAtomicSubtitleEvents(segmentedEvents);
}
