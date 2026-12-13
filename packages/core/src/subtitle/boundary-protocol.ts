import type { SubtitleTrackOrigin } from "../shared/video-dto.js";
import { classifySubtitleTrack } from "./selection.js";
import {
  DEFAULT_RULE_PAUSE_TIMEOUT_MS,
  countCompactChars,
  countWesternWords,
  hasCompleteSentenceBoundaries,
  mergeSubtitlesByRule,
  shouldSegmentTrack,
  type AtomicSubtitleEvent,
  type CoarseSubtitleInput,
  type MergeRuleOptions,
  type SubtitleOutputItem,
  type SubtitleSegmentationStrategy
} from "./segmentation.js";
import {
  countEffectiveChars,
  isNoSpaceLanguage,
  isNonSpeechSegment,
  joinSubtitleText,
  splitTextIntoSentences
} from "./text-classification.js";

export type SubtitleTranslateProtocolMode = "boundary-v3" | "cc-json";

export interface SubtitleProtocolRouteInput {
  mode?: "auto" | SubtitleTranslateProtocolMode;
  segmentationStrategy?: SubtitleSegmentationStrategy | string;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  items?: readonly CoarseSubtitleInput[];
  events?: readonly AtomicSubtitleEvent[];
}

export interface BoundaryInputEvent {
  id: string;
  text: string;
  pauseMs?: number;
  breakAfter?: true;
}

export interface RawBoundaryGroup {
  ids?: unknown;
  text?: unknown;
  translation?: unknown;
}

export interface BoundaryCue {
  startIndex: number;
  endIndex: number;
  subIndex?: number;
  from: number;
  to: number;
  text: string;
  translation: string;
}

export interface SplitEventsIntoAiChunksOptions {
  maxChunkChars?: number;
  maxChunkEvents?: number;
  softPauseMs?: number;
}

export interface SplitOversizedBoundaryCueOptions {
  sourceLang?: string;
  maxDurationMs?: number;
  maxSpanEvents?: number;
  maxCjkChars?: number;
  maxWesternWords?: number;
}

export interface CcSubtitleInputItem {
  id: string;
  text: string;
}

export interface CcSubtitleTranslationItem {
  id: string;
  translation: string;
}

export interface FinalizeAiCuesOptions {
  sourceLang?: string;
  ruleOptions?: MergeRuleOptions;
  fallbackToOriginal?: boolean;
  translateFallbackLines?: (texts: string[]) => Promise<string[]>;
}

export interface FinalizedAiCuesResult {
  items: SubtitleOutputItem[];
  translations: SubtitleOutputItem[];
  cues: BoundaryCue[];
}

const DEFAULT_MAX_CHUNK_CHARS = 1000;
const SOFT_BOUNDARY_PAUSE_MS = 1000;
export const BOUNDARY_HARD_PAUSE_MS = DEFAULT_RULE_PAUSE_TIMEOUT_MS;
export const OVERSIZED_CUE_MAX_DURATION_MS = 7500;
export const OVERSIZED_CUE_MAX_SPAN_EVENTS = 6;
export const OVERSIZED_CUE_MAX_CJK_CHARS = 42;
export const OVERSIZED_CUE_MAX_WESTERN_WORDS = 18;
const SIGNIFICANT_SPLIT_GAP_MS = 250;
const ANCHOR_MAX_RATIO_DRIFT = 0.25;
const MIN_SPLIT_SUBCUE_DURATION_MS = 10;
const SOFT_BOUNDARY_PUNCT_RE = /[。！？.!?…\)）]["'”’」』\]]*$/u;
const BOUNDARY_SENTENCE_END_RE = /[。！？.!?…]["'”’」』）\])]*$/u;

export function buildCueDedupeKey(cue: {
  startIndex: number;
  endIndex: number;
  subIndex?: number;
}): string {
  return cue.subIndex !== undefined
    ? `${cue.startIndex}:${cue.endIndex}#${cue.subIndex}`
    : `${cue.startIndex}:${cue.endIndex}`;
}

export function resolveSubtitleTranslateProtocolMode({
  mode = "auto",
  segmentationStrategy,
  selectedSubtitleId = "",
  selectedSubtitleLang = "",
  trackLan = "",
  origin,
  kind,
  source,
  items = [],
  events
}: SubtitleProtocolRouteInput): SubtitleTranslateProtocolMode {
  if (mode === "boundary-v3" || mode === "cc-json") {
    return mode;
  }
  if (Array.isArray(events) && events.length > 0) {
    return "boundary-v3";
  }

  const normalizedStrategy = String(segmentationStrategy ?? "auto").trim().toLowerCase();
  if (normalizedStrategy === "off") {
    return "cc-json";
  }

  const effectiveLang = trackLan || selectedSubtitleLang || undefined;
  if (hasCompleteSentenceBoundaries(items, effectiveLang)) {
    return "cc-json";
  }

  const trackKind = classifySubtitleTrack({
    id: selectedSubtitleId,
    lan: trackLan || selectedSubtitleLang,
    subtitleUrl: "",
    origin,
    kind,
    source
  });
  const idLower = String(selectedSubtitleId || "").trim().toLowerCase();
  const langLower = String(selectedSubtitleLang || "").trim().toLowerCase();
  if (
    trackKind === "asr" ||
    trackKind === "bili-ai" ||
    trackKind === "youtube-auto" ||
    idLower.startsWith("ai-") ||
    langLower.startsWith("ai-") ||
    langLower.startsWith("asr-")
  ) {
    return "boundary-v3";
  }

  const needsBoundary = shouldSegmentTrack({
    strategy: "auto",
    selectedSubtitleId,
    selectedSubtitleLang,
    trackLan,
    ...(origin !== undefined ? { origin } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(source !== undefined ? { source } : {}),
    items
  });

  return needsBoundary ? "boundary-v3" : "cc-json";
}

function isHardSentenceEndText(text: string): boolean {
  const trimmed = String(text ?? "").trim();
  if (!trimmed || !BOUNDARY_SENTENCE_END_RE.test(trimmed)) {
    return false;
  }
  return splitTextIntoSentences(`${trimmed} Next`).length >= 2;
}

export function splitEventsIntoAiChunks(
  events: readonly AtomicSubtitleEvent[],
  maxChunkCharsOrOptions: number | SplitEventsIntoAiChunksOptions = DEFAULT_MAX_CHUNK_CHARS
): AtomicSubtitleEvent[][] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  const opts: SplitEventsIntoAiChunksOptions =
    typeof maxChunkCharsOrOptions === "number"
      ? { maxChunkChars: maxChunkCharsOrOptions }
      : (maxChunkCharsOrOptions ?? {});

  const hardLimit = Math.max(1, Math.floor(Number(opts.maxChunkChars) || DEFAULT_MAX_CHUNK_CHARS));
  const hardEventLimit =
    opts.maxChunkEvents !== undefined && Number.isFinite(opts.maxChunkEvents) && opts.maxChunkEvents > 0
      ? Math.floor(opts.maxChunkEvents)
      : Number.POSITIVE_INFINITY;
  const preferredBoundary = Math.floor(hardLimit * 0.8);
  const preferredEventBoundary = Number.isFinite(hardEventLimit)
    ? Math.max(1, Math.floor(hardEventLimit * 0.8))
    : Number.POSITIVE_INFINITY;
  const softPauseMs =
    opts.softPauseMs !== undefined && Number.isFinite(opts.softPauseMs) && opts.softPauseMs >= 0
      ? opts.softPauseMs
      : SOFT_BOUNDARY_PAUSE_MS;

  const chunks: AtomicSubtitleEvent[][] = [];
  let currentChunk: AtomicSubtitleEvent[] = [];
  let currentChars = 0;

  for (let i = 0; i < events.length; i += 1) {
    const curr = events[i];
    if (!curr) {
      continue;
    }
    const text = String(curr.text ?? "");
    const len = text.length;

    if (
      currentChunk.length > 0 &&
      (currentChars + len > hardLimit || currentChunk.length >= hardEventLimit)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentChars = 0;
    }

    currentChunk.push(curr);
    currentChars += len;

    if (i < events.length - 1) {
      if (currentChars >= hardLimit || currentChunk.length >= hardEventLimit) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentChars = 0;
        continue;
      }

      if (currentChars >= preferredBoundary || currentChunk.length >= preferredEventBoundary) {
        const next = events[i + 1];
        const hasSentenceEnd = SOFT_BOUNDARY_PUNCT_RE.test(text.trim());
        const hasLongPause = next !== undefined && next.startMs - curr.endMs > softPauseMs;
        if (hasSentenceEnd || hasLongPause) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentChars = 0;
        }
      }
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

export function formatBoundaryEvents(
  events: readonly AtomicSubtitleEvent[]
): BoundaryInputEvent[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  return events.map((event, index) => {
    const text = String(event?.text ?? "");
    const encoded: BoundaryInputEvent = {
      id: String(index),
      text
    };
    const nextEvent = index + 1 < events.length ? events[index + 1] : undefined;
    if (nextEvent !== undefined) {
      const pauseMs = Math.round(nextEvent.startMs - event.endMs);
      if (pauseMs > 0) {
        encoded.pauseMs = pauseMs;
      }
      if (isHardSentenceEndText(text) || pauseMs >= BOUNDARY_HARD_PAUSE_MS) {
        encoded.breakAfter = true;
      }
    }
    return encoded;
  });
}

export function formatCcSubtitleItems(
  items: ReadonlyArray<{ content?: unknown }>
): CcSubtitleInputItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  return items.map((item, index) => ({
    id: String(index),
    text: String(item?.content ?? "").trim()
  }));
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fullFenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fullFenceMatch?.[1] !== undefined) {
    return fullFenceMatch[1].trim();
  }
  const openFenceMatch = /```(?:json)?\s*([\s\S]*)$/i.exec(trimmed);
  if (openFenceMatch?.[1] !== undefined) {
    return openFenceMatch[1].trim();
  }
  return trimmed;
}

export function stripTrailingCommasOutsideStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let lookahead = i + 1;
      while (lookahead < input.length && /\s/.test(input.charAt(lookahead))) {
        lookahead += 1;
      }
      const nextNonWs = input[lookahead];
      if (nextNonWs === "}" || nextNonWs === "]") {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
  const cleaned = stripTrailingCommasOutsideStrings(candidate.trim());
  if (!cleaned) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(cleaned) };
  } catch {
    return { ok: false };
  }
}

function collectCompletedArrayObjectEnds(source: string, arrayOpenIndex: number): number[] {
  const ends: number[] = [];
  let inString = false;
  let escaped = false;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let i = arrayOpenIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth <= 0) {
        break;
      }
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      if (braceDepth > 0) {
        braceDepth -= 1;
        if (bracketDepth === 1 && braceDepth === 0) {
          ends.push(i);
        }
      }
    }
  }

  return ends;
}

export function salvageTruncatedSubtitleJson(raw: string): unknown {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }

  const unfenced = stripMarkdownCodeFences(raw);
  const direct = tryParseJson(unfenced);
  if (direct.ok) {
    return direct.value;
  }

  const firstBrace = unfenced.indexOf("{");
  const firstBracket = unfenced.indexOf("[");
  const startIsObject =
    firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket);

  if (startIsObject) {
    const lastBrace = unfenced.lastIndexOf("}");
    if (lastBrace > firstBrace) {
      const wrapped = tryParseJson(unfenced.slice(firstBrace, lastBrace + 1));
      if (wrapped.ok) {
        return wrapped.value;
      }
    }
  } else if (firstBracket !== -1) {
    const lastBracket = unfenced.lastIndexOf("]");
    if (lastBracket > firstBracket) {
      const wrapped = tryParseJson(unfenced.slice(firstBracket, lastBracket + 1));
      if (wrapped.ok) {
        return wrapped.value;
      }
    }
  }

  const groupsArrayMatch = /"(?:groups|items|translations)"\s*:\s*\[/.exec(unfenced);
  if (groupsArrayMatch && firstBrace !== -1 && firstBrace <= groupsArrayMatch.index) {
    const arrayOpenIdx =
      groupsArrayMatch.index + groupsArrayMatch[0].lastIndexOf("[");
    const completedEnds = collectCompletedArrayObjectEnds(unfenced, arrayOpenIdx);
    for (let i = completedEnds.length - 1; i >= 0; i -= 1) {
      const endPos = completedEnds[i];
      if (endPos === undefined) {
        continue;
      }
      const prefix = `${unfenced.slice(firstBrace, endPos + 1)}]}`;
      const salvaged = tryParseJson(prefix);
      if (salvaged.ok) {
        return salvaged.value;
      }
    }
  }

  if (firstBracket !== -1) {
    const completedEnds = collectCompletedArrayObjectEnds(unfenced, firstBracket);
    for (let i = completedEnds.length - 1; i >= 0; i -= 1) {
      const endPos = completedEnds[i];
      if (endPos === undefined) {
        continue;
      }
      const prefix = `${unfenced.slice(firstBracket, endPos + 1)}]`;
      const salvaged = tryParseJson(prefix);
      if (salvaged.ok) {
        return salvaged.value;
      }
    }
  }

  return null;
}

export function parseSingleEventId(rawId: unknown): number | null {
  if (typeof rawId === "number") {
    return Number.isInteger(rawId) && rawId >= 0 ? rawId : null;
  }
  if (typeof rawId === "string") {
    const trimmed = rawId.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
  }
  return null;
}

export function parseGroupIdRange(ids: unknown): { startIndex: number; endIndex: number } | null {
  if (!Array.isArray(ids) || ids.length === 0) {
    return null;
  }

  const parsed: number[] = [];
  for (const raw of ids) {
    const n = parseSingleEventId(raw);
    if (n === null) {
      return null;
    }
    parsed.push(n);
  }

  const first = parsed[0];
  const last = parsed[parsed.length - 1];
  if (first === undefined || last === undefined) {
    return null;
  }

  if (parsed.length === 1) {
    return { startIndex: first, endIndex: first };
  }

  if (parsed.length === 2) {
    return { startIndex: first, endIndex: last };
  }

  for (let i = 1; i < parsed.length; i += 1) {
    const prev = parsed[i - 1];
    const curr = parsed[i];
    if (prev === undefined || curr === undefined || curr !== prev + 1) {
      return null;
    }
  }
  return { startIndex: first, endIndex: last };
}

export function takeContinuousCuePrefix<
  T extends { startIndex: number; endIndex: number }
>(
  cues: readonly T[],
  totalEvents?: number,
  initialExpectedIndex = 0
): T[] {
  if (!Array.isArray(cues) || cues.length === 0) {
    return [];
  }

  const prefix: T[] = [];
  let expectedNextIndex = initialExpectedIndex;

  for (const cue of cues) {
    if (
      !cue ||
      !Number.isInteger(cue.startIndex) ||
      !Number.isInteger(cue.endIndex)
    ) {
      break;
    }
    if (cue.startIndex !== expectedNextIndex || cue.endIndex < cue.startIndex) {
      break;
    }
    if (totalEvents !== undefined && cue.endIndex >= totalEvents) {
      break;
    }

    prefix.push(cue);
    expectedNextIndex = cue.endIndex + 1;
  }

  return prefix;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toRawBoundaryGroups(list: readonly unknown[]): RawBoundaryGroup[] {
  return list.map((item) => (isRecord(item) ? item : {}));
}

function extractRawGroups(groupsInput: unknown): RawBoundaryGroup[] {
  if (Array.isArray(groupsInput)) {
    return toRawBoundaryGroups(groupsInput);
  }
  if (isRecord(groupsInput) && Array.isArray(groupsInput.groups)) {
    return toRawBoundaryGroups(groupsInput.groups);
  }
  return [];
}

export function joinEventsSliceText(
  slice: readonly AtomicSubtitleEvent[],
  sourceLang?: string
): string {
  let joined = "";
  for (const ev of slice) {
    joined = joinSubtitleText(joined, ev.text, sourceLang);
  }
  return joined;
}

export function mapBoundaryGroupsToCues(
  groupsInput: unknown,
  events: readonly AtomicSubtitleEvent[],
  sourceLang?: string
): BoundaryCue[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  const rawGroups = extractRawGroups(groupsInput);
  if (rawGroups.length === 0) {
    return [];
  }

  const candidates: Array<{
    startIndex: number;
    endIndex: number;
    rawText: string;
    translation: string;
  }> = [];

  for (const group of rawGroups) {
    const range = parseGroupIdRange(group?.ids);
    if (!range) {
      candidates.push({
        startIndex: -1,
        endIndex: -1,
        rawText: "",
        translation: ""
      });
      break;
    }
    const rawTranslation = String(group?.translation ?? "").trim();
    const translation =
      rawTranslation ||
      (group?.translation === undefined ? String(group?.text ?? "").trim() : "");
    candidates.push({
      startIndex: range.startIndex,
      endIndex: range.endIndex,
      rawText: String(group?.text ?? "").trim(),
      translation
    });
  }

  const validPrefix = takeContinuousCuePrefix(candidates, events.length, 0);

  return validPrefix.map((entry) => {
    const slice = events.slice(entry.startIndex, entry.endIndex + 1);
    const joinedText = joinEventsSliceText(slice, sourceLang);
    return {
      startIndex: entry.startIndex,
      endIndex: entry.endIndex,
      from: events[entry.startIndex].startMs / 1000,
      to: events[entry.endIndex].endMs / 1000,
      text: joinedText || entry.rawText,
      translation: entry.translation
    };
  });
}

export function parseCcTranslationMap(
  rawOrParsed: unknown,
  itemCount: number
): Map<number, string> {
  const result = new Map<number, string>();
  if (itemCount <= 0) {
    return result;
  }

  const parsed =
    typeof rawOrParsed === "string"
      ? salvageTruncatedSubtitleJson(rawOrParsed)
      : rawOrParsed;

  let entries: unknown[] = [];
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (isRecord(parsed)) {
    if (Array.isArray(parsed.translations)) {
      entries = parsed.translations;
    } else if (Array.isArray(parsed.items)) {
      entries = parsed.items;
    } else if (Array.isArray(parsed.groups)) {
      entries = parsed.groups;
    }
  }

  for (const rawEntry of entries) {
    if (!isRecord(rawEntry)) {
      continue;
    }
    let id = parseSingleEventId(rawEntry.id);
    if (id === null && Array.isArray(rawEntry.ids) && rawEntry.ids.length === 1) {
      id = parseSingleEventId(rawEntry.ids[0]);
    }
    if (id === null || id < 0 || id >= itemCount || result.has(id)) {
      continue;
    }
    const rawTranslation = String(rawEntry.translation ?? "").trim();
    const translation =
      rawTranslation ||
      (rawEntry.translation === undefined ? String(rawEntry.text ?? "").trim() : "");
    if (translation) {
      result.set(id, translation);
    }
  }

  return result;
}

interface SplitEventBoundary {
  index: number;
  endMs: number;
  nextStartMs: number;
  gapMs: number;
  hasSentenceEnd: boolean;
  hasSignificantPause: boolean;
  charRatio: number;
}

function buildSplitEventBoundaries(
  sliceEvents: readonly AtomicSubtitleEvent[],
  totalStartMs: number,
  totalEndMs: number
): SplitEventBoundary[] {
  if (sliceEvents.length < 2) {
    return [];
  }
  const totalDurationMs = Math.max(1, totalEndMs - totalStartMs);
  const eventWeights = sliceEvents.map((ev) => countEffectiveChars(String(ev?.text ?? "")));
  const totalEventWeight = eventWeights.reduce((sum, w) => sum + w, 0);

  const boundaries: SplitEventBoundary[] = [];
  let accWeight = 0;
  for (let i = 0; i < sliceEvents.length - 1; i += 1) {
    const curr = sliceEvents[i];
    const next = sliceEvents[i + 1];
    if (!curr || !next) {
      continue;
    }
    accWeight += eventWeights[i] ?? 0;
    const rawEndMs = Math.round(curr.endMs);
    const rawNextStartMs = Math.round(next.startMs);
    const endMs = Math.max(totalStartMs, Math.min(totalEndMs, rawEndMs));
    const nextStartMs = Math.max(endMs, Math.min(totalEndMs, rawNextStartMs));
    const gapMs = Math.max(0, rawNextStartMs - rawEndMs);
    const charRatio =
      totalEventWeight > 0
        ? accWeight / totalEventWeight
        : (endMs - totalStartMs) / totalDurationMs;
    boundaries.push({
      index: i,
      endMs,
      nextStartMs,
      gapMs,
      hasSentenceEnd: isHardSentenceEndText(curr.text),
      hasSignificantPause: gapMs >= SIGNIFICANT_SPLIT_GAP_MS,
      charRatio
    });
  }
  return boundaries;
}

function selectSplitAnchors(
  boundaries: readonly SplitEventBoundary[],
  targetRatios: readonly number[],
  totalStartMs: number,
  totalEndMs: number
): Array<SplitEventBoundary | null> {
  const splitCount = targetRatios.length;
  const anchors: Array<SplitEventBoundary | null> = new Array(splitCount).fill(null);
  if (boundaries.length === 0 || splitCount === 0) {
    return anchors;
  }

  const punctBoundaries = boundaries.filter((b) => b.hasSentenceEnd);
  if (punctBoundaries.length === splitCount) {
    let validMonotonic = true;
    let prevStartMs = totalStartMs;
    for (const boundary of punctBoundaries) {
      if (!(boundary.endMs > prevStartMs) || !(boundary.nextStartMs < totalEndMs)) {
        validMonotonic = false;
        break;
      }
      prevStartMs = boundary.nextStartMs;
    }
    if (validMonotonic) {
      return punctBoundaries.slice();
    }
  }

  let minBoundaryIdx = 0;
  let lastAnchorStartMs = totalStartMs;

  for (let j = 0; j < splitCount; j += 1) {
    const targetRatio = targetRatios[j] ?? 0;
    const prevTarget = j === 0 ? 0 : (targetRatios[j - 1] ?? 0);
    const nextTarget = j === splitCount - 1 ? 1 : (targetRatios[j + 1] ?? 1);
    const windowMin = Math.max((prevTarget + targetRatio) / 2, targetRatio - ANCHOR_MAX_RATIO_DRIFT);
    const windowMax = Math.min((targetRatio + nextTarget) / 2, targetRatio + ANCHOR_MAX_RATIO_DRIFT);

    let bestPunct: SplitEventBoundary | null = null;
    let bestPause: SplitEventBoundary | null = null;

    for (let k = minBoundaryIdx; k < boundaries.length; k += 1) {
      const candidate = boundaries[k];
      if (!candidate) {
        continue;
      }
      if (candidate.charRatio < windowMin || candidate.charRatio > windowMax) {
        continue;
      }
      if (!(candidate.endMs > lastAnchorStartMs) || !(candidate.nextStartMs < totalEndMs)) {
        continue;
      }

      if (candidate.hasSentenceEnd) {
        if (!bestPunct) {
          bestPunct = candidate;
        } else {
          const candDist = Math.abs(candidate.charRatio - targetRatio);
          const bestDist = Math.abs(bestPunct.charRatio - targetRatio);
          if (
            candDist + 0.05 < bestDist ||
            (Math.abs(candDist - bestDist) <= 0.05 && candidate.gapMs > bestPunct.gapMs)
          ) {
            bestPunct = candidate;
          }
        }
      } else if (candidate.hasSignificantPause) {
        if (!bestPause) {
          bestPause = candidate;
        } else if (
          candidate.gapMs > bestPause.gapMs + 50 ||
          (Math.abs(candidate.gapMs - bestPause.gapMs) <= 50 &&
            Math.abs(candidate.charRatio - targetRatio) < Math.abs(bestPause.charRatio - targetRatio))
        ) {
          bestPause = candidate;
        }
      }
    }

    const chosen = bestPunct ?? bestPause;
    if (chosen) {
      anchors[j] = chosen;
      minBoundaryIdx = chosen.index + 1;
      lastAnchorStartMs = chosen.nextStartMs;
    }
  }

  return anchors;
}

export function splitOversizedBoundaryCue(
  cue: BoundaryCue,
  sliceEvents: readonly AtomicSubtitleEvent[],
  options: SplitOversizedBoundaryCueOptions = {}
): BoundaryCue[] {
  const translation = String(cue.translation ?? "").trim();
  if (!translation) {
    return [cue];
  }

  const clauses = splitTextIntoSentences(translation);
  if (clauses.length < 2) {
    return [cue];
  }

  if (!Number.isFinite(cue.from) || !Number.isFinite(cue.to) || !(cue.to > cue.from)) {
    return [cue];
  }

  const totalStartMs = Math.round(cue.from * 1000);
  const totalEndMs = Math.round(cue.to * 1000);
  const totalDurationMs = totalEndMs - totalStartMs;
  if (totalDurationMs < clauses.length * MIN_SPLIT_SUBCUE_DURATION_MS) {
    return [cue];
  }

  const maxDurationMs = options.maxDurationMs ?? OVERSIZED_CUE_MAX_DURATION_MS;
  const maxSpanEvents = options.maxSpanEvents ?? OVERSIZED_CUE_MAX_SPAN_EVENTS;
  const maxCjkChars = options.maxCjkChars ?? OVERSIZED_CUE_MAX_CJK_CHARS;
  const maxWesternWords = options.maxWesternWords ?? OVERSIZED_CUE_MAX_WESTERN_WORDS;

  const spanCount = Math.max(sliceEvents.length, cue.endIndex - cue.startIndex + 1);
  const exceedsLength = isNoSpaceLanguage(translation)
    ? countCompactChars(translation) > maxCjkChars
    : countWesternWords(translation) > maxWesternWords;
  const isOversized =
    totalDurationMs > maxDurationMs || spanCount >= maxSpanEvents || exceedsLength;
  if (!isOversized) {
    return [cue];
  }

  const clauseWeights = clauses.map((clause) => Math.max(1, countEffectiveChars(clause)));
  const totalClauseWeight = clauseWeights.reduce((sum, w) => sum + w, 0);
  const targetRatios: number[] = [];
  let accClauseWeight = 0;
  for (let i = 0; i < clauses.length - 1; i += 1) {
    accClauseWeight += clauseWeights[i] ?? 1;
    targetRatios.push(accClauseWeight / totalClauseWeight);
  }

  const boundaries = buildSplitEventBoundaries(sliceEvents, totalStartMs, totalEndMs);
  const anchors = selectSplitAnchors(boundaries, targetRatios, totalStartMs, totalEndMs);

  const result: BoundaryCue[] = [];
  let segClauseStart = 0;
  let segStartMs = totalStartMs;
  let segEventStart = 0;
  const lastEventLocalIdx = Math.max(0, sliceEvents.length - 1);

  for (let j = 0; j <= anchors.length; j += 1) {
    const anchor = j < anchors.length ? (anchors[j] ?? null) : null;
    const isLastSegment = j === anchors.length;
    if (!isLastSegment && anchor === null) {
      continue;
    }

    const segClauseEnd = j;
    const segEndMs = anchor !== null ? anchor.endMs : totalEndMs;
    const segEventEnd = anchor !== null ? anchor.index : lastEventLocalIdx;
    const subCount = segClauseEnd - segClauseStart + 1;
    const segDurationMs = segEndMs - segStartMs;
    if (segDurationMs < subCount) {
      return [cue];
    }

    const rawSliceText =
      sliceEvents.length > 0
        ? joinEventsSliceText(sliceEvents.slice(segEventStart, segEventEnd + 1), options.sourceLang)
        : "";
    const fallbackSegText = rawSliceText || String(cue.text ?? "").trim();
    const matchedOrigSentences =
      subCount > 1 ? splitTextIntoSentences(fallbackSegText) : [];
    const useMatchedOrig = matchedOrigSentences.length === subCount;

    const segWeights = clauseWeights.slice(segClauseStart, segClauseEnd + 1);
    const segTotalWeight = segWeights.reduce((sum, w) => sum + w, 0);
    let cursorMs = segStartMs;
    let segAccWeight = 0;

    for (let r = 0; r < subCount; r += 1) {
      const clauseIdx = segClauseStart + r;
      const clauseText = clauses[clauseIdx] ?? "";
      segAccWeight += segWeights[r] ?? 1;
      const remaining = subCount - 1 - r;
      const targetEndMs =
        r === subCount - 1
          ? segEndMs
          : Math.round(segStartMs + (segDurationMs * segAccWeight) / segTotalWeight);
      const boundedEndMs =
        r === subCount - 1
          ? segEndMs
          : Math.min(segEndMs - remaining, Math.max(cursorMs + 1, targetEndMs));

      const isFirstOverall = clauseIdx === 0;
      const isLastOverall = clauseIdx === clauses.length - 1;
      const fromSec = isFirstOverall ? cue.from : Number((cursorMs / 1000).toFixed(3));
      const toSec = isLastOverall ? cue.to : Number((boundedEndMs / 1000).toFixed(3));

      result.push({
        startIndex: cue.startIndex + segEventStart,
        endIndex: Math.min(cue.endIndex, cue.startIndex + segEventEnd),
        subIndex: clauseIdx,
        from: fromSec,
        to: toSec,
        text: useMatchedOrig ? (matchedOrigSentences[r] ?? fallbackSegText) : fallbackSegText,
        translation: clauseText
      });

      cursorMs = boundedEndMs;
    }

    if (!isLastSegment && anchor !== null) {
      segClauseStart = j + 1;
      segStartMs = anchor.nextStartMs;
      segEventStart = anchor.index + 1;
    }
  }

  const valid =
    result.length === clauses.length &&
    result.every(
      (item, idx) =>
        Number.isFinite(item.from) &&
        Number.isFinite(item.to) &&
        item.to > item.from &&
        (idx === 0 || item.from >= (result[idx - 1]?.to ?? 0))
    );

  return valid ? result : [cue];
}

export async function finalizeAiCues(
  cues: readonly BoundaryCue[],
  events: readonly AtomicSubtitleEvent[],
  options: FinalizeAiCuesOptions = {}
): Promise<FinalizedAiCuesResult> {
  if (!Array.isArray(events) || events.length === 0) {
    return { items: [], translations: [], cues: [] };
  }

  const {
    sourceLang,
    ruleOptions,
    fallbackToOriginal = false,
    translateFallbackLines
  } = options;

  const continuousPrefix = takeContinuousCuePrefix(cues, events.length, 0);
  const validCues: BoundaryCue[] = [];
  let lastTo: number | null = null;
  let coveredEnd = -1;

  for (const cue of continuousPrefix) {
    const text = String(cue.text ?? "").trim();
    if (
      !text ||
      !Number.isFinite(cue.from) ||
      !Number.isFinite(cue.to) ||
      !(cue.to > cue.from)
    ) {
      break;
    }
    const rawTranslation =
      cue.translation && cue.translation.trim().length > 0
        ? cue.translation.trim()
        : fallbackToOriginal
          ? text
          : "";
    const sliceEvents = events.slice(cue.startIndex, cue.endIndex + 1);
    const expanded = splitOversizedBoundaryCue(
      {
        startIndex: cue.startIndex,
        endIndex: cue.endIndex,
        from: cue.from,
        to: cue.to,
        text,
        translation: rawTranslation
      },
      sliceEvents,
      ...(sourceLang !== undefined ? [{ sourceLang }] : [])
    );

    for (const part of expanded) {
      const safeFrom: number = lastTo !== null && part.from < lastTo ? lastTo : part.from;
      const safeTo: number = part.to > safeFrom ? part.to : Number((safeFrom + 0.001).toFixed(3));
      const partText = String(part.text ?? "").trim() || text;
      const partTranslation =
        part.translation && part.translation.trim().length > 0
          ? part.translation.trim()
          : fallbackToOriginal
            ? partText
            : "";
      validCues.push({
        startIndex: part.startIndex,
        endIndex: part.endIndex,
        ...(part.subIndex !== undefined ? { subIndex: part.subIndex } : {}),
        from: safeFrom,
        to: safeTo,
        text: partText,
        translation: partTranslation
      });
      lastTo = safeTo;
    }
    coveredEnd = cue.endIndex;
  }

  if (coveredEnd < events.length - 1) {
    const residualStart = coveredEnd + 1;
    const residualEvents = events.slice(residualStart);
    const mergedLang = sourceLang ?? ruleOptions?.lang;
    const mergedResidual = mergeSubtitlesByRule(residualEvents, {
      ...ruleOptions,
      ...(mergedLang !== undefined ? { lang: mergedLang } : {})
    });

    if (mergedResidual.length > 0) {
      const speechIndices: number[] = [];
      const speechTexts: string[] = [];
      for (const [i, item] of mergedResidual.entries()) {
        const text = item.text.trim();
        if (text && !isNonSpeechSegment(text)) {
          speechIndices.push(i);
          speechTexts.push(text);
        }
      }

      const fallbackTranslations = new Map<number, string>();
      if (speechTexts.length > 0 && translateFallbackLines) {
        try {
          const translatedLines = await translateFallbackLines(speechTexts);
          if (Array.isArray(translatedLines)) {
            for (const [i, speechIdx] of speechIndices.entries()) {
              const line = String(translatedLines[i] ?? "").trim();
              if (line) {
                fallbackTranslations.set(speechIdx, line);
              }
            }
          }
        } catch {
        }
      }

      let cursorIndex = residualStart;
      for (const [i, ev] of mergedResidual.entries()) {
        const rawFrom = ev.startMs / 1000;
        const rawTo = ev.endMs / 1000;
        const safeFrom =
          lastTo !== null && rawFrom < lastTo
            ? lastTo
            : Number.isFinite(rawFrom)
              ? rawFrom
              : lastTo ?? 0;
        const safeTo =
          Number.isFinite(rawTo) && rawTo > safeFrom
            ? rawTo
            : Number((safeFrom + 0.001).toFixed(3));

        let matchedEnd = cursorIndex;
        while (matchedEnd + 1 < events.length) {
          const currentEv = events[matchedEnd];
          if (!currentEv || currentEv.endMs >= ev.endMs) {
            break;
          }
          matchedEnd += 1;
        }
        if (i === mergedResidual.length - 1) {
          matchedEnd = events.length - 1;
        }

        const text = ev.text.trim();
        const translated = fallbackTranslations.get(i) ?? "";
        const finalTranslation =
          translated || (fallbackToOriginal ? text : "");

        validCues.push({
          startIndex: Math.min(cursorIndex, events.length - 1),
          endIndex: Math.min(Math.max(cursorIndex, matchedEnd), events.length - 1),
          from: safeFrom,
          to: safeTo,
          text,
          translation: finalTranslation
        });

        lastTo = safeTo;
        cursorIndex = matchedEnd + 1;
      }
    }
  }

  const items: SubtitleOutputItem[] = validCues.map((cue) => ({
    from: cue.from,
    to: cue.to,
    content: cue.text
  }));

  const translations: SubtitleOutputItem[] = validCues.map((cue) => ({
    from: cue.from,
    to: cue.to,
    content: cue.translation
  }));

  return {
    items,
    translations,
    cues: validCues
  };
}
