import { buildCanonicalVideoUrl, extractPageIndexFromUrl, extractVideoId } from "@biliscript/core/bilibili/video-id-shared";
import { parseBiliStorageId } from "@biliscript/core/shared/brand";
import { isLiveTextToolSummary, type ConversationSummaryItem, type OrdinaryConversation } from "@biliscript/reader/chat/conversation-types";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";

export function resolveBiliHistoryUrl(conv: OrdinaryConversation | ConversationSummaryItem): string {
  const ref = conv.contextRef;
  const url = conv.contextUrl || ref?.url || "";
  const id = parseBiliStorageId(ref?.bvid) ??
    parseBiliStorageId("bvid" in conv ? conv.bvid : null) ??
    parseBiliStorageId(conv.contextKey.match(/^video:([^|]+)\|/)?.[1]) ??
    parseBiliStorageId(extractVideoId(url));
  if (!id) return "";
  const page = ref?.pageIndex && ref.pageIndex > 1 ? ref.pageIndex : extractPageIndexFromUrl(url);
  return buildCanonicalVideoUrl(id, page, "bilibili");
}

export function resolveConversationSite(conversation: ConversationSummaryItem): SiteId {
  if (conversation.site) {
    return normalizeSiteId(conversation.site);
  }
  if (!isLiveTextToolSummary(conversation) && conversation.contextRef?.site) {
    return normalizeSiteId(conversation.contextRef.site);
  }
  const contextKey = String(conversation.contextKey || "").trim();
  if (contextKey.startsWith("video:youtube:")) {
    return "youtube";
  }
  const rawUrl =
    (!isLiveTextToolSummary(conversation) ? conversation.contextRef?.url : "") ||
    conversation.contextUrl;
  return normalizeSiteId(detectSiteFromUrl(rawUrl));
}

export function resolveConversationVideoUrl(conversation: ConversationSummaryItem, site: SiteId): string {
  if (!conversation.isVideoContext) {
    return "";
  }
  if (site === "bilibili") {
    const directUrl = resolveBiliHistoryUrl(conversation);
    if (directUrl) return directUrl;
  }
  const candidates: string[] = [
    String(conversation.contextUrl || "").trim(),
    String(conversation.contextRef?.url || "").trim()
  ];
  const contextKey = String(conversation.contextKey || "").trim();
  if (contextKey.startsWith("video:youtube:")) {
    const videoId = contextKey.slice("video:youtube:".length).split("|")[0]?.trim() || "";
    if (videoId) {
      candidates.push(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
    }
  }
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch {
      continue;
    }
  }
  return "";
}
