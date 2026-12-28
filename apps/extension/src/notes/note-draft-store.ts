import { buildContextKey } from "@biliscript/core/ai/conversation";
import { detectSiteFromUrl, extractYoutubeVideoId, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import { resolveVideoStorageIdentity, VIDEO_NOTE_DRAFT_SUFFIX, type AiArtifactFamily } from "../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import {
  cleanTitle,
  countVideoNoteDraftChars,
  mergeAppendedDraftMarkdown,
  normMd,
  upsertDraftMarkdownSection
} from "@biliscript/reader/notes/note-draft-store";
export {
  MAX_VIDEO_NOTE_DRAFT_CHARS,
  countVideoNoteDraftChars,
  listMarkdownSectionHeadings,
  mergeAppendedDraftMarkdown,
  upsertDraftMarkdownSection
} from "@biliscript/reader/notes/note-draft-store";

export const VIDEO_NOTE_DRAFT_FAMILY: AiArtifactFamily = "biliscript_lvs_analysis_final_";
export { VIDEO_NOTE_DRAFT_SUFFIX };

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
