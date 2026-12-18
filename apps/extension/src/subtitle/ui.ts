import { buildTxt } from "@biliscript/reader/notes/render";
import { getActiveReaderDocument, getActiveReaderWindow } from "@biliscript/reader/shared/active-host";
import { writeActiveClipboardText } from "@biliscript/reader/shared/cross-doc";
import { buildSubtitleDownload } from "@biliscript/reader/subtitle/download";
import { getSettings } from "../core/runtime.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/state/page-state";
import { normalizeDownloadFormat } from "@biliscript/core/settings/validators";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { resolveTimelineExportSubtitleBody } from "./core.js";
import { resegmentCurrentSubtitles } from "./commit.js";
import {
  createSecondaryLineResolver,
  getReadySecondarySubtitle
} from "@biliscript/reader/subtitle/alignment";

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
  const { file, notice } = buildSubtitleDownload(
    state.clip, state.settings, resolveTimelineExportSubtitleBody(state.clip), getReadySecondarySubtitle(), format
  );
  if (notice) notifyReaderPresenter({ kind: "notice", text: notice });
  if (!file) return false;
  const activeDoc = getActiveReaderDocument();
  const activeWin = getActiveReaderWindow() as Window & {
    URL?: typeof URL;
    Blob?: typeof Blob;
  };
  const BlobCtor = activeWin?.Blob ?? Blob;
  const urlApi =
    activeWin?.URL && typeof activeWin.URL.createObjectURL === "function" ? activeWin.URL : URL;
  const blob = new BlobCtor([file.text], { type: "text/plain;charset=utf-8" });
  const url = urlApi.createObjectURL(blob);

  const a = activeDoc.createElement("a");
  a.href = url;
  a.download = file.fileName;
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

