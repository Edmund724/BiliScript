import { isRecord } from "../shared/record.js";
import { parseBvid } from "../shared/brand.js";
import { BILI_LOGIN_REQUIRED_ERROR } from "./collections-api.js";
import { resolveJsonTransport, type BiliJsonTransport } from "./gateway-core.js";

export const DEFAULT_WATCH_HISTORY_PAGE_SIZE = 20;
export const MAX_WATCH_HISTORY_PAGE_SIZE = 30;

const HISTORY_CURSOR_API = "https://api.bilibili.com/x/web-interface/history/cursor";
const MAX_EXTRA_EMPTY_PAGE_FETCHES = 2;
const INVALID_TITLES = new Set(["已失效视频", "稿件已失效"]);
const PGC_EP_ID_RE = /(?:^|[/?#&=_\-\s])ep([1-9]\d*)(?:$|[/?#&=_\-\s])/i;

export interface BiliWatchHistoryCursor {
  max: number;
  viewAt: number;
  business: string;
}

export interface BiliWatchHistoryItem {
  bvid: string;
  coverUrl?: string;
  aid?: number;
  epId?: number;
  cid?: number;
  business: "archive" | "pgc";
  title: string;
  author: string;
  authorMid?: number;
  durationSec: number;
  progressSec?: number;
  viewAt: number;
  partTitle?: string;
  input: string;
}

export interface BiliWatchHistoryQueryInput {
  max?: number;
  viewAt?: number;
  business?: string;
  pageSize?: number;
  keyword?: string;
}

export interface BiliWatchHistoryPage {
  items: BiliWatchHistoryItem[];
  hasMore: boolean;
  cursor: BiliWatchHistoryCursor | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function toRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function posInt(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined;
}

function nonNegInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function clampPageSize(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) {
    return DEFAULT_WATCH_HISTORY_PAGE_SIZE;
  }
  return Math.min(MAX_WATCH_HISTORY_PAGE_SIZE, Math.floor(num));
}

function extractEpIdFromUri(uri: unknown): number | undefined {
  const text = String(uri ?? "").trim();
  if (!text) return undefined;
  const matched = text.match(PGC_EP_ID_RE);
  return matched?.[1] ? posInt(matched[1]) : undefined;
}

function combinePgcTitle(rawTitle: string, showTitle: string): string {
  if (rawTitle && showTitle) {
    if (rawTitle.includes(showTitle)) return rawTitle;
    if (showTitle.includes(rawTitle)) return showTitle;
    return `${rawTitle} · ${showTitle}`;
  }
  return rawTitle || showTitle;
}

function unwrapHistoryResponse(raw: unknown): Record<string, unknown> {
  const payload = asRecord(raw);
  if (!payload) {
    throw new Error("获取观看历史失败：接口响应异常");
  }
  const code = Number(payload.code);
  if (code === -101) {
    throw new Error(BILI_LOGIN_REQUIRED_ERROR);
  }
  if (code !== 0) {
    const message = typeof payload.message === "string" ? payload.message.trim() : "";
    throw new Error(message ? `获取观看历史失败：${message}（${code}）` : `获取观看历史失败（${code}）`);
  }
  return asRecord(payload.data) ?? {};
}

function mapHistoryEntry(entry: Record<string, unknown>): BiliWatchHistoryItem | null {
  const history = asRecord(entry.history);
  if (!history) return null;
  const business = String(history.business ?? "").trim().toLowerCase();
  if (business !== "archive" && business !== "pgc") return null;

  const rawTitle = String(entry.title ?? "").trim();
  if (INVALID_TITLES.has(rawTitle)) return null;
  if (entry.is_invalid === true || entry.invalid === true) return null;

  const cid = posInt(history.cid ?? entry.cid);
  const authorMid = posInt(entry.author_mid);
  const durationSec = nonNegInt(entry.duration);
  const progressSec = entry.progress === -1 ? durationSec || undefined : posInt(entry.progress);
  const coverUrl = typeof entry.cover === "string" ? entry.cover.trim() : "";
  const viewAt = nonNegInt(entry.view_at);
  const partTitle = String(history.part ?? "").trim();

  if (business === "archive") {
    if (!rawTitle) return null;
    const parsedBvid = parseBvid(history.bvid) ?? parseBvid(entry.bvid);
    const aid = posInt(history.oid ?? entry.oid ?? entry.aid);
    const bvid = parsedBvid ?? (aid ? `av${aid}` : "");
    if (!bvid) return null;
    const input = parsedBvid
      ? `https://www.bilibili.com/video/${parsedBvid}`
      : `https://www.bilibili.com/video/av${aid}`;
    const author = String(entry.author_name ?? "").trim() || "未知 UP 主";
    return {
      bvid,
      ...(aid !== undefined ? { aid } : {}),
      ...(cid !== undefined ? { cid } : {}),
      business: "archive",
      ...(coverUrl ? { coverUrl } : {}),
      title: rawTitle,
      author,
      ...(authorMid !== undefined ? { authorMid } : {}),
      durationSec,
      ...(progressSec !== undefined ? { progressSec } : {}),
      viewAt,
      ...(partTitle ? { partTitle } : {}),
      input
    };
  }

  const showTitle = String(entry.show_title ?? "").trim();
  const title = combinePgcTitle(rawTitle, showTitle);
  if (!title || INVALID_TITLES.has(title)) return null;
  const epId = posInt(history.epid ?? entry.epid) ?? extractEpIdFromUri(entry.uri);
  const parsedBvid = parseBvid(history.bvid) ?? parseBvid(entry.bvid);
  if (epId === undefined && !parsedBvid) return null;

  const input =
    epId !== undefined
      ? `https://www.bilibili.com/bangumi/play/ep${epId}`
      : `https://www.bilibili.com/video/${parsedBvid}`;
  const author = String(entry.author_name ?? "").trim();
  return {
    bvid: parsedBvid ?? "",
    ...(epId !== undefined ? { epId } : {}),
    ...(cid !== undefined ? { cid } : {}),
    business: "pgc",
    ...(coverUrl ? { coverUrl } : {}),
    title,
    author,
    ...(authorMid !== undefined ? { authorMid } : {}),
    durationSec,
    ...(progressSec !== undefined ? { progressSec } : {}),
    viewAt,
    ...(partTitle ? { partTitle } : {}),
    input
  };
}

function matchesHistoryKeyword(item: BiliWatchHistoryItem, keyword: string): boolean {
  const needle = keyword.toLowerCase();
  return [item.title, item.author, item.partTitle ?? "", item.bvid].some((field) =>
    field.toLowerCase().includes(needle)
  );
}

export async function queryBiliWatchHistory(
  transport: BiliJsonTransport,
  input: BiliWatchHistoryQueryInput = {}
): Promise<BiliWatchHistoryPage> {
  const fetchJson = resolveJsonTransport(transport);
  let curMax = nonNegInt(input.max);
  let curViewAt = nonNegInt(input.viewAt);
  let curBusiness = typeof input.business === "string" ? input.business.trim() : "";
  const pageSize = clampPageSize(input.pageSize);
  const keyword = typeof input.keyword === "string" ? input.keyword.trim() : "";

  let items: BiliWatchHistoryItem[] = [];
  let cursor: BiliWatchHistoryCursor | null = null;
  let hasMore = false;

  for (let attempt = 0; attempt <= MAX_EXTRA_EMPTY_PAGE_FETCHES; attempt += 1) {
    const params = new URLSearchParams();
    params.set("max", String(curMax));
    params.set("view_at", String(curViewAt));
    if (curBusiness) {
      params.set("business", curBusiness);
    }
    params.set("ps", String(pageSize));

    const data = unwrapHistoryResponse(await fetchJson(`${HISTORY_CURSOR_API}?${params.toString()}`));
    const rawList = toRecords(data.list);
    const rawCursor = asRecord(data.cursor);
    const nextMax = nonNegInt(rawCursor?.max);
    const nextViewAt = nonNegInt(rawCursor?.view_at);
    const nextBusiness = String(rawCursor?.business ?? "").trim();
    const advanced =
      attempt === 0 || nextMax !== curMax || nextViewAt !== curViewAt || nextBusiness !== curBusiness;
    const validNextCursor = rawList.length > 0 && (nextMax > 0 || nextViewAt > 0) && advanced;

    cursor = validNextCursor ? { max: nextMax, viewAt: nextViewAt, business: nextBusiness } : null;
    hasMore = validNextCursor;

    const playable: BiliWatchHistoryItem[] = [];
    for (const entry of rawList) {
      const mapped = mapHistoryEntry(entry);
      if (mapped) {
        playable.push(mapped);
      }
    }

    if (playable.length > 0 || !validNextCursor) {
      items = playable;
      break;
    }

    curMax = nextMax;
    curViewAt = nextViewAt;
    curBusiness = nextBusiness;
  }

  if (keyword) {
    items = items.filter((item) => matchesHistoryKeyword(item, keyword));
  }

  return { items, hasMore, cursor };
}
