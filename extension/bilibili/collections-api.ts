import { parseBvid } from "../shared/brand.js";
import type { JsonTransport } from "./gateway-core.js";

export type CollectionsSource = "watchlater" | "folders" | "folder" | "all";
export type CollectionOrder = "mtime" | "pubtime" | "view";
export type CollectionFolderKind = "created_folder" | "collected_folder" | "collected_season";

export interface BiliAccountIdentity {
  isLogin: boolean;
  mid?: number;
  uname?: string;
}

export interface BiliAccountSummary {
  mid: number;
  uname: string;
}

export interface CollectionsQueryInput {
  source?: CollectionsSource;
  folder?: string;
  keyword?: string;
  order?: CollectionOrder;
  page?: number;
  pageSize?: number;
  includeInvalid?: boolean;
}

export interface CollectionFolderSummary {
  id: string;
  title: string;
  kind: CollectionFolderKind;
  mediaCount: number;
  isPrivate: boolean;
  ownerName?: string;
}

export interface CollectionVideoItem {
  bvid: string;
  aid?: number;
  title: string;
  author: string;
  authorMid?: number;
  durationSec: number;
  pageCount?: number;
  pubTimestamp?: number;
  favOrAddTimestamp?: number;
  progressSec?: number;
  introSnippet?: string;
  sourceLabel: string;
  invalid: boolean;
}

export interface CollectionsQueryResult {
  source: CollectionsSource;
  account?: BiliAccountSummary;
  folderInfo?: {
    id: string;
    title: string;
    kind: CollectionFolderKind;
    mediaCount: number;
    ownerName?: string;
  };
  folders?: CollectionFolderSummary[];
  candidates?: CollectionFolderSummary[];
  items: CollectionVideoItem[];
  totalCount: number;
  filteredInvalidCount: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  nextPage?: number;
  scopeNotice?: string;
  hint?: string;
}

export const BILI_LOGIN_REQUIRED_ERROR =
  "已连接浏览器，但当前未登录 B 站。请在已连接的浏览器中登录 B 站后重试。";

export const DEFAULT_COLLECTIONS_PAGE_SIZE = 20;
export const MAX_COLLECTIONS_PAGE_SIZE = 50;
const INTRO_SNIPPET_MAX_CHARS = 140;
const INVALID_TITLE_PATTERNS = new Set(["已失效视频", "稿件已失效"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function toPositiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

export function clampCollectionsPageSize(value: unknown): number {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_COLLECTIONS_PAGE_SIZE;
  return Math.min(MAX_COLLECTIONS_PAGE_SIZE, Math.max(1, Math.floor(raw)));
}

export function truncateIntroSnippet(value: unknown): string | undefined {
  const cleaned = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned === "-") return undefined;
  if (cleaned.length <= INTRO_SNIPPET_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, INTRO_SNIPPET_MAX_CHARS - 1)}…`;
}

export function isWatchlaterUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "www.bilibili.com" && host !== "bilibili.com") return false;
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return pathname === "/list/watchlater" || pathname === "/watchlater";
  } catch {
    return false;
  }
}

export function detectCollectionsTarget(input: CollectionsQueryInput): {
  source: CollectionsSource;
  folder?: string;
} {
  const rawFolder = typeof input.folder === "string" ? input.folder.trim() : "";
  if (rawFolder && isWatchlaterUrl(rawFolder)) {
    return { source: "watchlater" };
  }
  if (input.source) {
    return { source: input.source, ...(rawFolder ? { folder: rawFolder } : {}) };
  }
  if (rawFolder) {
    return { source: "folder", folder: rawFolder };
  }
  return { source: "watchlater" };
}

export async function probeBiliAccountIdentity(transport: JsonTransport): Promise<BiliAccountIdentity> {
  try {
    const raw = asRecord(await transport("https://api.bilibili.com/x/web-interface/nav"));
    if (!raw || Number(raw.code) !== 0) {
      return { isLogin: false };
    }
    const data = asRecord(raw.data);
    const mid = Number(data?.mid);
    if (data?.isLogin === true && Number.isFinite(mid) && mid > 0) {
      return {
        isLogin: true,
        mid: Math.floor(mid),
        uname: String(data.uname ?? "").trim()
      };
    }
    return { isLogin: false };
  } catch {
    return { isLogin: false };
  }
}

function isInvalidWatchlaterEntry(item: Record<string, unknown>, bvid: string, title: string): boolean {
  const state = Number(item.state);
  if (Number.isFinite(state) && state < 0) return true;
  if (!bvid) return true;
  if (INVALID_TITLE_PATTERNS.has(title)) return true;
  return false;
}

function mapWatchlaterItem(raw: Record<string, unknown>): CollectionVideoItem {
  const owner = asRecord(raw.owner);
  const rawBvid = parseBvid(raw.bvid) ?? String(raw.bvid ?? "").trim();
  const title = String(raw.title ?? "").trim() || "未命名视频";
  const invalid = isInvalidWatchlaterEntry(raw, rawBvid, title);
  const aid = Number(raw.aid);
  const authorMid = Number(owner?.mid);
  const durationSec = Math.max(0, Math.floor(Number(raw.duration) || 0));
  const pageCount = Number(raw.videos);
  const pubTimestamp = Number(raw.pubdate);
  const addAt = Number(raw.add_at);
  const rawProgress = Number(raw.progress);
  const introSnippet = truncateIntroSnippet(raw.desc);

  return {
    bvid: rawBvid,
    ...(Number.isFinite(aid) && aid > 0 ? { aid: Math.floor(aid) } : {}),
    title,
    author: String(owner?.name ?? "").trim() || "未知 UP 主",
    ...(Number.isFinite(authorMid) && authorMid > 0 ? { authorMid: Math.floor(authorMid) } : {}),
    durationSec,
    ...(Number.isFinite(pageCount) && pageCount > 0 ? { pageCount: Math.floor(pageCount) } : {}),
    ...(Number.isFinite(pubTimestamp) && pubTimestamp > 0 ? { pubTimestamp: Math.floor(pubTimestamp) } : {}),
    ...(Number.isFinite(addAt) && addAt > 0 ? { favOrAddTimestamp: Math.floor(addAt) } : {}),
    ...(Number.isFinite(rawProgress) && rawProgress > 0 ? { progressSec: Math.floor(rawProgress) } : {}),
    ...(introSnippet ? { introSnippet } : {}),
    sourceLabel: "稍后再看",
    invalid
  };
}

export function matchesCollectionKeyword(item: CollectionVideoItem, keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return true;
  if (item.title.toLowerCase().includes(needle)) return true;
  if (item.author.toLowerCase().includes(needle)) return true;
  if (item.introSnippet && item.introSnippet.toLowerCase().includes(needle)) return true;
  return false;
}

export function buildCollectionsFollowupHint(itemsCount: number): string {
  return itemsCount > 0
    ? "提示：可对候选视频的 bvid 调用后台字幕/上下文工具核验内容与关键时间点。"
    : "提示：可调整关键词或切换片单来源后重试。";
}

export async function fetchWatchlaterItems(transport: JsonTransport): Promise<CollectionVideoItem[]> {
  const payload = asRecord(await transport("https://api.bilibili.com/x/v2/history/toview/web"));
  if (!payload) {
    throw new Error("稍后再看接口返回格式异常");
  }
  const code = Number(payload.code);
  if (code === -101) {
    throw new Error(BILI_LOGIN_REQUIRED_ERROR);
  }
  if (code !== 0) {
    throw new Error(String(payload.message || `获取稍后再看失败（错误码 ${code}）`));
  }
  const data = asRecord(payload.data);
  const rawList = Array.isArray(data?.list) ? data.list : [];
  return rawList.filter(isRecord).map(mapWatchlaterItem);
}

export async function queryBiliCollections(
  transport: JsonTransport,
  rawInput: CollectionsQueryInput = {}
): Promise<CollectionsQueryResult> {
  const identity = await probeBiliAccountIdentity(transport);
  if (!identity.isLogin || !identity.mid) {
    throw new Error(BILI_LOGIN_REQUIRED_ERROR);
  }
  const account: BiliAccountSummary = {
    mid: identity.mid,
    uname: identity.uname || String(identity.mid)
  };
  const target = detectCollectionsTarget(rawInput);
  const page = toPositiveInt(rawInput.page, 1);
  const pageSize = clampCollectionsPageSize(rawInput.pageSize);
  const includeInvalid = rawInput.includeInvalid === true;
  const keyword = typeof rawInput.keyword === "string" ? rawInput.keyword.trim() : "";

  if (target.source !== "watchlater") {
    throw new Error(`当前版本暂仅支持稍后再看查询（source="watchlater"），不支持：${target.source}`);
  }

  const allItems = await fetchWatchlaterItems(transport);
  let filteredInvalidCount = 0;
  const visibleItems: CollectionVideoItem[] = [];
  for (const item of allItems) {
    if (item.invalid && !includeInvalid) {
      filteredInvalidCount += 1;
      continue;
    }
    if (keyword && !matchesCollectionKeyword(item, keyword)) {
      continue;
    }
    visibleItems.push(item);
  }

  const totalCount = visibleItems.length;
  const start = (page - 1) * pageSize;
  const pagedItems = visibleItems.slice(start, start + pageSize);
  const hasMore = start + pagedItems.length < totalCount;

  return {
    source: "watchlater",
    account,
    items: pagedItems,
    totalCount,
    filteredInvalidCount,
    page,
    pageSize,
    hasMore,
    ...(hasMore ? { nextPage: page + 1 } : {}),
    hint: buildCollectionsFollowupHint(pagedItems.length)
  };
}
