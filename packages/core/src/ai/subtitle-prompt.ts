import { formatClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import { hasReliableSubtitleTimestamps } from "../shared/provenance.js";
import {
  buildSubtitleSectionLines,
  shouldShowHoursInNote,
  type NoteRenderMeta,
  type SubtitleBodyItemLike
} from "../notes/section-lines.js";
import { UNRELIABLE_TIMESTAMPS_GUIDANCE } from "./prompts.generated.js";
import type { ChapterItem } from "./types.js";

export const UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT = UNRELIABLE_TIMESTAMPS_GUIDANCE;

export function formatSegmentHeading(index: number): string {
  return `### 片段 ${index + 1}`;
}

export function formatSegmentItem(
  item: SubtitleBodyItemLike | null | undefined,
  options: { includeTimestamps?: boolean } = {}
): string {
  const content = String(item && item.content != null ? item.content : "").trim();
  if (options.includeTimestamps === false) {
    return content;
  }
  const from = Number(item?.from) || 0;
  const to = Number(item?.to) || from;
  const hours = shouldUseHoursForRange(from, to) ? "always" : "never";
  return `[${formatClock(from, { hours })}-${formatClock(to, { hours })}] ${content}`;
}

interface AiConversationMeta extends NoteRenderMeta {
  chapters?: ChapterItem[] | unknown[];
  videoDuration?: number | unknown;
}

interface AiConversationOptions {
  includeTimestamps?: boolean;
}

export function buildAiConversationMarkdown(
  meta: AiConversationMeta,
  body: readonly SubtitleBodyItemLike[],
  options: AiConversationOptions = {}
): string {
  const includeTimestamps = options.includeTimestamps !== false;
  const withHours = shouldShowHoursInNote(meta, body);
  const lines: string[] = [];
  const chapters = Array.isArray(meta?.chapters) ? meta.chapters : [];
  if (chapters.length) {
    lines.push("## 章节", "");
    chapters.forEach((item: unknown) => {
      const from = Number((item as { from?: unknown }).from) || 0;
      const title = String((item as { title?: unknown }).title || "");
      const stamp = includeTimestamps ? `\`${formatClock(from, { hours: withHours ? "always" : "never" })}\` ` : "";
      lines.push(`- ${stamp}${title}`);
    });
    lines.push("");
  }
  const subtitleLines = buildSubtitleSectionLines(body, chapters, { includeTimestampInBody: includeTimestamps }, withHours);
  if (subtitleLines.length > 0) {
    lines.push("## 字幕", "", ...subtitleLines);
  }
  return lines.join("\n");
}

interface BuildSubtitlePromptInput {
  body?: readonly SubtitleBodyItemLike[];
  chapters?: unknown[];
  videoDuration?: number | unknown;
  timestampsReliable?: boolean;
}

export function buildSubtitlePrompt({
  body,
  chapters,
  videoDuration,
  timestampsReliable
}: BuildSubtitlePromptInput = {}): string {
  const items = Array.isArray(body) ? body : [];
  if (items.length === 0) {
    return "";
  }
  const includeTimestamps =
    timestampsReliable !== false && hasReliableSubtitleTimestamps(items);
  return buildAiConversationMarkdown(
    {
      ...(chapters !== undefined ? { chapters } : {}),
      ...(videoDuration !== undefined ? { videoDuration } : {})
    },
    items,
    { includeTimestamps }
  );
}
