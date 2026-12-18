import type {
  ManageVideoNotesExecutionRequest,
  ManageVideoNotesExecutionResult
} from "../ai/manage-video-notes-tool.js";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import { formatClock } from "@biliscript/core/shared/clock-text";
import type { SiteId } from "@biliscript/reader/shared/site";
import {
  dispatchNoteExport,
  type DispatchNoteExportOptions,
  type DispatchNoteExportResult
} from "./export-actions.js";
import {
  addVideoHighlight,
  resolveHighlightVideoKey,
  type AddNoteHighlightInput,
  type NoteHighlightItem
} from "./highlights-store.js";
import {
  appendToVideoNoteDraft,
  listMarkdownSectionHeadings,
  loadVideoNoteDraft,
  replaceVideoNoteDraftSection,
  saveVideoNoteDraft
} from "./note-draft-store.js";
import { getLatestCapturedFrames, type NoteKeyframeCandidate } from "@biliscript/reader/notes/turn-frame-cache";

const READ_MAX = 12_000;

export interface ActiveVideoNoteContext {
  site: SiteId;
  bvid: string;
  cid: string;
  aid: string;
  url: string;
  contextKey: string;
}

export interface VideoNotesToolExecutorDeps {
  getActiveContext?: () => ActiveVideoNoteContext | null;
  addHighlight?: (videoKey: string, input: AddNoteHighlightInput) => Promise<{ item: NoteHighlightItem | null; added: boolean; items: NoteHighlightItem[] }>;
  loadDraft?: typeof loadVideoNoteDraft;
  saveDraft?: typeof saveVideoNoteDraft;
  appendDraft?: typeof appendToVideoNoteDraft;
  replaceDraftSection?: typeof replaceVideoNoteDraftSection;
  dispatchExport?: (options?: DispatchNoteExportOptions) => Promise<DispatchNoteExportResult>;
  getCapturedFrames?: () => readonly NoteKeyframeCandidate[];
  onHighlightsMutated?: (items: NoteHighlightItem[]) => void;
}

export function resolveCurrentVideoNoteContext(): ActiveVideoNoteContext | null {
  const c = chatSessionState.contextData, clip = state.clip;
  if (c && c.isVideoContext === false) return null;
  const bvid = String(c?.bvid || clip.bvid || "").trim();
  const url = String(c?.url || clip.currentUrl || (typeof location !== "undefined" ? location.href : "")).trim();
  if (!bvid && !url) return null;
  return {
    site: (c?.site ?? clip.site ?? "bilibili") as SiteId,
    bvid,
    cid: String(c?.cid || clip.cid || "").trim(),
    aid: String(c?.aid || clip.aid || "").trim(),
    url,
    contextKey: String(chatSessionState.currentConversationMeta?.contextKey || chatSessionState.currentContextKey || "").trim()
  };
}

const fail = (error: string): ManageVideoNotesExecutionResult => ({ ok: false, error, content: error });

export function createVideoNotesToolExecutor(deps: VideoNotesToolExecutorDeps = {}) {
  const getCtx = deps.getActiveContext ?? resolveCurrentVideoNoteContext;
  const addHl = deps.addHighlight ?? addVideoHighlight;
  const loadD = deps.loadDraft ?? loadVideoNoteDraft;
  const saveD = deps.saveDraft ?? saveVideoNoteDraft;
  const appendD = deps.appendDraft ?? appendToVideoNoteDraft;
  const replaceSec = deps.replaceDraftSection ?? replaceVideoNoteDraftSection;
  const runExport = deps.dispatchExport ?? dispatchNoteExport;
  const getFrames = deps.getCapturedFrames ?? getLatestCapturedFrames;

  return async function executeVideoNotesTool(req: ManageVideoNotesExecutionRequest): Promise<ManageVideoNotesExecutionResult> {
    const ctx = getCtx();
    if (!ctx) return fail("缺少视频上下文");

    if (req.action === "add_highlight") {
      const key = resolveHighlightVideoKey(ctx.bvid, ctx.url, ctx.site);
      const text = String(req.text || "").trim();
      if (!key || !text) return fail("写入高亮失败");
      const from = typeof req.timestamp === "number" && Number.isFinite(req.timestamp) && req.timestamp >= 0 ? req.timestamp : null;
      const res = await addHl(key, { text, from, source: req.source === "overview" ? "overview" : "subtitle" });
      if (!res.item) return fail("写入高亮失败");
      if (res.added) deps.onHighlightsMutated?.(res.items);
      const t = from !== null ? `（${formatClock(from, { hours: "auto" })}）` : "";
      return {
        ok: true,
        meta: res.added ? `共 ${res.items.length} 条` : "已去重",
        resultCount: res.items.length,
        content: res.added ? `已将金句写入高亮${t}，共 ${res.items.length} 条。` : `该高亮已存在${t}，共 ${res.items.length} 条。`
      };
    }

    if (req.action === "read_draft") {
      const rec = await loadD(ctx);
      if (!rec?.markdown.trim()) return { ok: true, meta: "暂无草稿", resultCount: 0, content: "暂无草稿（0 字）。" };
      const hs = listMarkdownSectionHeadings(rec.markdown);
      const body = rec.markdown.length > READ_MAX ? `${rec.markdown.slice(0, READ_MAX)}\n…（已截断）` : rec.markdown;
      return { ok: true, meta: `${rec.markdown.length} 字`, resultCount: hs.length, content: `${rec.markdown.length} 字；小节：${hs.join("/") || "无"}\n\n${body}` };
    }

    if (req.action === "append_draft") {
      const res = await appendD(ctx, String(req.content || "").trim(), req.heading ? { heading: req.heading } : undefined);
      if (!res.ok) return fail(res.error || "追加失败");
      return {
        ok: true,
        meta: `${res.charCount} 字`,
        resultCount: res.record ? listMarkdownSectionHeadings(res.record.markdown).length : 0,
        content: `已追加草稿，共 ${res.charCount} 字。`
      };
    }

    if (req.action === "replace_section") {
      const h = String(req.heading || "").trim(), c = String(req.content || "").trim();
      if (!h || !c) return fail("缺少 heading 或 content");
      const res = await replaceSec(ctx, h, c);
      if (!res.ok) return fail(res.error || "更新失败");
      return {
        ok: true,
        meta: `${res.charCount} 字`,
        resultCount: res.record ? listMarkdownSectionHeadings(res.record.markdown).length : 0,
        content: `${res.replaced ? "已替换" : "已新增"}「${h}」，共 ${res.charCount} 字。`
      };
    }

    if (req.action === "replace_draft") {
      const res = await saveD(ctx, String(req.content ?? ""));
      if (!res.ok) return fail(res.error || "更新失败");
      return res.record
        ? { ok: true, meta: `${res.charCount} 字`, resultCount: listMarkdownSectionHeadings(res.record.markdown).length, content: `已更新草稿，共 ${res.charCount} 字。` }
        : { ok: true, meta: "已清空", resultCount: 0, content: "已清空草稿。" };
    }

    const md = (typeof req.content === "string" ? req.content.trim() : "") || (await loadD(ctx))?.markdown?.trim() || "";
    if (!md) return fail("草稿为空");
    const target: NoteExportTarget | undefined = req.target === "obsidian" || req.target === "download" ? req.target : undefined;
    const frames = getFrames();
    const res = await runExport({ aiNoteMarkdown: md, useActiveSessionNote: false, ...(target ? { target } : {}), ...(frames.length ? { capturedFrames: frames } : {}) });
    if (!res.ok) return fail(res.error || "导出失败");
    return {
      ok: true,
      meta: res.target === "obsidian" ? "已唤起 Obsidian" : res.fileName || "已导出",
      content: res.target === "obsidian" ? `已导出至 Obsidian${res.fileName ? `「${res.fileName}」` : ""}。` : `已导出本地文件${res.fileName ? `「${res.fileName}」` : ""}。`
    };
  };
}
