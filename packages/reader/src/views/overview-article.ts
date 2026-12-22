import { formatClock, parseClock } from "@biliscript/core/shared/clock-text";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { renderUiIcon } from "../ui/icon-registry.js";

interface ChapterEvent {
  date: string;
  day: string;
  title: string;
  detail: string;
}

interface ListItem {
  level: number;
  text: string;
}

export interface ChapterBodyOptions {
  withHours?: boolean;
  maxSeconds?: number;
}

function parseEvent(text: string): ChapterEvent | null {
  const match = /^(\d{4}(?:-\d{2}){0,2})\s+([^：:\n]+)[：:]\s*(.+)$/.exec(text.replaceAll("**", ""));
  if (!match) return null;
  const [, date, title, detail] = match;
  if (!date || !title?.trim() || !detail?.trim()) return null;
  const day = (date + "-01-01").slice(0, 10);
  const timestamp = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day) return null;
  return { date, day, title: title.trim(), detail: detail.trim() };
}

function eventHtml(event: ChapterEvent): string {
  return `<li><time>${event.date}</time><strong>${escapeHtml(event.title)}</strong>${escapeHtml(event.detail)}</li>`;
}

function inline(value: string): string {
  const parts = value.split(/(`[^`\n]+`)/g);
  return parts.map((part) => {
    if (part.length >= 2 && part.startsWith("`") && part.endsWith("`")) {
      return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    }
    let out = "";
    let last = 0;
    const re = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
    for (let match = re.exec(part); match; match = re.exec(part)) {
      out += escapeHtml(part.slice(last, match.index));
      if (match[1] !== undefined) {
        out += `<strong class="biliscript-reading-ov-emphasis">${escapeHtml(match[1])}</strong>`;
      } else if (match[2] !== undefined) {
        out += `<em>${escapeHtml(match[2])}</em>`;
      }
      last = match.index + match[0].length;
    }
    out += escapeHtml(part.slice(last));
    return out;
  }).join("");
}

function timeHtml(from: number, withHours: boolean): string {
  const clock = formatClock(from, { hours: withHours ? "always" : "never" });
  return `<span class="biliscript-reading-time">${renderUiIcon("play", { size: 15, strokeWidth: 2.2 })}${escapeHtml(clock)}</span>`;
}

function renderQuoteCard(seconds: number, content: string, withHours: boolean): string {
  return `
    <div class="biliscript-reading-ov-quote" data-seconds="${seconds}">
      <span class="biliscript-reading-ov-quote-text">${inline(content)}</span>
      <div class="biliscript-reading-ov-quote-foot">
        <button type="button" class="biliscript-reading-ov-quote-seek">${timeHtml(seconds, withHours)}</button>
      </div>
    </div>
  `;
}

function renderNestedList(items: readonly ListItem[]): string {
  const baseLevel = items[0]?.level ?? 0;
  let index = 0;
  function renderLevel(level: number): string {
    let html = "";
    while (index < items.length) {
      const item = items[index];
      if (!item || item.level < level) break;
      index += 1;
      let children = "";
      const next = items[index];
      if (next && next.level > level) {
        children = `<ul>${renderLevel(next.level)}</ul>`;
      }
      html += `<li>${inline(item.text)}${children}</li>`;
    }
    return html;
  }
  return `<ul>${renderLevel(baseLevel)}</ul>`;
}

function renderList(items: readonly ListItem[]): string {
  if (items.length >= 3 && items.every((item) => item.level === 0)) {
    const events = items.map((item) => parseEvent(item.text));
    if (events.every((event): event is ChapterEvent => event !== null)) {
      const strictlyIncreasing = events.every((event, i) => (events[i - 1]?.day ?? "") < event.day);
      if (strictlyIncreasing) {
        return `<ol class="biliscript-reading-ov-timeline">${events.map(eventHtml).join("")}</ol>`;
      }
    }
  }
  return renderNestedList(items);
}

function renderBlockquote(lines: readonly string[], options: ChapterBodyOptions): string {
  const joined = lines.join("\n").trim();
  const match = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*([\s\S]*)$/.exec(joined);
  if (match) {
    const seconds = parseClock(match[1]);
    const content = (match[2] ?? "").trim();
    const maxSeconds = Number(options.maxSeconds) || 0;
    if (seconds !== null && content && (maxSeconds <= 0 || seconds <= maxSeconds)) {
      return renderQuoteCard(seconds, content, options.withHours === true);
    }
  }
  return joined ? `<blockquote class="biliscript-reading-ov-blockquote">${inline(joined)}</blockquote>` : "";
}

export function chapterBodyHtml(text: string, options: ChapterBodyOptions = {}): string {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index] ?? "";
    const line = rawLine.trim();
    if (!line) {
      index += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const candidate = (lines[index] ?? "").trim();
        if (!/^>\s?/.test(candidate)) break;
        quoteLines.push(candidate.replace(/^>\s?/, ""));
        index += 1;
      }
      const html = renderBlockquote(quoteLines, options);
      if (html) blocks.push(html);
      continue;
    }
    const listMatch = /^(\s*)[-•]\s+(.+)$/.exec(rawLine);
    if (listMatch) {
      const items: ListItem[] = [];
      while (index < lines.length) {
        const candidate = /^(\s*)[-•]\s+(.+)$/.exec(lines[index] ?? "");
        if (!candidate) break;
        const indent = (candidate[1] ?? "").replace(/\t/g, "  ").length;
        items.push({ level: Math.floor(indent / 2), text: (candidate[2] ?? "").trim() });
        index += 1;
      }
      blocks.push(renderList(items));
      continue;
    }
    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const candidate = (lines[index] ?? "").trim();
      if (!candidate || /^>\s?/.test(candidate) || /^(\s*)[-•]\s+/.test(lines[index] ?? "")) break;
      paragraphLines.push(candidate);
      index += 1;
    }
    blocks.push(`<p>${inline(paragraphLines.join("\n"))}</p>`);
  }
  return blocks.join("");
}
