import type { SubtitleBodyItem } from "../shared/video-dto.js";

const PROTECTED = /(```[\s\S]*?```|`[^`\r\n]*`|(?:https?:\/\/|www\.|[a-z]:[\\/]|\.{1,2}\/|(?<!\w)\/|~\/|\\\\)[^\s，。！？；：（）“”《》、`]+|\b[\w.+-]+@[\w.-]+\.\w+\b)/gi;

function gap(left: string, right: string): string {
  if (/\p{Script=Han}$/u.test(left) && /^[A-Za-z0-9]/.test(right)) return " ";
  if (/(?:[A-Za-z0-9]|\d%)$/.test(left) && /^\p{Script=Han}/u.test(right)) return " ";
  return "";
}

export function formatAsrSpacing(text: string, before: string, after: string, prepare?: (part: string) => string): string {
  const chunks = text.split(PROTECTED).flatMap((part, index) =>
    index % 2 ? [part] : (prepare ? prepare(part) : part).split(/(\p{Script=Han}+)/u)
  );
  let previous = before;
  let result = "";
  for (const chunk of chunks) {
    if (!chunk) continue;
    result += gap(previous, chunk) + chunk;
    previous = chunk;
  }
  return result + gap(previous, after);
}

export function spaceAsrLines<T extends { content: string }>(lines: readonly T[]): T[] {
  return lines.map(line => {
    const content = formatAsrSpacing(line.content, "", "");
    return content === line.content ? line : { ...line, content };
  });
}

export function prepareAsrTrack(lines: SubtitleBodyItem[]): SubtitleBodyItem[] {
  if (!lines.some(line => /\p{Script=Han}/u.test(line.content)) ||
      !lines.some(line => /[A-Za-z0-9]/.test(line.content))) return lines;
  return lines.map(line => {
    const content = formatAsrSpacing(line.content, "", "");
    const asrSpacing = content === line.content ? {} : { original: line.content };
    return { ...line, content, asrSpacing };
  });
}
