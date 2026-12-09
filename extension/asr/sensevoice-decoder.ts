import type { OfflineAsrSegment } from "./offline-asr-engine.js";
import { SENSEVOICE_LFR_FRAME_MS } from "./sensevoice-frontend.js";

export const SENSEVOICE_BLANK_ID = 0 as const;
export const SENSEVOICE_PROMPT_FRAME_OFFSET = 4 as const;
export const SENSEVOICE_FRAME_SEC = SENSEVOICE_LFR_FRAME_MS / 1000;
export const SENSEVOICE_DEFAULT_PAUSE_THRESHOLD_SEC = 0.6 as const;
export const SENSEVOICE_DEFAULT_MAX_SEGMENT_UNITS = 42 as const;
export const SENSEVOICE_DEFAULT_SOFT_SEGMENT_UNITS = 24 as const;
export const SENSEVOICE_DEFAULT_MAX_SEGMENT_SEC = 10 as const;

const CONTROL_TAG_RE = /<\|[^|]*\|>/g;
const SPECIAL_TOKEN_RE = /^<(?:blank|unk|s|\/s|pad)>$/;
const SENTENCE_END_PUNCT_RE = /[。！？!?…]$/;
const CLOSING_TRAIL_RE = /[”’」』）\)\]"'》】]+$/;
const CLAUSE_PUNCT_RE = /[，,、；;：:]$/;
const NO_SPACE_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL_RE = /\p{Script=Hangul}/u;
const CJK_PUNCT_RE = /[，。！？、；：（）「」『』《》【】“”‘’…—]/;
const SENTENCEPIECE_SPACE = "\u2581";

export interface DecodedCtcToken {
  readonly id: number;
  readonly rawToken: string;
  readonly text: string;
  readonly hasLeadingBoundary: boolean;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly startSec: number;
  readonly endSec: number;
}

export interface DecodeSenseVoiceCtcOptions {
  readonly logits: Float32Array;
  readonly logitsLength: number;
  readonly vocabSize: number;
  readonly encoderOutLen?: number;
  readonly tokens: readonly string[];
  readonly chunkOffsetSec?: number;
  readonly chunkDurationSec?: number;
  readonly pauseThresholdSec?: number;
  readonly maxSegmentUnits?: number;
  readonly softSegmentUnits?: number;
  readonly maxSegmentSec?: number;
}

export interface DecodeSenseVoiceCtcResult {
  readonly tokens: readonly DecodedCtcToken[];
  readonly segments: readonly OfflineAsrSegment[];
  readonly text: string;
}

export function parseSenseVoiceTokens(jsonText: string): string[] {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((x): x is string => typeof x === "string")) {
    throw new Error("tokens.json 格式异常");
  }
  return parsed;
}

export function senseVoiceFrameToSec(ctcFrameIdx: number): number {
  return Math.max(((ctcFrameIdx - SENSEVOICE_PROMPT_FRAME_OFFSET) * SENSEVOICE_LFR_FRAME_MS - 30) / 1000, 0);
}

function roundSec(sec: number): number {
  return Math.round(Math.max(0, sec) * 1000) / 1000;
}

function shouldInsertWordSpace(prevText: string, nextText: string, hasLead: boolean): boolean {
  if (!hasLead || !prevText || !nextText || /\s$/.test(prevText) || /^\s/.test(nextText)) {
    return false;
  }
  const prevChar = Array.from(prevText).at(-1) ?? "";
  const nextChar = Array.from(nextText)[0] ?? "";
  if (!prevChar || !nextChar || CJK_PUNCT_RE.test(prevChar) || CJK_PUNCT_RE.test(nextChar)) {
    return false;
  }
  if (/^[,.;:!?)\]}'"”’]/.test(nextChar) || /[(\[{'“‘]$/.test(prevChar)) {
    return false;
  }
  return !(NO_SPACE_SCRIPT_RE.test(prevChar) && NO_SPACE_SCRIPT_RE.test(nextChar));
}

function appendPiece(current: string, text: string, hasLead: boolean): string {
  if (!text) return current;
  if (!current) return text.trimStart();
  return shouldInsertWordSpace(current, text, hasLead) ? `${current} ${text}` : `${current}${text}`;
}

function measureUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += NO_SPACE_SCRIPT_RE.test(ch) || HANGUL_RE.test(ch) || CJK_PUNCT_RE.test(ch) ? 1 : 0.5;
  }
  return units;
}

function isSentenceEndToken(currentText: string, nextToken: DecodedCtcToken | undefined): boolean {
  const trimmed = currentText.trimEnd();
  if (!trimmed) return false;
  if (nextToken && /^[”’」』）\)\]"'》】]+$/.test(nextToken.text.trim())) {
    return false;
  }
  const base = trimmed.replace(CLOSING_TRAIL_RE, "");
  if (SENTENCE_END_PUNCT_RE.test(base)) return true;
  if (base.endsWith(".")) {
    return !(nextToken && /^[0-9]/.test(nextToken.text.trim()));
  }
  return false;
}

export function greedyDecodeCtcTokens(
  logits: Float32Array,
  logitsLength: number,
  vocabSize: number,
  tokens: readonly string[],
  encoderOutLen?: number
): DecodedCtcToken[] {
  const effectiveLen =
    typeof encoderOutLen === "number" && encoderOutLen > 0
      ? Math.min(logitsLength, Math.floor(encoderOutLen))
      : logitsLength;
  if (effectiveLen <= SENSEVOICE_PROMPT_FRAME_OFFSET || vocabSize <= 0) {
    return [];
  }

  const decoded: Array<{
    id: number;
    rawToken: string;
    text: string;
    hasLeadingBoundary: boolean;
    startFrame: number;
    endFrame: number;
  }> = [];

  let prevId = -1;
  let activeIdx = -1;

  for (let frameIdx = SENSEVOICE_PROMPT_FRAME_OFFSET; frameIdx < effectiveLen; frameIdx += 1) {
    const rowStart = frameIdx * vocabSize;
    if (rowStart + vocabSize > logits.length) break;
    let bestId = 0;
    let bestVal = logits[rowStart] ?? -Infinity;
    for (let v = 1; v < vocabSize; v += 1) {
      const val = logits[rowStart + v] ?? -Infinity;
      if (val > bestVal) {
        bestVal = val;
        bestId = v;
      }
    }

    if (bestId === prevId) {
      if (bestId !== SENSEVOICE_BLANK_ID && activeIdx >= 0) {
        const cur = decoded[activeIdx];
        if (cur) cur.endFrame = frameIdx;
      }
      continue;
    }

    prevId = bestId;
    activeIdx = -1;
    if (bestId === SENSEVOICE_BLANK_ID) continue;

    const rawToken = tokens[bestId] ?? "";
    const trimmed = rawToken.trim();
    if (!trimmed || SPECIAL_TOKEN_RE.test(trimmed)) continue;
    const cleaned = rawToken.replace(CONTROL_TAG_RE, "");
    if (!cleaned.trim()) continue;

    const hasLeadingBoundary = cleaned.startsWith(SENTENCEPIECE_SPACE);
    const text = (hasLeadingBoundary ? cleaned.slice(1) : cleaned).replaceAll(SENTENCEPIECE_SPACE, " ");
    if (!text) continue;

    decoded.push({
      id: bestId,
      rawToken,
      text,
      hasLeadingBoundary,
      startFrame: frameIdx,
      endFrame: frameIdx
    });
    activeIdx = decoded.length - 1;
  }

  return decoded.map((item) => {
    const startSec = senseVoiceFrameToSec(item.startFrame);
    const rawEnd = ((item.endFrame - SENSEVOICE_PROMPT_FRAME_OFFSET + 1) * SENSEVOICE_LFR_FRAME_MS - 30) / 1000;
    return { ...item, startSec, endSec: Math.max(startSec + SENSEVOICE_FRAME_SEC, rawEnd) };
  });
}

export function segmentDecodedCtcTokens(
  decodedTokens: readonly DecodedCtcToken[],
  options: {
    readonly chunkOffsetSec?: number;
    readonly chunkDurationSec?: number;
    readonly pauseThresholdSec?: number;
    readonly maxSegmentUnits?: number;
    readonly softSegmentUnits?: number;
    readonly maxSegmentSec?: number;
  } = {}
): OfflineAsrSegment[] {
  if (decodedTokens.length === 0) return [];
  const offset = Number.isFinite(options.chunkOffsetSec) ? Number(options.chunkOffsetSec) : 0;
  const maxTo =
    typeof options.chunkDurationSec === "number" && options.chunkDurationSec > 0
      ? offset + options.chunkDurationSec
      : Infinity;
  const pauseThreshold = options.pauseThresholdSec && options.pauseThresholdSec > 0
    ? options.pauseThresholdSec
    : SENSEVOICE_DEFAULT_PAUSE_THRESHOLD_SEC;
  const maxUnits = options.maxSegmentUnits && options.maxSegmentUnits > 0
    ? options.maxSegmentUnits
    : SENSEVOICE_DEFAULT_MAX_SEGMENT_UNITS;
  const softUnits = options.softSegmentUnits && options.softSegmentUnits > 0
    ? options.softSegmentUnits
    : SENSEVOICE_DEFAULT_SOFT_SEGMENT_UNITS;
  const maxSegSec = options.maxSegmentSec && options.maxSegmentSec > 0
    ? options.maxSegmentSec
    : SENSEVOICE_DEFAULT_MAX_SEGMENT_SEC;

  const segments: OfflineAsrSegment[] = [];
  let firstTok: DecodedCtcToken | null = null;
  let lastTok: DecodedCtcToken | null = null;
  let currentText = "";

  const flush = (): void => {
    const content = currentText.trim();
    if (content && firstTok && lastTok) {
      const from = Math.min(offset + firstTok.startSec, maxTo);
      const to = Math.max(from, Math.min(Math.max(from + SENSEVOICE_FRAME_SEC, offset + lastTok.endSec), maxTo));
      segments.push({ from: roundSec(from), to: roundSec(to), content });
    }
    firstTok = null;
    lastTok = null;
    currentText = "";
  };

  for (let i = 0; i < decodedTokens.length; i += 1) {
    const tok = decodedTokens[i];
    if (!tok) continue;
    const next = decodedTokens[i + 1];
    if (!firstTok) firstTok = tok;
    lastTok = tok;
    currentText = appendPiece(currentText, tok.text, tok.hasLeadingBoundary);

    if (!next) {
      flush();
      break;
    }

    const gapSec = Math.max(0, next.startFrame - tok.endFrame - 1) * SENSEVOICE_FRAME_SEC;
    if (gapSec >= pauseThreshold || isSentenceEndToken(currentText, next)) {
      flush();
      continue;
    }

    const spanSec = tok.endSec - firstTok.startSec;
    const units = measureUnits(currentText);
    if ((units >= softUnits || spanSec >= maxSegSec * 0.75) && CLAUSE_PUNCT_RE.test(currentText.trimEnd())) {
      flush();
      continue;
    }

    const nextFirst = next.text.slice(0, 1);
    const nextStartsWord =
      next.hasLeadingBoundary || NO_SPACE_SCRIPT_RE.test(nextFirst) || HANGUL_RE.test(nextFirst);
    if ((units >= maxUnits || spanSec >= maxSegSec) && nextStartsWord) {
      flush();
    }
  }

  return segments;
}

export function decodeSenseVoiceCtc(options: DecodeSenseVoiceCtcOptions): DecodeSenseVoiceCtcResult {
  const decodedTokens = greedyDecodeCtcTokens(
    options.logits,
    options.logitsLength,
    options.vocabSize,
    options.tokens,
    options.encoderOutLen
  );
  const segments = segmentDecodedCtcTokens(decodedTokens, options);
  let text = "";
  for (const seg of segments) {
    text = appendPiece(text, seg.content, true);
  }
  return { tokens: decodedTokens, segments, text };
}
