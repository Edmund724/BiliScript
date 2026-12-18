import type { DownloadFormat, KnownSettings } from "@biliscript/core/settings/defaults";
import { normalizeDownloadFormat } from "@biliscript/core/settings/validators";
import { decodeVideoStorageBvid } from "@biliscript/core/shared/site";
import { sanitizeFileName } from "@biliscript/core/shared/string-utils";
import { formatLocalDate } from "@biliscript/core/shared/utils";
import { findTrackByRef } from "@biliscript/core/subtitle/selection";
import { extractYoutubeTlangFromUrl } from "@biliscript/core/subtitle/youtube-tlang";
import type { ClipState, SubtitleBodyItem } from "../state/page-state.js";
import { buildSrt, buildTxt, buildVtt } from "../notes/render.js";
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
  const extension = format.split("-")[0];
  const mainLang = clip.selectedSubtitleLang || "subtitle";
  let lang = mainLang;
  let text: string;
  if (format === "vtt-secondary") {
    if (!secondary) return { notice: SECONDARY_ONLY_MISSING_NOTICE };
    text = buildVtt(secondary.body);
    lang = resolveSecondaryLangSuffix(clip, secondary);
  } else {
    const secondaryFor = bilingual && secondary ? createReadySecondaryLineResolver(secondary) : undefined;
    text = extension === "txt"
      ? buildTxt(clip.subtitleBody, settings, secondaryFor)
      : (extension === "vtt" ? buildVtt : buildSrt)(timeline, secondaryFor, settings);
    if (bilingual && secondary) {
      const suffix = sanitizeFileName(resolveSecondaryLangSuffix(clip, secondary)) || "secondary";
      lang = `${sanitizeFileName(mainLang) || "subtitle"}+${suffix}`;
    }
  }
  if (!text) return {};
  const fallbackName = clip.site === "youtube" ? "youtube-subtitle" : "bilibili-subtitle";
  const safeTitle = sanitizeFileName(clip.title || decodeVideoStorageBvid(clip.bvid) || fallbackName);
  const dateRaw = settings.includeDateInFilename ? clip.uploadDate || formatLocalDate() : "";
  const datePrefix = dateRaw ? `${sanitizeFileName(dateRaw)}-` : "";
  const fileName = `${datePrefix}${safeTitle}.${sanitizeFileName(lang) || "subtitle"}.${extension}`;
  const fallback = bilingual && !secondary;
  return {
    file: { fileName, format: fallback ? normalizeDownloadFormat(extension) : format, text },
    notice: fallback ? BILINGUAL_FALLBACK_NOTICE : ""
  };
}
