import { type Settings } from "@biliscript/core/settings/defaults";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";
import {
  buildSubtitleSectionLines,
  shouldShowHoursInNote,
  type NoteRenderMeta,
  type SecondaryLineResolver,
  type SubtitleBodyItemLike
} from "@biliscript/core/notes/section-lines";

function buildChapterLines(chapters: unknown[] | null | undefined, withHours = false): string[] {
  const chapterItems = normalizeChapters(chapters);
  if (chapterItems.length === 0) {
    return [];
  }

  return chapterItems.map((item) => {
    const fromText = formatClock(item.from, { hours: withHours ? "always" : "never" });
    return `- \`${fromText}\` ${item.title}`;
  });
}

export function buildMarkdown(
  meta: NoteRenderMeta,
  body: readonly SubtitleBodyItemLike[] | null | undefined,
  settings: Settings,
  secondaryFor?: SecondaryLineResolver
): string {
  const compactWithHours = shouldShowHoursInNote(meta, body);
  const chapterLines = buildChapterLines(meta.chapters || [], compactWithHours);
  const subtitleSectionLines = buildSubtitleSectionLines(
    body,
    meta.chapters || [],
    settings,
    compactWithHours,
    secondaryFor
  );

  const intro = String(meta.description || "").trim();

  const lines: string[] = [];
  if (intro) {
    lines.push("## 简介", "", intro, "");
  }

  if (chapterLines.length > 0) {
    lines.push("## 章节", "", ...chapterLines, "");
  }

  lines.push("## 字幕", "", ...subtitleSectionLines);

  return lines.join("\n");
}

export { buildSrt, buildTxt, buildVtt, type BuildVttOptions, type VttExportMode } from "@biliscript/core/subtitle/export";
