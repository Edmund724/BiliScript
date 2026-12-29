import { parseBvid } from "../shared/brand.js";
import { probeBiliAccountIdentity, type BiliAccountIdentity } from "./account-probe.js";
import { resolveJsonTransport, type BiliJsonTransport, type JsonTransport } from "./gateway-core.js";

export { probeBiliAccountIdentity, type BiliAccountIdentity };

export type CollectionsSource = "watchlater" | "folders" | "folder" | "all";
export type CollectionOrder = "mtime" | "pubtime" | "view";
export type CollectionFolderKind = "created_folder" | "collected_folder" | "collected_season";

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
  coverUrl?: string;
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
  order?: CollectionOrder;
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

interface Ctx {
  account?: BiliAccountSummary | undefined;
  keyword: string;
  order: CollectionOrder;
  page: number;
  pageSize: number;
  includeInvalid: boolean;
}

export const BILI_LOGIN_REQUIRED_ERROR =
  "已连接浏览器，但当前未登录 B 站。请在已连接的浏览器中登录 B 站后重试。";

export const DEFAULT_COLLECTIONS_PAGE_SIZE = 20;
export const MAX_COLLECTIONS_PAGE_SIZE = 50;
const API = "https://api.bilibili.com";
const INVALID_TITLES = new Set(["已失效视频", "稿件已失效"]);
const ALL_NOTICE =
  "原生跨夹搜索覆盖稍后再看与全部自建收藏夹，不含订阅的 UGC 合集；如需查订阅合集请先列出目录并指定对应目录。";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asRec = (v: unknown) => (isRec(v) ? v : null);
const pos = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : undefined);
const nonNeg = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
const recs = (v: unknown) => (Array.isArray(v) ? v.filter(isRec) : []);
const tryUrl = (raw: string) => {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
};

function parseCollectionsSource(value: string): CollectionsSource | null {
  if (value === "watchlater" || value === "folders" || value === "folder" || value === "all") {
    return value;
  }
  return null;
}

function parseCollectionOrder(value: string): CollectionOrder | null {
  if (value === "mtime" || value === "pubtime" || value === "view") {
    return value;
  }
  return null;
}

const clampCollectionsPageSize = (v: unknown) =>
  Number.isFinite(Number(v)) && Number(v) >= 1
    ? Math.min(MAX_COLLECTIONS_PAGE_SIZE, Math.floor(Number(v)))
    : DEFAULT_COLLECTIONS_PAGE_SIZE;

function parseFiniteNumericOption(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

export function parseCollectionsQueryInput(raw: unknown): CollectionsQueryInput {
  if (raw == null) return {};
  if (!isRec(raw)) {
    throw new Error("片单查询参数必须是对象");
  }
  const input: CollectionsQueryInput = {};
  if (raw.source !== undefined) {
    const rawSource = typeof raw.source === "string" ? raw.source.trim() : "";
    const source = parseCollectionsSource(rawSource);
    if (!source) {
      throw new Error('source 必须是 "watchlater"、"folders"、"folder" 或 "all"');
    }
    input.source = source;
  }
  if (raw.folder !== undefined) {
    if (typeof raw.folder !== "string") {
      throw new Error("folder 必须是字符串");
    }
    const folder = raw.folder.trim();
    if (folder) input.folder = folder;
  }
  if (raw.keyword !== undefined) {
    if (typeof raw.keyword !== "string") {
      throw new Error("keyword 必须是字符串");
    }
    const keyword = raw.keyword.trim();
    if (keyword) input.keyword = keyword;
  }
  if (raw.order !== undefined) {
    const rawOrder = typeof raw.order === "string" ? raw.order.trim() : "";
    const order = parseCollectionOrder(rawOrder);
    if (!order) {
      throw new Error('order 必须是 "mtime"、"pubtime" 或 "view"');
    }
    input.order = order;
  }
  if (raw.page !== undefined) {
    const page = parseFiniteNumericOption(raw.page);
    if (!Number.isFinite(page) || page < 1) {
      throw new Error("page 必须是大于等于 1 的整数");
    }
    input.page = Math.floor(page);
  }
  if (raw.pageSize !== undefined) {
    const pageSize = parseFiniteNumericOption(raw.pageSize);
    if (!Number.isFinite(pageSize) || pageSize < 1) {
      throw new Error("pageSize 必须是正整数");
    }
    input.pageSize = clampCollectionsPageSize(pageSize);
  }
  if (raw.includeInvalid !== undefined) {
    if (typeof raw.includeInvalid !== "boolean") {
      throw new Error("includeInvalid 必须是布尔值");
    }
    input.includeInvalid = raw.includeInvalid;
  }
  return input;
}

const truncateIntroSnippet = (v: unknown) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return !s || s === "-" ? undefined : s.length <= 140 ? s : `${s.slice(0, 139)}…`;
};

const isWatchlaterUrl = (raw: string) => {
  const u = tryUrl(raw);
  return Boolean(u && /^(www\.)?bilibili\.com$/i.test(u.hostname) && /^\/(list\/)?watchlater\/?$/i.test(u.pathname));
};

function parseFavUrl(raw: string): { fid: string; ftype: "create" | "collect" | "season" } | null {
  const u = tryUrl(raw);
  if (!u || u.hostname.toLowerCase() !== "space.bilibili.com" || !/^\/(?:(\d+)\/)?favlist\/?$/i.test(u.pathname)) return null;
  const sp = u.searchParams;
  const sid = (sp.get("season_id") || "").trim();
  if (/^\d+$/.test(sid)) return { fid: sid, ftype: "season" };
  const fid = (sp.get("fid") || sp.get("media_id") || "").trim();
  return /^\d+$/.test(fid) ? { fid, ftype: sp.get("ftype")?.trim().toLowerCase() === "collect" ? "collect" : "create" } : null;
}

function detectCollectionsTarget(input: CollectionsQueryInput): { source: CollectionsSource; folder?: string } {
  const f = typeof input.folder === "string" ? input.folder.trim() : "";
  const k = typeof input.keyword === "string" ? input.keyword.trim() : "";
  if (f && isWatchlaterUrl(f)) return { source: "watchlater" };
  if (input.source) return f ? { source: input.source, folder: f } : { source: input.source };
  return f ? { source: "folder", folder: f } : { source: k ? "all" : "watchlater" };
}

function unwrap(raw: unknown, label: string): Record<string, unknown> {
  const p = asRec(raw);
  if (!p) throw new Error(`${label}异常`);
  const c = Number(p.code);
  if (c === -101) throw Object.assign(new Error(BILI_LOGIN_REQUIRED_ERROR), { code: c });
  if (c !== 0) throw Object.assign(new Error(String(p.message || `${label}（${c}）`)), { code: c });
  return asRec(p.data) ?? {};
}

function mapVideo(r: Record<string, unknown>, sourceLabel: string, wl: boolean): CollectionVideoItem {
  const o = asRec(wl ? r.owner : r.upper);
  const bvid = parseBvid(r.bvid) ?? String(r.bvid ?? "").trim();
  const title = String(r.title ?? "").trim() || "未命名视频";
  const invalid =
    !bvid ||
    INVALID_TITLES.has(title) ||
    (wl ? Number.isFinite(Number(r.state)) && Number(r.state) < 0 : r.attr !== undefined && Number(r.attr) !== 0);
  const a = pos(wl ? r.aid : r.id);
  const m = pos(o?.mid);
  const p = pos(wl ? r.videos : r.page);
  const pt = pos(wl ? r.pubdate : r.pubtime);
  const ft = pos(wl ? r.add_at : r.fav_time);
  const pr = wl ? pos(r.progress) : undefined;
  const sn = truncateIntroSnippet(wl ? r.desc : r.intro);
  const cover = wl ? r.pic : r.cover;
  return {
    bvid,
    ...(typeof cover === "string" && cover.trim() ? { coverUrl: cover.trim() } : {}),
    title,
    author: String(o?.name ?? "").trim() || "未知 UP 主",
    durationSec: nonNeg(r.duration),
    sourceLabel,
    invalid,
    ...(a ? { aid: a } : {}),
    ...(m ? { authorMid: m } : {}),
    ...(p ? { pageCount: p } : {}),
    ...(pt ? { pubTimestamp: pt } : {}),
    ...(ft ? { favOrAddTimestamp: ft } : {}),
    ...(pr ? { progressSec: pr } : {}),
    ...(sn ? { introSnippet: sn } : {})
  };
}

const matchesCollectionKeyword = (it: CollectionVideoItem, kw: string) => {
  const q = kw.trim().toLowerCase();
  return !q || [it.title, it.author, it.introSnippet || ""].some((s) => s.toLowerCase().includes(q));
};

const buildCollectionsFollowupHint = (n: number) =>
  n > 0 ? "可对候选 bvid 查字幕/上下文。" : "可调整关键词或切换来源。";

const fetchWatchlaterItems = async (t: JsonTransport) =>
  recs(unwrap(await t(`${API}/x/v2/history/toview/web`), "稍后再看").list).map((r) => mapVideo(r, "稍后再看", true));

function folderBase(r: Record<string, unknown> | null, kind: CollectionFolderKind, fb?: CollectionFolderSummary, fid?: string) {
  const id = String(r?.id ?? fid ?? "").trim();
  const ownerName = String(asRec(r?.upper)?.name ?? "").trim() || fb?.ownerName;
  return {
    id,
    title: String(r?.title ?? "").trim() || fb?.title || (kind === "collected_season" ? "未命名合集" : "未命名收藏夹"),
    kind: fb?.kind ?? kind,
    mediaCount: nonNeg(r?.media_count ?? fb?.mediaCount),
    ...(ownerName ? { ownerName } : {})
  };
}

const mapFolder = (r: Record<string, unknown>, kind: CollectionFolderKind): CollectionFolderSummary | null => {
  const b = folderBase(r, kind);
  return b.id ? { ...b, isPrivate: (Number(r.attr) & 1) === 1 } : null;
};

const fetchCreated = async (t: JsonTransport, mid: number) =>
  recs(unwrap(await t(`${API}/x/v3/fav/folder/created/list-all?up_mid=${mid}`), "自建目录").list)
    .map((r) => mapFolder(r, "created_folder"))
    .filter((x): x is CollectionFolderSummary => Boolean(x));

async function fetchCollected(t: JsonTransport, mid: number) {
  const out: CollectionFolderSummary[] = [];
  for (let pn = 1; pn <= 10; pn += 1) {
    const d = unwrap(await t(`${API}/x/v3/fav/folder/collected/list?up_mid=${mid}&pn=${pn}&ps=20&platform=web`), "订阅目录");
    const list = recs(d.list);
    for (const r of list) {
      const f = mapFolder(r, Number(r.type) === 21 ? "collected_season" : "collected_folder");
      if (f) out.push(f);
    }
    const total = nonNeg(d.count);
    if (!list.length || d.has_more === false || (total > 0 && out.length >= total) || (d.has_more !== true && list.length < 20)) break;
  }
  return out;
}

const fetchAllFolders = async (t: JsonTransport, mid: number) => (await Promise.all([fetchCreated(t, mid), fetchCollected(t, mid)])).flat();

function pageRes(
  source: CollectionsSource,
  ctx: Ctx,
  items: CollectionVideoItem[],
  totalCount: number,
  filteredInvalidCount: number,
  hasMore: boolean,
  extra?: Partial<CollectionsQueryResult>
): CollectionsQueryResult {
  return {
    source,
    ...(ctx.account ? { account: ctx.account } : {}),
    items,
    totalCount,
    filteredInvalidCount,
    page: ctx.page,
    pageSize: ctx.pageSize,
    hasMore,
    ...(hasMore ? { nextPage: ctx.page + 1 } : {}),
    hint: buildCollectionsFollowupHint(items.length),
    ...extra
  };
}

function filterItemsBy<T>(list: T[], ctx: Ctx, matchKw: boolean, get: (x: T) => CollectionVideoItem) {
  let inv = 0;
  const out = list.filter((x) => {
    const it = get(x);
    if (it.invalid && !ctx.includeInvalid) {
      inv += 1;
      return false;
    }
    return !matchKw || !ctx.keyword || matchesCollectionKeyword(it, ctx.keyword);
  });
  return { out, inv };
}

function filterVideoItems(list: CollectionVideoItem[], ctx: Ctx, matchKw: boolean) {
  return filterItemsBy(list, ctx, matchKw, (x) => x);
}

function slicePage(list: CollectionVideoItem[], ctx: Ctx) {
  const s = (ctx.page - 1) * ctx.pageSize;
  const items = list.slice(s, s + ctx.pageSize);
  return { items, hasMore: s + items.length < list.length };
}

async function fetchResPages(t: JsonTransport, id: string, firstPn: number, lastPn: number, ps: number, ctx: Pick<Ctx, "keyword" | "order">, type: 0 | 1) {
  const medias: Record<string, unknown>[] = [];
  let infoRaw: Record<string, unknown> | null = null;
  let more = false;
  for (let pn = firstPn; pn <= lastPn; pn += 1) {
    const d = unwrap(
      await t(`${API}/x/v3/fav/resource/list?media_id=${id}&pn=${pn}&ps=${ps}&keyword=${encodeURIComponent(ctx.keyword)}&order=${ctx.order}&type=${type}&tid=0&platform=web`),
      "收藏夹"
    );
    if (!infoRaw) infoRaw = asRec(d.info);
    const ms = recs(d.medias);
    medias.push(...ms);
    more = d.has_more === true;
    if (!more || !ms.length) break;
  }
  return { medias, infoRaw, more };
}

async function queryResource(t: JsonTransport, id: string, kind: CollectionFolderKind, ctx: Ctx, fb?: CollectionFolderSummary) {
  const start = (ctx.page - 1) * ctx.pageSize;
  const single = ctx.pageSize <= 20;
  const firstPn = single ? ctx.page : Math.floor(start / 20) + 1;
  const lastPn = single ? ctx.page : Math.min(firstPn + 2, Math.floor((start + ctx.pageSize - 1) / 20) + 1);
  const { medias, infoRaw, more } = await fetchResPages(t, id, firstPn, lastPn, single ? ctx.pageSize : 20, ctx, 0);
  const off = single ? 0 : start - (firstPn - 1) * 20;
  const sliced = single ? medias : medias.slice(off, off + ctx.pageSize);
  const info = folderBase(infoRaw, kind, fb, id);
  const { out, inv } = filterVideoItems(sliced.map((r) => mapVideo(r, info.title, false)), ctx, false);
  return pageRes("folder", ctx, out, !ctx.keyword && info.mediaCount > 0 ? info.mediaCount : start + out.length, inv, (!single && off + sliced.length < medias.length) || more, {
    order: ctx.order,
    folderInfo: info
  });
}

const fetchSeasonPage = async (t: JsonTransport, sid: string, pn: number) =>
  unwrap(await t(`${API}/x/space/fav/season/list?season_id=${encodeURIComponent(sid)}&pn=${pn}&ps=20`), "合集");

export async function queryBiliFolderPreview(transport: BiliJsonTransport, id: string, kind: CollectionFolderKind) {
  if (!/^\d+$/.test(id)) throw new Error("收藏目录编号无效");
  const t = resolveJsonTransport(transport);
  const medias = kind === "collected_season"
    ? recs((await fetchSeasonPage(t, id, 1)).medias)
    : (await fetchResPages(t, id, 1, 1, 20, { keyword: "", order: "mtime" }, 0)).medias;
  const items: CollectionVideoItem[] = [];
  for (const media of medias) {
    const item = mapVideo(media, kind === "collected_season" ? "订阅合集" : "收藏夹", false);
    if (item.invalid || items.some(other => other.bvid === item.bvid)) continue;
    items.push(item);
    if (items.length === 3) break;
  }
  return { items };
}

async function querySeason(t: JsonTransport, sid: string, ctx: Ctx, fb?: CollectionFolderSummary) {
  const rawList: Record<string, unknown>[] = [];
  let infoRaw: Record<string, unknown> | null = null;
  let more = false;
  let pages = 0;
  for (let pn = 1; pn <= 5; pn += 1) {
    const d = await fetchSeasonPage(t, sid, pn);
    pages = pn;
    if (!infoRaw) infoRaw = asRec(d.info);
    const ms = recs(d.medias);
    rawList.push(...ms);
    more = d.has_more === true;
    const cnt = nonNeg(infoRaw?.media_count);
    if (!ms.length || d.has_more === false || (cnt > 0 && rawList.length >= cnt)) {
      more = false;
      break;
    }
  }
  const info = folderBase(infoRaw, "collected_season", fb, sid);
  const fetched = rawList.map((r) => ({ item: mapVideo(r, info.title, false), play: nonNeg(asRec(r.cnt_info)?.play) }));
  const { out, inv } = filterItemsBy(fetched, ctx, true, (e) => e.item);
  if (ctx.order === "pubtime") out.sort((a, b) => (b.item.pubTimestamp ?? 0) - (a.item.pubTimestamp ?? 0));
  else if (ctx.order === "view") out.sort((a, b) => b.play - a.play);
  const { items, hasMore } = slicePage(out.map((e) => e.item), ctx);
  return pageRes("folder", ctx, items, out.length, inv, hasMore, {
    order: ctx.order,
    folderInfo: info,
    scopeNotice: `订阅合集本地筛选排序（最多 5 页/100 条${more && pages >= 5 ? "，已截断" : ""}）。`
  });
}

async function queryResOrSeason(t: JsonTransport, id: string, kind: CollectionFolderKind, ctx: Ctx, fb?: CollectionFolderSummary) {
  const has = (r: CollectionsQueryResult) => Boolean(r.items.length || r.filteredInvalidCount || r.folderInfo?.mediaCount);
  let res: CollectionsQueryResult | null = null;
  let err: unknown;
  try {
    if (has((res = await queryResource(t, id, kind, ctx, fb)))) return res;
  } catch (e) {
    err = e;
  }
  try {
    const s = await querySeason(t, id, ctx, fb);
    if (err || has(s)) return s;
  } catch {
  }
  if (res) return res;
  throw err;
}

async function queryAll(t: JsonTransport, accountMid: number, ctx: Ctx) {
  const maxPages = Math.min(5, Math.max(1, Math.ceil((ctx.page * ctx.pageSize) / 20)));
  const emptyFav: { medias: Record<string, unknown>[]; infoRaw: Record<string, unknown> | null; more: boolean } = {
    medias: [],
    infoRaw: null,
    more: false
  };
  const [wlRaw, fav] = await Promise.all([
    fetchWatchlaterItems(t),
    fetchCreated(t, accountMid).then((c) =>
      c[0] ? fetchResPages(t, c[0].id, 1, maxPages, 20, ctx, 1) : emptyFav
    )
  ]);
  const wl = filterVideoItems(wlRaw, ctx, true);
  const fa = filterVideoItems(fav.medias.map((r) => mapVideo(r, "自建收藏夹", false)), ctx, false);
  const map = new Map<string, CollectionVideoItem>();
  let idx = 0;
  for (const it of wl.out) map.set(it.bvid || `_w${idx++}`, it);
  for (const it of fa.out) {
    const k = it.bvid || `_f${idx++}`;
    const prev = map.get(k);
    if (prev) {
      if (prev.sourceLabel === "稍后再看") prev.sourceLabel = "稍后再看 / 自建收藏夹";
      if (!prev.introSnippet && it.introSnippet) prev.introSnippet = it.introSnippet;
    } else map.set(k, it);
  }
  const merged = Array.from(map.values());
  const { items, hasMore } = slicePage(merged, ctx);
  return pageRes("all", ctx, items, merged.length, wl.inv + fa.inv, hasMore || fav.more, { order: ctx.order, scopeNotice: ALL_NOTICE });
}

export async function queryBiliCollections(
  transport: BiliJsonTransport,
  rawInput: CollectionsQueryInput | Record<string, unknown> = {}
): Promise<CollectionsQueryResult> {
  const t = resolveJsonTransport(transport);
  const input = parseCollectionsQueryInput(rawInput);
  const target = detectCollectionsTarget(input);
  const url = target.source === "folder" && target.folder ? parseFavUrl(target.folder) : null;
  const id = await probeBiliAccountIdentity(t);
  const account = id.isLogin && id.mid ? { mid: id.mid, uname: id.uname || String(id.mid) } : undefined;
  if (!account && !url) throw new Error(BILI_LOGIN_REQUIRED_ERROR);

  const ctx: Ctx = {
    account,
    keyword: input.keyword ?? "",
    order: input.order ?? "mtime",
    page: input.page ?? 1,
    pageSize: input.pageSize ?? DEFAULT_COLLECTIONS_PAGE_SIZE,
    includeInvalid: input.includeInvalid === true
  };

  if (target.source === "watchlater") {
    const { out, inv } = filterVideoItems(await fetchWatchlaterItems(t), ctx, true);
    const { items, hasMore } = slicePage(out, ctx);
    return pageRes("watchlater", ctx, items, out.length, inv, hasMore);
  }
  if (target.source === "folders") {
    if (!account) throw new Error(BILI_LOGIN_REQUIRED_ERROR);
    const all = await fetchAllFolders(t, account.mid);
    const q = ctx.keyword.toLowerCase();
    const folders = q ? all.filter((f) => f.title.toLowerCase().includes(q) || Boolean(f.ownerName?.toLowerCase().includes(q))) : all;
    return pageRes("folders", { ...ctx, page: 1, pageSize: folders.length || ctx.pageSize }, [], folders.length, 0, false, {
      folders,
      hint: folders.length ? "传入 folder 查目录视频。" : "暂无匹配目录。"
    });
  }
  if (target.source === "all") {
    if (!account) throw new Error(BILI_LOGIN_REQUIRED_ERROR);
    return queryAll(t, account.mid, ctx);
  }

  const raw = target.folder || "";
  if (!raw) throw new Error('source="folder" 需提供 folder。');
  const open = (f: CollectionFolderSummary) =>
    f.kind === "collected_season" ? querySeason(t, f.id, ctx, f) : queryResource(t, f.id, f.kind, ctx, f);
  const findCol = async (fid: string) => (account ? (await fetchCollected(t, account.mid)).find((f) => f.id === fid) : undefined);

  if (url) {
    if (url.ftype === "season") return querySeason(t, url.fid, ctx);
    if (url.ftype === "create") return queryResource(t, url.fid, "created_folder", ctx);
    const m = await findCol(url.fid);
    return m ? open(m) : queryResOrSeason(t, url.fid, "collected_folder", ctx);
  }
  if (/^\d+$/.test(raw)) {
    const m = await findCol(raw);
    return m?.kind === "collected_season" ? querySeason(t, m.id, ctx, m) : queryResOrSeason(t, raw, m?.kind ?? "created_folder", ctx, m);
  }

  if (!account) throw new Error(BILI_LOGIN_REQUIRED_ERROR);
  const all = await fetchAllFolders(t, account.mid);
  const q = raw.toLowerCase();
  const exact = all.filter((f) => f.title.trim().toLowerCase() === q);
  const matches = exact.length ? exact : all.filter((f) => f.title.toLowerCase().includes(q));
  if (!matches.length) throw new Error(`未找到名称匹配「${raw}」的目录。`);
  if (matches.length > 1) {
    return pageRes("folder", { ...ctx, page: 1 }, [], 0, 0, false, {
      candidates: matches,
      hint: "请指定候选目录编号或完整标题。"
    });
  }
  const firstMatch = matches[0];
  if (!firstMatch) throw new Error(`未找到名称匹配「${raw}」的目录。`);
  return open(firstMatch);
}
