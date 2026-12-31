import type { BackgroundBatchPart } from "@biliscript/core/ai/batch-summary";
import { buildContextKey } from "@biliscript/core/ai/conversation";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { fetchBiliTargetUnit } from "@biliscript/core/bilibili/video-api";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { buildSubtitleSectionLines, shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import { linkifyNoteTimestamps } from "@biliscript/core/notes/template";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { renderSubtitleBatch, subtitleFileName } from "@biliscript/core/subtitle/export";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { isLocalSubtitleOrigin, subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import type { CollectionExportFormat, CollectionExportResult } from "../chat/background-batch-protocol.js";
import { buildSubtitlePageId, type SubtitleIdbStore } from "../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { readLinkedSubtitles } from "./offscreen-linked-video.js";

function markdownText(value: string) {
  return escapeHtml(value.replace(/\s+/g, " ").trim()).replace(/[\\`*_\[\]~|]/g, "\\$&");
}

function partTitle(part: BackgroundBatchPart) {
  return [part.videoTitle, "P" + part.pageIndex, part.title || part.bvid].filter(Boolean).join(" · ");
}

function videoLink(part: BackgroundBatchPart) {
  return buildCanonicalVideoUrl(part.bvid, part.pageIndex, "bilibili");
}

function withTimestamps(markdown: string, part: BackgroundBatchPart) {
  return linkifyNoteTimestamps(markdown, { site: "bilibili", pageUrl: videoLink(part), bvid: part.bvid });
}

async function readSubtitles(part: BackgroundBatchPart, store: SubtitleIdbStore, signal: AbortSignal) {
  const page = await store.getPageRecord(part.bvid, part.cid, "bilibili");
  signal.throwIfAborted();
  if (page) {
    const tracks = Object.values(page.rawTracks);
    const preferred = page.preferredTrackId && subtitleSourceKey({ kind: "track", trackId: page.preferredTrackId });
    const rank = (track: typeof tracks[number]) => track.kind === "manual" ? 3 :
      track.trackKey === preferred ? 2 : track.kind === "srt" ? 1 : 0;
    for (const track of tracks.sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)) {
      const items = normalizeSubtitleItems(track.items);
      const check = validateSubtitleByDuration(items, part.duration);
      if (check.ok || (isLocalSubtitleOrigin(track.kind) && check.reason === "too-short")) return items;
    }
  }

  const transport: JsonTransport = (url, options) => bgFetchJson(url, {
    ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal
  });
  const unit = await fetchBiliTargetUnit(transport, { kind: "ugc", bvid: part.bvid }, { pageIndex: part.pageIndex });
  signal.throwIfAborted();
  if (unit.realBvid !== part.bvid || unit.storageBvid !== part.bvid || unit.cid !== part.cid ||
      unit.pageIndex !== part.pageIndex || (!unit.page && part.pageIndex > 1) || unit.isPreview || unit.meta.upowerBlocked) {
    throw new Error("视频已变更或受限");
  }
  return (await readLinkedSubtitles(unit, transport, signal, store))?.items;
}

async function readNotes(
  part: BackgroundBatchPart, store: SubtitleIdbStore, ids: readonly string[], signal: AbortSignal
) {
  const draft = await store.getNoteDraft(buildSubtitlePageId(part.bvid, part.cid, "bilibili"));
  const contextKey = buildContextKey(part);
  const sections = new Map<string, string>();
  if (draft?.markdown.trim()) sections.set("笔记草稿", draft.markdown.trim());
  for (const id of ids) {
    signal.throwIfAborted();
    const chat = await store.getConversation(id);
    if (!chat?.messages || chat.contextKey !== contextKey || !chat.isVideoContext || chat.kind !== "chat") continue;
    for (const msg of chat.messages.slice().reverse()) {
      if (msg.role !== "assistant" || msg.stopped || !msg.content) continue;
      const section = msg.turnKind === "video-note" ? "视频笔记" : msg.turnKind === "player-ai" ? "视频总结" : "";
      if (!section || sections.has(section)) continue;
      const text = msg.content.replace(/<think\b[^>]*>[^]*?(?:<\/think>|$)|<\/think>/gi, "").trim();
      if (text) sections.set(section, text);
    }
    if (sections.has("视频笔记") && sections.has("视频总结")) break;
  }
  const shown = new Set<string>();
  const body: string[] = [];
  for (const [heading, text] of sections) {
    if (shown.has(text)) continue;
    shown.add(text);
    body.push("### " + heading, withTimestamps(text, part));
  }
  return body.join("\n\n");
}

export async function exportCollectionParts(
  parts: readonly BackgroundBatchPart[], format: CollectionExportFormat, signal: AbortSignal
): Promise<CollectionExportResult> {
  signal.throwIfAborted();
  const store = resolveActiveSubtitleStore();
  const result: CollectionExportResult = { files: [], failures: [] };
  const contents: string[] = [];
  const notes: string[] = [];
  const byContext = new Map<string, string[]>();
  if (format === "notes") {
    for (const part of parts) byContext.set(buildContextKey(part), []);
    for (const meta of await store.listConversationMetas()) {
      if (meta.isVideoContext && meta.kind === "chat") byContext.get(meta.contextKey)?.push(meta.id);
    }
  }

  for (const part of parts) {
    signal.throwIfAborted();
    const title = partTitle(part);
    const fail = (why: string) => result.failures.push({ bvid: part.bvid, reason: title + "：" + why });
    if (part.blocked) {
      fail("视频受限，请检查播放权限。");
      continue;
    }
    try {
      const label = markdownText(title);
      if (format === "notes") {
        const body = await readNotes(part, store, byContext.get(buildContextKey(part)) ?? [], signal);
        if (!body) {
          fail("没有保存的笔记或已完成的总结。");
          continue;
        }
        const anchor = "part-" + (notes.length + 1);
        contents.push("- [" + label + "](#" + anchor + ")");
        notes.push('<a id="' + anchor + '"></a>\n\n## [' + label + "](" + videoLink(part) + ")\n\n" + body);
        continue;
      }

      const items = await readSubtitles(part, store, signal);
      if (!items?.length) {
        fail("没有本地或平台字幕，请先转写再导出。");
        continue;
      }
      const name = subtitleFileName({
        title: part.bvid + "-P" + part.pageIndex + "-" + part.title, site: "bilibili",
        bvid: part.bvid, language: "", uploadDate: "", includeDateInFilename: false,
        extension: format === "md" ? "txt" : format
      });
      if (format === "md") {
        const lines = buildSubtitleSectionLines(
          items.map(item => ({ ...item, content: markdownText(item.content) })), [],
          { includeTimestampInBody: true }, shouldShowHoursInNote({ videoDuration: part.duration }, items)
        );
        const content = "# [" + label + "](" + videoLink(part) + ")\n\n" + withTimestamps(lines.join("\n\n"), part);
        result.files.push({ name: name.replace(/\.txt$/, ".md"), content });
      } else {
        const content = renderSubtitleBatch({ body: items, offset: 0, extension: format, includeTimestampInBody: true });
        result.files.push({ name, content });
      }
    } catch {
      signal.throwIfAborted();
      fail(format === "notes" ? "读取本机笔记失败，请重试。" : "读取字幕失败，请检查网络、分 P 和播放权限后重试。");
    }
  }
  signal.throwIfAborted();
  if (notes.length) {
    result.files.push({
      name: "BiliScript-视频笔记.md",
      content: ["# 视频笔记", "## 目录", contents.join("\n"), ...notes].join("\n\n")
    });
  }
  return result;
}
