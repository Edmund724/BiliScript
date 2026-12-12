import { formatClock, shouldUseHoursForRange } from "@biliscript/core/shared/clock-text";
import { hasReliableSubtitleTimestamps } from "@biliscript/core/shared/provenance";
import {
  buildSubtitleSectionLines,
  shouldShowHoursInNote,
  type NoteRenderMeta,
  type SubtitleBodyItemLike
} from "@biliscript/core/notes/section-lines";
import type { ChapterItem } from "@biliscript/core/ai/types";

export const UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT = [
  "# 时间戳不可用降级规则（最高优先级）",
  "- 当前视频上下文缺少可靠时间轴（`timestampsReliable=false`）；本规则优先于前文系统提示词、微件规范及用户指令中「关键节点标注时间戳」或输出具体时间点的要求。",
  "- 严禁输出任何编造、猜测或估算的具体时间戳（如 `MM:SS`、`H:MM:SS`），请改按内容脉络、主题小节或论述顺序自然组织回答。",
  "- 严禁借助社区补充内容（如评论区提及的时间点），或根据字幕文本位置/长度比例反推、校准视频内容时间点。"
].join("\n");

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
