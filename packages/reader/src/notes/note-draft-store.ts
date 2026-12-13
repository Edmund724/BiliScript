import { stripThinkBlocks } from "../ui/markdown.js";

export const MAX_VIDEO_NOTE_DRAFT_CHARS = 200_000;

export function normMd(raw: unknown): { markdown: string; truncated: boolean } {
  const s = stripThinkBlocks(String(raw ?? "")).replace(/\r\n?/g, "\n").trim();
  return s.length <= MAX_VIDEO_NOTE_DRAFT_CHARS
    ? { markdown: s, truncated: false }
    : { markdown: s.slice(0, MAX_VIDEO_NOTE_DRAFT_CHARS).trimEnd(), truncated: true };
}

export const countVideoNoteDraftChars = (md: string): number => String(md || "").trim().length;

export const cleanTitle = (h: string) => String(h || "").replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ").trim();
const titleKey = (h: string) => cleanTitle(h).replace(/\s+#+\s*$/, "").toLowerCase();
const parseH = (line: string) => {
  const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  return m?.[1] && m[2] ? { level: m[1].length, text: m[2].trim() } : null;
};

function scanHeadings(lines: string[], onHeading: (index: number, level: number, text: string) => boolean | void): void {
  let fence: [string, number] | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trimStart();
    if (fence) {
      if ((fence[0] === "`" ? /^`{3,}\s*$/ : /^~{3,}\s*$/).test(trimmed) && trimmed.trim().length >= fence[1]) fence = null;
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (open) {
      fence = [open[0] || "`", open.length];
      continue;
    }
    const h = parseH(lines[i] ?? "");
    if (h && onHeading(i, h.level, h.text) === true) break;
  }
}

export function listMarkdownSectionHeadings(markdown: string): string[] {
  const out: string[] = [];
  scanHeadings(String(markdown || "").replace(/\r\n?/g, "\n").split("\n"), (_i, _l, text) => { out.push(text); });
  return out;
}

export function mergeAppendedDraftMarkdown(existing: string, addition: string, heading?: string): { markdown: string; truncated: boolean } {
  const base = normMd(existing).markdown, add = normMd(addition).markdown;
  if (!add) return { markdown: base, truncated: false };
  const h = heading ? cleanTitle(heading) : "";
  const first = h ? parseH(add.split("\n")[0] || "") : null;
  const block = h && (!first || titleKey(first.text) !== titleKey(h)) ? `## ${h}\n\n${add}` : add;
  return normMd(base ? `${base}\n\n${block}` : block);
}

export function upsertDraftMarkdownSection(existing: string, heading: string, content: string): { markdown: string; replaced: boolean; heading: string; truncated: boolean } {
  const h = cleanTitle(heading), body = normMd(content).markdown;
  if (!h) return { ...mergeAppendedDraftMarkdown(existing, body), replaced: false, heading: "" };
  const base = normMd(existing).markdown;
  if (!base) return { ...normMd(body ? `## ${h}\n\n${body}` : `## ${h}`), replaced: false, heading: h };
  const lines = base.split("\n"), targetKey = titleKey(h);
  let start = -1, level = 2, end = lines.length;
  scanHeadings(lines, (i, l, text) => {
    if (start === -1) {
      if (titleKey(text) === targetKey) { start = i; level = l; }
    } else if (l <= level) {
      end = i;
      return true;
    }
    return false;
  });
  if (start === -1) {
    return { ...(body ? mergeAppendedDraftMarkdown(base, body, h) : normMd(`${base}\n\n## ${h}`)), replaced: false, heading: h };
  }
  const first = parseH(body.split("\n")[0] || "");
  const prefix = "#".repeat(Math.max(1, Math.min(6, level)));
  const block = first && titleKey(first.text) === targetKey ? body : body ? `${prefix} ${h}\n\n${body}` : `${prefix} ${h}`;
  const parts = [lines.slice(0, start).join("\n").trimEnd(), block, lines.slice(end).join("\n").trimStart()].filter(Boolean);
  return { ...normMd(parts.join("\n\n")), replaced: true, heading: h };
}
