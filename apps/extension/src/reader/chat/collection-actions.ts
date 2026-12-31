import type { BackgroundBatchPart } from "@biliscript/core/ai/batch-summary";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { pickCollectionVideos } from "@biliscript/reader/views/collection-picker";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  getAtMentionCategoryLabel, MAX_ATTACHED_AT_MENTIONS, stripAtMentionToken,
  type ActiveAtMentionQuery, type AtMentionItem
} from "../../chat/at-mentions.js";
import type { CollectionIntent } from "../../shared/collection-actions.js";
import type { ChatAtMentionsUi } from "./at-mentions-ui.js";
import type { createBackgroundBatchClient } from "./background-batch-client.js";
import type { ReaderChatModelPanel } from "./model-panel.js";
import { reviewCollection } from "./collection-review.js";

type Source = "folders" | "watchlater";

interface Options {
  input: HTMLTextAreaElement;
  general: boolean;
  batch: ReturnType<typeof createBackgroundBatchClient>;
  models(): ReaderChatModelPanel;
  mentions: ChatAtMentionsUi;
  defaultPrompt(): string;
  notice(text: string): void;
}

function mention(part: BackgroundBatchPart): AtMentionItem {
  const target = part.bvid + "?p=" + part.pageIndex;
  return {
    id: "collection:" + target,
    category: "collection-video",
    categoryLabel: getAtMentionCategoryLabel("collection-video"),
    label: part.title,
    target,
    site: "bilibili",
    url: "https://www.bilibili.com/video/" + target,
    searchText: part.title + " " + part.bvid
  };
}

export function createCollectionActions({ input, general, batch, models, mentions, defaultPrompt, notice }: Options) {
  let session: AbortController | undefined;

  async function open(selection: Source | CollectionIntent, query?: ActiveAtMentionQuery | null, initial: CollectionIntent["action"] = "summary") {
    const root = input.closest<HTMLElement>("#" + ids.readingView);
    if (!root) return;
    session?.abort();
    session = new AbortController();
    const { signal } = session;
    const original = input.value;
    try {
      const bvids = typeof selection === "string"
        ? await pickCollectionVideos({ root, source: selection, query: batch.queryCollections, signal })
        : selection.bvids;
      if (!bvids?.length || signal.aborted) return;
      if (query && original === input.value) {
        const stripped = stripAtMentionToken(original, query.triggerStart, query.triggerEnd);
        input.value = stripped.value;
        input.setSelectionRange(stripped.caret, stripped.caret);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const action = typeof selection === "string" ? initial : selection.action;
      await reviewCollection({
        root, intent: { bvids, action }, batch, models: models(), defaultPrompt: defaultPrompt(), signal,
        ask(parts) {
          const items = parts.map(mention);
          if (general) {
            const existing = new Set(input.value.split(/\s+/));
            const links = items.map(item => item.url).filter(url => url && !existing.has(url));
            if (links.length) {
              input.value = [input.value, ...links].filter(Boolean).join("\n") + "\n";
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
          } else {
            const existing = mentions.getAttachedMentions();
            const additions = items.filter(item => !existing.some(old => old.target === item.target || old.url === item.url));
            if (additions.length + existing.length > MAX_ATTACHED_AT_MENTIONS) {
              throw new Error(`已有 ${existing.length} 项引用，最多再添加 ${MAX_ATTACHED_AT_MENTIONS - existing.length} 项。`);
            }
            mentions.restoreAttachedMentions(additions);
          }
          queueMicrotask(() => input.focus({ preventScroll: true }));
        }
      });
    } catch (error) {
      if (!signal.aborted) notice(getErrorMessage(error));
    }
  }

  return {
    openCollection: (intent: CollectionIntent) => void open(intent),
    pickCollection: (source: Source, query?: ActiveAtMentionQuery | null) => void open(source, query),
    pickForChat: (source: Source, query: ActiveAtMentionQuery | null) => void open(source, query, "ask"),
    dispose: () => session?.abort()
  };
}
