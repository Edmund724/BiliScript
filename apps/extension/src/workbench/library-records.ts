import { messageText } from "@biliscript/core/ai/conversation-search";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { generalSegmentTitle, getMessageSegmentId } from "@biliscript/core/ai/general-stream";
import { buildCanonicalVideoUrl, extractBvid, extractPageIndex } from "@biliscript/core/bilibili/video-id-shared";
import { parseBiliStorageId, parseBvid } from "@biliscript/core/shared/brand";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { isRecord } from "@biliscript/core/shared/record";
import { formatBiliStorageDisplayId, isBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import {
  formatVideoRefDisplayId, fromLegacyVideoStoragePair, parseVideoRef, toVideoStorageBvid, toVideoStorageIdentity,
  toVideoStorageKey, type VideoRef
} from "@biliscript/core/shared/video-ref";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import {
  hasSubtitleTrackTier, type ConversationMetaRecord, type NoteHighlightBucketRecord,
  type PersistedConversationMessage, type SubtitleIdbStore, type SubtitlePageHeaderRecord
} from "../subtitle/idb-leaf.js";

export interface SavedVideo {
  ref: VideoRef;
  title: string;
  coverUrl?: string;
  pageIndex?: number;
  updatedAt: number;
}

interface LibraryEntry {
  id: string;
  title: string;
  detail: string;
  updatedAt: number;
  available: boolean;
  url?: string;
  coverUrl?: string;
}

export type LibraryItem = LibraryEntry & (
  | { kind: "video"; source: SavedVideo; metaMissing?: boolean }
  | { kind: "note"; draftKey: string }
  | { kind: "highlight"; videoKey: string; highlightId: string }
  | { kind: "chat"; conversationId: string; segmentId?: string }
);

export type RecentVideoChat = Pick<Extract<LibraryItem, { kind: "chat" }>, "conversationId" | "title" | "updatedAt">;

export function videoId(ref: VideoRef): string {
  return "video:" + toVideoStorageKey(ref);
}

function displayTitle(title: string, ref: VideoRef) {
  const display = ref.site === "youtube" ? ref.videoId : formatBiliStorageDisplayId(ref.bvid);
  return title.trim().replaceAll(toVideoStorageBvid(ref), display) ||
    (ref.site === "youtube" ? display : formatVideoRefDisplayId(ref));
}

function conversationSource(meta: ConversationMetaRecord): SavedVideo | undefined {
  if (!meta.isVideoContext) return;
  const context = isRecord(meta.contextRef) ? meta.contextRef : {};
  const ref = parseVideoRef(meta) ?? parseVideoRef(context);
  if (!ref) return;
  const title = meta.contextTitle || (typeof context.title === "string" ? context.title : "");
  const page = typeof context.pageIndex === "number" ? context.pageIndex :
    ref.site === "bilibili" && extractBvid(meta.contextUrl) === ref.bvid ? extractPageIndex(meta.contextUrl) : 0;
  return {
    ref, title: displayTitle(title, ref), updatedAt: meta.updatedAt,
    ...(Number.isSafeInteger(page) && page > 0 ? { pageIndex: page } : {})
  };
}

function needsVideoMeta(source: Pick<SavedVideo, "ref" | "title" | "coverUrl">): boolean {
  const { ref, title, coverUrl } = source;
  return ref.site === "bilibili" && Boolean(parseBvid(ref.bvid)) &&
    (!coverUrl || title === displayTitle("", ref));
}

function videoItem(source: SavedVideo, available: boolean): LibraryItem {
  const { ref, title, coverUrl, updatedAt, pageIndex } = source;
  const label = ref.site === "youtube" ? "YouTube" : isBiliEpisodeStorageKey(ref.bvid) ? "B 站" :
    pageIndex ? "B 站 · P" + pageIndex : "B 站 · 分 P 编号未记录";
  return {
    kind: "video", id: videoId(ref), source, title, updatedAt, available,
    metaMissing: needsVideoMeta(source),
    detail: label, url: buildCanonicalVideoUrl(ref, pageIndex),
    ...(coverUrl ? { coverUrl } : {})
  };
}

export function applyVideoMeta(item: LibraryItem, meta: { title?: string; coverUrl?: string }): void {
  if (item.kind !== "video") return;
  const ref = item.source.ref;
  const metaTitle = meta.title?.trim();
  if (metaTitle) {
    const title = displayTitle(metaTitle, ref);
    item.title = title;
    item.source.title = title;
  }
  const coverUrl = meta.coverUrl?.trim();
  if (coverUrl) {
    item.coverUrl = coverUrl;
    item.source.coverUrl = coverUrl;
  }
  item.metaMissing = false;
}

function stamp(seconds: number | null) {
  return seconds === null ? "" : "[" + formatClock(seconds, { hours: "auto" }) + "] ";
}

function highlightSource(bucket: NoteHighlightBucketRecord, from: number | null) {
  const bvid = bucket.bvid || bucket.videoKey;
  const youtube = fromLegacyVideoStoragePair({ bvid, site: bucket.site });
  if (youtube?.site === "youtube") {
    return { title: youtube.videoId, url: buildCanonicalVideoUrl(youtube, 1, "youtube", from ?? undefined) };
  }
  const bili = parseBiliStorageId(bvid);
  if (!bili) return { title: "视频高亮" };
  return { title: formatBiliStorageDisplayId(bili), url: buildCanonicalVideoUrl(bili) };
}

export interface LibraryChatMessage {
  role: "user" | "assistant";
  text: string;
}

function chatEntry(message: PersistedConversationMessage): LibraryChatMessage | undefined {
  const text = messageText(message).trim();
  if (!text) return undefined;
  return { role: message.role === "user" ? "user" : "assistant", text };
}

function formatChatLine(entry: LibraryChatMessage): string {
  return (entry.role === "user" ? "用户" : "助手") + "\n" + entry.text;
}

interface GeneralSegment {
  title: string;
  updatedAt: number;
  messages: LibraryChatMessage[];
}

async function readGeneralSegments(store: SubtitleIdbStore) {
  const result = new Map<string, GeneralSegment>();
  const stream = await store.getConversation(GENERAL_MAIN_STREAM_ID);
  for (const message of stream?.messages ?? []) {
    const entry = chatEntry(message);
    if (!entry) continue;
    const id = getMessageSegmentId("segmentId" in message && typeof message.segmentId === "string"
      ? { segmentId: message.segmentId } : undefined);
    const segment = result.get(id) ?? { title: "", updatedAt: 0, messages: [] };
    if (!segment.title && message.role === "user") {
      segment.title = generalSegmentTitle(entry.text, message.pageAnchor);
    }
    if ("createdAt" in message && typeof message.createdAt === "number") {
      segment.updatedAt = Math.max(segment.updatedAt, message.createdAt);
    }
    segment.messages.push(entry);
    result.set(id, segment);
  }
  return result;
}

export function collectVideos(headers: SubtitlePageHeaderRecord[], conversations: ConversationMetaRecord[], saved: SavedVideo[]) {
  const sources = new Map(saved.map(video => [videoId(video.ref), video]));
  for (const meta of conversations) {
    const video = conversationSource(meta);
    if (!video) continue;
    const id = videoId(video.ref);
    const known = sources.get(id);
    if (!known || known.updatedAt < video.updatedAt) sources.set(id, video);
  }
  const videos = new Map(saved.map(video => [videoId(video.ref), videoItem(video, false)]));
  for (const header of headers) {
    const ref = fromLegacyVideoStoragePair(header);
    if (!ref || !hasSubtitleTrackTier(header, "raw")) continue;
    const id = videoId(ref);
    const source: SavedVideo = sources.get(id) ?? { ref, title: displayTitle("", ref), updatedAt: header.updatedAt };
    const headerTitle = header.title ? displayTitle(header.title, ref) : "";
    const title = headerTitle || source.title;
    const coverUrl = header.coverUrl || source.coverUrl;
    const merged = { ...source, title, ...(coverUrl ? { coverUrl } : {}), updatedAt: source.updatedAt };
    sources.set(id, merged);
    videos.set(id, videoItem({
      ...merged, updatedAt: Math.max(header.updatedAt, header.lastUsed)
    }, true));
  }
  return { sources, videos };
}

function recentVideoChat(meta: ConversationMetaRecord, video: SavedVideo | undefined): RecentVideoChat {
  return {
    conversationId: meta.id,
    title: video ? displayTitle(meta.title || video.title, video.ref) : meta.title || "视频对话",
    updatedAt: meta.updatedAt
  };
}

export async function collectRecentVideoChats(store: SubtitleIdbStore): Promise<RecentVideoChat[]> {
  const chats: RecentVideoChat[] = [];
  for (const meta of await store.listConversationMetas()) {
    if (meta.kind !== "chat" || !meta.messageCount || !meta.isVideoContext || meta.id === GENERAL_MAIN_STREAM_ID) continue;
    chats.push(recentVideoChat(meta, conversationSource(meta)));
  }
  return chats;
}

export async function collectLibraryItems(store: SubtitleIdbStore, saved: SavedVideo[]): Promise<LibraryItem[]> {
  const [headers, conversations, notes, highlights] = await Promise.all([
    store.listPageHeaders(), store.listConversationMetas(), store.listNoteDrafts(), store.listNoteHighlights()
  ]);
  const { sources, videos } = collectVideos(headers, conversations, saved);
  const items = [...videos.values()];
  for (const meta of conversations) {
    if (meta.kind !== "chat" || !meta.messageCount) continue;
    if (meta.id === GENERAL_MAIN_STREAM_ID) {
      for (const [segmentId, segment] of await readGeneralSegments(store)) {
        items.push({
          kind: "chat", id: "segment:" + segmentId, segmentId, conversationId: meta.id, available: true,
          title: segment.title || "通用对话", detail: "通用对话 · " + segment.messages.length + " 条消息",
          updatedAt: segment.updatedAt || meta.createdAt
        });
      }
      continue;
    }
    if (!meta.isVideoContext) continue;
    const video = conversationSource(meta);
    const source = video ? sources.get(videoId(video.ref)) : undefined;
    const coverUrl = source?.coverUrl || video?.coverUrl;
    items.push({
      kind: "chat", id: "chat:" + meta.id, available: true, ...recentVideoChat(meta, video),
      detail: [(source?.title || video?.title), meta.messageCount + " 条消息"].filter(Boolean).join(" · "),
      ...(video ? { url: buildCanonicalVideoUrl(video.ref, video.pageIndex) } : {}),
      ...(coverUrl ? { coverUrl } : {})
    });
  }
  for (const note of notes) {
    const text = note.markdown.trim();
    if (!text) continue;
    const ref = fromLegacyVideoStoragePair(note);
    const source = ref && sources.get(videoId(ref));
    const title = text.split("\n", 1)[0]?.replace(/^#+\s*/, "").trim().slice(0, 100);
    items.push({
      kind: "note", id: "note:" + note.draftKey, draftKey: note.draftKey, available: true,
      title: title || "笔记草稿", updatedAt: note.updatedAt,
      detail: source?.title || (ref ? displayTitle("", ref) : "笔记草稿"),
      ...(ref ? { url: buildCanonicalVideoUrl(ref, source?.pageIndex) } : {}),
      ...(source?.coverUrl ? { coverUrl: source.coverUrl } : {})
    });
  }
  for (const bucket of highlights) {
    for (const highlight of bucket.items) {
      const source = highlightSource(bucket, highlight.from);
      items.push({
        kind: "highlight", id: "highlight:" + JSON.stringify([bucket.videoKey, highlight.id]),
        videoKey: bucket.videoKey, highlightId: highlight.id, available: true, ...source,
        detail: stamp(highlight.from) + highlight.text.slice(0, 120), updatedAt: highlight.createdAt
      });
    }
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

async function readSubtitles(store: SubtitleIdbStore, ref: VideoRef) {
  const { bvid, cid } = toVideoStorageIdentity(ref);
  const page = await store.getPageRecord(bvid, cid);
  if (!page) return "";
  const preferred = page.preferredTrackId && subtitleSourceKey({ kind: "track", trackId: page.preferredTrackId });
  const tracks = Object.values(page.rawTracks).filter(track => track.items.length);
  const rank = (track: typeof tracks[number]) => track.kind === "manual" ? 3 :
    track.trackKey === preferred ? 2 : track.kind === "srt" ? 1 : 0;
  const best = tracks.sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)[0];
  return best?.items.map(line => stamp(line.from) + line.content).join("\n") ?? "";
}

export function createBodyReader(store: SubtitleIdbStore) {
  let segments: ReturnType<typeof readGeneralSegments> | undefined;
  const buckets = new Map<string, ReturnType<SubtitleIdbStore["getNoteHighlights"]>>();
  return async (item: LibraryItem): Promise<string> => {
    switch (item.kind) {
      case "note":
        return (await store.getNoteDraft(item.draftKey))?.markdown.trim() ?? "";
      case "highlight": {
        const bucket = buckets.get(item.videoKey) ?? store.getNoteHighlights(item.videoKey);
        buckets.set(item.videoKey, bucket);
        const entry = (await bucket)?.items.find(mark => mark.id === item.highlightId);
        return entry ? stamp(entry.from) + entry.text : "";
      }
      case "chat": {
        if (item.segmentId) {
          segments ??= readGeneralSegments(store);
          return ((await segments).get(item.segmentId)?.messages ?? []).map(formatChatLine).join("\n\n");
        }
        const record = await store.getConversation(item.conversationId);
        return (record?.messages ?? []).map(chatEntry).filter((entry): entry is LibraryChatMessage => Boolean(entry))
          .map(formatChatLine).join("\n\n");
      }
      case "video":
        return readSubtitles(store, item.source.ref);
      default:
        return item satisfies never;
    }
  };
}

export async function readChatMessages(
  store: SubtitleIdbStore,
  item: Extract<LibraryItem, { kind: "chat" }>
): Promise<LibraryChatMessage[]> {
  if (item.segmentId) {
    return (await readGeneralSegments(store)).get(item.segmentId)?.messages ?? [];
  }
  const record = await store.getConversation(item.conversationId);
  return (record?.messages ?? []).map(chatEntry).filter((entry): entry is LibraryChatMessage => Boolean(entry));
}
