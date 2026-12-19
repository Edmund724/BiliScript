import { formatDanmakuCoverageNotice } from "./community-notice.js";
import { rankDanmakuItems } from "./danmaku-digest.js";
import { formatClock } from "./clock-text.js";
import type { SiteId } from "./site.js";
import type {
  DanmakuDigest,
  DanmakuDigestItem,
  HotComment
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
  return [...authorItems, ...otherItems].slice(0, safeMax);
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
    }
    const prefix = tags.length > 0 ? `[${tags.join("·")}] ` : "";
    const uname = String(comment.uname || "匿名").trim() || "匿名";
    const like = Number(comment.like || 0) || 0;
    const msg = String(comment.message || "").replace(/\s+/g, " ").trim().slice(0, maxMessageChars);
    const lines = [`- ${prefix}${uname}（${like}赞）：${msg}`];
    if (maxSubReplies > 0 && Array.isArray(comment.subReplies) && comment.subReplies.length > 0) {
      const authorSubs = comment.subReplies.filter((sub) => sub.isAuthor === true);
      const otherSubs = comment.subReplies.filter((sub) => sub.isAuthor !== true);
      const pickedSubs = [...authorSubs, ...otherSubs].slice(0, maxSubReplies);
      for (const sub of pickedSubs) {
        const subMsg = String(sub.message || "").replace(/\s+/g, " ").trim().slice(0, 180);
        if (!subMsg) {
          continue;
        }
        const subPrefix = sub.isAuthor === true ? `[${ownerRoleLabel}回复] ` : "";
        const subUname = String(sub.uname || "匿名").trim() || "匿名";
        lines.push(`  - ${subPrefix}${subUname}：${subMsg}`);
      }
    }
    return lines.join("\n");
  };

  const formattedEntries = selected.map(formatSingle);
  const kept: string[] = [];
  let usedChars = 0;
  for (const entry of formattedEntries) {
    if (kept.length > 0 && usedChars + entry.length + 1 > maxChars) {
      break;
    }
    kept.push(entry);
    usedChars += entry.length + 1;
  }
  const body = escapeCommunityContextText(kept.join("\n"));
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
  const likes = item.likes === undefined ? "" : `（${item.likes} 赞）`;
  return `- [${clock}] ${escapeCommunityContextText(text)}${likes}`;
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
  if (upItems.length === 0 && featuredItems.length === 0) {
    return "";
  }

  const maxChars = Math.max(400, Math.floor(Number(options.maxChars) || 3000));
  const maxItemChars = Math.max(40, Math.floor(Number(options.maxItemChars) || 120));
  const coverage = formatDanmakuCoverageNotice(digest);
  const lines: string[] = coverage ? [coverage] : [];
  let remaining = maxChars - coverage.length;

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
  appendGroup("高赞精选弹幕：", featuredItems, "viewer");
  return lines.length ? wrapUntrustedCommunityContext("present", lines.join("\n")) : "";
}
