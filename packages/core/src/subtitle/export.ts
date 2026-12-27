import { formatClock, shouldUseHours, shouldUseHoursForRange } from "../shared/clock-text.js";
import { decodeVideoStorageBvid } from "../shared/site.js";
import { formatTimestamp } from "../shared/string-utils.js";
import { formatLocalDate } from "../shared/utils.js";
import type { NoteRenderSettings, SecondaryLineResolver, SubtitleBodyItemLike } from "../notes/section-lines.js";

export function buildSrt(
  body: readonly SubtitleBodyItemLike[] | null | undefined,
  secondaryFor?: SecondaryLineResolver,
  settings?: NoteRenderSettings,
  offset = 0
): string {
  const translationFirst = settings?.bilingualDisplayOrder === "translation-first";
  return (body || [])
    .map((item, index) => {
      const from = formatTimestamp(item.from, true);
      const to = formatTimestamp(item.to, true);
      const text = String(item.content || "").trim();
      const secondary = secondaryFor ? String(secondaryFor(item) || "").trim() : "";
      const cueBody = secondary
        ? translationFirst
          ? `${secondary}\n${text}`
          : `${text}\n${secondary}`
        : text;
      return `${offset + index + 1}\n${from} --> ${to}\n${cueBody}`;
    })
    .join("\n\n");
}

export type VttExportMode = "bilingual" | "secondary-only";

export interface BuildVttOptions {
  mode?: VttExportMode;
  continuation?: boolean;
}

export function buildVtt(
  body: readonly SubtitleBodyItemLike[] | null | undefined,
  secondaryFor?: SecondaryLineResolver,
  settings?: NoteRenderSettings,
  options?: BuildVttOptions
): string {
  const translationFirst = settings?.bilingualDisplayOrder === "translation-first";
  const secondaryOnly = options?.mode === "secondary-only";
  const cues: string[] = [];

  for (const item of body || []) {
    const text = String(item?.content || "").trim();
    const secondary = secondaryFor ? String(secondaryFor(item) || "").trim() : "";

    let cueBody = "";
    if (secondaryOnly) {
      if (!secondary) {
        continue;
      }
      cueBody = secondary;
    } else if (text && secondary) {
      cueBody = translationFirst ? `${secondary}\n${text}` : `${text}\n${secondary}`;
    } else {
      cueBody = text || secondary;
    }

    if (!cueBody) {
      continue;
    }
    const from = formatTimestamp(item?.from, false);
    const to = formatTimestamp(item?.to, false);
    // WebVTT 将空行视为段尾，并会把字幕中的尖括号和实体解析为标记。
    const payload = cueBody.replace(/\r\n?/g, "\n").replace(/\n(?:[ \t]*\n)+/g, "\n")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    cues.push(`${from} --> ${to}\n${payload}`);
  }

  if (cues.length === 0) {
    return "";
  }
  return `${options?.continuation ? "" : "WEBVTT"}\n\n${cues.join("\n\n")}`;
}

export function buildTxt(
  body: readonly SubtitleBodyItemLike[] | null | undefined,
  settings?: NoteRenderSettings,
  secondaryFor?: SecondaryLineResolver,
  withHours = body?.some(item => shouldUseHoursForRange(item?.from, item?.to))
): string {
  const translationFirst = settings?.bilingualDisplayOrder === "translation-first";
  return (body || [])
    .map((item) => {
      const text = String(item?.content || "").trim();
      if (!text) {
        return "";
      }
      const secondary = secondaryFor ? String(secondaryFor(item) || "").trim() : "";
      const topText = secondary && translationFirst ? secondary : text;
      const bottomText = secondary && translationFirst ? text : secondary;
      const firstLine = settings?.includeTimestampInBody
        ? `${formatClock(item.from, { hours: withHours ? "always" : "never" })} ${topText}`
        : topText;
      return secondary ? `${firstLine}\n  ${bottomText}` : firstLine;
    })
    .filter(Boolean)
    .join("\n");
}

interface SubtitleFileInfo {
  site: string;
  title: string;
  bvid: string;
  uploadDate: string;
  language: string;
  extension: "srt" | "vtt" | "txt";
  includeDateInFilename: boolean;
}

export interface SubtitleExportInput extends SubtitleFileInfo, NoteRenderSettings {
  body: readonly SubtitleBodyItemLike[];
}

function fileSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").trim();
}

export function subtitleFileName(input: SubtitleFileInfo): string {
  const fallback = input.site === "youtube" ? "youtube-subtitle" : "bilibili-subtitle";
  const title = fileSegment(input.title) || fileSegment(decodeVideoStorageBvid(input.bvid)) || fallback;
  const date = input.includeDateInFilename ? (fileSegment(input.uploadDate) || formatLocalDate()) + "-" : "";
  const encoder = new TextEncoder();
  const lang = fileSegment(input.language) || "subtitle";
  const maxChars = 120;
  const maxBytes = 240;
  let suffix = `.${lang}.${input.extension}`;
  if (suffix.length > maxChars - 2 || encoder.encode(suffix).length > maxBytes - 4) {
    suffix = `.subtitle.${input.extension}`;
  }
  const stem = (date + title).slice(0, maxChars - suffix.length).replace(/[\ud800-\udbff]$/, "");
  const budget = maxBytes - encoder.encode(suffix).length;
  const { read } = encoder.encodeInto(stem, new Uint8Array(budget));
  return stem.slice(0, read).replace(/[. ]+$/, "") + suffix;
}

interface SubtitleBatch extends NoteRenderSettings {
  extension: SubtitleFileInfo["extension"];
  body: readonly SubtitleBodyItemLike[];
  offset: number;
  maxTime?: number;
}

export function renderSubtitleBatch(input: SubtitleBatch, secondaryFor?: SecondaryLineResolver): string {
  const { body, offset, maxTime } = input;
  switch (input.extension) {
    case "srt": {
      const text = buildSrt(body, secondaryFor, input, offset);
      return offset > 0 && text ? "\n\n" + text : text;
    }
    case "vtt":
      return buildVtt(body, secondaryFor, input, { continuation: offset > 0 });
    case "txt": {
      const text = buildTxt(body, input, secondaryFor, maxTime === undefined ? undefined : shouldUseHours(maxTime));
      return offset > 0 && text ? "\n" + text : text;
    }
    default: {
      const _exhaustive: never = input.extension;
      throw new Error(`不支持字幕格式 ${String(_exhaustive)}，请重新选择导出格式。`);
    }
  }
}

export function buildSubtitleExport(input: SubtitleExportInput, secondaryFor?: SecondaryLineResolver) {
  const text = renderSubtitleBatch({ ...input, offset: 0 }, secondaryFor);
  return text ? { text, fileName: subtitleFileName(input) } : null;
}
