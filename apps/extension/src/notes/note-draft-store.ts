import { buildContextKey } from "@biliscript/core/ai/conversation";
import { detectSiteFromUrl, extractYoutubeVideoId, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import { resolveVideoStorageIdentity, type AiArtifactFamily } from "../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { stripThinkBlocks } from "@biliscript/reader/ui/markdown";

export const VIDEO_NOTE_DRAFT_FAMILY: AiArtifactFamily = "biliscript_lvs_analysis_final_";
export const VIDEO_NOTE_DRAFT_SUFFIX = "note_draft_v1";
export const MAX_VIDEO_NOTE_DRAFT_CHARS = 200_000;

export interface VideoNoteDraftTarget {
  site?: SiteId | unknown;
  bvid?: unknown;
  cid?: unknown;
  aid?: unknown;
  url?: unknown;
  contextKey?: string;
}

export interface ResolvedVideoNoteDraftKey {
  key: string;
  legacyKey: string;
  family: AiArtifactFamily;
  bvid: string;
  cid: string;
  site: SiteId;
  contextKey: string;
}

export interface VideoNoteDraftRecord {
  kind: "video-note-draft";
  version: 1;
  contextKey: string;
  markdown: string;
  updatedAt: number;
}

export interface VideoNoteDraftMutationResult {
  ok: boolean;
  record: VideoNoteDraftRecord | null;
  charCount: number;
  replaced?: boolean;
  truncated?: boolean;
  error?: string;
}

export interface VideoNoteDraftChangeEvent {
  key: string;
  contextKey: string;
  record: VideoNoteDraftRecord | null;
}

type Listener = (event: VideoNoteDraftChangeEvent) => void;
const listeners = new Set<Listener>();

export function subscribeVideoNoteDraftChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(ev: VideoNoteDraftChangeEvent): void {
  for (const fn of listeners) {
    try { fn(ev); } catch {}
  }
}

export function isVideoNoteDraftRecord(v: unknown): v is VideoNoteDraftRecord {
  const r = v as Record<string, unknown> | null;
  return Boolean(
    r && typeof r === "object" && !Array.isArray(r) &&
    r.kind === "video-note-draft" && r.version === 1 &&
    typeof r.contextKey === "string" && typeof r.markdown === "string" &&
    typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt)
  );
}

function normMd(raw: unknown): { markdown: string; truncated: boolean } {
  const s = stripThinkBlocks(String(raw ?? "")).replace(/\r\n?/g, "\n").trim();
  return s.length <= MAX_VIDEO_NOTE_DRAFT_CHARS
    ? { markdown: s, truncated: false }
    : { markdown: s.slice(0, MAX_VIDEO_NOTE_DRAFT_CHARS).trimEnd(), truncated: true };
}

export const countVideoNoteDraftChars = (md: string): number => String(md || "").trim().length;

const cleanTitle = (h: string) => String(h || "").replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ").trim();
const titleKey = (h: string) => cleanTitle(h).replace(/\s+#+\s*$/, "").toLowerCase();
const parseH = (line: string) => {
  const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  return m?.[1] && m[2] ? { level: m[1].length, text: m[2].trim() } : null;
};

function scanHeadings(lines: string[], onHeading: (index: number, level: number, text: string) => boolean | void): void {
  let fence: [string, number] | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trimStart();
    if (fence) {
      if ((fence[0] === "`" ? /^`{3,}\s*$/ : /^~{3,}\s*$/).test(trimmed) && trimmed.trim().length >= fence[1]) fence = null;
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (open) {
      fence = [open[0] || "`", open.length];
      continue;
    }
    const h = parseH(lines[i] ?? "");
    if (h && onHeading(i, h.level, h.text) === true) break;
  }
}

export function listMarkdownSectionHeadings(markdown: string): string[] {
  const out: string[] = [];
  scanHeadings(String(markdown || "").replace(/\r\n?/g, "\n").split("\n"), (_i, _l, text) => { out.push(text); });
  return out;
}

export function mergeAppendedDraftMarkdown(existing: string, addition: string, heading?: string): { markdown: string; truncated: boolean } {
  const base = normMd(existing).markdown, add = normMd(addition).markdown;
  if (!add) return { markdown: base, truncated: false };
  const h = heading ? cleanTitle(heading) : "";
  const first = h ? parseH(add.split("\n")[0] || "") : null;
  const block = h && (!first || titleKey(first.text) !== titleKey(h)) ? `## ${h}\n\n${add}` : add;
  return normMd(base ? `${base}\n\n${block}` : block);
}

export function upsertDraftMarkdownSection(existing: string, heading: string, content: string): { markdown: string; replaced: boolean; heading: string; truncated: boolean } {
  const h = cleanTitle(heading), body = normMd(content).markdown;
  if (!h) return { ...mergeAppendedDraftMarkdown(existing, body), replaced: false, heading: "" };
  const base = normMd(existing).markdown;
  if (!base) return { ...normMd(body ? `## ${h}\n\n${body}` : `## ${h}`), replaced: false, heading: h };
  const lines = base.split("\n"), targetKey = titleKey(h);
  let start = -1, level = 2, end = lines.length;
  scanHeadings(lines, (i, l, text) => {
    if (start === -1) {
      if (titleKey(text) === targetKey) { start = i; level = l; }
    } else if (l <= level) {
      end = i;
      return true;
    }
    return false;
  });
  if (start === -1) {
    return { ...(body ? mergeAppendedDraftMarkdown(base, body, h) : normMd(`${base}\n\n## ${h}`)), replaced: false, heading: h };
  }
  const first = parseH(body.split("\n")[0] || "");
  const prefix = "#".repeat(Math.max(1, Math.min(6, level)));
  const block = first && titleKey(first.text) === targetKey ? body : body ? `${prefix} ${h}\n\n${body}` : `${prefix} ${h}`;
  const parts = [lines.slice(0, start).join("\n").trimEnd(), block, lines.slice(end).join("\n").trimStart()].filter(Boolean);
  return { ...normMd(parts.join("\n\n")), replaced: true, heading: h };
}

export function resolveVideoNoteDraftKey(target: VideoNoteDraftTarget | null | undefined): ResolvedVideoNoteDraftKey | null {
  if (!target) return null;
  const rawUrl = String(target.url ?? "").trim();
  const explicitSite = target.site != null && String(target.site).trim() ? normalizeSiteId(target.site) : undefined;
  let bvid = String(target.bvid ?? "").trim();
  const cid = String(target.cid ?? "").trim();
  if (!bvid && rawUrl && explicitSite !== "bilibili") bvid = extractYoutubeVideoId(rawUrl) || "";
  if (!bvid) return null;
  const site = explicitSite ?? (rawUrl && detectSiteFromUrl(rawUrl) === "youtube" ? "youtube" : undefined);
  const id = resolveVideoStorageIdentity(bvid, cid, site);
  if (!id.bvid) return null;
  const resolvedCid = id.cid || "0";
  const contextKey =
    String(target.contextKey || "").trim() ||
    buildContextKey({ site: id.site, bvid, cid: cid || id.cid, aid: target.aid, url: rawUrl }) ||
    `video:${id.site}:${id.bvid}:${resolvedCid}`;
  return {
    key: `${id.bvid}:${resolvedCid}`,
    legacyKey: `${VIDEO_NOTE_DRAFT_FAMILY}${id.bvid}_${resolvedCid}_${VIDEO_NOTE_DRAFT_SUFFIX}`,
    family: VIDEO_NOTE_DRAFT_FAMILY,
    bvid: id.bvid,
    cid: resolvedCid,
    site: id.site,
    contextKey
  };
}

export async function loadVideoNoteDraft(target: VideoNoteDraftTarget | null | undefined): Promise<VideoNoteDraftRecord | null> {
  const r = resolveVideoNoteDraftKey(target);
  if (!r) return null;
  const store = resolveActiveSubtitleStore();
  try {
    const hit = await store.getNoteDraft(r.key);
    if (hit) {
      const md = hit.markdown.trim();
      return md
        ? {
            kind: "video-note-draft",
            version: 1,
            contextKey: hit.contextKey || r.contextKey,
            markdown: md,
            updatedAt: hit.updatedAt
          }
        : null;
    }
    const legacyHit = await store.getAiArtifact<VideoNoteDraftRecord>(r.legacyKey);
    if (!legacyHit || !isVideoNoteDraftRecord(legacyHit.payload)) return null;
    const md = legacyHit.payload.markdown.trim();
    if (!md) return null;
    const record: VideoNoteDraftRecord = {
      kind: "video-note-draft",
      version: 1,
      contextKey: legacyHit.payload.contextKey || r.contextKey,
      markdown: md,
      updatedAt: legacyHit.payload.updatedAt
    };
    try {
      await store.putNoteDraft({
        draftKey: r.key,
        site: r.site,
        bvid: r.bvid,
        cid: r.cid,
        contextKey: record.contextKey,
        markdown: record.markdown,
        updatedAt: record.updatedAt
      });
      await store.deleteAiArtifact(r.legacyKey).catch(() => {});
    } catch {
    }
    return record;
  } catch {
    return null;
  }
}

export async function saveVideoNoteDraft(target: VideoNoteDraftTarget | null | undefined, markdown: string): Promise<VideoNoteDraftMutationResult> {
  const r = resolveVideoNoteDraftKey(target);
  if (!r) return { ok: false, record: null, charCount: 0, error: "缺少视频上下文" };
  const n = normMd(markdown);
  const store = resolveActiveSubtitleStore();
  if (!n.markdown) {
    await store.deleteNoteDraft(r.key).catch(() => {});
    await store.deleteAiArtifact(r.legacyKey).catch(() => {});
    emit({ key: r.key, contextKey: r.contextKey, record: null });
    return { ok: true, record: null, charCount: 0 };
  }
  const now = Date.now();
  const record: VideoNoteDraftRecord = { kind: "video-note-draft", version: 1, contextKey: r.contextKey, markdown: n.markdown, updatedAt: now };
  try {
    await store.putNoteDraft({
      draftKey: r.key,
      site: r.site,
      bvid: r.bvid,
      cid: r.cid,
      contextKey: r.contextKey,
      markdown: n.markdown,
      updatedAt: now
    });
    await store.deleteAiArtifact(r.legacyKey).catch(() => {});
    emit({ key: r.key, contextKey: r.contextKey, record });
    return { ok: true, record, charCount: record.markdown.length, ...(n.truncated ? { truncated: true } : {}) };
  } catch (e) {
    return { ok: false, record: null, charCount: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function clearVideoNoteDraft(target: VideoNoteDraftTarget | null | undefined): Promise<boolean> {
  const r = resolveVideoNoteDraftKey(target);
  if (!r) return false;
  const store = resolveActiveSubtitleStore();
  try {
    await store.deleteNoteDraft(r.key);
    await store.deleteAiArtifact(r.legacyKey).catch(() => {});
  } catch {
    return false;
  }
  emit({ key: r.key, contextKey: r.contextKey, record: null });
  return true;
}

export async function appendToVideoNoteDraft(
  target: VideoNoteDraftTarget | null | undefined,
  content: string,
  options?: { heading?: string }
): Promise<VideoNoteDraftMutationResult> {
  const cur = await loadVideoNoteDraft(target);
  const m = mergeAppendedDraftMarkdown(cur?.markdown ?? "", content, options?.heading);
  if (!m.markdown) return { ok: false, record: cur, charCount: countVideoNoteDraftChars(cur?.markdown ?? ""), error: "内容为空" };
  const saved = await saveVideoNoteDraft(target, m.markdown);
  return { ...saved, ...(m.truncated ? { truncated: true } : {}) };
}

export async function replaceVideoNoteDraftSection(
  target: VideoNoteDraftTarget | null | undefined,
  heading: string,
  content: string
): Promise<VideoNoteDraftMutationResult> {
  const h = cleanTitle(heading);
  if (!h) return { ok: false, record: null, charCount: 0, error: "标题为空" };
  const cur = await loadVideoNoteDraft(target);
  const u = upsertDraftMarkdownSection(cur?.markdown ?? "", h, content);
  const saved = await saveVideoNoteDraft(target, u.markdown);
  return { ...saved, replaced: u.replaced, ...(u.truncated ? { truncated: true } : {}) };
}
