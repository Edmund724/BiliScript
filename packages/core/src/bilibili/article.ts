import { escapeCommunityContextText } from "../shared/community-context.js";
import { formatCommunityCommentsForPrompt } from "../shared/community-prompt.js";
import { escapeExternalContentText, wrapUntrustedExternalContent } from "../shared/external-content.js";
import { isRecord } from "../shared/record.js";
import { articleFields, articleString, checkArticleAccess, readColumnBody, readOpusBody } from "./article-content.js";
import { buildBiliApiError, type HotComment } from "./bili-api-shared.js";
import { resolveJsonTransport, type BiliJsonTransport, type JsonRequestOptions, type JsonTransport } from "./gateway-core.js";
import { fetchHotCommentsResultJson } from "./hot-comments.js";

export interface BiliArticleTarget {
  kind: "opus" | "column";
  id: string;
  url: string;
}

export interface BiliArticle extends BiliArticleTarget {
  title: string;
  author: string;
  text: string;
  images: string[];
  comments: HotComment[];
  commentsError?: string;
}

const API = "https://api.bilibili.com/x/";
const DYNAMIC_API = API + "polymer/web-dynamic/v1/";
const COLUMN_REPLY_TYPE = 12;
const PROMPT_LIMIT = 32_000;

export function parseBiliArticleTarget(raw: string): BiliArticleTarget | null {
  const match = /^https?:\/\/(t\.bilibili\.com\/|www\.bilibili\.com\/(?:opus\/|read\/cv))([1-9]\d*)\/?(?:[?#]\S*)?$/i.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  const prefix = match[1].toLowerCase();
  const id = match[2];
  return { kind: prefix.endsWith("cv") ? "column" : "opus", id, url: "https://" + prefix + id };
}

function decimalId(raw: unknown): string {
  const value = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : articleString(raw);
  return /^[1-9]\d*$/.test(value) ? value : "";
}

function articleData(payload: unknown) {
  if (!isRecord(payload) || payload.code !== 0 || !isRecord(payload.data)) {
    throw buildBiliApiError(payload, "无法获取 B 站图文，请检查链接和访问权限。");
  }
  checkArticleAccess(payload.data);
  return payload.data;
}

function columnRedirect(data: Record<string, unknown>) {
  const url = articleString(data.redirect_url);
  if (url) {
    const target = parseBiliArticleTarget(url.replace(/^\/\//, "https://"));
    if (target?.kind !== "opus") throw new Error("专栏跳转地址无效，请提供 B 站图文链接。");
    return target;
  }
  const id = decimalId(data.dyn_id_str) || decimalId(articleFields(data.opus).opus_id);
  return id ? parseBiliArticleTarget("https://www.bilibili.com/opus/" + id) : null;
}

type FollowRedirect = (target: BiliArticleTarget) => Promise<ArticleResponse>;

async function readArticle(request: JsonTransport, target: BiliArticleTarget, follow: FollowRedirect | null): Promise<ArticleResponse> {
  if (target.kind === "column") {
    const data = articleData(await request(API + "article/view?id=" + target.id));
    const body = readColumnBody(data);
    if (follow && (data.redirect_url || (!body.text && !body.images.length))) {
      const next = columnRedirect(data);
      if (next) return follow(next);
    }
    return { target, body, basic: data };
  }
  return readOpus(request, target, follow);
}

interface ArticleResponse {
  target: BiliArticleTarget;
  body: ReturnType<typeof readOpusBody>;
  basic: Record<string, unknown>;
}

async function readOpus(request: JsonTransport, target: BiliArticleTarget, follow: FollowRedirect | null): Promise<ArticleResponse> {
  const payload = await request(DYNAMIC_API + "opus/detail?id=" + target.id + "&features=htmlNewStyle");
  const dynamic = target.url.startsWith("https://t.bilibili.com/");
  const data = dynamic && isRecord(payload) && payload.code === -404 ? {} : articleData(payload);
  const fallback = articleFields(data.fallback);
  if (follow && fallback.type === 2) {
    const column = parseBiliArticleTarget("https://www.bilibili.com/read/cv" + decimalId(fallback.id));
    if (column) return follow(column);
  }
  let item = articleFields(data.item);
  let body = readOpusBody(item);
  if (dynamic && !body.text && !body.images.length) {
    const detail = articleData(await request(DYNAMIC_API + "detail?id=" + target.id + "&features=onlyfansAssetsV2"));
    item = articleFields(detail.item);
    body = readOpusBody(item);
  }
  return { target, body, basic: articleFields(item.basic) };
}

export async function fetchBiliArticle(
  transport: BiliJsonTransport,
  target: BiliArticleTarget,
  options?: JsonRequestOptions,
  onRedirect?: (target: BiliArticleTarget) => void
): Promise<BiliArticle> {
  const source = parseBiliArticleTarget(target.url);
  if (!source || source.id !== target.id || source.kind !== target.kind) {
    throw new Error("图文链接与目标不一致，请提供完整的 B 站链接。");
  }
  const fetchJson = resolveJsonTransport(transport);
  const request: JsonTransport = async url => {
    options?.signal?.throwIfAborted();
    return fetchJson(url, options);
  };
  const { target: resolved, body, basic } = await readArticle(request, source, next => {
    onRedirect?.(next);
    return readArticle(request, next, null);
  });
  if (!body.text && !body.images.length) throw new Error("未获取到图文正文或配图，请在 B 站检查原文。");
  const article: BiliArticle = { ...resolved, ...body, author: articleString(body.author.name), comments: [] };
  const column = resolved.kind === "column";
  const oid = decimalId(basic.comment_id_str ?? (column ? resolved.id : ""));
  const replyType = Number(basic.comment_type ?? (column ? COLUMN_REPLY_TYPE : undefined));
  if (!oid || !Number.isSafeInteger(replyType) || replyType < 1) {
    return { ...article, commentsError: "B 站未提供有效的图文评论区编号。" };
  }
  const result = await fetchHotCommentsResultJson(request, oid, 20, {
    includeHighLikedReplies: true,
    replyType,
    authorMid: decimalId(body.author.mid ?? basic.uid)
  });
  options?.signal?.throwIfAborted();
  return { ...article, comments: result.comments, ...(result.error ? { commentsError: result.error } : {}) };
}

function promptText(text: string, limit: number): string {
  const escaped = escapeExternalContentText(escapeCommunityContextText(text));
  return escaped.length <= limit ? escaped : escaped.slice(0, limit - 1) + "…";
}

export function formatBiliArticleForPrompt(article: BiliArticle): string {
  const header = [
    "标题：" + promptText(article.title, 300),
    "作者：" + promptText(article.author, 120),
    "正文："
  ].join("\n");
  const pictures: string[] = [];
  let remaining = 4000;
  for (const image of article.images) {
    if (image.length + 1 > remaining) {
      pictures.push("…（配图链接已截断）");
      break;
    }
    pictures.push(image);
    remaining -= image.length + 1;
  }
  const footer = [
    pictures.length ? "\n配图：\n" + pictures.join("\n") : "",
    article.commentsError ? "\n评论获取失败：" + promptText(article.commentsError, 240) : "",
    article.comments.length ? "\n" + escapeExternalContentText(formatCommunityCommentsForPrompt(article.comments)) : ""
  ].join("");
  const prefix = header + "\n";
  const overhead = wrapUntrustedExternalContent(article.url, prefix + footer).length;
  return wrapUntrustedExternalContent(article.url, prefix + promptText(article.text, PROMPT_LIMIT - overhead) + footer);
}
