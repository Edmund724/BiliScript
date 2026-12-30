import { repairTruncatedJson } from "./json-repair.js";
import { normalizeChartData, normalizeFlowData, type NativeChartData, type NativeFlowData } from "./diagram.js";
export type { NativeChartData, NativeChartSeries, NativeFlowData, NativeFlowStep } from "./diagram.js";
import { MAX_UI_RAW_BYTES, normalizeUiData, type NativeUiData } from "./ui-primitives.js";
export type {
  NativeUiData,
  UiAlign,
  UiBadgeNode,
  UiChecklistItem,
  UiChecklistNode,
  UiEmphasis,
  UiEvalResult,
  UiEvalValue,
  UiGap,
  UiGridNode,
  UiJustify,
  UiMetricNode,
  UiNode,
  UiNumberFormat,
  UiProgressNode,
  UiQuoteSnapshot,
  UiRowNode,
  UiSectionNode,
  UiSelectNode,
  UiSelectOption,
  UiSliderNode,
  UiStackNode,
  UiStateDecl,
  UiStateValue,
  UiStateValues,
  UiTableCell,
  UiTableNode,
  UiTextNode,
  UiTimestampNode,
  UiToggleNode,
  UiTone
} from "./ui-primitives.js";
import { escapeHtml } from "../shared/string-utils.js";
import {
  formatPlayerClock,
  MIN_AB_LOOP_SPAN_SECONDS,
  parsePlayerTimestamp
} from "../shared/video-player-control.js";

export type NativeWidgetKind = NativeWidgetParsedData["kind"];

const NATIVE_WIDGET_FENCE_MAP: Readonly<Record<string, NativeWidgetKind>> = Object.freeze({
  "biliscript-clips": "clips",
  "biliscript-quiz": "quiz",
  "biliscript-cards": "cards",
  "biliscript-chart": "chart",
  "biliscript-flow": "flow",
  "biliscript-ui": "ui"
});

export function nativeWidgetKindForFence(language: string): NativeWidgetKind | undefined {
  return Object.hasOwn(NATIVE_WIDGET_FENCE_MAP, language) ? NATIVE_WIDGET_FENCE_MAP[language] : undefined;
}

export interface NativeClipItem {
  id: string;
  title: string;
  summary: string;
  from: number;
  to: number;
}

export interface NativeClipsData {
  title?: string;
  highlight?: string;
  clips: NativeClipItem[];
}

export interface NativeQuizQuestion {
  id: string;
  type: "single" | "multi";
  question: string;
  options: string[];
  answer: number[];
  explanation: string;
  timestamp?: number;
}

export interface NativeQuizData {
  title?: string;
  questions: NativeQuizQuestion[];
}

export interface NativeFlashcard {
  id: string;
  front: string;
  back: string;
  timestamp?: number;
  tags: string[];
}

export interface NativeCardsData {
  title?: string;
  deck?: string;
  cards: NativeFlashcard[];
}

export type NativeWidgetParsedData =
  | { kind: "chart"; data: NativeChartData; repaired: boolean }
  | { kind: "flow"; data: NativeFlowData; repaired: boolean }
  | { kind: "clips"; data: NativeClipsData; repaired: boolean }
  | { kind: "quiz"; data: NativeQuizData; repaired: boolean }
  | { kind: "cards"; data: NativeCardsData; repaired: boolean }
  | { kind: "ui"; data: NativeUiData; repaired: boolean };

export interface NativeWidgetFallbackResult {
  kind: NativeWidgetKind;
  ok: false;
  lines: string[];
  rawText: string;
}

export interface NativeWidgetParseOptions {
  streaming?: boolean;
}

export type NativeWidgetParseResult =
  | ({ ok: true } & NativeWidgetParsedData)
  | NativeWidgetFallbackResult;

const MAX_CLIPS = 30;
const MAX_QUIZ_QUESTIONS = 20;
const MAX_QUIZ_OPTIONS = 8;
const MAX_CARDS = 50;
const MAX_FALLBACK_LINES = 24;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanSingleLine(value: unknown, maxChars: number): string {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  return String(value).replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function cleanMultiline(value: unknown, maxChars: number): string {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  return String(value).replace(/\r\n?/g, "\n").trim().slice(0, maxChars);
}

function escapeNewlinesInsideJsonStrings(source: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source.charAt(i);
    if (inString) {
      if (ch === "\\") {
        const next = source[i + 1];
        if (next !== undefined) {
          out += ch + next;
          i += 1;
          continue;
        }
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }
  return out;
}

function stripTrailingIncompleteFragment(text: string): string {
  let working = text.trimEnd();
  working = working.replace(/,\s*$/, "");
  working = working.replace(/,\s*"[^"]*"\s*:\s*$/, "");
  working = working.replace(/,\s*"[^"]*$/, "");
  working = working.replace(/:\s*$/, ": null");
  return working;
}

function normalizeSmartQuotes(text: string): string {
  return text.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
}

function extractBalancedSlice(cleaned: string): string[] {
  const candidates: string[] = [];
  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  let start = -1;
  let closeChar = "}";
  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    start = firstObj;
    closeChar = "}";
  } else if (firstArr !== -1) {
    start = firstArr;
    closeChar = "]";
  }
  if (start === 0) {
    candidates.push(cleaned);
  }
  if (start !== -1) {
    const slicedFromStart = cleaned.slice(start);
    const lastClose = slicedFromStart.lastIndexOf(closeChar);
    if (lastClose > 0) {
      candidates.push(slicedFromStart.slice(0, lastClose + 1));
    }
    if (!candidates.includes(slicedFromStart)) {
      candidates.push(slicedFromStart);
    }
  } else if (cleaned) {
    candidates.push(cleaned);
  }
  return candidates;
}

function parseTolerantNativeJson(
  kind: NativeWidgetKind,
  raw: string,
  dropIncompleteItem = kind === "quiz"
): { ok: true; value: unknown; repaired: boolean } | { ok: false } {
  let cleaned = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return { ok: false };
  }
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```[a-z0-9_-]*\s*/i, "").replace(/```\s*$/i, "").trim();
  }
  try {
    return { ok: true, value: JSON.parse(cleaned), repaired: false };
  } catch {
  }

  const candidates = extractBalancedSlice(cleaned);
  for (const candidate of candidates) {
    const escaped = escapeNewlinesInsideJsonStrings(candidate);
    const variants = new Set([candidate, escaped, normalizeSmartQuotes(escaped)]);
    for (const variant of variants) {
      const noTrailingComma = variant.replace(/,(\s*[}\]])/g, "$1");
      try {
        return { ok: true, value: JSON.parse(noTrailingComma), repaired: true };
      } catch {
      }
      const trimmedTail = stripTrailingIncompleteFragment(noTrailingComma);
      const repaired = repairTruncatedJson(trimmedTail, { dropIncompleteItem })
        .replace(/,(\s*[}\]])/g, "$1");
      try {
        return { ok: true, value: JSON.parse(repaired), repaired: true };
      } catch {
      }
    }
  }
  return { ok: false };
}

function parseClipRangeField(raw: unknown): { from: number; to: number } | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const from = parsePlayerTimestamp(raw[0]);
    const to = parsePlayerTimestamp(raw[1]);
    if (from !== null && to !== null) {
      return { from, to };
    }
    return null;
  }
  if (typeof raw === "string") {
    const parts = raw.split(/\s*(?:-|–|—|~|～|至|到)\s*/);
    if (parts.length === 2) {
      const from = parsePlayerTimestamp(parts[0]);
      const to = parsePlayerTimestamp(parts[1]);
      if (from !== null && to !== null) {
        return { from, to };
      }
    }
  }
  return null;
}

function normalizeClipsData(value: unknown): NativeClipsData | null {
  const root = isPlainRecord(value) ? value : null;
  const rawList = Array.isArray(value)
    ? value
    : root
      ? (root.clips ?? root.items ?? root.segments ?? root.highlights)
      : null;
  if (!Array.isArray(rawList)) {
    return null;
  }
  const clips: NativeClipItem[] = [];
  for (let i = 0; i < rawList.length && clips.length < MAX_CLIPS; i += 1) {
    const entry = rawList[i];
    if (!isPlainRecord(entry)) {
      continue;
    }
    const title = cleanSingleLine(entry.title ?? entry.label ?? entry.name ?? entry.heading, 120);
    if (!title) {
      continue;
    }
    const rangeFallback = parseClipRangeField(entry.range ?? entry.timeRange ?? entry.time ?? entry.timestamp);
    const from =
      parsePlayerTimestamp(entry.from ?? entry.start ?? entry.startTime ?? entry.startSeconds) ??
      rangeFallback?.from ??
      null;
    const to =
      parsePlayerTimestamp(entry.to ?? entry.end ?? entry.endTime ?? entry.endSeconds) ??
      rangeFallback?.to ??
      null;
    if (from === null || to === null || to - from < MIN_AB_LOOP_SPAN_SECONDS) {
      continue;
    }
    const summary = cleanSingleLine(entry.summary ?? entry.description ?? entry.reason ?? entry.note ?? entry.desc, 400);
    const id = cleanSingleLine(entry.id, 48) || `clip-${clips.length + 1}`;
    clips.push({ id, title, summary, from, to });
  }
  if (!clips.length) {
    return null;
  }
  const title = root ? cleanSingleLine(root.title ?? root.name, 80) : "";
  const highlight = root ? cleanSingleLine(root.highlight ?? root.recommended ?? root.pick, 200) : "";
  return {
    ...(title ? { title } : {}),
    ...(highlight ? { highlight } : {}),
    clips
  };
}

function normalizeOptionText(raw: unknown): string {
  if (typeof raw === "string" || typeof raw === "number") {
    return cleanSingleLine(raw, 240);
  }
  if (isPlainRecord(raw)) {
    return cleanSingleLine(raw.text ?? raw.label ?? raw.content ?? raw.value, 240);
  }
  return "";
}

function parseSingleAnswerToken(token: unknown, options: readonly string[]): number[] {
  if (typeof token === "number" && Number.isInteger(token)) {
    return token >= 0 && token < options.length ? [token] : [];
  }
  if (typeof token !== "string") {
    return [];
  }
  const trimmed = token.trim();
  if (!trimmed) {
    return [];
  }
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed);
    return Number.isInteger(idx) && idx >= 0 && idx < options.length ? [idx] : [];
  }
  const exactOptIdx = options.findIndex((opt) => opt.toLowerCase() === trimmed.toLowerCase());
  if (exactOptIdx >= 0) {
    return [exactOptIdx];
  }
  const letters = trimmed.match(/^[A-Ha-h](?:[\s,，、/|&]+[A-Ha-h])*$/)
    ? trimmed.match(/[A-Ha-h]/g)
    : /^[A-Ha-h]{2,8}$/.test(trimmed)
      ? trimmed.split("")
      : null;
  if (letters) {
    const out: number[] = [];
    for (const ch of letters) {
      const idx = ch.toUpperCase().charCodeAt(0) - 65;
      if (idx >= 0 && idx < options.length) {
        out.push(idx);
      }
    }
    return out;
  }
  const prefixedOptIdx = options.findIndex((opt) =>
    opt.replace(/^[A-Ha-h][.、:：\s]+/, "").trim().toLowerCase() === trimmed.toLowerCase()
  );
  return prefixedOptIdx >= 0 ? [prefixedOptIdx] : [];
}

function normalizeQuizAnswers(rawAnswer: unknown, options: readonly string[]): number[] {
  const list = Array.isArray(rawAnswer) ? rawAnswer : rawAnswer !== undefined ? [rawAnswer] : [];
  const unique = new Set<number>();
  for (const item of list) {
    for (const idx of parseSingleAnswerToken(item, options)) {
      unique.add(idx);
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

function normalizeQuizData(value: unknown): NativeQuizData | null {
  const root = isPlainRecord(value) ? value : null;
  const rawList = Array.isArray(value)
    ? value
    : root
      ? (root.questions ?? root.items ?? root.quiz ?? root.quizzes)
      : null;
  if (!Array.isArray(rawList)) {
    return null;
  }
  const questions: NativeQuizQuestion[] = [];
  for (let i = 0; i < rawList.length && questions.length < MAX_QUIZ_QUESTIONS; i += 1) {
    const entry = rawList[i];
    if (!isPlainRecord(entry)) {
      continue;
    }
    const question = cleanMultiline(entry.question ?? entry.prompt ?? entry.stem ?? entry.title, 400);
    if (!question) {
      continue;
    }
    const rawOptions = entry.options ?? entry.choices;
    if (!Array.isArray(rawOptions)) {
      continue;
    }
    const options = rawOptions
      .map(normalizeOptionText)
      .filter(Boolean)
      .slice(0, MAX_QUIZ_OPTIONS);
    if (options.length < 2) {
      continue;
    }
    const rawAnswer =
      entry.answer ??
      entry.answers ??
      entry.correct ??
      entry.correctIndex ??
      entry.correctIndices ??
      entry.correctAnswer;
    const answer = normalizeQuizAnswers(rawAnswer, options);
    if (!answer.length) {
      continue;
    }
    const rawType = cleanSingleLine(entry.type, 24).toLowerCase();
    const type: "single" | "multi" =
      answer.length > 1 || rawType === "multi" || rawType === "multiple" || rawType === "checkbox"
        ? "multi"
        : "single";
    const explanation = cleanMultiline(
      entry.explanation ?? entry.analysis ?? entry.reason ?? entry.rationale,
      600
    );
    const timestamp = parsePlayerTimestamp(
      entry.timestamp ?? entry.time ?? entry.at ?? entry.seconds ?? entry.sourceTime ?? entry.from
    );
    const id = cleanSingleLine(entry.id, 48) || `quiz-${questions.length + 1}`;
    questions.push({
      id,
      type,
      question,
      options,
      answer,
      explanation,
      ...(timestamp !== null ? { timestamp } : {})
    });
  }
  if (!questions.length) {
    return null;
  }
  const title = root ? cleanSingleLine(root.title ?? root.name, 80) : "";
  return {
    ...(title ? { title } : {}),
    questions
  };
}

function normalizeCardTags(rawTags: unknown, rawTag: unknown): string[] {
  const source: string[] = [];
  if (Array.isArray(rawTags)) {
    for (const item of rawTags) {
      if (typeof item === "string") {
        source.push(...item.split(/[,，\s]+/));
      }
    }
  } else if (typeof rawTags === "string") {
    source.push(...rawTags.split(/[,，\s]+/));
  }
  if (typeof rawTag === "string") {
    source.push(...rawTag.split(/[,，\s]+/));
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of source) {
    const cleaned = token.trim().replace(/\s+/g, "_").slice(0, 40);
    if (!cleaned || seen.has(cleaned.toLowerCase())) {
      continue;
    }
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
    if (out.length >= 8) {
      break;
    }
  }
  return out;
}

function normalizeCardsData(value: unknown): NativeCardsData | null {
  const root = isPlainRecord(value) ? value : null;
  const rawList = Array.isArray(value)
    ? value
    : root
      ? (root.cards ?? root.items ?? root.flashcards)
      : null;
  if (!Array.isArray(rawList)) {
    return null;
  }
  const cards: NativeFlashcard[] = [];
  for (let i = 0; i < rawList.length && cards.length < MAX_CARDS; i += 1) {
    const entry = rawList[i];
    if (!isPlainRecord(entry)) {
      continue;
    }
    const front = cleanMultiline(entry.front ?? entry.question ?? entry.q ?? entry.term, 500);
    const back = cleanMultiline(entry.back ?? entry.answer ?? entry.a ?? entry.definition, 1200);
    if (!front || !back) {
      continue;
    }
    const timestamp = parsePlayerTimestamp(
      entry.timestamp ?? entry.time ?? entry.at ?? entry.seconds ?? entry.from
    );
    const tags = normalizeCardTags(entry.tags, entry.tag);
    const id = cleanSingleLine(entry.id, 48) || `card-${cards.length + 1}`;
    cards.push({
      id,
      front,
      back,
      ...(timestamp !== null ? { timestamp } : {}),
      tags
    });
  }
  if (!cards.length) {
    return null;
  }
  const title = root ? cleanSingleLine(root.title ?? root.name, 80) : "";
  const deck = root ? cleanSingleLine(root.deck, 80) : "";
  return {
    ...(title ? { title } : {}),
    ...(deck ? { deck } : {}),
    cards
  };
}

function collectFallbackFromValue(value: unknown, out: string[]): void {
  if (out.length >= MAX_FALLBACK_LINES || value === null || value === undefined) {
    return;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const text = cleanSingleLine(String(value), 240);
    if (text) {
      out.push(text);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (out.length >= MAX_FALLBACK_LINES) {
        break;
      }
      if (isPlainRecord(item)) {
        const parts: string[] = [];
        for (const [k, v] of Object.entries(item)) {
          if (typeof v === "string" || typeof v === "number") {
            const val = cleanSingleLine(String(v), 140);
            if (val) {
              parts.push(`${k}: ${val}`);
            }
          }
        }
        if (parts.length) {
          out.push(parts.join(" · "));
        }
      } else {
        collectFallbackFromValue(item, out);
      }
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [key, val] of Object.entries(value)) {
      if (out.length >= MAX_FALLBACK_LINES) {
        break;
      }
      if (Array.isArray(val) || isPlainRecord(val)) {
        collectFallbackFromValue(val, out);
      } else if (typeof val === "string" || typeof val === "number") {
        const text = cleanSingleLine(String(val), 200);
        if (text) {
          out.push(`${key}: ${text}`);
        }
      }
    }
  }
}

function extractReadableFallbackLines(raw: string, parsedValue?: unknown): string[] {
  const lines: string[] = [];
  if (parsedValue !== undefined) {
    collectFallbackFromValue(parsedValue, lines);
    if (lines.length) {
      return lines;
    }
  }
  const rawLines = String(raw ?? "").replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of rawLines) {
    if (lines.length >= MAX_FALLBACK_LINES) {
      break;
    }
    const stripped = rawLine
      .trim()
      .replace(/^[{}\[\],]+|[{}\[\],]+$/g, "")
      .replace(/^"([^"]+)"\s*:\s*/, "$1: ")
      .replace(/^"(.*)"$/, "$1")
      .trim();
    if (!stripped || /^[{}[\],:"]+$/.test(stripped)) {
      continue;
    }
    lines.push(stripped.slice(0, 240));
  }
  return lines;
}

export function parseNativeWidgetBlock(
  kind: NativeWidgetKind,
  rawText: string,
  options?: NativeWidgetParseOptions
): NativeWidgetParseResult {
  const streaming = options?.streaming === true;
  if (kind === "chart" || kind === "flow") {
    let value: unknown;
    let repaired = false;
    if (rawText.length <= 64 * 1024) {
      if (streaming) {
        const parsed = parseTolerantNativeJson(kind, rawText, true);
        if (parsed.ok) {
          value = parsed.value;
          repaired = parsed.repaired;
        }
      } else {
        try {
          value = JSON.parse(rawText);
        } catch {
        }
      }
    }
    if (kind === "chart") {
      const data = normalizeChartData(value);
      if (data) return { ok: true, kind, data, repaired };
    } else {
      const data = normalizeFlowData(value);
      if (data) return { ok: true, kind, data, repaired };
    }
    const lines: string[] = [];
    if (isPlainRecord(value)) {
      const title = cleanSingleLine(value.title, 80);
      if (title) lines.push(title);
      if (kind === "flow" && Array.isArray(value.steps)) {
        for (const step of value.steps.slice(0, MAX_FALLBACK_LINES)) {
          if (!isPlainRecord(step)) continue;
          const text = [cleanSingleLine(step.label, 60), cleanSingleLine(step.detail, 240)].filter(Boolean).join(" · ");
          if (text) lines.push(text);
        }
      }
    }
    lines.push(kind === "chart" ? "图表数据不完整，请让助手用表格重列数据。" : "图解数据不完整，请让助手按步骤重述。");
    return { ok: false, kind, lines, rawText };
  }
  if (kind === "ui") {
    if (rawText.length <= MAX_UI_RAW_BYTES) {
      const parsed = parseTolerantNativeJson("ui", rawText, streaming);
      if (parsed.ok) {
        const data = normalizeUiData(parsed.value);
        if (data) {
          return { ok: true, kind: "ui", data, repaired: parsed.repaired };
        }
        return {
          ok: false,
          kind,
          lines: extractReadableFallbackLines(rawText, parsed.value),
          rawText
        };
      }
    }
    return {
      ok: false,
      kind,
      lines: extractReadableFallbackLines(rawText),
      rawText
    };
  }
  const parsed = parseTolerantNativeJson(kind, rawText, kind === "quiz" || streaming);
  if (parsed.ok) {
    if (kind === "clips") {
      const data = normalizeClipsData(parsed.value);
      if (data) {
        return { ok: true, kind: "clips", data, repaired: parsed.repaired };
      }
    } else if (kind === "quiz") {
      const data = normalizeQuizData(parsed.value);
      if (data) {
        return { ok: true, kind: "quiz", data, repaired: parsed.repaired };
      }
    } else {
      const data = normalizeCardsData(parsed.value);
      if (data) {
        return { ok: true, kind: "cards", data, repaired: parsed.repaired };
      }
    }
    return {
      ok: false,
      kind,
      lines: extractReadableFallbackLines(rawText, parsed.value),
      rawText
    };
  }
  return {
    ok: false,
    kind,
    lines: extractReadableFallbackLines(rawText),
    rawText
  };
}

function escapeAnkiHtmlField(text: string): string {
  return escapeHtml(text)
    .replace(/\t+/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/\n/g, "<br>");
}

function sanitizeAnkiTag(tag: string): string {
  return tag.trim().replace(/[\s\t\r\n]+/g, "_");
}

function formatAnkiTsv(data: NativeCardsData): string {
  const deckTag = data.deck ? sanitizeAnkiTag(data.deck) : "";
  const headerLines = ["#separator:tab", "#html:true", "#tags column:3"];
  const rows = data.cards.map((card) => {
    const frontHtml = escapeAnkiHtmlField(card.front);
    const baseBackHtml = escapeAnkiHtmlField(card.back);
    const backHtml =
      card.timestamp !== undefined
        ? `${baseBackHtml}<br><small>[${formatPlayerClock(card.timestamp)}]</small>`
        : baseBackHtml;
    const tagSet = new Set(["BiliScript"]);
    if (deckTag) {
      tagSet.add(deckTag);
    }
    for (const tag of card.tags) {
      const cleaned = sanitizeAnkiTag(tag);
      if (cleaned) {
        tagSet.add(cleaned);
      }
    }
    return `${frontHtml}\t${backHtml}\t${Array.from(tagSet).join(" ")}`;
  });
  return [...headerLines, ...rows].join("\n") + "\n";
}

function buildAnkiTsvFilename(data: NativeCardsData, videoTitle?: string): string {
  const rawBase = String(data.deck || data.title || videoTitle || "biliscript-cards").trim();
  const safeBase = rawBase
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${safeBase || "biliscript-cards"}-anki.tsv`;
}

export function buildAnkiExport(data: NativeCardsData, videoTitle?: string): { filename: string; content: string } {
  return { filename: buildAnkiTsvFilename(data, videoTitle), content: formatAnkiTsv(data) };
}
