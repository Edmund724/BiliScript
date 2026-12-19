import type { DownloadFormat, KnownSettings } from "@biliscript/core/settings/defaults";
import { normalizeDownloadFormat } from "@biliscript/core/settings/validators";
import { buildSubtitleExport } from "@biliscript/core/subtitle/export";
import { findTrackByRef } from "@biliscript/core/subtitle/selection";
import { extractYoutubeTlangFromUrl } from "@biliscript/core/subtitle/youtube-tlang";
import type { ClipState, SubtitleBodyItem } from "../state/page-state.js";
import { createReadySecondaryLineResolver, type ReadySecondarySubtitle } from "./alignment.js";

type ExportClip = Pick<ClipState, "subtitles" | "selectedSubtitleLang" | "subtitleBody" | "site" | "title" | "bvid" | "uploadDate">;
type SecondaryTrack = ReadySecondarySubtitle & { language?: string };

const BILINGUAL_FALLBACK_NOTICE = "当前未加载副字幕，已导出主轨字幕。";
const SECONDARY_ONLY_MISSING_NOTICE = "当前未加载副字幕，无法导出仅副轨 VTT。";

function resolveSecondaryLangSuffix(clip: ExportClip, sec: SecondaryTrack): string {
  if (sec.language) return sec.language;
  const track = findTrackByRef(clip.subtitles, sec);
  const trackLabel = String(track?.lan || track?.lanDoc || "").trim();
  if (trackLabel) return trackLabel;
  const id = String(sec.id || "").trim();
  return (
    extractYoutubeTlangFromUrl(sec.url) ||
    /(?:^|_)translate-([A-Za-z0-9-]+)$/.exec(id)?.[1] ||
    id ||
    "secondary"
  );
}

export function buildSubtitleDownload(
  clip: ExportClip,
  settings: KnownSettings,
  timeline: SubtitleBodyItem[],
  secondary: SecondaryTrack | null,
  format: DownloadFormat
) {
  const bilingual = format.endsWith("-bilingual");
  const extension = format.startsWith("txt") ? "txt" : format.startsWith("vtt") ? "vtt" : "srt";
  const mainLang = clip.selectedSubtitleLang || "subtitle";
  const secondaryOnly = format === "vtt-secondary";
  if (secondaryOnly && !secondary) return { notice: SECONDARY_ONLY_MISSING_NOTICE };
  const secondaryLang = secondary && resolveSecondaryLangSuffix(clip, secondary);
  const language = secondaryOnly && secondaryLang ? secondaryLang
    : bilingual && secondaryLang ? `${mainLang}+${secondaryLang}` : mainLang;
  const body = secondaryOnly && secondary ? secondary.body : extension === "txt" ? clip.subtitleBody : timeline;
  const payload = buildSubtitleExport({
    site: clip.site, title: clip.title, bvid: clip.bvid, uploadDate: clip.uploadDate,
    language, extension, body,
    includeDateInFilename: settings.includeDateInFilename,
    includeTimestampInBody: settings.includeTimestampInBody,
    bilingualDisplayOrder: settings.bilingualDisplayOrder
  }, bilingual && secondary ? createReadySecondaryLineResolver(secondary) : undefined);
  if (!payload) return {};
  const fallback = bilingual && !secondary;
  return {
    file: { ...payload, format: fallback ? normalizeDownloadFormat(extension) : format },
    notice: fallback ? BILINGUAL_FALLBACK_NOTICE : ""
  };
}
