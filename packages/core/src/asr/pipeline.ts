import type {
  AudioDecodePort,
  AudioSourceDescriptor
} from "../ports/audio-decode.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import type { SubtitleBodyItem } from "../shared/video-dto.js";
import { isNonSpeechSegment, joinSubtitleText } from "../subtitle/text-classification.js";
import { resolveAsrConcurrency, type AsrProvider } from "./asr-provider-normalize.js";
import { buildChunkPlan, type AudioChunkPlan, type AudioChunkPlanInput } from "./chunker.js";
import type { VadFrameScorer } from "./energy-vad.js";
import { createTranscriptionEngine, type TranscriptionEngineOptions } from "./engine.js";
import { classifyAsrFailure } from "./failure-kind.js";
import {
  ASR_MSG_CHUNK_PLAN,
  ASR_MSG_CHUNK_QUEUED,
  ASR_MSG_CHUNK_RESULT,
  ASR_MSG_SLICING_DONE,
  formatFailedChunkRanges,
  projectAsrFailureSummary,
  readAsrFailureSummary,
  type AsrAttemptOutcome,
  type AsrChunkQueuedMeta,
  type AsrChunkRecord,
  type AsrChunkResult,
  type AsrFailureSummary,
  type AsrTranscribeArgs,
  type AsrVideoMetadata,
  type TranscriptWord,
  type TranscriptionResult
} from "./protocol.js";
import { streamAsrAudioChunks, type WavChunk } from "./vad-pipeline.js";

const SENTENCE_DELIMITER_RE = /(?:[。！？!?…]+|\.+(?!\d)(?=\s|$|["'”’」』）\)\]]))["'”’」』）\)\]]*|\r?\n+/g;
const SENTENCE_END_PUNCT_RE = /[。！？.!?…]["'”’」』）\)\]]*$/;
const STRIP_NORM_RE = /[\s\p{P}\p{S}]/u;
const NO_SPACE_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
const ASCII_WORD_CHAR_RE = /^[a-z0-9]$/;
const LEADING_TRIM_PUNCT_RE = /^[，。！？、；：,.!?;:」』）\)\]”’\s]+/;
const TRAILING_DANGLING_PUNCT_RE = /[，,、；;：:（\(\[「『“‘\s]+$/;

const OVERLAP_WINDOW_SEC = 1.8;
const MAX_NORM_OVERLAP_CHARS = 48;
const STITCH_BOUNDARY_GAP_SEC = 0.45;
const STITCH_MAX_DURATION_SEC = 10;

export function mergeShortSentences(sentences: string[], minChars = 4): string[] {
  if (sentences.length <= 1 || minChars <= 0) {
    return sentences;
  }
  const merged: string[] = [];

  for (const s of sentences) {
    const prev = merged[merged.length - 1];
    if (prev === undefined) {
      merged.push(s);
    } else if (s.length < minChars || prev.length < minChars) {
      merged[merged.length - 1] = joinSubtitleText(prev, s);
    } else {
      merged.push(s);
    }
  }

  return merged;
}

export function splitTextIntoSentences(text: string, minChars = 4): string[] {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return [];
  }

  const rawSentences: string[] = [];
  let lastIndex = 0;

  for (const match of trimmed.matchAll(SENTENCE_DELIMITER_RE)) {
    const end = (match.index ?? 0) + match[0].length;
    const piece = trimmed.slice(lastIndex, end).trim();
    if (piece) {
      rawSentences.push(piece);
    }
    lastIndex = end;
  }
  const remaining = trimmed.slice(lastIndex).trim();
  if (remaining) {
    rawSentences.push(remaining);
  }

  if (rawSentences.length <= 1 || minChars <= 0) {
    return rawSentences;
  }

  return mergeShortSentences(rawSentences, minChars);
}

export type SynthesizedWord = TranscriptWord;

export interface RichSubtitleItem extends SubtitleBodyItem {
  words?: SynthesizedWord[];
}

export function interpolateSentenceTimestamps({
  sentences,
  startSec,
  durationSec
}: {
  sentences: string[];
  startSec: number;
  durationSec: number;
}): RichSubtitleItem[] {
  if (!sentences || sentences.length === 0) {
    return [];
  }
  const start = Number(startSec) || 0;
  const dur = Number(durationSec) || 0;

  if (sentences.length === 1) {
    const first = sentences[0];
    if (first === undefined) return [];
    return [
      {
        from: start,
        to: dur > 0 ? start + dur : start,
        content: first
      }
    ];
  }

  if (!(dur > 0)) {
    return sentences.map((content) => ({
      from: start,
      to: start,
      content
    }));
  }

  const weights = sentences.map((s) => Math.max(1, countNormChars(s)));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const out: RichSubtitleItem[] = [];
  let currentFrom = start;
  let accumulatedWeight = 0;

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (sentence === undefined) continue;
    accumulatedWeight += weights[i] ?? 1;
    const currentTo =
      i === sentences.length - 1
        ? start + dur
        : start + (dur * accumulatedWeight) / totalWeight;

    out.push({
      from: currentFrom,
      to: currentTo,
      content: sentence
    });
    currentFrom = currentTo;
  }

  return out;
}

function clampChunkTime(startSec: number, relSec: number, chunkDur: number): number {
  const abs = Number(startSec) + relSec;
  return chunkDur > 0 ? Math.min(abs, Number(startSec) + chunkDur) : abs;
}

export function synthesizeChunk({
  startSec,
  durationSec,
  result
}: {
  startSec: number;
  durationSec: number;
  result: AsrChunkResult | null;
}): RichSubtitleItem[] {
  if (!result) {
    return [];
  }
  const out: RichSubtitleItem[] = [];
  const chunkDur =
    (result.durationSec && result.durationSec > 0 ? result.durationSec : 0) || durationSec || 0;
  const shiftedWords: SynthesizedWord[] = result.words?.length
    ? result.words.map((w) => {
        const from = startSec + Math.max(0, w.start);
        const to = Math.max(from, clampChunkTime(startSec, w.end, chunkDur));
        return { word: w.word, start: from, end: to };
      })
    : [];

  if (result.segments && result.segments.length > 0) {
    for (const seg of result.segments) {
      const content = seg.text.trim();
      if (!content) {
        continue;
      }
      const from = startSec + Math.max(0, seg.start);
      const to = Math.max(from, clampChunkTime(startSec, seg.end, chunkDur));
      const segWords =
        shiftedWords.length > 0
          ? shiftedWords.filter((w) => w.end > from && w.start < to)
          : [];
      out.push(segWords.length > 0 ? { from, to, content, words: segWords } : { from, to, content });
    }
  } else if (shiftedWords.length > 0) {
    for (const w of shiftedWords) {
      out.push({ from: w.start, to: w.end, content: w.word });
    }
  } else {
    const text = (result.text ?? "").trim();
    if (text) {
      const sentences = splitTextIntoSentences(text);
      return interpolateSentenceTimestamps({
        sentences,
        startSec: startSec || 0,
        durationSec: chunkDur > 0 ? chunkDur : durationSec || 0
      });
    }
  }
  return out;
}

function cloneRichItem(item: RichSubtitleItem): RichSubtitleItem {
  const cloned: RichSubtitleItem = {
    from: item.from,
    to: item.to,
    content: item.content
  };
  if (Array.isArray(item.words) && item.words.length > 0) {
    cloned.words = item.words.map((w) => ({ ...w }));
  }
  return cloned;
}

function countNormChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!STRIP_NORM_RE.test(ch)) {
      count += ch.toLowerCase().length;
    }
  }
  return count;
}

function takeRawPrefixByNormCount(text: string, keepNorm: number): string {
  if (keepNorm <= 0) return "";
  let count = 0;
  let endIdx = 0;
  for (const ch of text) {
    const next = endIdx + ch.length;
    if (!STRIP_NORM_RE.test(ch)) {
      const len = ch.toLowerCase().length;
      if (count + len > keepNorm) break;
      count += len;
    }
    endIdx = next;
    if (count >= keepNorm) break;
  }
  const closingMatch = text.slice(endIdx).match(/^[。！？.!?…]["'”’」』）\)\]]*/);
  if (closingMatch) {
    endIdx += closingMatch[0].length;
  }
  return text.slice(0, endIdx).replace(TRAILING_DANGLING_PUNCT_RE, "").trim();
}

function dropRawPrefixByNormCount(text: string, dropNorm: number): string {
  if (dropNorm <= 0) return text;
  let count = 0;
  let i = 0;
  for (const ch of text) {
    if (count >= dropNorm) break;
    if (!STRIP_NORM_RE.test(ch)) {
      count += ch.toLowerCase().length;
    }
    i += ch.length;
  }
  return text.slice(i).replace(LEADING_TRIM_PUNCT_RE, "").trim();
}

function trimWordsKeepPrefix(
  words: SynthesizedWord[] | undefined,
  keepNormChars: number
): SynthesizedWord[] | undefined {
  if (!Array.isArray(words) || words.length === 0 || keepNormChars <= 0) {
    return undefined;
  }
  const kept: SynthesizedWord[] = [];
  let remaining = keepNormChars;
  for (const w of words) {
    if (remaining <= 0) break;
    const n = countNormChars(w.word);
    if (n <= remaining) {
      kept.push({ ...w });
      remaining -= n;
    } else {
      const sliced = takeRawPrefixByNormCount(w.word, remaining);
      if (sliced) {
        kept.push({ ...w, word: sliced });
      }
      remaining = 0;
    }
  }
  return kept.length > 0 ? kept : undefined;
}

function trimWordsDropPrefix(
  words: SynthesizedWord[] | undefined,
  dropNormChars: number
): SynthesizedWord[] | undefined {
  if (!Array.isArray(words) || words.length === 0) {
    return undefined;
  }
  if (dropNormChars <= 0) {
    return words.map((w) => ({ ...w }));
  }
  const kept: SynthesizedWord[] = [];
  let remainingToDrop = dropNormChars;
  for (const w of words) {
    if (remainingToDrop <= 0) {
      kept.push({ ...w });
      continue;
    }
    const n = countNormChars(w.word);
    if (n <= remainingToDrop) {
      remainingToDrop -= n;
    } else {
      const sliced = dropRawPrefixByNormCount(w.word, remainingToDrop);
      remainingToDrop = 0;
      if (sliced) {
        kept.push({ ...w, word: sliced });
      }
    }
  }
  return kept.length > 0 ? kept : undefined;
}

interface NormCharRef {
  itemIdx: number;
  rawIdx: number;
  rawEndIdx: number;
}

interface NormalizedStream {
  norm: string;
  refs: NormCharRef[];
}

function buildNormalizedStream(items: RichSubtitleItem[]): NormalizedStream {
  let norm = "";
  const refs: NormCharRef[] = [];
  for (let itemIdx = 0; itemIdx < items.length; itemIdx += 1) {
    const item = items[itemIdx];
    if (!item) continue;
    const content = item.content;
    let rawIdx = 0;
    for (const rawCh of content) {
      const nextRawIdx = rawIdx + rawCh.length;
      if (!STRIP_NORM_RE.test(rawCh)) {
        const lower = rawCh.toLowerCase();
        for (let k = 0; k < lower.length; k += 1) {
          norm += lower[k];
          refs.push({ itemIdx, rawIdx, rawEndIdx: nextRawIdx });
        }
      }
      rawIdx = nextRawIdx;
    }
  }
  return { norm, refs };
}

function isSameRawToken(refs: NormCharRef[], leftIdx: number, rightIdx: number): boolean {
  const left = refs[leftIdx];
  const right = refs[rightIdx];
  if (!left || !right) return false;
  return left.itemIdx === right.itemIdx && left.rawEndIdx === right.rawIdx;
}

interface OverlapMatchResult {
  tStart: number;
  tEnd: number;
  tTailSlack: number;
  hStart: number;
  hEnd: number;
  hHeadSlack: number;
}

function alignMatchToWordBoundaries(
  tNorm: string,
  tRefs: NormCharRef[],
  hNorm: string,
  hRefs: NormCharRef[],
  rawStartT: number,
  rawStartH: number,
  rawLen: number
): { startT: number; startH: number; len: number } {
  let startT = rawStartT;
  let startH = rawStartH;
  let endT = rawStartT + rawLen;
  let endH = rawStartH + rawLen;

  while (startT < endT && startH < endH) {
    const leftInsideT =
      startT > 0 &&
      ASCII_WORD_CHAR_RE.test(tNorm.charAt(startT)) &&
      ASCII_WORD_CHAR_RE.test(tNorm.charAt(startT - 1)) &&
      isSameRawToken(tRefs, startT - 1, startT);
    const leftInsideH =
      startH > 0 &&
      ASCII_WORD_CHAR_RE.test(hNorm.charAt(startH)) &&
      ASCII_WORD_CHAR_RE.test(hNorm.charAt(startH - 1)) &&
      isSameRawToken(hRefs, startH - 1, startH);
    if (!leftInsideT && !leftInsideH) break;
    startT += 1;
    startH += 1;
  }

  while (endT > startT && endH > startH) {
    const rightInsideT =
      endT < tNorm.length &&
      ASCII_WORD_CHAR_RE.test(tNorm.charAt(endT - 1)) &&
      ASCII_WORD_CHAR_RE.test(tNorm.charAt(endT)) &&
      isSameRawToken(tRefs, endT - 1, endT);
    const rightInsideH =
      endH < hNorm.length &&
      ASCII_WORD_CHAR_RE.test(hNorm.charAt(endH - 1)) &&
      ASCII_WORD_CHAR_RE.test(hNorm.charAt(endH)) &&
      isSameRawToken(hRefs, endH - 1, endH);
    if (!rightInsideT && !rightInsideH) break;
    endT -= 1;
    endH -= 1;
  }

  return { startT, startH, len: Math.min(endT - startT, endH - startH) };
}

function findBestOverlapMatch(
  tailSlice: RichSubtitleItem[],
  headSlice: RichSubtitleItem[]
): OverlapMatchResult | null {
  const tStream = buildNormalizedStream(tailSlice);
  const hStream = buildNormalizedStream(headSlice);
  if (!tStream.norm || !hStream.norm) {
    return null;
  }

  const tBase = Math.max(0, tStream.norm.length - MAX_NORM_OVERLAP_CHARS);
  const hLimit = Math.min(hStream.norm.length, MAX_NORM_OVERLAP_CHARS);
  const tNorm = tStream.norm.slice(tBase);
  const tRefs = tStream.refs.slice(tBase);
  const hNorm = hStream.norm.slice(0, hLimit);
  const hRefs = hStream.refs.slice(0, hLimit);

  const tLen = tNorm.length;
  const hLen = hNorm.length;
  let prevRow = new Int32Array(hLen + 1);
  let currRow = new Int32Array(hLen + 1);

  let bestScore = -1;
  let bestSlack = Infinity;
  let bestEndT = -1;
  let bestResult: OverlapMatchResult | null = null;

  for (let i = 1; i <= tLen; i += 1) {
    currRow.fill(0);
    const tc = tNorm[i - 1];
    for (let j = 1; j <= hLen; j += 1) {
      if (tc !== hNorm[j - 1]) {
        continue;
      }
      const rawLen = (prevRow[j - 1] ?? 0) + 1;
      currRow[j] = rawLen;

      const rawStartT = i - rawLen;
      const rawStartH = j - rawLen;
      if (tLen - i > 3 || rawStartH > 3) {
        continue;
      }

      const aligned = alignMatchToWordBoundaries(tNorm, tRefs, hNorm, hRefs, rawStartT, rawStartH, rawLen);
      if (aligned.len <= 0) {
        continue;
      }
      const { startT, startH, len } = aligned;
      const tTailSlack = tLen - (startT + len);
      const hHeadSlack = startH;
      if (tTailSlack > 3 || hHeadSlack > 3) {
        continue;
      }

      const tStartRef = tRefs[startT];
      const tEndRef = tRefs[startT + len - 1];
      const hStartRef = hRefs[startH];
      const hEndRef = hRefs[startH + len - 1];
      const prevStartItem = tStartRef ? tailSlice[tStartRef.itemIdx] : undefined;
      const prevEndItem = tEndRef ? tailSlice[tEndRef.itemIdx] : undefined;
      const nextStartItem = hStartRef ? headSlice[hStartRef.itemIdx] : undefined;
      const nextEndItem = hEndRef ? headSlice[hEndRef.itemIdx] : undefined;
      if (!prevStartItem || !prevEndItem || !nextStartItem || !nextEndItem) {
        continue;
      }
      const prevFrom = prevStartItem.from;
      const prevTo = prevEndItem.to;
      const nextFrom = nextStartItem.from;
      const nextTo = nextEndItem.to;
      const timeOverlap = Math.min(prevTo, nextTo) - Math.max(prevFrom, nextFrom);
      if (timeOverlap <= -0.25) {
        continue;
      }

      const matchedStr = tNorm.slice(startT, startT + len);
      const hasNoSpace = NO_SPACE_CHAR_RE.test(matchedStr);
      const exactEdge = tTailSlack === 0 && hHeadSlack === 0;
      if (exactEdge) {
        if (hasNoSpace) {
          if (len < 1 || (len === 1 && timeOverlap < 0.1)) continue;
        } else if (len < 2) {
          continue;
        }
      } else {
        const minLen = hasNoSpace ? 3 : 5;
        if (len < minLen || len <= tTailSlack + hHeadSlack) {
          continue;
        }
      }

      const slack = tTailSlack + hHeadSlack;
      const score = len * 10 - slack;
      const endT = startT + len;
      if (
        score > bestScore ||
        (score === bestScore && (slack < bestSlack || (slack === bestSlack && endT > bestEndT)))
      ) {
        bestScore = score;
        bestSlack = slack;
        bestEndT = endT;
        bestResult = {
          tStart: tBase + startT,
          tEnd: tBase + endT,
          tTailSlack,
          hStart: startH,
          hEnd: startH + len,
          hHeadSlack
        };
      }
    }
    const tmp = prevRow;
    prevRow = currRow;
    currRow = tmp;
  }

  return bestResult;
}

function deduplicateOverlapBetweenChunks(
  prevRecord: AsrChunkRecord,
  prevItems: RichSubtitleItem[],
  nextRecord: AsrChunkRecord,
  nextItems: RichSubtitleItem[]
): {
  prevItems: RichSubtitleItem[];
  nextItems: RichSubtitleItem[];
  seamSec?: number;
} {
  if (prevItems.length === 0 || nextItems.length === 0) {
    return { prevItems, nextItems };
  }

  const prevEnd = (Number(prevRecord.startSec) || 0) + (Number(prevRecord.durationSec) || 0);
  const nextStart = Number(nextRecord.startSec) || 0;
  let tailStartIdx = prevItems.findIndex((item) => item.to > prevEnd - OVERLAP_WINDOW_SEC);
  if (tailStartIdx < 0) {
    tailStartIdx = prevItems.length;
  }
  let headEndIdx = 0;
  while (headEndIdx < nextItems.length) {
    const nextItem = nextItems[headEndIdx];
    if (!nextItem || !(nextItem.from < nextStart + OVERLAP_WINDOW_SEC)) {
      break;
    }
    headEndIdx += 1;
  }

  let outPrev = prevItems.map(cloneRichItem);
  let outNext = nextItems.map(cloneRichItem);
  let textDedupApplied = false;
  let nFirstTrimmed = false;
  let droppedHeadMaxTo = -Infinity;

  if (tailStartIdx < outPrev.length && headEndIdx > 0) {
    const tailSlice = outPrev.slice(tailStartIdx);
    const headSlice = outNext.slice(0, headEndIdx);
    const match = findBestOverlapMatch(tailSlice, headSlice);

    if (match) {
      textDedupApplied = true;
      const tStream = buildNormalizedStream(tailSlice);
      const hStream = buildNormalizedStream(headSlice);

      if (match.tTailSlack > 0 && match.tEnd > 0) {
        const lastRef = tStream.refs[match.tEnd - 1];
        if (lastRef) {
          const keepCount = tailStartIdx + lastRef.itemIdx + 1;
          outPrev = outPrev.slice(0, keepCount);
          const keptTail = outPrev[keepCount - 1];
          if (keptTail) {
            let keepNormInLast = 0;
            for (
              let idx = match.tEnd - 1;
              idx >= 0 && tStream.refs[idx]?.itemIdx === lastRef.itemIdx;
              idx -= 1
            ) {
              keepNormInLast += 1;
            }
            const nextDroppedRef = match.tEnd < tStream.refs.length ? tStream.refs[match.tEnd] : undefined;
            const cutLimit =
              nextDroppedRef && nextDroppedRef.itemIdx === lastRef.itemIdx
                ? nextDroppedRef.rawIdx
                : keptTail.content.length;
            const closingPunct = keptTail.content
              .slice(lastRef.rawEndIdx, cutLimit)
              .match(/^[。！？.!?…]["'”’」』）\)\]]*/);
            const sliceEnd = lastRef.rawEndIdx + (closingPunct ? closingPunct[0].length : 0);
            keptTail.content = keptTail.content
              .slice(0, sliceEnd)
              .replace(TRAILING_DANGLING_PUNCT_RE, "")
              .trim();
            if (keptTail.words) {
              const trimmedWords = trimWordsKeepPrefix(keptTail.words, keepNormInLast);
              if (trimmedWords) {
                keptTail.words = trimmedWords;
              } else {
                delete keptTail.words;
              }
            }
            if (!keptTail.content) {
              outPrev.pop();
            }
          }
        }
      }

      if (match.hEnd >= hStream.norm.length) {
        for (let i = 0; i < headEndIdx; i += 1) {
          const item = outNext[i];
          if (item && item.to > droppedHeadMaxTo) {
            droppedHeadMaxTo = item.to;
          }
        }
        outNext = outNext.slice(headEndIdx);
      } else {
        const firstRef = hStream.refs[match.hEnd];
        if (firstRef) {
          const firstKeptHeadIdx = firstRef.itemIdx;
          for (let i = 0; i < firstKeptHeadIdx; i += 1) {
            const item = outNext[i];
            if (item && item.to > droppedHeadMaxTo) {
              droppedHeadMaxTo = item.to;
            }
          }
          let dropNormInFirst = 0;
          for (
            let idx = match.hEnd - 1;
            idx >= 0 && hStream.refs[idx]?.itemIdx === firstKeptHeadIdx;
            idx -= 1
          ) {
            dropNormInFirst += 1;
          }
          const target = outNext[firstKeptHeadIdx];
          if (target) {
            const trimmedContent = target.content
              .slice(firstRef.rawIdx)
              .replace(LEADING_TRIM_PUNCT_RE, "")
              .trim();
            if (trimmedContent) {
              target.content = trimmedContent;
              if (target.words) {
                const trimmedWords = trimWordsDropPrefix(target.words, dropNormInFirst);
                if (trimmedWords) {
                  target.words = trimmedWords;
                } else {
                  delete target.words;
                }
              }
              nFirstTrimmed = firstRef.rawIdx > 0;
              outNext = outNext.slice(firstKeptHeadIdx);
            } else {
              if (target.to > droppedHeadMaxTo) {
                droppedHeadMaxTo = target.to;
              }
              outNext = outNext.slice(firstKeptHeadIdx + 1);
            }
          }
        }
      }
    }
  }

  let seamSec: number | undefined;
  const pLast = outPrev[outPrev.length - 1];
  const nFirst = outNext[0];
  if (pLast && nFirst) {
    const needMidpointSmooth =
      pLast.to > nFirst.from ||
      (textDedupApplied && (nFirstTrimmed || droppedHeadMaxTo === -Infinity));
    if (needMidpointSmooth) {
      const rawMid = (Math.max(pLast.from, nFirst.from) + Math.min(pLast.to, nFirst.to)) / 2;
      const mid = Math.min(Math.max(pLast.from, nFirst.to), Math.max(pLast.from, rawMid));
      pLast.to = mid;
      if (pLast.words?.length) {
        pLast.words = pLast.words.map((w) => {
          const start = Math.min(w.start, mid);
          const end = Math.max(start, Math.min(w.end, mid));
          return { ...w, start, end };
        });
      }
      nFirst.from = mid;
      nFirst.to = Math.max(nFirst.from, nFirst.to);
      if (nFirst.words?.length) {
        nFirst.words = nFirst.words.map((w) => {
          const start = Math.max(w.start, mid);
          const end = Math.max(start, w.end);
          return { ...w, start, end };
        });
      }
      seamSec = mid;
    } else if (droppedHeadMaxTo > -Infinity) {
      pLast.to = Math.min(Math.max(pLast.to, droppedHeadMaxTo), nFirst.from);
      seamSec = Math.max(pLast.to, prevEnd);
    }
  } else if (pLast && droppedHeadMaxTo > -Infinity) {
    pLast.to = Math.max(pLast.to, droppedHeadMaxTo);
  }

  return {
    prevItems: outPrev,
    nextItems: outNext,
    ...(seamSec !== undefined ? { seamSec } : {})
  };
}

function findLastNonSpeechExcludedIdx(items: RichSubtitleItem[]): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item && !isNonSpeechSegment(item.content)) {
      return i;
    }
  }
  return -1;
}

function findFirstNonSpeechExcludedIdx(items: RichSubtitleItem[]): number {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item && !isNonSpeechSegment(item.content)) {
      return i;
    }
  }
  return -1;
}

function stitchUnclosedTrailingSentence(
  prevRecord: AsrChunkRecord,
  prevItems: RichSubtitleItem[],
  nextRecord: AsrChunkRecord,
  nextItems: RichSubtitleItem[],
  seamSec?: number
): { prevItems: RichSubtitleItem[]; nextItems: RichSubtitleItem[] } {
  if (prevItems.length === 0 || nextItems.length === 0) {
    return { prevItems, nextItems };
  }

  const lastNonSfxIdx = findLastNonSpeechExcludedIdx(prevItems);
  const firstNonSfxIdx = findFirstNonSpeechExcludedIdx(nextItems);
  if (lastNonSfxIdx < 0 || firstNonSfxIdx < 0) {
    return { prevItems, nextItems };
  }

  const prevItem = prevItems[lastNonSfxIdx];
  const nextItem = nextItems[firstNonSfxIdx];
  if (!prevItem || !nextItem || SENTENCE_END_PUNCT_RE.test(prevItem.content.trim())) {
    return { prevItems, nextItems };
  }

  const prevEnd = (Number(prevRecord.startSec) || 0) + (Number(prevRecord.durationSec) || 0);
  const nextStart = Number(nextRecord.startSec) || 0;
  const nextEnd = nextStart + (Number(nextRecord.durationSec) || 0);
  const overlapLead = Math.max(0, Number(nextRecord.overlapLeadSec) || 0);

  let prevBoundaryGap: number;
  let nextBoundaryGap: number;
  if (overlapLead > 0) {
    if (nextStart > prevEnd + 0.5 || nextEnd < prevEnd - 0.5) {
      return { prevItems, nextItems };
    }
    if (seamSec !== undefined) {
      prevBoundaryGap = Math.abs(seamSec - prevItem.to);
      nextBoundaryGap = Math.abs(nextItem.from - seamSec);
    } else {
      prevBoundaryGap = prevEnd - prevItem.to;
      nextBoundaryGap = Math.min(
        Math.abs(nextItem.from - nextStart),
        Math.abs(nextItem.from - prevItem.to),
        Math.abs(nextItem.from - prevEnd)
      );
    }
  } else {
    if (Math.abs(nextStart - prevEnd) >= 0.5) {
      return { prevItems, nextItems };
    }
    prevBoundaryGap = prevEnd - prevItem.to;
    nextBoundaryGap = nextItem.from - nextStart;
  }

  if (prevBoundaryGap >= STITCH_BOUNDARY_GAP_SEC || nextBoundaryGap >= STITCH_BOUNDARY_GAP_SEC) {
    return { prevItems, nextItems };
  }

  const stitchedTo = Math.max(prevItem.to, nextItem.to);
  if (stitchedTo - prevItem.from > STITCH_MAX_DURATION_SEC) {
    return { prevItems, nextItems };
  }

  const stitchedItem: RichSubtitleItem = {
    from: prevItem.from,
    to: stitchedTo,
    content: joinSubtitleText(prevItem.content, nextItem.content)
  };
  if (prevItem.words?.length && nextItem.words?.length) {
    stitchedItem.words = [
      ...prevItem.words.map((w) => ({ ...w })),
      ...nextItem.words.map((w) => ({ ...w }))
    ];
  }
  return {
    prevItems: [...prevItems.slice(0, lastNonSfxIdx), stitchedItem],
    nextItems: nextItems.slice(firstNonSfxIdx + 1)
  };
}

export interface AsrProgressiveIsland {
  startChunkIndex: number;
  endChunkIndex: number;
  startSec: number;
  endSec: number;
  chunkIndices: number[];
  items: RichSubtitleItem[];
}

export interface AsrProgressiveMergeSnapshot {
  mergedItems: RichSubtitleItem[];
  chunkItems: Map<number, RichSubtitleItem[]>;
  updatedChunkIndices: number[];
  islands: AsrProgressiveIsland[];
  completedChunkIndices: number[];
}

export type AsrChunkStreamEvent =
  | { type: typeof ASR_MSG_CHUNK_PLAN; plan: AudioChunkPlan }
  | { type: typeof ASR_MSG_CHUNK_QUEUED; chunk: AsrChunkQueuedMeta }
  | { type: typeof ASR_MSG_SLICING_DONE; totalChunks: number }
  | {
      type: typeof ASR_MSG_CHUNK_RESULT;
      record: AsrChunkRecord;
      items?: RichSubtitleItem[];
      snapshot?: AsrProgressiveMergeSnapshot;
    };

function wordsEqual(a: SynthesizedWord[] | undefined, b: SynthesizedWord[] | undefined): boolean {
  if (!a || a.length === 0) return !b || b.length === 0;
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i];
    const bi = b[i];
    if (!ai || !bi || ai.word !== bi.word || ai.start !== bi.start || ai.end !== bi.end) {
      return false;
    }
  }
  return true;
}

function itemsEqual(a: RichSubtitleItem[] | undefined, b: RichSubtitleItem[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i];
    const bi = b[i];
    if (
      !ai ||
      !bi ||
      ai.from !== bi.from ||
      ai.to !== bi.to ||
      ai.content !== bi.content ||
      !wordsEqual(ai.words, bi.words)
    ) {
      return false;
    }
  }
  return true;
}

interface AssembledIslandResult {
  island: AsrProgressiveIsland;
  chunkItems: Map<number, RichSubtitleItem[]>;
}

function assembleSingleIsland(islandRecords: AsrChunkRecord[]): AssembledIslandResult {
  const synthesized: RichSubtitleItem[][] = islandRecords.map((record) =>
    record.result
      ? synthesizeChunk({
          startSec: record.startSec,
          durationSec: record.durationSec,
          result: record.result
        })
      : []
  );

  for (let i = 0; i + 1 < islandRecords.length; i += 1) {
    const prevRecord = islandRecords[i];
    const nextRecord = islandRecords[i + 1];
    let prevList = synthesized[i];
    let nextList = synthesized[i + 1];
    if (!prevRecord || !nextRecord || !prevList || !nextList) {
      continue;
    }

    let seamSec: number | undefined;
    if ((Number(nextRecord.overlapLeadSec) || 0) > 0) {
      const deduped = deduplicateOverlapBetweenChunks(prevRecord, prevList, nextRecord, nextList);
      prevList = deduped.prevItems;
      nextList = deduped.nextItems;
      seamSec = deduped.seamSec;
    }

    const stitched = stitchUnclosedTrailingSentence(prevRecord, prevList, nextRecord, nextList, seamSec);
    synthesized[i] = stitched.prevItems;
    synthesized[i + 1] = stitched.nextItems;
  }

  const islandItems: RichSubtitleItem[] = [];
  const chunkItems = new Map<number, RichSubtitleItem[]>();
  const chunkIndices: number[] = [];
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (let i = 0; i < islandRecords.length; i += 1) {
    const record = islandRecords[i];
    const list = synthesized[i];
    if (!record || !list) continue;
    const chunkIndex = Number(record.index) || 0;
    chunkIndices.push(chunkIndex);
    const recStart = Math.max(0, Number(record.startSec) || 0);
    const recDur = Math.max(0, Number(record.durationSec) || 0);
    if (recStart < minStart) {
      minStart = recStart;
    }
    if (recStart + recDur > maxEnd) {
      maxEnd = recStart + recDur;
    }
    for (const item of list) {
      const lastMerged = islandItems[islandItems.length - 1];
      if (lastMerged && item.from < lastMerged.to) {
        const clampedFrom = lastMerged.to;
        item.from = clampedFrom;
        item.to = Math.max(clampedFrom, item.to);
        if (item.words?.length) {
          item.words = item.words.map((w) => {
            const start = Math.max(w.start, clampedFrom);
            const end = Math.max(start, w.end);
            return { ...w, start, end };
          });
        }
      }
      islandItems.push(item);
    }
    chunkItems.set(chunkIndex, list);
  }

  const startChunkIndex = chunkIndices[0] ?? 0;
  const endChunkIndex = chunkIndices[chunkIndices.length - 1] ?? startChunkIndex;
  return {
    island: {
      startChunkIndex,
      endChunkIndex,
      startSec: Number.isFinite(minStart) ? minStart : 0,
      endSec: maxEnd,
      chunkIndices,
      items: islandItems
    },
    chunkItems
  };
}

function groupContiguousChunkRecords(records: AsrChunkRecord[]): AsrChunkRecord[][] {
  const ordered = records
    .filter((record): record is AsrChunkRecord => Boolean(record))
    .slice()
    .sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));

  const groups: AsrChunkRecord[][] = [];
  for (const record of ordered) {
    const idx = Number(record.index) || 0;
    const current = groups[groups.length - 1];
    if (!current || current.length === 0) {
      groups.push([record]);
      continue;
    }
    const prev = current[current.length - 1];
    const prevIdx = Number(prev?.index) || 0;
    if (idx === prevIdx + 1) {
      current.push(record);
    } else if (idx === prevIdx) {
      current[current.length - 1] = record;
    } else {
      groups.push([record]);
    }
  }
  return groups;
}

function assembleOrderedChunks(records: AsrChunkRecord[]): {
  mergedItems: RichSubtitleItem[];
  chunkItems: Map<number, RichSubtitleItem[]>;
  islands: AsrProgressiveIsland[];
  completedChunkIndices: number[];
} {
  const groups = groupContiguousChunkRecords(records);
  const mergedItems: RichSubtitleItem[] = [];
  const chunkItems = new Map<number, RichSubtitleItem[]>();
  const islands: AsrProgressiveIsland[] = [];
  const completedChunkIndices: number[] = [];

  for (const group of groups) {
    const assembled = assembleSingleIsland(group);
    islands.push(assembled.island);
    for (const idx of assembled.island.chunkIndices) {
      completedChunkIndices.push(idx);
    }
    for (const [idx, list] of assembled.chunkItems.entries()) {
      chunkItems.set(idx, list);
    }
    for (const item of assembled.island.items) {
      mergedItems.push(item);
    }
  }

  return { mergedItems, chunkItems, islands, completedChunkIndices };
}

interface CachedIslandEntry {
  records: AsrChunkRecord[];
  assembled: AssembledIslandResult;
}

function islandRecordsMatch(a: AsrChunkRecord[], b: AsrChunkRecord[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createProgressiveChunkMerger(): {
  push(record: AsrChunkRecord): AsrProgressiveMergeSnapshot;
  getSnapshot(): AsrProgressiveMergeSnapshot;
} {
  const received = new Map<number, AsrChunkRecord>();
  let prevChunkItems = new Map<number, RichSubtitleItem[]>();
  let islandCache = new Map<string, CachedIslandEntry>();
  let latestMerged: RichSubtitleItem[] = [];
  let latestIslands: AsrProgressiveIsland[] = [];
  let latestCompleted: number[] = [];

  function recompute(forceIncludeIndex?: number): AsrProgressiveMergeSnapshot {
    const groups = groupContiguousChunkRecords(Array.from(received.values()));
    const nextCache = new Map<string, CachedIslandEntry>();
    const mergedItems: RichSubtitleItem[] = [];
    const chunkItems = new Map<number, RichSubtitleItem[]>();
    const islands: AsrProgressiveIsland[] = [];
    const completedChunkIndices: number[] = [];

    for (const group of groups) {
      const startIdx = Number(group[0]?.index) || 0;
      const endIdx = Number(group[group.length - 1]?.index) || startIdx;
      const cacheKey = `${startIdx}:${endIdx}`;
      const cached = islandCache.get(cacheKey);
      const assembled =
        cached && islandRecordsMatch(cached.records, group)
          ? cached.assembled
          : assembleSingleIsland(group);
      nextCache.set(cacheKey, { records: group, assembled });
      islands.push(assembled.island);
      for (const idx of assembled.island.chunkIndices) {
        completedChunkIndices.push(idx);
      }
      for (const [idx, list] of assembled.chunkItems.entries()) {
        chunkItems.set(idx, list);
      }
      for (const item of assembled.island.items) {
        mergedItems.push(item);
      }
    }

    const updatedSet = new Set<number>();
    if (forceIncludeIndex !== undefined) {
      updatedSet.add(forceIncludeIndex);
    }
    for (const [idx, items] of chunkItems.entries()) {
      if (!prevChunkItems.has(idx) || !itemsEqual(prevChunkItems.get(idx), items)) {
        updatedSet.add(idx);
      }
    }
    islandCache = nextCache;
    prevChunkItems = chunkItems;
    latestMerged = mergedItems;
    latestIslands = islands;
    latestCompleted = completedChunkIndices;
    return {
      mergedItems,
      chunkItems,
      updatedChunkIndices: Array.from(updatedSet).sort((a, b) => a - b),
      islands,
      completedChunkIndices
    };
  }

  return {
    push(record: AsrChunkRecord): AsrProgressiveMergeSnapshot {
      const idx = Number(record.index) || 0;
      received.set(idx, record);
      return recompute(idx);
    },
    getSnapshot(): AsrProgressiveMergeSnapshot {
      return {
        mergedItems: latestMerged,
        chunkItems: prevChunkItems,
        updatedChunkIndices: [],
        islands: latestIslands,
        completedChunkIndices: latestCompleted
      };
    }
  };
}

export function mergeChunkResults(chunkResults: AsrChunkRecord[]): RichSubtitleItem[] {
  return assembleOrderedChunks(chunkResults).mergedItems;
}

export function canReuseProgressiveSnapshot(
  streamedByIndex: Map<number, AsrChunkRecord>,
  results: AsrChunkRecord[]
): boolean {
  if (streamedByIndex.size === 0 || results.length === 0) {
    return false;
  }
  const seen = new Set<number>();
  for (const record of results) {
    if (!record) {
      return false;
    }
    const idx = Number(record.index) || 0;
    if (streamedByIndex.get(idx) !== record) {
      return false;
    }
    seen.add(idx);
  }
  return seen.size === streamedByIndex.size;
}

export interface HeadlessAsrPipelineArgs {
  readonly audioDecode: AudioDecodePort;
  readonly source: AudioSourceDescriptor;
  readonly provider: AsrProvider & { apiKey: string; language?: string };
  readonly transcribe: (args: AsrTranscribeArgs) => Promise<TranscriptionResult>;
  readonly videoMeta?: AsrVideoMetadata;
  readonly plan?: AudioChunkPlanInput;
  readonly vadMode?: "fixed" | "vad";
  readonly createVadScorer?: () => Promise<VadFrameScorer> | VadFrameScorer;
  readonly concurrency?: number;
  readonly engineOptions?: Pick<TranscriptionEngineOptions,
    "maxPendingChunks" | "adaptiveRateLimit" | "onChunkError" | "sleepFor"
  >;
  readonly decodeRetries?: number;
  readonly skipFailedSegments?: boolean;
  readonly signal?: AbortSignal | null;
  readonly onProgress?: (message: string) => void;
  readonly onStreamEvent?: (event: AsrChunkStreamEvent) => void;
  readonly onAttemptOutcome?: (outcome: AsrAttemptOutcome) => void;
}

function summarizeEngineFailure(
  representative: { error: unknown } | null,
  failedChunks: ReadonlyArray<{ startSec: number; durationSec: number }>,
  provider: AsrProvider
): AsrFailureSummary | null {
  if (!representative) {
    return null;
  }
  const existing = readAsrFailureSummary(representative.error);
  const failedRanges = formatFailedChunkRanges(failedChunks);
  if (existing) {
    return {
      ...existing,
      ...(failedRanges.length > 0 ? { failedRanges } : {})
    };
  }
  const detail = getErrorMessage(representative.error);
  const rawStatus =
    typeof representative.error === "object" &&
    representative.error !== null &&
    "status" in representative.error
      ? Number(representative.error.status)
      : undefined;
  const status = typeof rawStatus === "number" && Number.isFinite(rawStatus) ? rawStatus : undefined;
  const kind = classifyAsrFailure({
    source: "platform",
    ...(status !== undefined ? { status } : {}),
    body: detail,
    provider
  });
  return {
    kind,
    ...(status !== undefined ? { status } : {}),
    ...(detail ? { detail } : {}),
    ...(failedRanges.length > 0 ? { failedRanges } : {})
  };
}

export async function runHeadlessAsrPipeline(
  args: HeadlessAsrPipelineArgs
): Promise<RichSubtitleItem[]> {
  const {
    audioDecode,
    source,
    provider,
    transcribe,
    videoMeta,
    signal,
    onProgress,
    onStreamEvent,
    onAttemptOutcome
  } = args;
  const startedAt = Date.now();
  const isAborted = (): boolean => Boolean(signal?.aborted);
  const plan = args.plan ?? buildChunkPlan(provider.type);
  const resolvedPlan: AudioChunkPlan = {
    firstChunkSeconds: plan.firstChunkSeconds ?? plan.chunkSeconds,
    chunkSeconds: plan.chunkSeconds
  };

  const emitEvent = (event: AsrChunkStreamEvent): void => {
    if (!onStreamEvent) return;
    try {
      onStreamEvent(event);
    } catch (error) {
      logWarn("[BILISCRIPT] asr onStreamEvent callback failed", {
        eventType: event.type,
        error
      });
    }
  };

  if (resolvedPlan.chunkSeconds > 0) {
    emitEvent({ type: ASR_MSG_CHUNK_PLAN, plan: resolvedPlan });
  }

  const progressiveMerger = onStreamEvent ? createProgressiveChunkMerger() : null;
  const streamedByIndex = new Map<number, AsrChunkRecord>();
  const results: AsrChunkRecord[] = [];
  const decoder = await audioDecode.createAudioDecoder({
    targetSampleRate: audioDecode.targetSampleRate,
    targetChannels: 1,
    ...(signal ? { signal } : {})
  });

  const engine = createTranscriptionEngine({
    ...args.engineOptions,
    concurrency: args.concurrency ?? resolveAsrConcurrency(provider),
    isAborted,
    ...(onProgress ? { onProgress } : {}),
    transcribe: (chunk, ctx) =>
      transcribe({
        wavBlob: chunk.wavBlob,
        ...(chunk.pcm16k ? { pcm16k: chunk.pcm16k } : {}),
        startSec: chunk.startSec,
        durationSec: chunk.durationSec,
        provider,
        ...(videoMeta ? { videoMeta } : {}),
        ...(signal !== undefined ? { signal } : {}),
        onProgress: ctx.onProgress
      }),
    onChunkResult: (chunk, result) => {
      const record: AsrChunkRecord = {
        index: chunk.index,
        startSec: chunk.startSec,
        durationSec: chunk.durationSec,
        ...(chunk.overlapLeadSec !== undefined ? { overlapLeadSec: chunk.overlapLeadSec } : {}),
        result
      };
      results.push(record);
      if (progressiveMerger) {
        streamedByIndex.set(chunk.index, record);
        const snapshot = progressiveMerger.push(record);
        emitEvent({
          type: ASR_MSG_CHUNK_RESULT,
          record,
          items: snapshot.chunkItems.get(chunk.index) ?? [],
          snapshot
        });
      }
    }
  });

  let streamResult: { totalChunks: number; skippedSegments: number } = {
    totalChunks: 0,
    skippedSegments: 0
  };
  try {
    const rawChunks = audioDecode.openAudioSource(source, isAborted);
    const decodeSegment = async (item: unknown): Promise<Float32Array> => {
      if (
        typeof item !== "object" ||
        item === null ||
        !("segment" in item) ||
        !(item.segment instanceof Uint8Array)
      ) {
        throw new Error("无效的音频分段数据");
      }
      return decoder.decode(item.segment);
    };
    const onChunk = async (chunk: WavChunk): Promise<boolean> => {
      if (args.engineOptions?.maxPendingChunks !== undefined &&
          !await engine.waitForQueueSlot({ signal: signal ?? null })) {
        signal?.throwIfAborted();
        return false;
      }
      const ok = engine.push(chunk);
      if (ok) {
        emitEvent({
          type: ASR_MSG_CHUNK_QUEUED,
          chunk: {
            index: chunk.index,
            startSec: chunk.startSec,
            durationSec: chunk.durationSec,
            ...(chunk.overlapLeadSec !== undefined ? { overlapLeadSec: chunk.overlapLeadSec } : {})
          }
        });
      }
      return ok;
    };

    const commonStreamOpts = {
      decodeSegment,
      onChunk,
      ...(args.decodeRetries !== undefined ? { decodeRetries: args.decodeRetries } : {}),
      ...(args.skipFailedSegments !== undefined ? { skipFailedSegments: args.skipFailedSegments } : {})
    };

    streamResult =
      args.vadMode === "vad"
        ? await streamAsrAudioChunks(rawChunks, {
            ...commonStreamOpts,
            mode: "vad",
            ...(args.createVadScorer ? { createScorer: args.createVadScorer } : {})
          })
        : await streamAsrAudioChunks(rawChunks, {
            ...commonStreamOpts,
            mode: "fixed",
            plan: resolvedPlan
          });

    emitEvent({ type: ASR_MSG_SLICING_DONE, totalChunks: streamResult.totalChunks });
  } finally {
    await decoder.close();
  }

  const summary = await engine.close();
  const merged =
    progressiveMerger && canReuseProgressiveSnapshot(streamedByIndex, results)
      ? progressiveMerger.getSnapshot().mergedItems
      : mergeChunkResults(results);

  if (onAttemptOutcome) {
    const failureSummary = summarizeEngineFailure(
      summary.representativeFailure,
      summary.failures.map((item) => item.chunk),
      provider
    );
    onAttemptOutcome({
      totalChunks: streamResult.totalChunks > 0 ? streamResult.totalChunks : results.length,
      failedChunks: summary.failedChunks,
      elapsedMs: Date.now() - startedAt,
      ...projectAsrFailureSummary(failureSummary)
    });
  }

  return merged;
}
