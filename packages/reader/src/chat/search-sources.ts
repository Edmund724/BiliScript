import { formatClock, parseClock, shouldUseHoursForRange } from "@biliscript/core/shared/clock-text";
import {
  extractExternalUrlDisplayDomain,
  parsePersistedExternalUrlReceipt,
  type ExternalUrlFetchVia
} from "@biliscript/core/shared/external-content";
import type { ChatMessage } from "@biliscript/core/ai/types";
import { isBrowserToolName, parseBrowserReceipt, type BrowserSource } from "@biliscript/core/ai/browser-receipt";
import type { ChatSearchSource } from "@biliscript/core/ai/chat-protocol";
import type { ChatSessionMessage } from "./chat-state.js";

export type { ChatSearchSource };

export const SEARCH_PREVIEW_MAX_CHARS = 200;

function salvageTopLevelObjects(content: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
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
    } else if (ch === "{") {
      if (depth === 0) {
        start = i;
      }
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        objects.push(content.slice(start, i + 1));
        start = -1;
      }
      if (depth < 0) {
        depth = 0;
      }
    }
  }
  return objects;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeSourceEntry(entry: unknown): ChatSearchSource | null {
  if (!isPlainRecord(entry)) {
    return null;
  }
  return {
    title: String(entry.title ?? ""),
    url: String(entry.url ?? ""),
    snippet: String(entry.snippet ?? "")
  };
}

export function parseToolSourceArray(content: unknown): ChatSearchSource[] {
  const text = String(content || "").trim();
  if (!text) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map(normalizeSourceEntry).filter((item): item is ChatSearchSource => item !== null);
  } catch {
  }
  return salvageTopLevelObjects(text)
    .map((objectText) => {
      try {
        const parsedObj: unknown = JSON.parse(objectText);
        return normalizeSourceEntry(parsedObj);
      } catch {
        return null;
      }
    })
    .filter((item): item is ChatSearchSource => item !== null);
}

function parseJsonObject(argumentsText: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(String(argumentsText || "{}"));
    if (isPlainRecord(parsed)) {
      return parsed;
    }
  } catch {
  }
  return {};
}

function parseQueryFromArguments(argumentsText: unknown): string {
  const parsed = parseJsonObject(argumentsText);
  return typeof parsed.query === "string" ? parsed.query : "";
}

function formatHistoryClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function parseFrameDetailFromArguments(argumentsText: unknown): string {
  const parsed = parseJsonObject(argumentsText);
  const times = Array.isArray(parsed.times)
    ? parsed.times.filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t >= 0)
    : [];
  const span =
    typeof parsed.span_seconds === "number" && Number.isFinite(parsed.span_seconds) && parsed.span_seconds > 0
      ? parsed.span_seconds
      : typeof parsed.spanSeconds === "number" && Number.isFinite(parsed.spanSeconds) && parsed.spanSeconds > 0
        ? parsed.spanSeconds
        : 0;
  if (times.length > 3) {
    return `${times.slice(0, 2).map(formatHistoryClock).join("、")} 等 ${times.length} 处`;
  }
  if (times.length >= 2) {
    return times.map(formatHistoryClock).join("、");
  }
  if (times.length === 1 && times[0] !== undefined) {
    const single = formatHistoryClock(times[0]);
    return span > 0 ? `${single} (±${Number.isInteger(span) ? span : Number(span.toFixed(1))}s)` : single;
  }
  const singleRaw =
    typeof parsed.timestamp_seconds === "number"
      ? parsed.timestamp_seconds
      : typeof parsed.targetTime === "number"
        ? parsed.targetTime
        : typeof parsed.seconds === "number"
          ? parsed.seconds
          : undefined;
  if (typeof singleRaw === "number" && Number.isFinite(singleRaw) && singleRaw >= 0) {
    const single = formatHistoryClock(singleRaw);
    return span > 0 ? `${single} (±${Number.isInteger(span) ? span : Number(span.toFixed(1))}s)` : `${single} 附近`;
  }
  return "";
}

function parseHistoryRangeSeconds(value: unknown): number | null {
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
    const num = Number(trimmed);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  return parseClock(trimmed);
}

function parseTranscriptRangeDetailFromArguments(argumentsText: unknown): string {
  const parsed = parseJsonObject(argumentsText);
  const from = parseHistoryRangeSeconds(parsed.from);
  const to = parseHistoryRangeSeconds(parsed.to);
  if (from !== null && to !== null && to >= from) {
    const withHours = shouldUseHoursForRange(from, to);
    const fmt = (sec: number) => {
      const text = formatClock(sec, { hours: withHours ? "always" : "never" });
      if (!withHours && text.includes(":")) {
        const [mm = "0", ss = "00"] = text.split(":");
        return `${mm.padStart(2, "0")}:${ss}`;
      }
      return text;
    };
    return `${fmt(from)}–${fmt(to)}`;
  }
  return "";
}

function parseExternalUrlCallMeta(argumentsText: unknown): { url: string; domain: string; detail: string } {
  const parsed = parseJsonObject(argumentsText);
  const url = typeof parsed.url === "string" ? parsed.url.trim() : "";
  const domain = extractExternalUrlDisplayDomain(url);
  const path = typeof parsed.path === "string" ? parsed.path.trim() : "";
  const detail = domain && path ? `${domain}/${path}` : domain || url;
  return { url, domain, detail };
}

export type HistoryTimelineStep =
  | { kind: "thinking"; text: string }
  | { kind: "web_search"; queries: string[]; resultCounts: number[]; sources: ChatSearchSource[] }
  | { kind: "capture_video_frame_at_time"; detail: string; count: number }
  | { kind: "read_subtitles"; detail: string; resultCount?: number }
  | { kind: "read_transcript_range"; detail: string; resultCount?: number }
  | {
      kind: "read_external_url";
      detail: string;
      url: string;
      domain: string;
      title?: string;
      via?: ExternalUrlFetchVia;
      sources: ChatSearchSource[];
    }
  | { kind: "custom_tool"; label: string; detail: string; result?: string };

export interface HistorySearchTurn {
  assistantIndex: number;
  queries: string[];
  resultCounts: number[];
  sources: ChatSearchSource[];
  browserSources?: BrowserSource[];
  timeline?: HistoryTimelineStep[];
}

interface PendingSearchCallRef {
  step: Extract<HistoryTimelineStep, { kind: "web_search" }>;
  queryIndex: number;
  resolved: boolean;
}

interface PendingExternalUrlCallRef {
  step: Extract<HistoryTimelineStep, { kind: "read_external_url" }>;
  resolved: boolean;
}

interface PendingTurnState {
  queries: string[];
  resultCounts: number[];
  sources: ChatSearchSource[];
  timeline: HistoryTimelineStep[];
  searchCallsById: Map<string, PendingSearchCallRef>;
  pendingSearchCalls: PendingSearchCallRef[];
  externalUrlCallsById: Map<string, PendingExternalUrlCallRef>;
  pendingExternalUrlCalls: PendingExternalUrlCallRef[];
  browserCalls: Map<string, Extract<HistoryTimelineStep, { kind: "custom_tool" }>>;
  browserSources: BrowserSource[];
}

function getOrAppendSearchTimelineStep(
  pending: PendingTurnState
): Extract<HistoryTimelineStep, { kind: "web_search" }> {
  const last = pending.timeline[pending.timeline.length - 1];
  if (last && last.kind === "web_search") {
    return last;
  }
  const created: Extract<HistoryTimelineStep, { kind: "web_search" }> = {
    kind: "web_search",
    queries: [],
    resultCounts: [],
    sources: []
  };
  pending.timeline.push(created);
  return created;
}

export function collectHistorySearchTurns(
  history: readonly ChatSessionMessage[] | readonly ChatMessage[]
): HistorySearchTurn[] {
  const turns: HistorySearchTurn[] = [];
  let pending: PendingTurnState | null = null;

  history.forEach((message, index) => {
    if (message.role === "user") {
      pending = null;
      return;
    }
    if (message.role === "tool") {
      if (!pending) {
        return;
      }
      const callId = typeof message.tool_call_id === "string" ? message.tool_call_id : "";
      const browserStep = pending.browserCalls.get(callId);
      if (browserStep) {
        pending.browserCalls.delete(callId);
        const receipt = parseBrowserReceipt(message.content);
        if (receipt) {
          const fields = receipt.label.split(" · ");
          browserStep.label = fields.shift() || "浏览网页";
          browserStep.result = fields.pop() || "已完成";
          browserStep.detail = fields.join(" · ");
          if (receipt.source) pending.browserSources.push(receipt.source);
        }
        return;
      }
      let extRef: PendingExternalUrlCallRef | undefined = callId
        ? pending.externalUrlCallsById.get(callId)
        : undefined;
      let ref: PendingSearchCallRef | undefined = callId ? pending.searchCallsById.get(callId) : undefined;
      if (!ref && !extRef && !callId) {
        ref = pending.pendingSearchCalls.find((candidate) => !candidate.resolved);
        if (!ref) {
          extRef = pending.pendingExternalUrlCalls.find((candidate) => !candidate.resolved);
        }
      }
      if (extRef && !extRef.resolved) {
        extRef.resolved = true;
        const receipt = parsePersistedExternalUrlReceipt(message.content, extRef.step.url);
        if (receipt) {
          extRef.step.url = receipt.url;
          extRef.step.domain = receipt.domain;
          extRef.step.title = receipt.title;
          extRef.step.detail = receipt.title || receipt.domain || extRef.step.detail;
          if (receipt.via) {
            extRef.step.via = receipt.via;
          }
          const source: ChatSearchSource = {
            title: receipt.title,
            url: receipt.url,
            snippet: receipt.snippet
          };
          extRef.step.sources.push(source);
          pending.sources.push(source);
        }
        return;
      }
      if (ref && !ref.resolved) {
        ref.resolved = true;
        const sources = parseToolSourceArray(message.content);
        pending.resultCounts.push(sources.length);
        pending.sources.push(...sources);
        ref.step.resultCounts[ref.queryIndex] = sources.length;
        ref.step.sources.push(...sources);
      } else if (!callId && pending.queries.length > pending.resultCounts.length) {
        const sources = parseToolSourceArray(message.content);
        pending.resultCounts.push(sources.length);
        pending.sources.push(...sources);
      }
      return;
    }
    if (message.role !== "assistant") {
      return;
    }
    const toolCalls = message.tool_calls;
    if (Array.isArray(toolCalls) && toolCalls.length) {
      if (!pending) {
        pending = {
          queries: [],
          resultCounts: [],
          sources: [],
          timeline: [],
          browserCalls: new Map(),
          browserSources: [],
          searchCallsById: new Map(),
          pendingSearchCalls: [],
          externalUrlCallsById: new Map(),
          pendingExternalUrlCalls: []
        };
      }
      if (typeof message.thinking === "string" && message.thinking.trim()) {
        pending.timeline.push({ kind: "thinking", text: message.thinking });
      }
      for (const call of toolCalls) {
        const name = call.function.name;
        if (name === "web_search") {
          const query = parseQueryFromArguments(call.function.arguments);
          pending.queries.push(query);
          const step = getOrAppendSearchTimelineStep(pending);
          const queryIndex = step.queries.length;
          step.queries.push(query);
          step.resultCounts.push(0);
          const ref: PendingSearchCallRef = { step, queryIndex, resolved: false };
          if (call.id) {
            pending.searchCallsById.set(call.id, ref);
          }
          pending.pendingSearchCalls.push(ref);
        } else if (name === "capture_video_frame_at_time" || name === "capture_current_video_frame") {
          const detail = parseFrameDetailFromArguments(call.function.arguments);
          pending.timeline.push({
            kind: "capture_video_frame_at_time",
            detail,
            count: 0
          });
        } else if (name === "read_subtitles") {
          pending.timeline.push({
            kind: "read_subtitles",
            detail: parseQueryFromArguments(call.function.arguments)
          });
        } else if (name === "read_transcript_range") {
          pending.timeline.push({
            kind: "read_transcript_range",
            detail: parseTranscriptRangeDetailFromArguments(call.function.arguments)
          });
        } else if (name === "read_external_url") {
          const meta = parseExternalUrlCallMeta(call.function.arguments);
          const step: Extract<HistoryTimelineStep, { kind: "read_external_url" }> = {
            kind: "read_external_url",
            detail: meta.detail,
            url: meta.url,
            domain: meta.domain,
            sources: []
          };
          pending.timeline.push(step);
          const extRef: PendingExternalUrlCallRef = { step, resolved: false };
          if (call.id) {
            pending.externalUrlCallsById.set(call.id, extRef);
          }
          pending.pendingExternalUrlCalls.push(extRef);
        } else if (isBrowserToolName(name)) {
          const step = { kind: "custom_tool" as const, label: "浏览网页", detail: "", result: "失败" };
          pending.timeline.push(step);
          pending.browserCalls.set(call.id, step);
        } else if (name === "manage_video_notes") {
          const parsed = parseJsonObject(call.function.arguments);
          const action = typeof parsed.action === "string" ? parsed.action.trim() : "";
          const labels: Record<string, string> = {
            add_highlight: "写入高亮批注",
            read_draft: "读取笔记草稿",
            append_draft: "追加笔记草稿",
            replace_section: "更新草稿小节",
            replace_draft: "重写笔记草稿",
            export_note: "导出视频笔记"
          };
          const detail =
            typeof parsed.heading === "string" && parsed.heading.trim()
              ? `小节「${parsed.heading.trim()}」`
              : typeof parsed.text === "string" && parsed.text.trim()
                ? parsed.text.trim().slice(0, 28)
                : "";
          pending.timeline.push({ kind: "custom_tool", label: labels[action] || "管理视频笔记", detail });
        }
      }
      return;
    }
    if (pending && (pending.queries.length || pending.sources.length || pending.timeline.length)) {
      turns.push({
        assistantIndex: index,
        queries: pending.queries,
        resultCounts: pending.resultCounts,
        sources: pending.sources,
        ...(pending.browserSources.length ? { browserSources: pending.browserSources } : {}),
        timeline: pending.timeline
      });
      pending = null;
    }
  });
  return turns;
}
