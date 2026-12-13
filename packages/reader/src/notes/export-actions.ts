import type { AiContext } from "@biliscript/core/ai/types";
import type { ExportDeliveryMode } from "@biliscript/core/ports/export";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { NoteTemplateVariables } from "@biliscript/core/notes/template";
import { buildNoteTemplateVariables, linkifyNoteTimestamps, renderNoteTemplate } from "@biliscript/core/notes/template";
import { sanitizeFileName } from "@biliscript/core/shared/string-utils";
import { formatLocalDate } from "@biliscript/core/shared/utils";
import { cleanYoutubeWatchUrl, detectSiteFromUrl } from "../shared/site.js";
import type { ReaderHost, ReaderSnapshot } from "../host/contracts.js";
import { stripThinkBlocks } from "../ui/markdown.js";

export function cleanVideoPageUrl(rawUrl: string): string {
  if (detectSiteFromUrl(rawUrl) === "youtube") {
    return cleanYoutubeWatchUrl(rawUrl);
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete("biliscript_reader");
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function resolveEffectiveNoteDownloadSubdir(
  settings: Pick<Partial<KnownSettings>, "noteExportTarget" | "noteDownloadSubdir"> | null | undefined
): string {
  return settings && settings.noteExportTarget !== "obsidian"
    ? String(settings.noteDownloadSubdir || "").trim()
    : "";
}

export function noteFileName(
  settings: KnownSettings,
  variables: Pick<NoteTemplateVariables, "title" | "videoId" | "bvid">,
  uploadDate: AiContext["uploadDate"]
): string {
  const safeTitle = sanitizeFileName(variables.title || variables.videoId || variables.bvid || "video-note");
  const includeNoteDate = settings.noteIncludeDateInFilename ?? settings.includeDateInFilename;
  const dateRaw = includeNoteDate ? uploadDate || formatLocalDate() : "";
  const datePrefix = dateRaw ? `${sanitizeFileName(dateRaw)}-` : "";
  return `${datePrefix}${safeTitle}.md`;
}

export async function exportReaderNote(
  host: ReaderHost,
  clipKey: string,
  snapshot: ReaderSnapshot,
  content: string,
  mode: ExportDeliveryMode,
  signal: AbortSignal
) {
  const settings = await host.getSettings();
  signal.throwIfAborted();
  const { clip, overview, highlights } = snapshot;
  const pageUrl = cleanVideoPageUrl(clip.url || "");
  const aiNote = stripThinkBlocks(content).trim();
  const variables = buildNoteTemplateVariables({
    meta: { ...clip, url: pageUrl, chapters: clip.chapters ?? [] },
    body: clip.subtitleBody ?? [],
    settings,
    overview,
    highlights,
    aiNote
  });
  const markdown = linkifyNoteTimestamps(
    mode === "clipboard" ? aiNote : renderNoteTemplate(settings.noteExportTemplate, variables),
    { site: variables.site, pageUrl, bvid: clip.bvid || variables.bvid, videoId: variables.videoId }
  );
  return host.exportArtifact({
    kind: "note", clipKey, mode, markdown,
    fileName: noteFileName(settings, variables, clip.uploadDate),
    ...(mode === "download" ? { target: settings.noteExportTarget } : {})
  });
}
