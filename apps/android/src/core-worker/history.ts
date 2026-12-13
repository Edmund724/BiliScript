import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { AiContext } from "@biliscript/core/ai/types";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";

const historyFamily = "androidHistory:";
export const overviewFamily = "androidOverview:";
export const draftKey = (clipKey: string) => `androidDraft:${clipKey}`;
const conversationFamily = "androidConversation:";
export const conversationPrefix = (clipKey: string) => `${conversationFamily}${clipKey}:`;

interface HistoryClip {
  input: string;
  title: string;
  author: string;
}

export function createHistory(storage: StoragePort) {
  async function restore(clipKey: string) {
    const overview = await storage.get("cache", overviewFamily + clipKey) as OverviewAnalysis | undefined;
    const noteDraft = await storage.get("user-asset", draftKey(clipKey));
    return { overview: overview ?? null, noteDraft: typeof noteDraft === "string" ? noteDraft : "" };
  }

  async function record(clipKey: string, clip: AiContext) {
    const restored = await restore(clipKey);
    const title = clip.title || clip.bvid || "";
    const part = (clip.pageCount ?? 1) > 1 && !decodeBiliEpisodeStorageKey(clip.bvid)
      ? [`P${clip.pageIndex}`, clip.pageTitle].filter(Boolean).join(" ") : "";
    const entry: HistoryClip = {
      input: clip.url!,
      title: [title, part].filter(Boolean).join(" · "),
      author: clip.author ?? ""
    };
    await storage.writeCacheEntry(historyFamily + clipKey, entry, { family: historyFamily, clipKey });
    return restored;
  }

  async function list(keyword: string) {
    const entries = await storage.listCacheEntries(historyFamily);
    const clips = await storage.getMany("cache", entries.map(entry => entry.key));
    const conversations = await storage.listKeys("user-asset", conversationFamily);
    const withChats = new Set(conversations.map(name => name.slice(conversationFamily.length).split(":")[0]));
    const query = keyword.trim().toLowerCase();
    const items = [];
    for (const { key, clipKey } of entries) {
      const clip = clips[key] as HistoryClip | undefined;
      if (!clip) continue;
      const { overview, noteDraft } = await restore(clipKey);
      const summary = overview?.summary ?? "";
      const match = [clip.title, clip.author, clip.input, summary, noteDraft]
        .some(text => text.toLowerCase().includes(query));
      if (!match) continue;
      items.push({
        ...clip, clipKey,
        excerpt: (noteDraft.trim() || summary).slice(0, 120),
        hasDraft: Boolean(noteDraft.trim()),
        hasOverview: Boolean(overview),
        hasChat: withChats.has(clipKey)
      });
    }
    return items;
  }

  async function remove(clipKey: string) {
    const entries = (await storage.listCacheEntries()).filter(entry => entry.clipKey === clipKey);
    if (!entries.some(entry => entry.family === historyFamily)) return;
    await storage.remove("cache", entries.map(entry => entry.key));
  }

  return { record, list, remove };
}
