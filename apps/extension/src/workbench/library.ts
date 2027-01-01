import { isRecord } from "@biliscript/core/shared/record";
import { isVideoRef, toLegacyVideoStoragePair } from "@biliscript/core/shared/video-ref";
import { editUnderLibraryLock, LIBRARY_KEY } from "./library-edits.js";
import type { SubtitleIdbStore } from "../subtitle/idb-leaf.js";
import { CONVERSATIONS_SYNC_SIGNAL_KEY } from "../shared/messaging-protocol.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import {
  applyVideoMeta, collectLibraryItems, collectRecentVideoChats, collectVideos, createBodyReader, readChatMessages, videoId,
  type LibraryChatMessage, type LibraryItem, type RecentVideoChat, type SavedVideo
} from "./library-records.js";

export type { LibraryChatMessage, LibraryItem, RecentVideoChat };

export function watchVideoChats(refresh: () => void) {
  return watchStorageKeys(changes => {
    const signal = changes[CONVERSATIONS_SYNC_SIGNAL_KEY]?.newValue;
    if (!isRecord(signal)) return;
    if (signal.op === "clear" || signal.op === "delete") return refresh();
    if (signal.op !== "upsert") return;
    const video = isRecord(signal.summary) && signal.summary.kind === "chat" && signal.summary.isVideoContext;
    if (video || (Array.isArray(signal.prunedIds) && signal.prunedIds.length)) refresh();
  }, { local: [CONVERSATIONS_SYNC_SIGNAL_KEY] });
}

export function loadRecentVideoChats() {
  return collectRecentVideoChats(resolveActiveSubtitleStore());
}

export interface LibraryTopic {
  id: string;
  name: string;
  itemIds: string[];
}

interface LibraryOrganization {
  favorites: string[];
  topics: LibraryTopic[];
}

export interface LibrarySnapshot extends LibraryOrganization {
  videoChats: RecentVideoChat[];
  items: LibraryItem[];
}

interface LibraryState extends LibraryOrganization {
  videos: SavedVideo[];
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === "string");
}

function isState(value: unknown): value is LibraryState {
  return isRecord(value) && isIdList(value.favorites) &&
    Array.isArray(value.topics) && value.topics.every(topic => isRecord(topic) &&
      typeof topic.id === "string" && typeof topic.name === "string" && isIdList(topic.itemIds)) &&
    Array.isArray(value.videos) && value.videos.every(video => isRecord(video) && isVideoRef(video.ref) &&
      typeof video.title === "string" && (video.coverUrl === undefined || typeof video.coverUrl === "string") &&
      Number.isFinite(video.updatedAt) &&
      (video.pageIndex === undefined || Number.isSafeInteger(video.pageIndex)));
}

async function readState(store: SubtitleIdbStore): Promise<LibraryState> {
  const value = await store.getStoreMeta(LIBRARY_KEY);
  if (value === null) return { favorites: [], topics: [], videos: [] };
  if (!isState(value)) throw new Error("收藏与专题记录格式异常，已停止写入。请检查扩展版本。");
  return value;
}

export async function loadLibrary(): Promise<LibrarySnapshot> {
  const store = resolveActiveSubtitleStore();
  const { favorites, topics, videos } = await readState(store);
  const { items, videoChats } = await collectLibraryItems(store, videos);
  const ids = new Set(items.map(item => item.id));
  return {
    items, videoChats, favorites: favorites.filter(id => ids.has(id)),
    topics: topics.map(topic => ({ ...topic, itemIds: topic.itemIds.filter(id => ids.has(id)) }))
  };
}

export async function searchLibrary(
  items: LibraryItem[], query: string, signal?: AbortSignal
): Promise<LibraryItem[]> {
  signal?.throwIfAborted();
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  const store = resolveActiveSubtitleStore();
  const matches = new Set<string>();
  const chats = new Map<string, string>();
  const read = createBodyReader(store);
  for (const item of items) {
    if ([item.title, item.detail, item.url].some(field => field?.toLowerCase().includes(needle))) {
      matches.add(item.id);
    } else if (item.kind === "chat" && !item.segmentId) {
      chats.set(item.conversationId, item.id);
    } else if (item.available) {
      const text = await read(item);
      signal?.throwIfAborted();
      if (text.toLowerCase().includes(needle)) matches.add(item.id);
    }
  }
  const ids = [...chats.keys()];
  for (let i = 0; i < ids.length; i += 64) {
    const hits = await store.searchConversationMessages(ids.slice(i, i + 64), needle);
    signal?.throwIfAborted();
    for (const hit of hits) {
      const id = chats.get(hit.id);
      if (id) matches.add(id);
    }
  }
  return items.filter(item => matches.has(item.id));
}

export function createLibraryReader() {
  const read = createBodyReader(resolveActiveSubtitleStore());
  return async (item: LibraryItem): Promise<string> => {
    const text = await read(item);
    if (text) return text;
    if (item.kind === "video") throw new Error("本机没有可用字幕，请打开原视频读取后重试。");
    throw new Error("资料已移除或没有可用正文，请刷新我的资料。");
  };
}

export function readLibraryItem(item: LibraryItem): Promise<string> {
  return createLibraryReader()(item);
}

export async function readLibraryChatMessages(
  item: Extract<LibraryItem, { kind: "chat" }>
): Promise<LibraryChatMessage[]> {
  const messages = await readChatMessages(resolveActiveSubtitleStore(), item);
  if (messages.length) return messages;
  throw new Error("资料已移除或没有可用正文，请刷新我的资料。");
}

export async function updateVideoMeta(item: LibraryItem, meta: { title?: string; coverUrl?: string }): Promise<void> {
  if (item.kind !== "video") return;
  applyVideoMeta(item, meta);
  const ref = item.source.ref;
  const pair = toLegacyVideoStoragePair(ref);
  const title = meta.title?.trim();
  const coverUrl = meta.coverUrl?.trim();
  await resolveActiveSubtitleStore().updatePageMeta({
    videoRef: ref,
    bvid: pair.bvid,
    cid: pair.cid,
    site: ref.site,
    ...(title ? { title } : {}),
    ...(coverUrl ? { coverUrl } : {})
  });
}

function editLibrary(edit: (state: LibraryState) => void): Promise<void> {
  return editUnderLibraryLock(async () => {
    const store = resolveActiveSubtitleStore();
    const state = await readState(store);
    edit(state);
    const linked = new Set([...state.favorites, ...state.topics.flatMap(topic => topic.itemIds)]);
    const linkedVideoIds = [...linked].filter(id => id.startsWith("video:"));
    if (linkedVideoIds.length) {
      const [headers, conversations] = await Promise.all([store.listPageHeaders(), store.listConversationMetas()]);
      const indexed = collectVideos(headers, conversations, state.videos);
      state.videos = linkedVideoIds.map(id => {
        const item = indexed.videos.get(id);
        if (item?.kind !== "video") throw new Error("部分视频已不在本机，请刷新我的资料后重新选择。");
        return item.source;
      });
    } else {
      state.videos = [];
    }
    await store.putStoreMeta(LIBRARY_KEY, state);
  });
}

export function toggleFavorite(item: LibraryItem): Promise<void> {
  return editLibrary(state => {
    if (state.favorites.includes(item.id)) {
      state.favorites = state.favorites.filter(id => id !== item.id);
    } else {
      state.favorites.push(item.id);
      if (item.kind === "video") state.videos.push(item.source);
    }
  });
}

export function createTopic(name: string, itemIds: string[]): Promise<void> {
  return editLibrary(state => {
    const title = name.trim();
    if (!title) throw new Error("请输入专题名称。");
    if (state.topics.some(topic => topic.name === title)) throw new Error("已有同名专题，请更换名称。");
    state.topics.push({ id: crypto.randomUUID(), name: title, itemIds: [...new Set(itemIds)] });
  });
}

export function updateTopicItems(id: string, itemIds: string[], action: "add" | "remove"): Promise<void> {
  return editLibrary(state => {
    const topic = state.topics.find(entry => entry.id === id);
    if (!topic) throw new Error("专题已删除，请刷新我的资料。");
    const members = new Set(topic.itemIds);
    for (const item of itemIds) {
      if (action === "add") members.add(item);
      else members.delete(item);
    }
    topic.itemIds = [...members];
  });
}

export function deleteTopic(id: string): Promise<void> {
  return editLibrary(state => {
    state.topics = state.topics.filter(topic => topic.id !== id);
  });
}
