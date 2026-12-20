import { escapeHtml } from "@biliscript/core/shared/string-utils";

interface ChapterEvent {
  date: string;
  day: string;
  title: string;
  detail: string;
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

export function chapterBodyHtml(text: string): string {
  let emphasisCount = 0;
  function inline(value: string) {
    return value.replace(/\*\*([^*\n]+)\*\*|[^*]+|\*/g, (raw: string, phrase: string | undefined) => {
      if (!phrase) return escapeHtml(raw);
      if (phrase.length > 32 || emphasisCount >= 2) return escapeHtml(phrase);
      emphasisCount++;
      return `<strong class="biliscript-reading-ov-emphasis">${escapeHtml(phrase)}</strong>`;
    });
  }

  const blocks: string[] = [];
  const bullets: string[] = [];
  const events: ChapterEvent[] = [];
  function flushBullets() {
    if (!bullets.length) return;
    blocks.push(`<ul>${bullets.join("")}</ul>`);
    bullets.length = 0;
  }
  function flushEvents() {
    if (events.length >= 3 && events.every((event, i) => (events[i - 1]?.day ?? "") < event.day)) {
      flushBullets();
      blocks.push(`<ol class="biliscript-reading-ov-timeline">${events.map(eventHtml).join("")}</ol>`);
    } else {
      for (const event of events) {
        bullets.push(`<li>${escapeHtml(`${event.date} ${event.title}：${event.detail}`)}</li>`);
      }
    }
    events.length = 0;
  }

  for (const line of text.replace(/\r\n/g, "\n").split(/\n(?:[ \t]*\n)+|\n(?=[-•] )/)) {
    const item = /^[-•] +(.+)$/s.exec(line.trim())?.[1];
    const event = item && parseEvent(item);
    if (event) {
      events.push(event);
      continue;
    }
    flushEvents();
    if (item) {
      bullets.push(`<li>${inline(item)}</li>`);
    } else {
      flushBullets();
      if (line.trim()) blocks.push(`<p>${inline(line.trim())}</p>`);
    }
  }
  flushEvents();
  flushBullets();
  return blocks.join("");
}
