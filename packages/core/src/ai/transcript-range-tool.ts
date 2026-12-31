import { formatClock, parseClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import type { SubtitleBodyItem } from "../shared/video-dto.js";
import type { ChatToolDefinition } from "./protocol-adapter.js";
import { parseToolArgumentsObject, type ToolDescriptor, type ToolExecutionContext } from "./tool-registry.js";

export const READ_TRANSCRIPT_RANGE_TOOL_NAME = "read_transcript_range";
export const MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN = 2;
export const TRANSCRIPT_RANGE_MAX_CHARS = 6000;
export const MAX_TRANSCRIPT_RANGES_PER_CALL = 4;
export const MAX_KEYWORD_FILTER_CHARS = 120;

export const READ_TRANSCRIPT_RANGE_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: READ_TRANSCRIPT_RANGE_TOOL_NAME,
    description:
      "按时间区间 [from, to] 精读当前视频或指定目标视频的原始逐字稿；也可通过 ranges 一次批量读取 1 到 4 个区间，或用 keyword 做本地关键词预过滤（命中字幕行自动附带前后各 1 行上下文）。当上下文或长视频混合召回滑窗遗漏局部细节（如密集公式推导、代码参数、具体数值或原话核对），或需精读跨视频/分P逐字稿时调用；支持非负秒数或 mm:ss / hh:mm:ss 时间格式。单轮最多调用 2 次，总返回长度严格不超过 6000 字符；若返回内容因长度受限按字幕行边界截断，可按提示的续读区间继续调用。",
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "number",
          minimum: 0,
          description: "单区间起始时间（单位：秒，非负；兼容 mm:ss 或 hh:mm:ss 字符串）；传入 ranges 时省略"
        },
        to: {
          type: "number",
          minimum: 0,
          description: "单区间结束时间（单位：秒，须大于等于 from；兼容 mm:ss 或 hh:mm:ss 字符串）；传入 ranges 时省略"
        },
        ranges: {
          type: "array",
          minItems: 1,
          maxItems: MAX_TRANSCRIPT_RANGES_PER_CALL,
          items: {
            type: "object",
            properties: {
              from: {
                type: "number",
                minimum: 0,
                description: "区间起始时间（单位：秒，非负；兼容 mm:ss 或 hh:mm:ss 字符串）"
              },
              to: {
                type: "number",
                minimum: 0,
                description: "区间结束时间（单位：秒，须大于等于 from；兼容 mm:ss 或 hh:mm:ss 字符串）"
              }
            },
            required: ["from", "to"]
          },
          description: "可选批量时间区间列表（最多 4 个）；传入时省略顶层 from/to，各区间均分 6000 字符总预算"
        },
        keyword: {
          type: "string",
          description: "可选本地关键词预过滤（不区分大小写，空格分隔多词命中任一即可）；命中字幕行自动附带前后各 1 行上下文"
        },
        video: {
          type: "string",
          description:
            "可选目标视频标识（如 BV 号、YouTube 视频 ID/链接、bvid:cid、tab:id 或 B 站分 P 如 P2）；留空表示当前主视频"
        }
      }
    }
  }
};

export interface TranscriptRangeWindow {
  from: number;
  to: number;
}

export interface ParsedTranscriptRangeArgs {
  from: number;
  to: number;
  video?: string;
  keyword?: string;
}

export interface ParsedTranscriptRangeRequest {
  ranges: TranscriptRangeWindow[];
  isBatch: boolean;
  video?: string;
  keyword?: string;
}

export interface ReadTranscriptRangeOptions {
  maxChars?: number;
  videoLabel?: string;
}

export interface ReadTranscriptRangeResult {
  from: number;
  to: number;
  rangeLabel: string;
  totalMatched: number;
  returnedCount: number;
  truncated: boolean;
  nextFrom?: number;
  keywordHitCount?: number;
  totalInRange?: number;
  content: string;
}

export type ReadTranscriptRangeFn = (
  range: ParsedTranscriptRangeArgs,
  options?: Pick<ReadTranscriptRangeOptions, "maxChars">
) => Promise<ReadTranscriptRangeResult> | ReadTranscriptRangeResult;

export interface TranscriptRangeToolStatus {
  tool: typeof READ_TRANSCRIPT_RANGE_TOOL_NAME;
  query: string;
  callId?: string;
  from?: number;
  to?: number;
  status: "searching" | "done" | "failed" | "cancelled";
  resultCount?: number;
  truncated?: boolean;
}

interface NormalizedTranscriptLine {
  from: number;
  to: number;
  content: string;
}

function formatClockRangePart(seconds: number, withHours: boolean): string {
  const formatted = formatClock(seconds, { hours: withHours ? "always" : "never" });
  if (!withHours && formatted.includes(":")) {
    const [mm = "0", ss = "00"] = formatted.split(":");
    return `${mm.padStart(2, "0")}:${ss}`;
  }
  return formatted;
}

export function formatTranscriptRangeLabel(from: number, to: number): string {
  const safeFrom = Math.max(0, Number.isFinite(from) ? from : 0);
  const safeTo = Math.max(safeFrom, Number.isFinite(to) ? to : safeFrom);
  const withHours = shouldUseHoursForRange(safeFrom, safeTo);
  return `${formatClockRangePart(safeFrom, withHours)}–${formatClockRangePart(safeTo, withHours)}`;
}

export function parseTranscriptRangeTime(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  const clockMatch = trimmed.match(/^(\d{1,2}:\d{2}(?::\d{2})?)(\.\d+)?$/);
  if (clockMatch) {
    const base = parseClock(clockMatch[1]);
    if (base === null) {
      return null;
    }
    const frac = clockMatch[2] ? Number(`0${clockMatch[2]}`) : 0;
    return Number.isFinite(frac) ? base + frac : null;
  }
  return null;
}

export function normalizeKeywordLabel(rawKeyword: unknown): string {
  return typeof rawKeyword === "string" ? rawKeyword.replace(/\s+/g, " ").trim() : "";
}

export function normalizeKeywordTerms(rawKeyword: unknown): string[] {
  const cleaned = normalizeKeywordLabel(rawKeyword);
  if (!cleaned) {
    return [];
  }
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of cleaned.split(" ")) {
    const normalized = part.toLowerCase();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    terms.push(normalized);
  }
  return terms;
}

export function matchesKeywordTerms(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0) {
    return true;
  }
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term));
}

export function parseOptionalKeywordArg(rawKeyword: unknown): string | undefined {
  if (rawKeyword === undefined || rawKeyword === null) {
    return undefined;
  }
  if (typeof rawKeyword !== "string") {
    throw new Error("keyword 必须是字符串");
  }
  const trimmed = normalizeKeywordLabel(rawKeyword);
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > MAX_KEYWORD_FILTER_CHARS) {
    throw new Error(`keyword 长度不能超过 ${MAX_KEYWORD_FILTER_CHARS} 个字符`);
  }
  return trimmed;
}

function validateRangeBounds(rawFrom: unknown, rawTo: unknown, prefix = ""): TranscriptRangeWindow {
  const from = parseTranscriptRangeTime(rawFrom);
  if (from === null) {
    throw new Error(`${prefix}from 必须是非负秒数或 mm:ss / hh:mm:ss 时间格式`);
  }
  const to = parseTranscriptRangeTime(rawTo);
  if (to === null) {
    throw new Error(`${prefix}to 必须是非负秒数或 mm:ss / hh:mm:ss 时间格式`);
  }
  if (to < from) {
    throw new Error(`${prefix}to 不能小于 from`);
  }
  return { from, to };
}

export function parseTranscriptRangeArgs(rawArguments: string): ParsedTranscriptRangeArgs {
  return validateTranscriptRangeArgs(parseToolArgumentsObject(rawArguments));
}

export function parseTranscriptRangeRequest(rawArguments: string): ParsedTranscriptRangeRequest {
  return validateTranscriptRangeRequest(parseToolArgumentsObject(rawArguments));
}

function validateTranscriptRangeArgs(parsed: Record<string, unknown> | null): ParsedTranscriptRangeArgs {
  if (!parsed) {
    throw new Error("逐字稿区间精读参数必须是合法 JSON 对象");
  }
  const bounds = validateRangeBounds(parsed.from, parsed.to);
  const keyword = parseOptionalKeywordArg(parsed.keyword);
  const rawVideo = typeof parsed.video === "string" ? parsed.video.trim() : "";
  return {
    ...bounds,
    ...(rawVideo ? { video: rawVideo } : {}),
    ...(keyword ? { keyword } : {})
  };
}

function validateTranscriptRangeRequest(parsed: Record<string, unknown> | null): ParsedTranscriptRangeRequest {
  if (!parsed) {
    throw new Error("逐字稿区间精读参数必须是合法 JSON 对象");
  }
  if (parsed.ranges === undefined) {
    const single = validateTranscriptRangeArgs(parsed);
    return {
      ranges: [{ from: single.from, to: single.to }],
      isBatch: false,
      ...(single.video ? { video: single.video } : {}),
      ...(single.keyword ? { keyword: single.keyword } : {})
    };
  }
  if (parsed.from !== undefined || parsed.to !== undefined) {
    throw new Error("请不要同时传入 from/to 和 ranges：批量读取仅传 ranges，单区间仅传 from/to");
  }
  if (!Array.isArray(parsed.ranges)) {
    throw new Error(`ranges 必须是数组（元素为 { from, to }），单次最多 ${MAX_TRANSCRIPT_RANGES_PER_CALL} 个区间`);
  }
  if (parsed.ranges.length === 0) {
    throw new Error(`ranges 不能为空，请提供 1 到 ${MAX_TRANSCRIPT_RANGES_PER_CALL} 个 { from, to } 区间`);
  }
  if (parsed.ranges.length > MAX_TRANSCRIPT_RANGES_PER_CALL) {
    throw new Error(
      `ranges 单次最多支持 ${MAX_TRANSCRIPT_RANGES_PER_CALL} 个区间（当前传入 ${parsed.ranges.length} 个），请拆分或缩小区间后重试`
    );
  }
  const ranges: TranscriptRangeWindow[] = [];
  for (let i = 0; i < parsed.ranges.length; i += 1) {
    const item = parsed.ranges[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`ranges[${i}] 必须是包含 from 和 to 的对象`);
    }
    ranges.push(
      validateRangeBounds(
        "from" in item ? item.from : undefined,
        "to" in item ? item.to : undefined,
        `ranges[${i}]: `
      )
    );
  }
  const keyword = parseOptionalKeywordArg(parsed.keyword);
  const rawVideo = typeof parsed.video === "string" ? parsed.video.trim() : "";
  return {
    ranges,
    isBatch: true,
    ...(rawVideo ? { video: rawVideo } : {}),
    ...(keyword ? { keyword } : {})
  };
}

function normalizeSubtitleBody(body: readonly SubtitleBodyItem[]): NormalizedTranscriptLine[] {
  const out: NormalizedTranscriptLine[] = [];
  for (const item of body) {
    const content = String(item?.content ?? "").trim();
    if (!content) {
      continue;
    }
    const rawFrom = Number(item?.from);
    const rawTo = Number(item?.to);
    const from = Number.isFinite(rawFrom) && rawFrom >= 0 ? rawFrom : 0;
    const to = Number.isFinite(rawTo) && rawTo >= from ? rawTo : from;
    out.push({ from, to, content });
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}

function formatSecondsCompact(seconds: number): string {
  const rounded = Math.round(seconds * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function readTranscriptRangeFromBody(
  body: readonly SubtitleBodyItem[],
  range: ParsedTranscriptRangeArgs,
  options: ReadTranscriptRangeOptions = {}
): ReadTranscriptRangeResult {
  const from = Math.max(0, range.from);
  const to = Math.max(from, range.to);
  const rangeLabel = formatTranscriptRangeLabel(from, to);
  const videoLabel = String(options.videoLabel ?? "").trim();
  const subjectLabel = videoLabel ? `视频「${videoLabel}」` : "当前视频";
  const keywordLabel = normalizeKeywordLabel(range.keyword);
  const keywordTerms = normalizeKeywordTerms(keywordLabel);
  const hasKeywordFilter = keywordTerms.length > 0;
  const maxChars = Math.max(120, Math.floor(Number(options.maxChars ?? TRANSCRIPT_RANGE_MAX_CHARS)) || TRANSCRIPT_RANGE_MAX_CHARS);

  const normalized = normalizeSubtitleBody(Array.isArray(body) ? body : []);
  if (normalized.length === 0) {
    return {
      from,
      to,
      rangeLabel,
      totalMatched: 0,
      returnedCount: 0,
      truncated: false,
      ...(hasKeywordFilter ? { keywordHitCount: 0, totalInRange: 0 } : {}),
      content: `${subjectLabel}暂无可用逐字稿。`
    };
  }

  const matched = normalized.filter((line) => line.to >= from && line.from <= to);
  if (matched.length === 0) {
    const first = normalized[0]!;
    const last = normalized[normalized.length - 1]!;
    const availableLabel = formatTranscriptRangeLabel(first.from, Math.max(last.from, last.to));
    return {
      from,
      to,
      rangeLabel,
      totalMatched: 0,
      returnedCount: 0,
      truncated: false,
      ...(hasKeywordFilter ? { keywordHitCount: 0, totalInRange: 0 } : {}),
      content: `区间 ${rangeLabel} 内暂无字幕内容（${subjectLabel}可用字幕范围为 ${availableLabel}）。`
    };
  }

  let selectedLines: NormalizedTranscriptLine[] = matched;
  let gapBeforeFlags: boolean[] = matched.map(() => false);
  let keywordHitCount: number | undefined;
  if (hasKeywordFilter) {
    const hitIndices: number[] = [];
    for (let i = 0; i < matched.length; i += 1) {
      const line = matched[i];
      if (line && matchesKeywordTerms(line.content, keywordTerms)) {
        hitIndices.push(i);
      }
    }
    keywordHitCount = hitIndices.length;
    if (hitIndices.length === 0) {
      return {
        from,
        to,
        rangeLabel,
        totalMatched: 0,
        returnedCount: 0,
        truncated: false,
        keywordHitCount: 0,
        totalInRange: matched.length,
        content: `${subjectLabel}逐字稿（区间 ${rangeLabel}，关键词「${keywordLabel}」命中 0/${matched.length} 条字幕）：未找到匹配字幕。`
      };
    }
    const indexSet = new Set<number>();
    for (const hitIdx of hitIndices) {
      indexSet.add(Math.max(0, hitIdx - 1));
      indexSet.add(hitIdx);
      indexSet.add(Math.min(matched.length - 1, hitIdx + 1));
    }
    const sortedIndices = Array.from(indexSet).sort((a, b) => a - b);
    const nextSelected: NormalizedTranscriptLine[] = [];
    const nextGaps: boolean[] = [];
    let prevIndex: number | undefined;
    for (const idx of sortedIndices) {
      const line = matched[idx];
      if (!line) {
        continue;
      }
      nextGaps.push(prevIndex !== undefined && idx > prevIndex + 1);
      nextSelected.push(line);
      prevIndex = idx;
    }
    selectedLines = nextSelected;
    gapBeforeFlags = nextGaps;
  }

  const lastSelected = selectedLines[selectedLines.length - 1]!;
  const withHours = shouldUseHoursForRange(from, Math.max(to, lastSelected.to));
  const formattedLines = selectedLines.map(
    (line) => `[${formatClockRangePart(line.from, withHours)}] ${line.content}`
  );
  const renderedBlocks = formattedLines.map((text, idx) => (gapBeforeFlags[idx] ? `...\n${text}` : text));
  const header = hasKeywordFilter
    ? `${subjectLabel}逐字稿（区间 ${rangeLabel}，关键词「${keywordLabel}」命中 ${keywordHitCount}/${matched.length} 条，含前后各 1 行上下文共 ${selectedLines.length} 条）：`
    : `${subjectLabel}逐字稿（区间 ${rangeLabel}，共命中 ${selectedLines.length} 条字幕）：`;

  const keywordMeta = keywordHitCount !== undefined ? { keywordHitCount, totalInRange: matched.length } : {};
  const fullCandidate = `${header}\n${renderedBlocks.join("\n")}`;
  if (fullCandidate.length <= maxChars) {
    return {
      from,
      to,
      rangeLabel,
      totalMatched: selectedLines.length,
      returnedCount: selectedLines.length,
      truncated: false,
      ...keywordMeta,
      content: fullCandidate
    };
  }

  const buildFooter = (returnedCount: number, nextLine: NormalizedTranscriptLine, lastIncluded: NormalizedTranscriptLine): string => {
    const remaining = selectedLines.length - returnedCount;
    const nextFrom = Math.floor(nextLine.from);
    const nextFromClock = formatClockRangePart(nextFrom, withHours);
    const toClock = formatClockRangePart(to, withHours);
    const lastClock = formatClockRangePart(lastIncluded.from, withHours);
    const videoArg = range.video ? `, video=${JSON.stringify(range.video)}` : "";
    const keywordArg = hasKeywordFilter ? `, keyword=${JSON.stringify(keywordLabel)}` : "";
    return `[已按字幕行边界截断：本段返回前 ${returnedCount}/${selectedLines.length} 条（至 ${lastClock}），剩余 ${remaining} 条未返回。如需续读，请调用 ${READ_TRANSCRIPT_RANGE_TOOL_NAME} 传入 from=${formatSecondsCompact(nextFrom)}（${nextFromClock}）, to=${formatSecondsCompact(to)}（${toClock}）${videoArg}${keywordArg}。]`;
  };

  const kept: string[] = [];
  let bodyLength = header.length;

  for (let i = 0; i < renderedBlocks.length; i += 1) {
    const lineText = renderedBlocks[i]!;
    const nextLength = bodyLength + 1 + lineText.length;
    const nextLine = selectedLines[i + 1];
    if (!nextLine) {
      if (nextLength <= maxChars) {
        kept.push(lineText);
        bodyLength = nextLength;
      }
      break;
    }
    const footer = buildFooter(i + 1, nextLine, selectedLines[i]!);
    if (nextLength + 1 + footer.length <= maxChars) {
      kept.push(lineText);
      bodyLength = nextLength;
    } else {
      break;
    }
  }

  if (kept.length === 0) {
    const firstLine = selectedLines[0]!;
    const secondLine = selectedLines[1];
    const footer = secondLine
      ? buildFooter(1, secondLine, firstLine)
      : `[单条字幕超出长度上限，已截断展示。]`;
    const budgetForLine = Math.max(24, maxChars - header.length - footer.length - 2);
    const rawFirst = formattedLines[0]!;
    const clippedFirst = rawFirst.length > budgetForLine ? `${rawFirst.slice(0, budgetForLine - 1)}…` : rawFirst;
    return {
      from,
      to,
      rangeLabel,
      totalMatched: selectedLines.length,
      returnedCount: 1,
      truncated: true,
      ...(secondLine ? { nextFrom: Math.floor(secondLine.from) } : {}),
      ...keywordMeta,
      content: `${header}\n${clippedFirst}\n${footer}`
    };
  }

  const returnedCount = kept.length;
  const nextLine = selectedLines[returnedCount];
  if (!nextLine) {
    return {
      from,
      to,
      rangeLabel,
      totalMatched: selectedLines.length,
      returnedCount,
      truncated: false,
      ...keywordMeta,
      content: `${header}\n${kept.join("\n")}`
    };
  }

  const lastIncluded = selectedLines[returnedCount - 1]!;
  const footer = buildFooter(returnedCount, nextLine, lastIncluded);
  return {
    from,
    to,
    rangeLabel,
    totalMatched: selectedLines.length,
    returnedCount,
    truncated: true,
    nextFrom: Math.floor(nextLine.from),
    ...keywordMeta,
    content: `${header}\n${kept.join("\n")}\n${footer}`
  };
}

const BATCH_NOT_TRUNCATED_SUFFIX = "\n[本段未截断]";

function clampBatchSegment(result: ReadTranscriptRangeResult, budget: number): { content: string; truncated: boolean } {
  const safeBudget = Math.max(120, Math.floor(budget));
  if (!result.truncated && result.content.length + BATCH_NOT_TRUNCATED_SUFFIX.length <= safeBudget) {
    return { content: `${result.content}${BATCH_NOT_TRUNCATED_SUFFIX}`, truncated: false };
  }
  if (result.content.length <= safeBudget) {
    return { content: result.content, truncated: result.truncated };
  }
  const fallbackFooter = "\n[已截断：本段超出批量预算上限，请缩小区间或单独调用 read_transcript_range。]";
  const maxBody = Math.max(24, safeBudget - fallbackFooter.length);
  const clipped = result.content.slice(0, maxBody);
  const lastNewline = clipped.lastIndexOf("\n");
  const safeBody = lastNewline >= Math.floor(maxBody * 0.5) ? clipped.slice(0, lastNewline) : clipped;
  return { content: `${safeBody}${fallbackFooter}`, truncated: true };
}

export function createTranscriptRangeReader(
  body: readonly SubtitleBodyItem[],
  options: ReadTranscriptRangeOptions = {}
): ReadTranscriptRangeFn {
  const snapshot = Array.isArray(body) ? body : [];
  return (range, callOptions) =>
    readTranscriptRangeFromBody(snapshot, range, {
      ...options,
      ...(callOptions?.maxChars !== undefined ? { maxChars: callOptions.maxChars } : {})
    });
}

export function createReadTranscriptRangeToolDescriptor<TStatus = TranscriptRangeToolStatus>(
  readTranscriptRange: ReadTranscriptRangeFn,
  options: { maxCalls?: number } = {}
): ToolDescriptor<TStatus> {
  const maxCalls = Math.max(
    1,
    Math.floor(Number(options.maxCalls ?? MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN)) || MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN
  );
  let callsUsed = 0;

  return {
    name: READ_TRANSCRIPT_RANGE_TOOL_NAME,
    definition: READ_TRANSCRIPT_RANGE_TOOL,
    unavailableActionLabel: "精读逐字稿",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<TStatus>) {
      if (callsUsed >= maxCalls) {
        return {
          content: `本轮区间逐字稿精读次数已达上限（${maxCalls} 次），请基于已读取的逐字稿内容作答。`
        };
      }
      let parsed: ParsedTranscriptRangeRequest;
      try {
        parsed = validateTranscriptRangeRequest(ctx.parsedArgs);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          content: `读取区间逐字稿参数无效：${message}`
        };
      }
      const singleRange = parsed.isBatch ? undefined : parsed.ranges[0];
      if (!parsed.isBatch && !singleRange) {
        return { content: "读取区间逐字稿参数无效：缺少区间信息" };
      }
      const queryFrom = Math.min(...parsed.ranges.map((item) => item.from));
      const queryTo = Math.max(...parsed.ranges.map((item) => item.to));
      const rangeLabels = parsed.ranges.map((item) => formatTranscriptRangeLabel(item.from, item.to));
      const baseRangeQuery = rangeLabels.join("、");
      const keywordSuffix = parsed.keyword ? ` · 「${parsed.keyword}」` : "";
      const query = `${parsed.video ? `${parsed.video} · ` : ""}${baseRangeQuery}${keywordSuffix}`;
      callsUsed += 1;
      ctx.emitStatus({
        tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
        status: "searching",
        query,
        callId: ctx.call.id,
        from: queryFrom,
        to: queryTo
      } as TStatus);
      try {
        let doneFields: {
          query: string;
          from: number;
          to: number;
          resultCount: number;
          truncated: boolean;
        };
        let finalContent: string;
        if (singleRange) {
          const result = await readTranscriptRange({
            from: singleRange.from,
            to: singleRange.to,
            ...(parsed.video ? { video: parsed.video } : {}),
            ...(parsed.keyword ? { keyword: parsed.keyword } : {})
          });
          const doneRangeLabel = result.rangeLabel || baseRangeQuery;
          doneFields = {
            query: `${parsed.video ? `${parsed.video} · ` : ""}${doneRangeLabel}${keywordSuffix}`,
            from: result.from,
            to: result.to,
            resultCount: result.returnedCount,
            truncated: result.truncated
          };
          finalContent = result.content;
        } else {
          const separator = "\n\n";
          const separatorOverhead = Math.max(0, parsed.ranges.length - 1) * separator.length;
          const perRangeBudget = Math.floor((TRANSCRIPT_RANGE_MAX_CHARS - separatorOverhead) / parsed.ranges.length);
          const subMaxChars = Math.max(120, perRangeBudget - BATCH_NOT_TRUNCATED_SUFFIX.length);
          const segments: string[] = [];
          const doneLabels: string[] = [];
          let totalReturned = 0;
          let anyTruncated = false;

          for (const item of parsed.ranges) {
            const result = await readTranscriptRange(
              {
                from: item.from,
                to: item.to,
                ...(parsed.video ? { video: parsed.video } : {}),
                ...(parsed.keyword ? { keyword: parsed.keyword } : {})
              },
              { maxChars: subMaxChars }
            );
            const clamped = clampBatchSegment(result, perRangeBudget);
            segments.push(clamped.content);
            doneLabels.push(result.rangeLabel || formatTranscriptRangeLabel(item.from, item.to));
            totalReturned += result.returnedCount;
            anyTruncated = anyTruncated || clamped.truncated;
          }

          const joined = segments.join(separator);
          finalContent =
            joined.length <= TRANSCRIPT_RANGE_MAX_CHARS
              ? joined
              : `${joined.slice(0, TRANSCRIPT_RANGE_MAX_CHARS - 1)}…`;
          doneFields = {
            query: `${parsed.video ? `${parsed.video} · ` : ""}${doneLabels.join("、")}${keywordSuffix}`,
            from: queryFrom,
            to: queryTo,
            resultCount: totalReturned,
            truncated: anyTruncated
          };
        }
        ctx.emitStatus({
          tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
          status: "done",
          callId: ctx.call.id,
          ...doneFields
        } as TStatus);
        return { content: finalContent };
      } catch (error) {
        ctx.emitStatus({
          tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
          status: "failed",
          query,
          callId: ctx.call.id,
          from: queryFrom,
          to: queryTo
        } as TStatus);
        throw error;
      }
    }
  };
}
