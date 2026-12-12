import { formatClock, parseClock, shouldUseHoursForRange } from "@biliscript/core/shared/clock-text";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ToolDescriptor, ToolExecutionContext } from "@biliscript/core/ai/tool-registry";

export const READ_TRANSCRIPT_RANGE_TOOL_NAME = "read_transcript_range";
export const MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN = 2;
export const TRANSCRIPT_RANGE_MAX_CHARS = 6000;

export const READ_TRANSCRIPT_RANGE_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: READ_TRANSCRIPT_RANGE_TOOL_NAME,
    description:
      "按时间区间 [from, to] 精读当前视频或指定目标视频的原始逐字稿。当上下文或长视频混合召回滑窗遗漏局部细节（如密集公式推导、代码参数、具体数值或原话核对），或需精读跨视频/分P逐字稿时调用；支持非负秒数或 mm:ss / hh:mm:ss 时间格式。单轮最多调用 2 次；若返回内容因长度受限按字幕行边界截断，可按提示的续读区间继续调用。",
    parameters: {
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
        },
        video: {
          type: "string",
          description:
            "可选目标视频标识（如 BV 号、YouTube 视频 ID/链接、bvid:cid、tab:id 或 B 站分 P 如 P2）；留空表示当前主视频"
        }
      },
      required: ["from", "to"]
    }
  }
};

export interface ParsedTranscriptRangeArgs {
  from: number;
  to: number;
  video?: string;
}

export interface ReadTranscriptRangeResult {
  from: number;
  to: number;
  rangeLabel: string;
  totalMatched: number;
  returnedCount: number;
  truncated: boolean;
  nextFrom?: number;
  content: string;
}

export type ReadTranscriptRangeFn = (
  range: ParsedTranscriptRangeArgs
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

export function parseTranscriptRangeArgs(rawArguments: string): ParsedTranscriptRangeArgs {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(rawArguments ?? ""));
  } catch {
    throw new Error("逐字稿区间精读参数必须是合法 JSON 对象");
  }
  if (!isPlainRecord(parsed)) {
    throw new Error("逐字稿区间精读参数必须是合法 JSON 对象");
  }
  const from = parseTranscriptRangeTime(parsed.from);
  if (from === null) {
    throw new Error("from 必须是非负秒数或 mm:ss / hh:mm:ss 时间格式");
  }
  const to = parseTranscriptRangeTime(parsed.to);
  if (to === null) {
    throw new Error("to 必须是非负秒数或 mm:ss / hh:mm:ss 时间格式");
  }
  if (to < from) {
    throw new Error("to 不能小于 from");
  }
  const rawVideo = typeof parsed.video === "string" ? parsed.video.trim() : "";
  return { from, to, ...(rawVideo ? { video: rawVideo } : {}) };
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
  options: { maxChars?: number; videoLabel?: string } = {}
): ReadTranscriptRangeResult {
  const from = Math.max(0, range.from);
  const to = Math.max(from, range.to);
  const rangeLabel = formatTranscriptRangeLabel(from, to);
  const videoLabel = String(options.videoLabel ?? "").trim();
  const subjectLabel = videoLabel ? `视频「${videoLabel}」` : "当前视频";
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
      content: `区间 ${rangeLabel} 内暂无字幕内容（${subjectLabel}可用字幕范围为 ${availableLabel}）。`
    };
  }

  const lastMatched = matched[matched.length - 1]!;
  const withHours = shouldUseHoursForRange(from, Math.max(to, lastMatched.to));
  const formattedLines = matched.map(
    (line) => `[${formatClockRangePart(line.from, withHours)}] ${line.content}`
  );
  const header = `${subjectLabel}逐字稿（区间 ${rangeLabel}，共命中 ${matched.length} 条字幕）：`;

  const fullCandidate = `${header}\n${formattedLines.join("\n")}`;
  if (fullCandidate.length <= maxChars) {
    return {
      from,
      to,
      rangeLabel,
      totalMatched: matched.length,
      returnedCount: matched.length,
      truncated: false,
      content: fullCandidate
    };
  }

  const buildFooter = (returnedCount: number, nextLine: NormalizedTranscriptLine, lastIncluded: NormalizedTranscriptLine): string => {
    const remaining = matched.length - returnedCount;
    const nextFrom = Math.floor(nextLine.from);
    const nextFromClock = formatClockRangePart(nextFrom, withHours);
    const toClock = formatClockRangePart(to, withHours);
    const lastClock = formatClockRangePart(lastIncluded.from, withHours);
    const videoArg = range.video ? `, video="${range.video}"` : "";
    return `[已按字幕行边界截断：本段返回前 ${returnedCount}/${matched.length} 条（至 ${lastClock}），剩余 ${remaining} 条未返回。如需续读，请调用 ${READ_TRANSCRIPT_RANGE_TOOL_NAME} 传入 from=${formatSecondsCompact(nextFrom)}（${nextFromClock}）, to=${formatSecondsCompact(to)}（${toClock}）${videoArg}。]`;
  };

  const kept: string[] = [];
  let bodyLength = header.length;

  for (let i = 0; i < formattedLines.length; i += 1) {
    const lineText = formattedLines[i]!;
    const nextLength = bodyLength + 1 + lineText.length;
    const nextLine = matched[i + 1];
    if (!nextLine) {
      if (nextLength <= maxChars) {
        kept.push(lineText);
        bodyLength = nextLength;
      }
      break;
    }
    const footer = buildFooter(i + 1, nextLine, matched[i]!);
    if (nextLength + 1 + footer.length <= maxChars) {
      kept.push(lineText);
      bodyLength = nextLength;
    } else {
      break;
    }
  }

  if (kept.length === 0) {
    const firstLine = matched[0]!;
    const secondLine = matched[1];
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
      totalMatched: matched.length,
      returnedCount: 1,
      truncated: true,
      ...(secondLine ? { nextFrom: Math.floor(secondLine.from) } : {}),
      content: `${header}\n${clippedFirst}\n${footer}`
    };
  }

  const returnedCount = kept.length;
  const nextLine = matched[returnedCount];
  if (!nextLine) {
    return {
      from,
      to,
      rangeLabel,
      totalMatched: matched.length,
      returnedCount,
      truncated: false,
      content: `${header}\n${kept.join("\n")}`
    };
  }

  const lastIncluded = matched[returnedCount - 1]!;
  const footer = buildFooter(returnedCount, nextLine, lastIncluded);
  return {
    from,
    to,
    rangeLabel,
    totalMatched: matched.length,
    returnedCount,
    truncated: true,
    nextFrom: Math.floor(nextLine.from),
    content: `${header}\n${kept.join("\n")}\n${footer}`
  };
}

export function createTranscriptRangeReader(
  body: readonly SubtitleBodyItem[],
  options: { maxChars?: number } = {}
): ReadTranscriptRangeFn {
  const snapshot = Array.isArray(body) ? body : [];
  return (range) => readTranscriptRangeFromBody(snapshot, range, options);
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
      let parsed: ParsedTranscriptRangeArgs;
      try {
        parsed = parseTranscriptRangeArgs(ctx.rawArguments);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          content: `读取区间逐字稿参数无效：${message}`
        };
      }
      const baseRangeQuery = formatTranscriptRangeLabel(parsed.from, parsed.to);
      const query = parsed.video ? `${parsed.video} · ${baseRangeQuery}` : baseRangeQuery;
      callsUsed += 1;
      ctx.emitStatus({
        tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
        status: "searching",
        query,
        callId: ctx.call.id,
        from: parsed.from,
        to: parsed.to
      } as TStatus);
      try {
        const result = await readTranscriptRange(parsed);
        const doneRangeLabel = result.rangeLabel || baseRangeQuery;
        const doneQuery = parsed.video ? `${parsed.video} · ${doneRangeLabel}` : doneRangeLabel;
        ctx.emitStatus({
          tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
          status: "done",
          query: doneQuery,
          callId: ctx.call.id,
          from: result.from,
          to: result.to,
          resultCount: result.returnedCount,
          truncated: result.truncated
        } as TStatus);
        return { content: result.content };
      } catch (error) {
        ctx.emitStatus({
          tool: READ_TRANSCRIPT_RANGE_TOOL_NAME,
          status: "failed",
          query,
          callId: ctx.call.id,
          from: parsed.from,
          to: parsed.to
        } as TStatus);
        throw error;
      }
    }
  };
}
