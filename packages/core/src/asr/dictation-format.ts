import { formatAsrSpacing } from "./spacing.js";

function prose(text: string): string {
  return text
    .replace(/[ \t\u3000]+/g, " ")
    .replace(/ *([，。！？；：、（）“”《》]) */g, "$1")
    .replace(/\bbili script\b/gi, "BiliScript")
    .replace(/\b(?:a s r|o c r|t t s|l l m|g p t|a p i)\b/gi, letters => letters.replaceAll(" ", "").toUpperCase());
}

export function formatDictation(text: string, before: string, after: string): string {
  return formatAsrSpacing(text, before, after, prose);
}
