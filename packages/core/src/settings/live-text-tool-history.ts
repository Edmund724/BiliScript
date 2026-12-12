import {
  isConversationId,
  parseConversationId,
  type ConversationId
} from "../shared/brand.js";

export type LiveTextToolSource = "gemini" | "moss";
export type LiveTextToolStatus = "running" | "completed" | "failed";

export interface LiveTextToolVideo {
  bvid: string;
  cid: string;
  pageIndex: number;
  pageTitle?: string;
  title: string;
  url: string;
}

export interface LiveTextToolRecordBase {
  callId: string;
  source: LiveTextToolSource;
  objective: string;
  summary: string;
  markdown: string;
  startedAt: number;
  video?: LiveTextToolVideo;
}

export interface RunningLiveTextToolRecord extends LiveTextToolRecordBase {
  status: "running";
}

export interface CompletedLiveTextToolRecord extends LiveTextToolRecordBase {
  status: "completed";
  endedAt: number;
  durationMs?: number;
}

export interface FailedLiveTextToolRecord extends LiveTextToolRecordBase {
  status: "failed";
  endedAt: number;
  durationMs?: number;
  error: string;
}

export type SettledLiveTextToolRecord =
  | CompletedLiveTextToolRecord
  | FailedLiveTextToolRecord;

export type LiveTextToolRecord =
  | RunningLiveTextToolRecord
  | SettledLiveTextToolRecord;

export const LIVE_TEXT_TOOL_HISTORY_KIND = "live-text-tool" as const;
export const MAX_LIVE_TEXT_TOOL_RECORDS_PER_VIDEO = 20;
export const LIVE_TEXT_TOOL_TEXT_LIMITS = {
  objective: 1000,
  summary: 500,
  markdown: 12000,
  error: 500,
  title: 200
} as const;

export interface LiveTextToolHistoryEntry {
  id: ConversationId;
  kind: typeof LIVE_TEXT_TOOL_HISTORY_KIND;
  title: string;
  contextKey: string;
  contextTitle: string;
  contextUrl: string;
  isVideoContext: true;
  createdAt: number;
  updatedAt: number;
  contextRef: LiveTextToolVideo;
  messages: [];
  records: SettledLiveTextToolRecord[];
  [key: string]: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectValue(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function stringValue(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function timestamp(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function truncateLiveTextToolText(value: unknown, maxChars: number): string {
  const text = stringValue(value).trim();
  const chars = Array.from(text);
  return chars.length > maxChars
    ? `${chars.slice(0, Math.max(0, maxChars - 1)).join("").trimEnd()}…`
    : text;
}

export function normalizeLiveTextToolVideo(value: unknown): LiveTextToolVideo | null {
  const raw = objectValue(value);
  const bvid = stringValue(raw.bvid).trim();
  const cid = stringValue(raw.cid).trim();
  if (!bvid || !cid) return null;
  const pageIndex = Number(raw.pageIndex);
  const pageTitle = truncateLiveTextToolText(raw.pageTitle, LIVE_TEXT_TOOL_TEXT_LIMITS.title);
  return {
    bvid: truncateLiveTextToolText(bvid, 32),
    cid: truncateLiveTextToolText(cid, 64),
    pageIndex: Number.isFinite(pageIndex) && pageIndex > 0 ? Math.floor(pageIndex) : 1,
    ...(pageTitle ? { pageTitle } : {}),
    title: truncateLiveTextToolText(raw.title, LIVE_TEXT_TOOL_TEXT_LIMITS.title) || bvid,
    url: truncateLiveTextToolText(raw.url, 2000)
  };
}

export function normalizeLiveTextToolRecord(value: unknown): SettledLiveTextToolRecord | null {
  const raw = objectValue(value);
  const callId = stringValue(raw.callId).trim();
  const source: LiveTextToolSource | null =
    raw.source === "gemini" || raw.source === "moss" ? raw.source : null;
  const status = raw.status === "completed" || raw.status === "failed" ? raw.status : null;
  if (!callId || !source || !status) return null;
  const startedAt = timestamp(raw.startedAt, 0);
  const endedAt = Math.max(startedAt, timestamp(raw.endedAt, startedAt));
  const video = normalizeLiveTextToolVideo(raw.video);
  const base = {
    callId: truncateLiveTextToolText(callId, 200),
    source,
    objective: truncateLiveTextToolText(raw.objective, LIVE_TEXT_TOOL_TEXT_LIMITS.objective) || "伴看文本分析",
    summary: truncateLiveTextToolText(raw.summary, LIVE_TEXT_TOOL_TEXT_LIMITS.summary),
    markdown: truncateLiveTextToolText(raw.markdown, LIVE_TEXT_TOOL_TEXT_LIMITS.markdown),
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    ...(video ? { video } : {})
  };
  if (status === "failed") {
    return {
      ...base,
      status: "failed",
      error: truncateLiveTextToolText(raw.error, LIVE_TEXT_TOOL_TEXT_LIMITS.error) || "伴看文本模型调用失败"
    };
  }
  return {
    ...base,
    status: "completed"
  };
}

function isLiveTextToolVideo(value: unknown): value is LiveTextToolVideo {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.bvid === "string" &&
    value.bvid.trim().length > 0 &&
    typeof value.cid === "string" &&
    value.cid.trim().length > 0 &&
    typeof value.pageIndex === "number" &&
    Number.isFinite(value.pageIndex) &&
    value.pageIndex > 0 &&
    (value.pageTitle === undefined || typeof value.pageTitle === "string") &&
    typeof value.title === "string" &&
    typeof value.url === "string"
  );
}

function isSettledLiveTextToolRecord(value: unknown): value is SettledLiveTextToolRecord {
  if (!isPlainRecord(value)) return false;
  const hasBase =
    typeof value.callId === "string" &&
    value.callId.trim().length > 0 &&
    (value.source === "gemini" || value.source === "moss") &&
    typeof value.objective === "string" &&
    typeof value.summary === "string" &&
    typeof value.markdown === "string" &&
    typeof value.startedAt === "number" &&
    Number.isFinite(value.startedAt) &&
    typeof value.endedAt === "number" &&
    Number.isFinite(value.endedAt) &&
    (value.durationMs === undefined || (typeof value.durationMs === "number" && Number.isFinite(value.durationMs))) &&
    (value.video === undefined || isLiveTextToolVideo(value.video));
  if (!hasBase) return false;
  if (value.status === "completed") {
    return value.error === undefined;
  }
  if (value.status === "failed") {
    return typeof value.error === "string";
  }
  return false;
}

export function hasLiveTextToolHistoryKind(value: unknown): boolean {
  return isPlainRecord(value) && value.kind === LIVE_TEXT_TOOL_HISTORY_KIND;
}

export function isLiveTextToolHistoryEntry(value: unknown): value is LiveTextToolHistoryEntry {
  if (!isPlainRecord(value)) return false;
  return (
    value.kind === LIVE_TEXT_TOOL_HISTORY_KIND &&
    isConversationId(value.id) &&
    typeof value.title === "string" &&
    typeof value.contextKey === "string" &&
    typeof value.contextTitle === "string" &&
    typeof value.contextUrl === "string" &&
    value.isVideoContext === true &&
    typeof value.createdAt === "number" &&
    Number.isFinite(value.createdAt) &&
    typeof value.updatedAt === "number" &&
    Number.isFinite(value.updatedAt) &&
    isLiveTextToolVideo(value.contextRef) &&
    Array.isArray(value.messages) &&
    value.messages.length === 0 &&
    Array.isArray(value.records) &&
    value.records.every(isSettledLiveTextToolRecord)
  );
}

export function normalizeLiveTextToolHistoryEntry(value: unknown): LiveTextToolHistoryEntry | null {
  if (!hasLiveTextToolHistoryKind(value)) return null;
  const raw = objectValue(value);
  const ref = objectValue(raw.contextRef);
  const video = normalizeLiveTextToolVideo({
    ...ref,
    title: raw.contextTitle || ref.title || raw.title,
    url: ref.url || raw.contextUrl
  });
  if (!video || !Array.isArray(raw.records)) return null;

  const byCallId = new Map<string, SettledLiveTextToolRecord>();
  const normalized = raw.records
    .map(normalizeLiveTextToolRecord)
    .filter((record): record is SettledLiveTextToolRecord => Boolean(record))
    .sort((a, b) => (a.endedAt || a.startedAt) - (b.endedAt || b.startedAt));
  for (const record of normalized) byCallId.set(record.callId, record);
  const records = [...byCallId.values()]
    .sort((a, b) => (b.endedAt || b.startedAt) - (a.endedAt || a.startedAt))
    .slice(0, MAX_LIVE_TEXT_TOOL_RECORDS_PER_VIDEO)
    .map((record) => {
      const { video: _video, ...persisted } = record;
      return persisted;
    });
  if (!records.length) return null;

  const oldest = records[records.length - 1];
  const latest = records[0];
  if (!oldest || !latest) return null;
  const id = parseConversationId(`live:${video.bvid}:${video.cid}`);
  if (!id) return null;
  return {
    id,
    kind: LIVE_TEXT_TOOL_HISTORY_KIND,
    title: video.title,
    contextKey: `video:${video.bvid}|${video.cid}`,
    contextTitle: video.title,
    contextUrl: video.url,
    isVideoContext: true,
    createdAt: timestamp(raw.createdAt, oldest.startedAt),
    updatedAt: timestamp(raw.updatedAt, latest.endedAt || latest.startedAt),
    contextRef: { ...video },
    messages: [],
    records
  };
}

export function upsertLiveTextToolHistoryEntry(
  entries: unknown[],
  value: LiveTextToolRecord
): unknown[] {
  const record = normalizeLiveTextToolRecord(value);
  if (!record?.video) return entries;
  const id = `live:${record.video.bvid}:${record.video.cid}`;
  const existing = entries.find(
    (item) => isPlainRecord(item) && item.kind === LIVE_TEXT_TOOL_HISTORY_KIND && item.id === id
  );
  const current = existing ? normalizeLiveTextToolHistoryEntry(existing) : null;
  const next = normalizeLiveTextToolHistoryEntry({
    ...(current || {}),
    id,
    kind: LIVE_TEXT_TOOL_HISTORY_KIND,
    title: record.video.title,
    contextTitle: record.video.title,
    contextUrl: record.video.url,
    contextRef: record.video,
    createdAt: current?.createdAt || record.startedAt,
    updatedAt: record.endedAt || record.startedAt,
    messages: [],
    records: [record, ...(current?.records || []).filter((item) => item.callId !== record.callId)]
  });
  if (!next) return entries;
  return [next, ...entries.filter((item) => item !== existing)];
}
