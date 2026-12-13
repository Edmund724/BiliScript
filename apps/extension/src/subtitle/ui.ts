import { buildSrt, buildTxt, buildVtt } from "@biliscript/reader/notes/render";
import { getActiveReaderDocument, getActiveReaderWindow } from "@biliscript/reader/shared/active-host";
import { writeActiveClipboardText } from "@biliscript/reader/shared/cross-doc";
import { sanitizeFileName } from "@biliscript/core/shared/string-utils";
import { formatLocalDate } from "@biliscript/core/shared/utils";
import { getSettings } from "../core/runtime.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/core/state";
import { normalizeDownloadFormat } from "@biliscript/core/settings/validators";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import { resolveTimelineExportSubtitleBody } from "./core.js";
import { resegmentCurrentSubtitles } from "./commit.js";
import {
  createReadySecondaryLineResolver,
  createSecondaryLineResolver,
  getReadySecondarySubtitle
} from "@biliscript/reader/subtitle/alignment";
import { findTrackByRef } from "@biliscript/core/subtitle/selection";
import { extractYoutubeTlangFromUrl } from "@biliscript/core/subtitle/youtube-tlang";

const BILINGUAL_FALLBACK_NOTICE = "当前未加载副字幕，已导出主轨字幕。";
const SECONDARY_ONLY_MISSING_NOTICE = "当前未加载副字幕，无法导出仅副轨 VTT。";

function resolveSecondaryLangSuffix(sec: { id: string; url: string }): string {
  const track = findTrackByRef(state.clip.subtitles || [], sec);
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
  let fileExt = format.split("-")[0] || "srt";
  let langSuffixRaw = mainLangRaw;
  const isBilingual = format.endsWith("-bilingual");

  if (format === "vtt-secondary") {
    if (!readySecondary) {
      notifyReaderPresenter({ kind: "notice", text: SECONDARY_ONLY_MISSING_NOTICE });
      return false;
    }
    content = buildVtt(readySecondary.body);
    langSuffixRaw = resolveSecondaryLangSuffix(readySecondary);
  } else {
    const secondaryFor = isBilingual ? createReadySecondaryLineResolver() : undefined;
    content =
      fileExt === "txt"
        ? buildTxt(state.clip.subtitleBody, state.settings, secondaryFor)
        : (fileExt === "vtt" ? buildVtt : buildSrt)(
            resolveTimelineExportSubtitleBody(state.clip),
            secondaryFor,
            state.settings
          );
    if (isBilingual && readySecondary) {
      langSuffixRaw = `${sanitizeFileName(mainLangRaw) || "subtitle"}+${sanitizeFileName(resolveSecondaryLangSuffix(readySecondary)) || "secondary"}`;
    }
  }

  if (!content) return false;
  if (isBilingual && !readySecondary) {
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

