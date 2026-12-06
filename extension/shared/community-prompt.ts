import type { SiteId } from "./site.js";
import type { HotComment, HotCommentsStatus } from "./video-dto.js";
import { escapeCommunityContextText, wrapUntrustedCommunityContext } from "./community-context.js";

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

export function formatHotCommentsIssueNotice(input: {
  status?: HotCommentsStatus;
  error?: string;
  disabled?: boolean;
  includeComments?: boolean;
}): string {
  if (input.disabled) return input.includeComments ? "评论区已关闭，未纳入评论区。" : "";
  if (input.status !== "fetch_failed") return "";
  const reason = String(input.error || "").trim() || "未知错误";
  return input.includeComments
    ? `评论区获取失败（${reason}）`
    : `热评没拿到（${reason}）：本次概览没有评论目录。`;
}
