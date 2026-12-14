import type { AiContext } from "@biliscript/core/ai/types";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { NoteTemplateVariables } from "@biliscript/core/notes/template";
import { sanitizeFileName } from "@biliscript/core/shared/string-utils";
import { formatLocalDate } from "@biliscript/core/shared/utils";
import { cleanYoutubeWatchUrl, detectSiteFromUrl } from "../shared/site.js";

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
