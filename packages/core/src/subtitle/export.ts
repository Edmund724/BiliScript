import { formatClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import { decodeVideoStorageBvid } from "../shared/site.js";
import { formatTimestamp } from "../shared/string-utils.js";
import { formatLocalDate } from "../shared/utils.js";
import type { NoteRenderSettings, SecondaryLineResolver, SubtitleBodyItemLike } from "../notes/section-lines.js";

export function buildSrt(
  body: readonly SubtitleBodyItemLike[] | null | undefined,
  secondaryFor?: SecondaryLineResolver,
  settings?: NoteRenderSettings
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
      return `${index + 1}\n${from} --> ${to}\n${cueBody}`;
    })
    .join("\n\n");
}

export type VttExportMode = "bilingual" | "secondary-only";

export interface BuildVttOptions {
  mode?: VttExportMode;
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
    cues.push(`${from} --> ${to}\n${cueBody}`);
  }

  if (cues.length === 0) {
    return "";
  }
  return `WEBVTT\n\n${cues.join("\n\n")}`;
}

export function buildTxt(body: readonly SubtitleBodyItemLike[] | null | undefined, settings?: NoteRenderSettings, secondaryFor?: SecondaryLineResolver): string {
  const withHours = body?.some(item => shouldUseHoursForRange(item?.from, item?.to));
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

export interface SubtitleExportInput extends NoteRenderSettings {
  site: string;
  title: string;
  bvid: string;
  uploadDate: string;
  language: string;
  extension: "srt" | "vtt" | "txt";
  includeDateInFilename: boolean;
  body: readonly SubtitleBodyItemLike[];
}

function fileSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").trim();
}

function subtitleFileName(input: SubtitleExportInput): string {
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

export function buildSubtitleExport(input: SubtitleExportInput, secondaryFor?: SecondaryLineResolver) {
  const text = input.extension === "txt"
    ? buildTxt(input.body, input, secondaryFor)
    : (input.extension === "vtt" ? buildVtt : buildSrt)(input.body, secondaryFor, input);
  return text ? { text, fileName: subtitleFileName(input) } : null;
}
