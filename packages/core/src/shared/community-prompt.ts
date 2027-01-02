import { formatDanmakuCoverageNotice } from "./community-notice.js";
import { rankDanmakuItems } from "./danmaku-digest.js";
import { formatClock } from "./clock-text.js";
import type { SiteId } from "./site.js";
import type {
  DanmakuDigest,
  DanmakuDigestItem,
  HotComment,
  HotCommentImage
} from "./video-dto.js";
import { escapeCommunityContextText, wrapUntrustedCommunityContext } from "./community-context.js";
export {
  extractDanmakuErrorReason,
  extractHotCommentsErrorReason,
  formatDanmakuIssueNotice,
  formatHotCommentsIssueNotice
} from "./community-notice.js";

export interface FormatCommunityCommentsOptions {
  site?: SiteId;
  maxComments?: number;
  maxChars?: number;
  maxMessageChars?: number;
  maxSubReplies?: number;
}

function hasAuthorSubReply(comment: HotComment): boolean {
  return Array.isArray(comment.subReplies) && comment.subReplies.some((sub) => sub.isAuthor === true);
}

export function selectCommunityCommentsForPrompt(
  comments: readonly HotComment[],
  maxComments = 12
): HotComment[] {
  const safeMax = Math.max(1, Math.floor(Number(maxComments) || 12));
  const authorItems: HotComment[] = [];
  const otherItems: HotComment[] = [];
  for (const comment of comments) {
    if (!comment || !String(comment.message || "").trim()) {
      continue;
    }
    if (comment.isAuthor === true || hasAuthorSubReply(comment)) {
      authorItems.push(comment);
    } else {
      otherItems.push(comment);
    }
  }
  const ranked = [...authorItems, ...otherItems];
  const latest = ranked.find((comment) => comment.source === "latest" && comment.highSignal)
    ?? ranked.find((comment) => comment.source === "latest");
  if (!latest) return ranked.slice(0, safeMax);
  const leading = new Set([ranked.find((comment) => comment.pinned), ranked.find((comment) => comment.source === "hot"), latest]);
  return [...leading, ...ranked.filter((comment) => !leading.has(comment))]
    .filter((comment): comment is HotComment => Boolean(comment)).slice(0, safeMax);
}

export function formatCommentImageHint(images: readonly HotCommentImage[] | undefined): string {
  if (!Array.isArray(images) || images.length === 0) return "";
  const items = images
    .slice(0, 3)
    .map((img) => {
      const id = String(img?.id || "").trim();
      if (!id) return "";
      return img.width && img.height ? `${id}(${img.width}x${img.height})` : id;
    })
    .filter(Boolean);
  return items.length > 0 ? ` [附${items.length}图: ${items.join(", ")}]` : "";
}

export function formatCommunityCommentsForPrompt(
  comments: readonly HotComment[],
  options: FormatCommunityCommentsOptions = {}
): string {
  const site: SiteId = options.site === "youtube" ? "youtube" : "bilibili";
  const ownerRoleLabel = site === "youtube" ? "频道作者" : "UP 主";
  const maxComments = Math.max(1, Math.floor(Number(options.maxComments) || 12));
  const maxChars = Math.max(400, Math.floor(Number(options.maxChars) || 3000));
  const maxMessageChars = Math.max(80, Math.floor(Number(options.maxMessageChars) || 260));
  const maxSubReplies = Math.max(0, Math.floor(Number(options.maxSubReplies ?? 3)));

  const selected = selectCommunityCommentsForPrompt(comments, maxComments);
  if (selected.length === 0) {
    return "";
  }

  const formatSingle = (comment: HotComment): string => {
    const tags: string[] = [];
    if (comment.isAuthor === true) {
      tags.push(ownerRoleLabel);
    }
    if (comment.pinned === true) {
      tags.push("置顶");
    } else if (comment.source) {
      tags.push(comment.source === "latest" ? "最新" : "热评");
    }
    if (comment.publishedAt) tags.push(new Date(comment.publishedAt * 1000).toISOString());
    const prefix = tags.length > 0 ? `[${tags.join("·")}] ` : "";
    const uname = String(comment.uname || "匿名").trim() || "匿名";
    const like = Number(comment.like || 0) || 0;
    const msg = String(comment.message || "").replace(/\s+/g, " ").trim().slice(0, maxMessageChars);
    const imageHint = formatCommentImageHint(comment.images);
    const lines = [`- ${prefix}${uname}（${like}赞）：${msg}${imageHint}`];
    if (maxSubReplies > 0 && Array.isArray(comment.subReplies) && comment.subReplies.length > 0) {
      const authorSubs = comment.subReplies.filter((sub) => sub.isAuthor === true);
      const otherSubs = comment.subReplies.filter((sub) => sub.isAuthor !== true);
      const pickedSubs = [...authorSubs, ...otherSubs].slice(0, maxSubReplies);
      for (const sub of pickedSubs) {
        const subMsg = String(sub.message || "").replace(/\s+/g, " ").trim().slice(0, 180);
        if (!subMsg) {
          continue;
        }
        const subRole = sub.isAuthor === true ? `${ownerRoleLabel}回复` : "回复";
        const subPrefix = sub.publishedAt ? `[${subRole}·${new Date(sub.publishedAt * 1000).toISOString()}] ` : `[${subRole}] `;
        const subUname = String(sub.uname || "匿名").trim() || "匿名";
        lines.push(`  - ${subPrefix}${subUname}：${subMsg}`);
      }
    }
    return lines.join("\n");
  };

  const leading = selected.some((comment) => comment.source === "latest") ? Math.min(3, selected.length) : 0;
  const formattedEntries = selected.map((comment, index) => {
    const text = escapeCommunityContextText(formatSingle(comment));
    return index < leading ? text.slice(0, Math.floor(maxChars / leading) - 1) : text;
  });
  const kept: string[] = [];
  let usedChars = 0;
  for (const entry of formattedEntries) {
    if (kept.length > 0 && usedChars + entry.length + 1 > maxChars) {
      break;
    }
    kept.push(entry);
    usedChars += entry.length + 1;
  }
  const body = kept.join("\n").slice(0, maxChars);
  return wrapUntrustedCommunityContext("present", body);
}

export interface FormatCommunityDanmakuOptions {
  maxChars?: number;
  maxItemChars?: number;
}

function formatDanmakuLine(item: DanmakuDigestItem, maxItemChars: number): string {
  const sec = Math.max(0, Math.floor(Number(item.timeSec) || 0));
  const clock = formatClock(sec, { hours: "auto" });
  const text = String(item.content || "").replace(/\s+/g, " ").trim().slice(0, maxItemChars);
  if (!text) {
    return "";
  }
  const stats: string[] = [];
  if (item.count > 1) stats.push(`合并 ${item.count} 条`);
  if (item.likes !== undefined) stats.push(`${item.count > 1 ? "合计 " : ""}${item.likes} 赞`);
  return `- [${clock}] ${escapeCommunityContextText(text)}${stats.length ? `（${stats.join("，")}）` : ""}`;
}

function formatHotspots(digest: DanmakuDigest, budget: number, maxItemChars: number): string {
  if (!digest.hotspots?.length) return "";
  const clock = (sec: number) => formatClock(sec, { hours: "auto" });
  const heading = "观众互动热点（仅反映发言密度，不能据此判断内容重要性、共识或情绪）：";
  const lines: string[] = [];
  let remaining = Math.min(450, budget) - heading.length;
  for (const peak of digest.hotspots) {
    const range = `[${clock(peak.startSec)}–${clock(peak.endSec)}]`;
    const label = `- ${range} ${peak.count} 条${peak.repetitive ? "，重复或集中发送较多" : ""}`;
    if (label.length + 1 > remaining) continue;
    let line = label;
    for (const example of peak.examples) {
      const text = escapeCommunityContextText(example.content.replace(/\s+/g, " ").trim().slice(0, Math.min(maxItemChars, 40)));
      const quote = ` 「${text}」`;
      if (line.length + quote.length + 1 <= remaining) line += quote;
    }
    lines.push(line);
    remaining -= line.length + 1;
  }
  return lines.length ? [heading, ...lines].join("\n") : "";
}

export function formatCommunityDanmakuForPrompt(
  digest: DanmakuDigest | null | undefined,
  options: FormatCommunityDanmakuOptions = {}
): string {
  if (!digest) {
    return "";
  }
  const upItems = Array.isArray(digest.upItems) ? digest.upItems : [];
  const featuredItems = Array.isArray(digest.featuredItems) ? digest.featuredItems : [];
  if (upItems.length === 0 && featuredItems.length === 0 && !digest.hotspots?.length) {
    return "";
  }

  const maxChars = Math.max(400, Math.floor(Number(options.maxChars) || 3000));
  const maxItemChars = Math.max(40, Math.floor(Number(options.maxItemChars) || 120));
  const coverage = formatDanmakuCoverageNotice(digest);
  const lines: string[] = coverage ? [coverage] : [];
  if (digest.hotspots?.length || [...upItems, ...featuredItems].some(item => item.count > 1)) {
    lines.push("条数按弹幕消息计算，不能推算独立发言人数。");
  }
  let remaining = maxChars - lines.join("\n").length;

  const appendGroup = (header: string, items: DanmakuDigestItem[], group: "up" | "viewer") => {
    const kept: { timeSec: number; line: string }[] = [];
    const headerCost = header.length + (lines.length ? 1 : 0);
    const ranked = rankDanmakuItems(items, items.length, group);
    for (const item of ranked) {
      const line = formatDanmakuLine(item, maxItemChars);
      if (!line) continue;
      const cost = (kept.length ? 0 : headerCost) + 1 + line.length;
      if (cost > remaining) continue;
      kept.push({ timeSec: item.timeSec, line });
      remaining -= cost;
    }
    if (kept.length) {
      kept.sort((a, b) => a.timeSec - b.timeSec);
      lines.push(header, ...kept.map(item => item.line));
    }
  };

  appendGroup("UP 主弹幕：", upItems, "up");
  const hotspots = formatHotspots(digest, featuredItems.length ? remaining / 3 : remaining, maxItemChars);
  if (hotspots) remaining -= hotspots.length + 1;
  appendGroup("高赞精选弹幕：", featuredItems, "viewer");
  if (hotspots) lines.push(hotspots);
  return lines.length ? wrapUntrustedCommunityContext("present", lines.join("\n")) : "";
}
