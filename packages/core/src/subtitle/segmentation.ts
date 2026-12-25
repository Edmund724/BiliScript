import {
  isMilliseconds,
  isSeconds,
  msToSeconds,
  secondsToMs,
  type Milliseconds,
  type Seconds
} from "../shared/brand.js";
import { getSharedZhWordSegmenter } from "../shared/text-primitives.js";
import { spaceAsrLines } from "../asr/spacing.js";
import type { SubtitleBodyItem, SubtitleTrackOrigin } from "../shared/video-dto.js";
import { classifySubtitleTrack, type SubtitleTrackKind } from "./selection.js";
import { SEGMENTATION_ALGORITHM_VERSION } from "./source-key.js";
import {
  isNonSpeechSegment,
  isNoSpaceLanguage,
  hasNoSpaceScript,
  needsSubtitleSpace,
  mergePunctuationIntoWordList,
  splitTextIntoSentences
} from "./text-classification.js";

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
  punctuation?: unknown;
  start?: unknown;
  end?: unknown;
  startMs?: unknown;
  endMs?: unknown;
}

export interface CoarseSubtitleInput extends Pick<SubtitleBodyItem, "asrSpacing"> {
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

export { SEGMENTATION_ALGORITHM_VERSION };
export const DEFAULT_RULE_PAUSE_TIMEOUT_MS = 500;

const SENTENCE_END_RE = /[。！？.!?…]["'”’」』）\])]*$/u;
const CLAUSE_END_RE = /[，、；：,;:]["'”’」』）\])]*$/u;
const ZH_ASR_NOUN_PHRASE_RE = /(?:是|成为|变成|作为|做|制作|打造|创建|生成|设计|搭建|开发|提供|介绍|推荐)(?:了|出)?一[个种款套份本张段条台部][。.]$/u;
const ZH_INDEPENDENT_START_RE = /^(?:[我你他她它您咱第再又]|[前昨今明后]天|然后|接着|谢谢|好的|对了|没错|好[。！？.!?])/u;
const EN_ASR_ARTICLE_RE = /(?:^|\s)(?:a|an|the)\.$/u;
const STATS_CLAUSE_END_RE = /[，、；：,;]["'”’」』）\])]*$/u;
const CJK_INTERNAL_SPLIT_PUNCT_RE = /([。！？!?…，、；：,]+["'”’」』）\])]*)/u;
const CJK_TRAILING_PUNCT_ONLY_RE = /^[。！？!?…，、；：,]+["'”’」』）\])]*$/u;
const CJK_OPENING_BRACKET_TAIL_RE = /[（(\[「『【“‘]$/u;
const BACKFILL_PUNCT_RE = /[。！？.!?…，、；：,;]/u;
const WORD_TRAILING_PUNCT_RE = /[。！？.!?…，、；：,;]["'”’」』）\])]*$/u;
const NORM_CHAR_RE = /[\p{L}\p{N}]/u;
const GAP_PUNCT_RE = /^["'”’」』）\])]*([。！？.!?…，、；：,;]+)/u;
const ASCII_INLINE_SEP_RE = /^[.,:;]+$/;
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9]$/;

export const EN_PAUSE_WORDS: ReadonlySet<string> = new Set([
  "although",
  "and",
  "anyway",
  "because",
  "but",
  "however",
  "if",
  "instead",
  "meanwhile",
  "nevertheless",
  "nonetheless",
  "otherwise",
  "since",
  "so",
  "then",
  "therefore",
  "though",
  "thus",
  "unless",
  "until",
  "whereas",
  "while"
]);

export const EN_DANGLING_TAIL_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "about",
  "above",
  "across",
  "after",
  "against",
  "along",
  "among",
  "around",
  "as",
  "at",
  "before",
  "behind",
  "below",
  "beneath",
  "beside",
  "between",
  "beyond",
  "by",
  "despite",
  "during",
  "except",
  "for",
  "from",
  "in",
  "inside",
  "into",
  "near",
  "of",
  "off",
  "on",
  "onto",
  "out",
  "outside",
  "over",
  "past",
  "per",
  "since",
  "through",
  "throughout",
  "till",
  "to",
  "toward",
  "towards",
  "under",
  "underneath",
  "until",
  "unto",
  "up",
  "upon",
  "via",
  "with",
  "within",
  "without",
  "and",
  "but",
  "or",
  "nor",
  "so",
  "yet",
  "because",
  "although",
  "though",
  "while",
  "whereas",
  "if",
  "unless",
  "whether",
  "than",
  "that",
  "which",
  "who",
  "whom",
  "whose",
  "where",
  "when",
  "why",
  "how",
  "i",
  "you",
  "he",
  "she",
  "it",
  "we",
  "they",
  "i'm",
  "i've",
  "i'll",
  "i'd",
  "you're",
  "you've",
  "you'll",
  "you'd",
  "he's",
  "he'll",
  "he'd",
  "she's",
  "she'll",
  "she'd",
  "it's",
  "it'll",
  "it'd",
  "we're",
  "we've",
  "we'll",
  "we'd",
  "they're",
  "they've",
  "they'll",
  "they'd",
  "that's",
  "there's",
  "what's",
  "who's",
  "let's",
  "am",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "will",
  "would",
  "shall",
  "should",
  "can",
  "could",
  "may",
  "might",
  "must",
  "don't",
  "doesn't",
  "didn't",
  "won't",
  "wouldn't",
  "shan't",
  "shouldn't",
  "can't",
  "cannot",
  "couldn't",
  "mightn't",
  "mustn't",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "haven't",
  "hasn't",
  "hadn't",
  "not",
  "my",
  "your",
  "his",
  "her",
  "its",
  "our",
  "their"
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
  "另外",
  "而且",
  "比如",
  "因为",
  "如果",
  "虽然",
  "尽管"
];

const ZH_PAUSE_BOUNDARY_RE = new RegExp(`(${ZH_PAUSE_WORDS.join("|")})`, "gu");

const DEFAULT_PAUSE_TIMEOUT_MS = DEFAULT_RULE_PAUSE_TIMEOUT_MS;
const DEFAULT_MAX_WORDS = 15;
const DEFAULT_MAX_CJK_CHARS = 30;
const DEFAULT_RULE_MAX_DURATION_MS = 10000;
const DEFAULT_EN_LONG_SENTENCE_THRESHOLD = 100;
const DEFAULT_CJK_LONG_SENTENCE_THRESHOLD = 42;
const DEFAULT_MIN_PAUSE_WORDS = 5;
const DEFAULT_MIN_PAUSE_CJK_CHARS = 10;
const SOFT_LOOKBACK_WORDS = 6;
const SOFT_LOOKBACK_CJK_CHARS = 10;
const SIGNIFICANT_PAUSE_GAP_MS = 80;
const PAUSE_GAP_TIE_TOLERANCE_MS = 20;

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

export function countWesternWords(text: string): number {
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

export function countCompactChars(text: string): number {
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

function isDanglingTailText(text: string, isCjk: boolean): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return false;
  }
  if (SENTENCE_END_RE.test(trimmed) || CLAUSE_END_RE.test(trimmed)) {
    return false;
  }
  if (isCjk) {
    if (CJK_OPENING_BRACKET_TAIL_RE.test(trimmed)) {
      return true;
    }
    return ZH_PAUSE_WORDS.some((word) => trimmed === word);
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const lastToken = tokens[tokens.length - 1] ?? "";
  if (!lastToken || /[(\["'“‘]$/.test(lastToken)) {
    return true;
  }
  return EN_DANGLING_TAIL_WORDS.has(normalizeEnglishTokenForPause(lastToken));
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

function appendCjkPiece(out: string[], piece: string, words: readonly string[]): void {
  if (piece.length <= CJK_MAX_ATOMIC_CHARS) {
    out.push(piece);
    return;
  }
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
}

function appendCjkClause(out: string[], clause: string): void {
  const segmenter = getSharedZhWordSegmenter();
  if (!segmenter) {
    let start = 0;
    for (const { index } of clause.matchAll(ZH_PAUSE_BOUNDARY_RE)) {
      if (index <= start) continue;
      const piece = clause.slice(start, index);
      appendCjkPiece(out, piece, Array.from(piece));
      start = index;
    }
    const tail = clause.slice(start);
    appendCjkPiece(out, tail, Array.from(tail));
    return;
  }

  const words: string[] = [];
  const boundaries = new Set<number>([clause.length]);
  for (const { segment, index } of segmenter.segment(clause)) {
    if (!segment) continue;
    words.push(segment);
    boundaries.add(index);
  }
  if (words.length === 0) {
    appendCjkPiece(out, clause, Array.from(clause));
    return;
  }

  let start = 0;
  let firstWord = 0;
  let offset = 0;
  for (const [i, word] of words.entries()) {
    if (offset > 0 && ZH_PAUSE_WORDS.some((pause) =>
      clause.startsWith(pause, offset) && boundaries.has(offset + pause.length)
    )) {
      appendCjkPiece(out, clause.slice(start, offset), words.slice(firstWord, i));
      start = offset;
      firstWord = i;
    }
    offset += word.length;
  }
  appendCjkPiece(out, clause.slice(start), words.slice(firstWord));
}

function splitCjkTextIntoFragments(text: string): string[] {
  const spaceGroups = text.split(/\s+/).filter(Boolean);
  const punctClauses: string[] = [];

  for (const group of spaceGroups) {
    const parts = group.split(CJK_INTERNAL_SPLIT_PUNCT_RE).filter(Boolean);
    for (const part of parts) {
      if (CJK_TRAILING_PUNCT_ONLY_RE.test(part) && punctClauses.length > 0) {
        punctClauses[punctClauses.length - 1] += part;
      } else {
        punctClauses.push(part);
      }
    }
  }

  const fragments: string[] = [];
  for (const clause of punctClauses) {
    appendCjkClause(fragments, clause);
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

interface SegNormChar {
  ch: string;
  origStart: number;
  origEnd: number;
}

interface WordNormSpan {
  startNorm: number;
  endNorm: number;
}

function buildSegmentNormChars(segmentText: string): SegNormChar[] {
  const out: SegNormChar[] = [];
  for (let idx = 0; idx < segmentText.length; ) {
    const cp = segmentText.codePointAt(idx);
    const rawChar = cp !== undefined ? String.fromCodePoint(cp) : segmentText.charAt(idx);
    const nextIdx = idx + rawChar.length;
    const folded = rawChar.normalize("NFKC").toLowerCase();
    for (const fc of folded) {
      if (NORM_CHAR_RE.test(fc)) {
        out.push({ ch: fc, origStart: idx, origEnd: nextIdx });
      }
    }
    idx = nextIdx;
  }
  return out;
}

function normalizeWordChars(text: string): string {
  const folded = text.normalize("NFKC").toLowerCase();
  let out = "";
  for (const ch of folded) {
    if (NORM_CHAR_RE.test(ch)) {
      out += ch;
    }
  }
  return out;
}

function extractGapPunctuation(
  gapSlice: string,
  isAtEnd: boolean,
  prevNormChar: string,
  nextNormChar: string
): string {
  const trimmedStart = gapSlice.trimStart();
  if (!trimmedStart) {
    return "";
  }
  const match = GAP_PUNCT_RE.exec(trimmedStart);
  const punct = match?.[1];
  if (!punct) {
    return "";
  }
  if (
    !isAtEnd &&
    ASCII_INLINE_SEP_RE.test(punct) &&
    !/\s/u.test(gapSlice) &&
    ASCII_WORD_CHAR_RE.test(prevNormChar) &&
    ASCII_WORD_CHAR_RE.test(nextNormChar)
  ) {
    return "";
  }
  return punct;
}

function backfillWordPunctuationFromSegmentText(
  segmentText: string,
  wordEvents: readonly BrandedAtomicSubtitleEvent[]
): BrandedAtomicSubtitleEvent[] {
  if (wordEvents.length === 0 || !BACKFILL_PUNCT_RE.test(segmentText)) {
    return wordEvents.map((ev) => ({ ...ev }));
  }

  const segNorm = buildSegmentNormChars(segmentText);
  if (segNorm.length === 0) {
    return wordEvents.map((ev) => ({ ...ev }));
  }

  const wordNorms = wordEvents.map((ev) => normalizeWordChars(ev.text));
  const spans: Array<WordNormSpan | null> = new Array(wordEvents.length).fill(null);

  const matchesAt = (pos: number, needle: string): boolean => {
    if (pos < 0 || pos + needle.length > segNorm.length) {
      return false;
    }
    for (let j = 0; j < needle.length; j += 1) {
      if (segNorm[pos + j]?.ch !== needle[j]) {
        return false;
      }
    }
    return true;
  };

  let cursor = 0;
  let totalWordNormChars = 0;
  let matchedWordNormChars = 0;
  let lastMatchedEndNorm = 0;
  let lastContentWordIdx = -1;

  for (let i = 0; i < wordNorms.length; i += 1) {
    const wNorm = wordNorms[i] ?? "";
    if (!wNorm) {
      continue;
    }
    totalWordNormChars += wNorm.length;
    lastContentWordIdx = i;

    if (matchesAt(cursor, wNorm)) {
      spans[i] = { startNorm: cursor, endNorm: cursor + wNorm.length };
      cursor += wNorm.length;
      matchedWordNormChars += wNorm.length;
      lastMatchedEndNorm = cursor;
      continue;
    }

    const maxLookahead = wNorm.length >= 2 ? Math.max(12, wNorm.length * 3) : 4;
    const searchLimit = Math.min(segNorm.length - wNorm.length, cursor + maxLookahead);
    let nextNonEmptyNorm = "";
    if (wNorm.length === 1) {
      for (let k = i + 1; k < wordNorms.length; k += 1) {
        const candidate = wordNorms[k] ?? "";
        if (candidate) {
          nextNonEmptyNorm = candidate;
          break;
        }
      }
    }

    let foundPos = -1;
    for (let pos = cursor + 1; pos <= searchLimit; pos += 1) {
      if (!matchesAt(pos, wNorm)) {
        continue;
      }
      if (wNorm.length === 1 && (!nextNonEmptyNorm || !matchesAt(pos + 1, nextNonEmptyNorm))) {
        continue;
      }
      foundPos = pos;
      break;
    }

    if (foundPos >= 0) {
      spans[i] = { startNorm: foundPos, endNorm: foundPos + wNorm.length };
      cursor = foundPos + wNorm.length;
      matchedWordNormChars += wNorm.length;
      lastMatchedEndNorm = cursor;
    }
  }

  const result: BrandedAtomicSubtitleEvent[] = wordEvents.map((ev) => ({ ...ev }));
  if (totalWordNormChars === 0 || matchedWordNormChars === 0) {
    return result;
  }

  let trailingUnmatchedWordChars = 0;
  for (let i = result.length - 1; i >= 0; i -= 1) {
    if (spans[i] !== null) {
      break;
    }
    trailingUnmatchedWordChars += (wordNorms[i] ?? "").length;
  }

  for (let i = 0; i < result.length; i += 1) {
    const ev = result[i];
    if (!ev || WORD_TRAILING_PUNCT_RE.test(ev.text)) {
      continue;
    }
    const span = spans[i];
    if (span) {
      const lastChar = segNorm[span.endNorm - 1];
      if (!lastChar) {
        continue;
      }
      if (span.endNorm < segNorm.length) {
        const nextChar = segNorm[span.endNorm];
        if (!nextChar) {
          continue;
        }
        const gapSlice = segmentText.slice(lastChar.origEnd, nextChar.origStart);
        const punct = extractGapPunctuation(gapSlice, false, lastChar.ch, nextChar.ch);
        if (punct) {
          ev.text = `${ev.text}${punct}`;
        }
      } else if (i === lastContentWordIdx) {
        const tailSlice = segmentText.slice(lastChar.origEnd);
        const punct = extractGapPunctuation(tailSlice, true, lastChar.ch, "");
        if (punct) {
          ev.text = `${ev.text}${punct}`;
        }
      }
    } else if (
      i === lastContentWordIdx &&
      lastMatchedEndNorm > 0 &&
      lastMatchedEndNorm < segNorm.length &&
      trailingUnmatchedWordChars > 0
    ) {
      const remainingSegChars = segNorm.length - lastMatchedEndNorm;
      if (remainingSegChars <= trailingUnmatchedWordChars * 3 + 4) {
        const finalChar = segNorm[segNorm.length - 1];
        if (finalChar) {
          const tailSlice = segmentText.slice(finalChar.origEnd);
          const punct = extractGapPunctuation(tailSlice, true, finalChar.ch, "");
          if (punct) {
            ev.text = `${ev.text}${punct}`;
          }
        }
      }
    }
  }

  return result;
}

function resolveWordTimestamps(
  words: CoarseWordTimestamp[],
  parentStartMs: Milliseconds,
  parentEndMs: Milliseconds
): BrandedAtomicSubtitleEvent[] {
  const out: BrandedAtomicSubtitleEvent[] = [];
  for (const item of words) {
    const baseWord = String(item?.word ?? item?.text ?? "").trim();
    const punct = typeof item?.punctuation === "string" ? item.punctuation.trim() : "";
    const wordText = mergePunctuationIntoWordList(
      out,
      baseWord,
      punct,
      (prev) => prev.text,
      (prev, next) => {
        prev.text = next;
      }
    );
    if (wordText === null) {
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

function expandCoarseEventsWithBoundaries(
  items: readonly CoarseSubtitleInput[],
  lang?: string
): { events: BrandedAtomicSubtitleEvent[]; boundaryRawIndex: number[] } {
  if (!Array.isArray(items) || items.length === 0) {
    return { events: [], boundaryRawIndex: [] };
  }

  const out: BrandedAtomicSubtitleEvent[] = [];
  const boundaryRawIndex: number[] = [];
  const langIsNoSpace = isNoSpaceLanguage(lang);

  const pushExpanded = (rawIndex: number, expanded: readonly BrandedAtomicSubtitleEvent[]) => {
    for (let k = 0; k < expanded.length; k += 1) {
      const ev = expanded[k];
      if (!ev) continue;
      out.push(ev);
      boundaryRawIndex.push(k === 0 ? rawIndex : -1);
    }
  };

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
      pushExpanded(i, [
        {
          text,
          startMs,
          endMs: effectiveEndMs,
          isNonSpeech: true
        }
      ]);
      continue;
    }

    if (Array.isArray(item?.words) && item.words.length > 0) {
      const wordEvents = resolveWordTimestamps(item.words, startMs, effectiveEndMs);
      if (wordEvents.length > 0) {
        pushExpanded(i, backfillWordPunctuationFromSegmentText(text, wordEvents));
        continue;
      }
    }

    const isCjk = langIsNoSpace || isNoSpaceLanguage(text);
    if (!isCjk) {
      const tokens = text.split(/\s+/).filter(Boolean);
      if (tokens.length > 3) {
        pushExpanded(i, distributeTimeWindow(tokens, startMs, effectiveEndMs));
        continue;
      }
      pushExpanded(i, [{ text, startMs, endMs: effectiveEndMs }]);
      continue;
    }

    const compactLen = countCompactChars(text);
    const hasInternalSeparator = /[。！？!?…，、；：,\s]/u.test(text.slice(0, -1));
    const isCoarseCjk =
      (compactLen > 6 && (hasInternalSeparator || hasInternalPauseConjunction(text))) ||
      compactLen > DEFAULT_MAX_CJK_CHARS;

    if (isCoarseCjk) {
      const fragments = splitCjkTextIntoFragments(text);
      if (fragments.length > 1) {
        pushExpanded(i, distributeTimeWindow(fragments, startMs, effectiveEndMs));
        continue;
      }
    }

    pushExpanded(i, [{ text, startMs, endMs: effectiveEndMs }]);
  }

  return { events: out, boundaryRawIndex };
}

export function expandCoarseEvents(
  items: readonly CoarseSubtitleInput[],
  lang?: string
): BrandedAtomicSubtitleEvent[] {
  return expandCoarseEventsWithBoundaries(items, lang).events;
}

class SubtitleBuffer {
  readonly events: BrandedAtomicSubtitleEvent[] = [];
  private readonly parts: string[] = [];
  private readonly lang: string | undefined;
  private readonly noSpaceLang: boolean;
  private containsNoSpaceScript = false;
  private trailingWord = false;
  isCjk = false;
  wordCount = 0;
  cjkChars = 0;
  length = 0;

  constructor(lang: string | undefined, events: readonly BrandedAtomicSubtitleEvent[] = []) {
    this.lang = lang;
    this.noSpaceLang = isNoSpaceLanguage(lang);
    for (const event of events) this.push(event);
  }

  get text(): string {
    return this.parts.join("");
  }

  needsSpace(text: string): boolean {
    const prev = this.events.at(-1);
    return !!prev && needsSubtitleSpace(prev.text, text, this.lang);
  }

  push(event: BrandedAtomicSubtitleEvent): void {
    const { text } = event;
    if (this.needsSpace(text)) {
      this.parts.push(" ");
      this.length++;
      this.trailingWord = false;
    }
    this.events.push(event);
    this.parts.push(text);
    this.length += text.length;
    this.cjkChars += countCompactChars(text);
    this.containsNoSpaceScript ||= hasNoSpaceScript(text);
    this.isCjk = this.noSpaceLang || this.containsNoSpaceScript ||
      (this.events.length === 1 && isNoSpaceLanguage(text));
    if (this.noSpaceLang || this.containsNoSpaceScript) return;

    const tokens = text.split(/\s+/);
    for (const [i, token] of tokens.entries()) {
      if (i > 0) this.trailingWord = false;
      if (!this.trailingWord && NORM_CHAR_RE.test(token)) {
        this.wordCount++;
        this.trailingWord = true;
      }
    }
  }
}

interface SoftSplitCandidate {
  splitLen: number;
  clausePunct: boolean;
  gapMs: number;
  pauseWord: boolean;
}

function measureSentenceTail(
  events: readonly AtomicSubtitleEvent[],
  start: number,
  measure: (text: string) => number,
  minimum: number,
  pauseTimeoutMs: number
): number {
  let size = 0;
  for (let i = start; i < events.length && size < minimum; i += 1) {
    const event = events[i];
    if (!event?.text) continue;
    if (event.isNonSpeech || isNonSpeechSegment(event.text)) break;
    const prev = events[i - 1];
    if (i > start && prev && event.startMs - prev.endMs > pauseTimeoutMs) break;
    size += measure(event.text);
    if (SENTENCE_END_RE.test(event.text)) break;
  }
  return size;
}

function pickSoftSplitIndex(
  buffer: readonly BrandedAtomicSubtitleEvent[],
  events: readonly AtomicSubtitleEvent[],
  nextIndex: number,
  options: {
    isCjk: boolean;
    maxWords: number;
    maxCjkChars: number;
    pauseTimeoutMs: number;
  }
): number {
  const n = buffer.length;
  if (n <= 1) {
    return n;
  }

  const measure = options.isCjk ? countCompactChars : countWesternWords;
  const prefixMetrics: number[] = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i += 1) {
    const ev = buffer[i];
    const unit = ev ? measure(ev.text) : 0;
    prefixMetrics[i + 1] = (prefixMetrics[i] ?? 0) + unit;
  }

  const totalMetric = prefixMetrics[n] ?? 0;
  const minFloor = options.isCjk
    ? Math.min(DEFAULT_MIN_PAUSE_CJK_CHARS, Math.max(1, Math.floor(options.maxCjkChars * 0.5)))
    : Math.min(DEFAULT_MIN_PAUSE_WORDS, Math.max(1, Math.floor(options.maxWords * 0.5)));
  const lookbackSpan = options.isCjk ? SOFT_LOOKBACK_CJK_CHARS : SOFT_LOOKBACK_WORDS;
  const windowFloor = Math.max(minFloor, totalMetric - lookbackSpan);
  const tail = measureSentenceTail(events, nextIndex, measure, minFloor, options.pauseTimeoutMs);
  const windowCeiling = totalMetric + tail - minFloor;

  const safeInWindow: SoftSplitCandidate[] = [];
  let firstWindowSplitLen = n;

  for (let k = 1; k <= n; k += 1) {
    const prefix = prefixMetrics[k] ?? 0;
    if (prefix < windowFloor && k < n) {
      continue;
    }
    if (k < firstWindowSplitLen) {
      firstWindowSplitLen = k;
    }
    const leftEv = buffer[k - 1];
    const rightEv = k < n ? buffer[k] : events[nextIndex];
    if (!leftEv || !rightEv) {
      continue;
    }
    if (isDanglingTailText(leftEv.text, options.isCjk)) {
      continue;
    }
    const clausePunct = CLAUSE_END_RE.test(leftEv.text);
    if (prefix > windowCeiling && safeInWindow.length > 0 && !clausePunct) {
      continue;
    }
    safeInWindow.push({
      splitLen: k,
      clausePunct,
      gapMs: Math.max(0, rightEv.startMs - leftEv.endMs),
      pauseWord: isPauseWord(rightEv.text, options.isCjk)
    });
  }

  if (safeInWindow.length === 0) {
    for (let k = firstWindowSplitLen - 1; k >= 1; k -= 1) {
      const leftEv = buffer[k - 1];
      if (leftEv && !isDanglingTailText(leftEv.text, options.isCjk)) {
        return k;
      }
    }
    return n;
  }

  for (let i = safeInWindow.length - 1; i >= 0; i -= 1) {
    const candidate = safeInWindow[i];
    if (candidate?.clausePunct) {
      return candidate.splitLen;
    }
  }

  let maxGap = 0;
  for (const candidate of safeInWindow) {
    if (candidate.gapMs > maxGap) {
      maxGap = candidate.gapMs;
    }
  }

  if (maxGap >= SIGNIFICANT_PAUSE_GAP_MS) {
    let best: SoftSplitCandidate | null = null;
    for (const candidate of safeInWindow) {
      if (candidate.gapMs < maxGap - PAUSE_GAP_TIE_TOLERANCE_MS) {
        continue;
      }
      if (!best) {
        best = candidate;
        continue;
      }
      if (candidate.pauseWord && !best.pauseWord) {
        best = candidate;
      } else if (candidate.pauseWord === best.pauseWord) {
        if (
          candidate.gapMs > best.gapMs ||
          (candidate.gapMs === best.gapMs && candidate.splitLen > best.splitLen)
        ) {
          best = candidate;
        }
      }
    }
    if (best) {
      return best.splitLen;
    }
  }

  if (maxGap > 0) {
    for (let i = safeInWindow.length - 1; i >= 0; i -= 1) {
      const candidate = safeInWindow[i];
      if (candidate && candidate.pauseWord && candidate.gapMs > 0) {
        return candidate.splitLen;
      }
    }
    let bestGap: SoftSplitCandidate | null = null;
    for (const candidate of safeInWindow) {
      if (
        !bestGap ||
        candidate.gapMs > bestGap.gapMs ||
        (candidate.gapMs === bestGap.gapMs && candidate.splitLen > bestGap.splitLen)
      ) {
        bestGap = candidate;
      }
    }
    if (bestGap) {
      return bestGap.splitLen;
    }
  }

  for (let i = safeInWindow.length - 1; i >= 0; i -= 1) {
    const candidate = safeInWindow[i];
    if (candidate?.pauseWord) {
      return candidate.splitLen;
    }
  }

  const fallback = safeInWindow[safeInWindow.length - 1];
  return fallback ? fallback.splitLen : n;
}

export interface RuleSegmentationCheckpoint {
  readonly rawIndex: number;
  readonly outputIndex: number;
}

interface RuleCheckpointCollector {
  readonly boundaryRawIndex: readonly number[];
  readonly checkpoints: RuleSegmentationCheckpoint[];
}

function isAsrPhrasePeriod(
  buffer: SubtitleBuffer,
  events: readonly AtomicSubtitleEvent[],
  index: number,
  pauseTimeoutMs: number
): boolean {
  const current = events[index];
  const next = events[index + 1];
  if (!current || !next || next.isNonSpeech || next.startMs - current.endMs > pauseTimeoutMs) return false;
  if (EN_ASR_ARTICLE_RE.test(current.text)) {
    return /^[a-z]/u.test(next.text) && !isPauseWord(next.text, false);
  }
  if (!/^\p{Script=Han}/u.test(next.text) || !ZH_ASR_NOUN_PHRASE_RE.test(buffer.text + current.text)) {
    return false;
  }
  const following = events[index + 2];
  const prefix = following && !following.isNonSpeech && following.startMs - next.endMs <= pauseTimeoutMs
    ? next.text + following.text
    : next.text;
  return !isPauseWord(prefix, true) && !ZH_INDEPENDENT_START_RE.test(prefix);
}

function mergeSubtitlesByRuleInternal(
  events: readonly AtomicSubtitleEvent[],
  options: MergeRuleOptions & { trackKind?: SubtitleTrackKind },
  allowSecondaryResplit: boolean,
  checkpointCollector?: RuleCheckpointCollector
): BrandedAtomicSubtitleEvent[] {
  const pauseTimeoutMs = options.pauseTimeoutMs ?? DEFAULT_PAUSE_TIMEOUT_MS;
  const maxWords = options.maxWords ?? DEFAULT_MAX_WORDS;
  const maxCjkChars = options.maxCjkChars ?? DEFAULT_MAX_CJK_CHARS;
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_RULE_MAX_DURATION_MS;
  const usePause = options.usePause === true;
  const lang = options.lang;

  const result: BrandedAtomicSubtitleEvent[] = [];
  let buffer = new SubtitleBuffer(lang);

  const flushBuffer = (splitLen = buffer.events.length) => {
    if (!splitLen) return;
    const full = splitLen === buffer.events.length;
    const head = full ? buffer : new SubtitleBuffer(lang, buffer.events.slice(0, splitLen));
    buffer = new SubtitleBuffer(lang, full ? [] : buffer.events.slice(splitLen));
    const { events: chunk, isCjk, wordCount, cjkChars } = head;
    const threshold =
      options.longSentenceThreshold ??
      (isCjk ? DEFAULT_CJK_LONG_SENTENCE_THRESHOLD : DEFAULT_EN_LONG_SENTENCE_THRESHOLD);
    const exceedsRuleLimit = isCjk ? cjkChars > maxCjkChars : wordCount > maxWords;

    if (allowSecondaryResplit && !usePause && chunk.length > 1 && (head.length > threshold || exceedsRuleLimit)) {
      result.push(...mergeSubtitlesByRuleInternal(chunk, { ...options, usePause: true }, false));
      return;
    }

    const first = chunk[0];
    const last = chunk.at(-1);
    if (first && last) {
      result.push({ text: head.text, startMs: first.startMs, endMs: last.endMs });
    }
  };

  for (let eventIdx = 0; eventIdx < events.length; eventIdx += 1) {
    const rawEv = events[eventIdx];
    const text = String(rawEv?.text ?? "").trim();
    if (!rawEv || !text) {
      continue;
    }
    const boundaryRawIdx =
      allowSecondaryResplit && checkpointCollector
        ? (checkpointCollector.boundaryRawIndex[eventIdx] ?? -1)
        : -1;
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
      if (checkpointCollector && boundaryRawIdx > 0) {
        checkpointCollector.checkpoints.push({
          rawIndex: boundaryRawIdx,
          outputIndex: result.length
        });
      }
      result.push(ev);
      continue;
    }

    const firstBuf = buffer.events[0];
    const prev = buffer.events.at(-1);
    if (firstBuf && prev) {
      const gapMs = ev.startMs - prev.endMs;
      const durationMs = ev.endMs - firstBuf.startMs;
      const { isCjk, wordCount, cjkChars } = buffer;
      const reachedLimit = isCjk ? cjkChars >= maxCjkChars : wordCount >= maxWords;
      const nextMetricExceedsLimit = isCjk
        ? cjkChars + countCompactChars(ev.text) > maxCjkChars
        : wordCount + countWesternWords(ev.text) > maxWords;
      const threshold =
        options.longSentenceThreshold ??
        (isCjk ? DEFAULT_CJK_LONG_SENTENCE_THRESHOLD : DEFAULT_EN_LONG_SENTENCE_THRESHOLD);
      const wouldExceedCharLimit =
        usePause && !isCjk && buffer.length + ev.text.length + Number(buffer.needsSpace(ev.text)) > threshold;
      const pauseWordMeetsMin = isCjk
        ? cjkChars >= DEFAULT_MIN_PAUSE_CJK_CHARS
        : wordCount >= DEFAULT_MIN_PAUSE_WORDS;
      const canSplitOnPauseWord =
        usePause &&
        pauseWordMeetsMin &&
        isPauseWord(ev.text, isCjk) &&
        (gapMs > 0 || CLAUSE_END_RE.test(prev.text)) &&
        !isDanglingTailText(prev.text, isCjk);

      const hardFlush =
        SENTENCE_END_RE.test(prev.text) ||
        gapMs > pauseTimeoutMs ||
        (CLAUSE_END_RE.test(prev.text) && reachedLimit) ||
        canSplitOnPauseWord;

      if (hardFlush) {
        flushBuffer();
        if (checkpointCollector && boundaryRawIdx > 0) {
          checkpointCollector.checkpoints.push({
            rawIndex: boundaryRawIdx,
            outputIndex: result.length
          });
        }
      } else if (
        durationMs > maxDurationMs ||
        (usePause && (reachedLimit || nextMetricExceedsLimit || wouldExceedCharLimit))
      ) {
        flushBuffer(pickSoftSplitIndex(buffer.events, events, eventIdx, {
          isCjk, maxWords, maxCjkChars, pauseTimeoutMs
        }));
      }
    } else if (checkpointCollector && boundaryRawIdx > 0) {
      checkpointCollector.checkpoints.push({
        rawIndex: boundaryRawIdx,
        outputIndex: result.length
      });
    }

    if (
      allowSecondaryResplit && options.trackKind === "asr" && /[。.]$/u.test(ev.text) &&
      isAsrPhrasePeriod(buffer, events, eventIdx, pauseTimeoutMs)
    ) {
      ev.text = ev.text.slice(0, -1);
      if (!ev.text) continue;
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
  let buffer = new SubtitleBuffer(lang);

  const flushBuffer = () => {
    const firstBuf = buffer.events[0];
    const lastBuf = buffer.events.at(-1);
    if (!firstBuf || !lastBuf) {
      return;
    }
    result.push({
      text: buffer.text,
      startMs: firstBuf.startMs,
      endMs: lastBuf.endMs
    });
    buffer = new SubtitleBuffer(lang);
  };

  for (const curr of normalized) {
    if (curr.isNonSpeech) {
      flushBuffer();
      result.push(curr);
      continue;
    }

    const firstBuf = buffer.events[0];
    const prev = buffer.events.at(-1);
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

        const { isCjk, wordCount, cjkChars } = buffer;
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

const COMPLETE_BOUNDARY_MAX_DURATION_MS = DEFAULT_RULE_MAX_DURATION_MS;
const COMPLETE_BOUNDARY_MULTI_SENTENCE_MAX_DURATION_MS = 7000;
const COMPLETE_BOUNDARY_MAX_WESTERN_WORDS = 18;
const COMPLETE_BOUNDARY_MAX_CJK_CHARS = 35;
const COMPLETE_BOUNDARY_MIN_SENTENCE_END_RATIO = 0.45;
const COMPLETE_BOUNDARY_MIN_MIXED_SENTENCE_RATIO = 0.3;
const COMPLETE_BOUNDARY_MIN_MIXED_PUNCT_RATIO = 0.85;
const COMPLETE_BOUNDARY_MAX_DANGLING_RATIO = 0.1;
const COMPLETE_BOUNDARY_MAX_SHORT_FRAGMENT_RATIO = 0.2;
const COMPLETE_BOUNDARY_SHORT_FRAGMENT_DURATION_MS = 1500;
const COMPLETE_BOUNDARY_SHORT_FRAGMENT_WORDS = 3;
const COMPLETE_BOUNDARY_SHORT_FRAGMENT_CJK_CHARS = 6;

export function hasCompleteSentenceBoundaries(
  items: readonly CoarseSubtitleInput[],
  lang?: string
): boolean {
  if (!Array.isArray(items) || items.length === 0) {
    return false;
  }

  let speechCount = 0;
  let sentenceEndCount = 0;
  let punctEndCount = 0;
  let danglingCount = 0;
  let shortUnpunctuatedFragmentCount = 0;
  const langIsNoSpace = Boolean(lang && isNoSpaceLanguage(lang));

  for (const item of items) {
    const text = String(item?.content ?? "").trim();
    if (!text || isNonSpeechSegment(text)) {
      continue;
    }

    speechCount += 1;
    const isCjk = langIsNoSpace || isNoSpaceLanguage(text);
    const fromSec = Number(item?.from ?? 0);
    const toSec = Number(item?.to ?? 0);
    const durationMs =
      Number.isFinite(fromSec) && Number.isFinite(toSec) && toSec > fromSec
        ? (toSec - fromSec) * 1000
        : 0;

    if (durationMs > COMPLETE_BOUNDARY_MAX_DURATION_MS) {
      return false;
    }

    const compactChars = countCompactChars(text);
    const westernWords = isCjk ? 0 : countWesternWords(text);
    if (isCjk ? compactChars > COMPLETE_BOUNDARY_MAX_CJK_CHARS : westernWords > COMPLETE_BOUNDARY_MAX_WESTERN_WORDS) {
      return false;
    }

    if (
      durationMs > COMPLETE_BOUNDARY_MULTI_SENTENCE_MAX_DURATION_MS &&
      splitTextIntoSentences(text).length >= 2
    ) {
      return false;
    }

    const hasSentenceEnd = SENTENCE_END_RE.test(text);
    const hasClauseEnd = !hasSentenceEnd && CLAUSE_END_RE.test(text);
    if (hasSentenceEnd) {
      sentenceEndCount += 1;
      punctEndCount += 1;
    } else if (hasClauseEnd) {
      punctEndCount += 1;
    } else {
      if (isDanglingTailText(text, isCjk)) {
        danglingCount += 1;
      }
      const isShortFragment = isCjk
        ? compactChars <= COMPLETE_BOUNDARY_SHORT_FRAGMENT_CJK_CHARS
        : westernWords <= COMPLETE_BOUNDARY_SHORT_FRAGMENT_WORDS;
      if (isShortFragment && (durationMs === 0 || durationMs < COMPLETE_BOUNDARY_SHORT_FRAGMENT_DURATION_MS)) {
        shortUnpunctuatedFragmentCount += 1;
      }
    }
  }

  if (speechCount === 0) {
    return false;
  }

  const sentenceEndRatio = sentenceEndCount / speechCount;
  const punctEndRatio = punctEndCount / speechCount;
  const hasGoodSentenceDensity =
    sentenceEndRatio >= COMPLETE_BOUNDARY_MIN_SENTENCE_END_RATIO ||
    (sentenceEndRatio >= COMPLETE_BOUNDARY_MIN_MIXED_SENTENCE_RATIO &&
      punctEndRatio >= COMPLETE_BOUNDARY_MIN_MIXED_PUNCT_RATIO);
  if (!hasGoodSentenceDensity) {
    return false;
  }

  if (speechCount < 5 ? danglingCount > 0 : danglingCount / speechCount > COMPLETE_BOUNDARY_MAX_DANGLING_RATIO) {
    return false;
  }

  if (shortUnpunctuatedFragmentCount / speechCount > COMPLETE_BOUNDARY_MAX_SHORT_FRAGMENT_RATIO) {
    return false;
  }

  return true;
}

function resolveSegmentationTrackKind({
  selectedSubtitleId = "",
  selectedSubtitleLang = "",
  trackLan = "",
  trackKind,
  origin,
  kind,
  source
}: SegmentSubtitlesOptions): SubtitleTrackKind {
  return trackKind ?? classifySubtitleTrack({
    id: selectedSubtitleId,
    lan: trackLan || selectedSubtitleLang,
    subtitleUrl: "",
    origin,
    kind,
    source
  });
}

function resolveSegmentation(
  items: readonly CoarseSubtitleInput[],
  options: SegmentSubtitlesOptions
) {
  const strategy = options.strategy ?? "auto";
  const effectiveLang = options.lang ?? options.trackLan ?? options.selectedSubtitleLang;
  const trackKind = resolveSegmentationTrackKind(options);
  const enabled = shouldSegmentTrack({ ...options, strategy, trackKind, items });
  const ruleOptions = {
    ...options.ruleOptions,
    ...(effectiveLang !== undefined ? { lang: effectiveLang } : {}),
    trackKind
  };
  return { enabled, strategy, effectiveLang, ruleOptions };
}

export function shouldSegmentTrack(input: SegmentTrackDecisionInput): boolean {
  const { strategy, selectedSubtitleLang, items } = input;
  if (strategy === "off" || !Array.isArray(items) || items.length === 0) {
    return false;
  }
  if (strategy === "rule" || strategy === "stats") {
    return true;
  }

  const resolvedKind = resolveSegmentationTrackKind(input);

  if (resolvedKind === "asr" || resolvedKind === "bili-ai" || resolvedKind === "youtube-auto") {
    return true;
  }

  const langLower = String(selectedSubtitleLang || "").trim().toLowerCase();
  if (langLower.startsWith("ai-") || langLower.startsWith("asr-")) {
    return true;
  }

  return !hasNormalPunctuationDensity(items);
}

export interface IncrementalSubtitleSegmentationState {
  readonly rawItems: readonly CoarseSubtitleInput[];
  readonly segmented: BrandedSubtitleOutputItem[];
  readonly checkpoints: readonly RuleSegmentationCheckpoint[];
  readonly mode: "rule" | "passthrough" | "full";
}

function coarseItemWordsEqual(
  a: readonly CoarseWordTimestamp[] | undefined,
  b: readonly CoarseWordTimestamp[] | undefined
): boolean {
  if (a === b) return true;
  if (!a || a.length === 0) return !b || b.length === 0;
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const wa = a[i];
    const wb = b[i];
    if (wa === wb) continue;
    if (
      !wa ||
      !wb ||
      wa.word !== wb.word ||
      wa.text !== wb.text ||
      wa.punctuation !== wb.punctuation ||
      wa.start !== wb.start ||
      wa.end !== wb.end ||
      wa.startMs !== wb.startMs ||
      wa.endMs !== wb.endMs
    ) {
      return false;
    }
  }
  return true;
}

function coarseItemsEqual(a: CoarseSubtitleInput | undefined, b: CoarseSubtitleInput | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.from === b.from &&
    a.to === b.to &&
    a.content === b.content &&
    coarseItemWordsEqual(a.words, b.words)
  );
}

function findUnchangedCoarsePrefixLength(
  prev: readonly CoarseSubtitleInput[],
  next: readonly CoarseSubtitleInput[]
): number {
  const limit = Math.min(prev.length, next.length);
  let i = 0;
  while (i < limit && coarseItemsEqual(prev[i], next[i])) {
    i += 1;
  }
  return i;
}

export function segmentSubtitlesIncremental(
  items: readonly CoarseSubtitleInput[],
  options: SegmentSubtitlesOptions = {},
  previous?: IncrementalSubtitleSegmentationState | null
): IncrementalSubtitleSegmentationState {
  if (!Array.isArray(items) || items.length === 0) {
    return { rawItems: [], segmented: [], checkpoints: [], mode: "passthrough" };
  }
  const { enabled, strategy, effectiveLang, ruleOptions } = resolveSegmentation(items, options);
  if (!enabled) {
    let prefixLen = 0;
    if (previous && previous.mode === "passthrough") {
      prefixLen = findUnchangedCoarsePrefixLength(previous.rawItems, items);
    }
    const out: BrandedSubtitleOutputItem[] =
      previous && prefixLen > 0 ? previous.segmented.slice(0, prefixLen) : [];
    for (let i = prefixLen; i < items.length; i += 1) {
      const item = items[i];
      out.push({
        from: toNonNegativeSeconds(item?.from),
        to: toNonNegativeSeconds(item?.to),
        content: String(item?.content ?? "")
      });
    }
    return { rawItems: items, segmented: out, checkpoints: [], mode: "passthrough" };
  }

  if (strategy === "stats") {
    const atomicEvents = expandCoarseEvents(items, effectiveLang);
    const segmentedEvents = breakSubtitlesByStats(atomicEvents, {
      ...options.statsOptions,
      ...(effectiveLang !== undefined ? { lang: effectiveLang } : {})
    });
    return {
      rawItems: items,
      segmented: fromAtomicSubtitleEvents(segmentedEvents),
      checkpoints: [],
      mode: "full"
    };
  }

  if (previous && previous.mode === "rule" && previous.checkpoints.length > 0) {
    const unchangedLen = findUnchangedCoarsePrefixLength(previous.rawItems, items);
    if (unchangedLen === previous.rawItems.length && unchangedLen === items.length) {
      return {
        rawItems: items,
        segmented: previous.segmented,
        checkpoints: previous.checkpoints,
        mode: "rule"
      };
    }
    let reusableIdx = -1;
    for (let i = previous.checkpoints.length - 1; i >= 0; i -= 1) {
      const candidate = previous.checkpoints[i];
      if (candidate && candidate.rawIndex + 1 < unchangedLen) {
        reusableIdx = i;
        break;
      }
    }
    const reusableCp = reusableIdx >= 0 ? previous.checkpoints[reusableIdx] : undefined;
    if (reusableCp) {
      const suffixRaw = items.slice(reusableCp.rawIndex);
      const { events: suffixAtomic, boundaryRawIndex } = expandCoarseEventsWithBoundaries(
        suffixRaw,
        effectiveLang
      );
      const suffixCheckpoints: RuleSegmentationCheckpoint[] = [];
      const suffixMerged = mergeSubtitlesByRuleInternal(suffixAtomic, ruleOptions, true, {
        boundaryRawIndex,
        checkpoints: suffixCheckpoints
      });
      const suffixOutput = fromAtomicSubtitleEvents(suffixMerged);
      const nextOutput = previous.segmented.slice(0, reusableCp.outputIndex);
      for (const outItem of suffixOutput) {
        nextOutput.push(outItem);
      }
      const nextCheckpoints = previous.checkpoints.slice(0, reusableIdx + 1);
      for (const scp of suffixCheckpoints) {
        nextCheckpoints.push({
          rawIndex: reusableCp.rawIndex + scp.rawIndex,
          outputIndex: reusableCp.outputIndex + scp.outputIndex
        });
      }
      return {
        rawItems: items,
        segmented: nextOutput,
        checkpoints: nextCheckpoints,
        mode: "rule"
      };
    }
  }

  const { events: atomicEvents, boundaryRawIndex } = expandCoarseEventsWithBoundaries(
    items,
    effectiveLang
  );
  const checkpoints: RuleSegmentationCheckpoint[] = [];
  const segmentedEvents = mergeSubtitlesByRuleInternal(atomicEvents, ruleOptions, true, {
    boundaryRawIndex,
    checkpoints
  });
  return {
    rawItems: items,
    segmented: fromAtomicSubtitleEvents(segmentedEvents),
    checkpoints,
    mode: "rule"
  };
}

export function segmentSubtitles(
  items: readonly CoarseSubtitleInput[],
  options: SegmentSubtitlesOptions = {}
): BrandedSubtitleOutputItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  const { enabled, strategy, effectiveLang, ruleOptions } = resolveSegmentation(items, options);
  if (!enabled) {
    return items.map((item) => ({
      from: toNonNegativeSeconds(item?.from),
      to: toNonNegativeSeconds(item?.to),
      content: String(item?.content ?? "")
    }));
  }

  const spaced = options.origin === "asr" && items.some(item => item.asrSpacing);
  const source = spaced ? items.map(item =>
    item.asrSpacing?.original === undefined ? item : { ...item, content: item.asrSpacing.original }
  ) : items;
  const atomicEvents = expandCoarseEvents(source, effectiveLang);
  const segmentedEvents =
    strategy === "stats"
      ? breakSubtitlesByStats(atomicEvents, {
          ...options.statsOptions,
          ...(effectiveLang !== undefined ? { lang: effectiveLang } : {})
        })
      : mergeSubtitlesByRuleInternal(atomicEvents, ruleOptions, true);

  const lines = fromAtomicSubtitleEvents(segmentedEvents);
  return spaced ? spaceAsrLines(lines) : lines;
}
