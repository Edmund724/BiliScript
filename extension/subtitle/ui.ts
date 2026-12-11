import { buildSrt, buildTxt, buildVtt } from "../notes/render.js";
import { getActiveReaderDocument, getActiveReaderWindow } from "../shared/active-host.js";
import { writeActiveClipboardText } from "../shared/cross-doc.js";
import { sanitizeFileName } from "../shared/string-utils.js";
import { formatLocalDate } from "../shared/utils.js";
import { getSettings } from "../core/runtime.js";
import { logWarn } from "../shared/logging.js";
import { state } from "../core/state.js";
import { normalizeDownloadFormat } from "../core/validators.js";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import { resolveTimelineExportSubtitleBody } from "./core.js";
import { resegmentCurrentSubtitles } from "./commit.js";
import {
  createReadySecondaryLineResolver,
  createSecondaryLineResolver,
  getReadySecondarySubtitle
} from "./alignment.js";
import { findTrackByRef } from "./selection.js";
import { extractYoutubeTlangFromUrl } from "./youtube-tlang.js";

const BILINGUAL_FALLBACK_NOTICE = "当前未加载副字幕，已导出主轨字幕。";
const SECONDARY_ONLY_MISSING_NOTICE = "当前未加载副字幕，无法导出仅副轨 VTT。";

function resolveSecondaryLangSuffix(sec: { id: string; url: string }): string {
  const matchedTrack = findTrackByRef(state.clip.subtitles || [], { id: sec.id, url: sec.url });
  if (matchedTrack) {
    const label = String(matchedTrack.lan || matchedTrack.lanDoc || "").trim();
    if (label) {
      return label;
    }
  }
  const ytTlang = extractYoutubeTlangFromUrl(sec.url);
  if (ytTlang) {
    return ytTlang;
  }
  const translatedMatch = /(?:^|_)translate-([A-Za-z0-9-]+)$/.exec(String(sec.id || "").trim());
  if (translatedMatch?.[1]) {
    return translatedMatch[1];
  }
  return String(sec.id || "").trim() || "secondary";
}

export async function copySubtitleTranscript(): Promise<boolean> {
  state.setSettings(await getSettings());
  await resegmentCurrentSubtitles();
  const text = buildTxt(state.clip.subtitleBody, state.settings, createSecondaryLineResolver());
  if (!text) {
    return false;
  }

  try {
    await writeActiveClipboardText(text);
    return true;
  } catch (error) {
    logWarn("[BILISCRIPT] copy subtitle transcript failed", error);
    return false;
  }
}

export async function downloadSubtitle(options?: { format?: string }): Promise<boolean> {
  state.setSettings(await getSettings());
  await resegmentCurrentSubtitles();
  const format = normalizeDownloadFormat(options?.format ?? state.settings?.downloadFormat);
  const readySecondary = getReadySecondarySubtitle();
  const mainLangRaw = state.clip.selectedSubtitleLang || "subtitle";
  let content = "";
  let fileExt = "srt";
  let langSuffixRaw = mainLangRaw;
  let fallbackToMono = false;

  if (format === "vtt-secondary") {
    if (!readySecondary) {
      notifyReaderPresenter({ kind: "notice", text: SECONDARY_ONLY_MISSING_NOTICE });
      return false;
    }
    fileExt = "vtt";
    content = buildVtt(readySecondary.body);
    langSuffixRaw = resolveSecondaryLangSuffix(readySecondary);
  } else {
    const isBilingualFormat =
      format === "srt-bilingual" || format === "vtt-bilingual" || format === "txt-bilingual";
    const secondaryFor = isBilingualFormat ? createReadySecondaryLineResolver() : undefined;
    fallbackToMono = isBilingualFormat && !readySecondary;

    if (format === "txt" || format === "txt-bilingual") {
      fileExt = "txt";
      content = buildTxt(state.clip.subtitleBody, state.settings, secondaryFor);
    } else if (format === "vtt" || format === "vtt-bilingual") {
      fileExt = "vtt";
      content = buildVtt(resolveTimelineExportSubtitleBody(state.clip), secondaryFor, state.settings);
    } else {
      fileExt = "srt";
      content = buildSrt(resolveTimelineExportSubtitleBody(state.clip), secondaryFor, state.settings);
    }

    if (isBilingualFormat && readySecondary) {
      const mainPart = sanitizeFileName(mainLangRaw) || "subtitle";
      const secondaryPart = sanitizeFileName(resolveSecondaryLangSuffix(readySecondary)) || "secondary";
      langSuffixRaw = `${mainPart}+${secondaryPart}`;
    }
  }

  if (!content) {
    return false;
  }
  if (fallbackToMono) {
    notifyReaderPresenter({ kind: "notice", text: BILINGUAL_FALLBACK_NOTICE });
  }

  const fallbackName = state.clip.site === "youtube" ? "youtube-subtitle" : "bilibili-subtitle";
  const safeTitle = sanitizeFileName(state.clip.title || state.clip.bvid || fallbackName);
  const langSuffix = sanitizeFileName(langSuffixRaw) || "subtitle";
  const dateRaw = state.settings?.includeDateInFilename ? state.clip.uploadDate || formatLocalDate() : "";
  const datePrefix = dateRaw ? `${sanitizeFileName(dateRaw)}-` : "";
  const filename = `${datePrefix}${safeTitle}.${langSuffix}.${fileExt}`;
  const activeDoc = getActiveReaderDocument();
  const activeWin = getActiveReaderWindow() as Window & {
    URL?: typeof URL;
    Blob?: typeof Blob;
  };
  const BlobCtor = activeWin?.Blob ?? Blob;
  const urlApi =
    activeWin?.URL && typeof activeWin.URL.createObjectURL === "function" ? activeWin.URL : URL;
  const blob = new BlobCtor([content], { type: "text/plain;charset=utf-8" });
  const url = urlApi.createObjectURL(blob);

  const a = activeDoc.createElement("a");
  a.href = url;
  a.download = filename;
  (activeDoc.body ?? activeDoc.documentElement)?.appendChild(a);
  try {
    a.click();
    a.remove();
  } finally {
    try {
      urlApi.revokeObjectURL(url);
    } catch {
    }
  }

  return true;
}

