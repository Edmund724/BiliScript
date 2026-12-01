import type { Chapter } from "../bilibili/gateway.js";

const normalizeChaptersCache = new WeakMap<object, Chapter[]>();

export function normalizeChapters(chapters: unknown[] | null | undefined): Chapter[] {
  if (Array.isArray(chapters)) {
    const cached = normalizeChaptersCache.get(chapters);
    if (cached) {
      return cached;
    }
    const normalized = normalizeChaptersUncached(chapters);
    normalizeChaptersCache.set(chapters, normalized);
    return normalized;
  }
  return normalizeChaptersUncached(chapters || []);
}

function normalizeChaptersUncached(chapters: unknown[]): Chapter[] {
  const normalized = chapters
    .flatMap((item): Chapter[] => {
      if (typeof item !== "object" || item === null) {
        return [];
      }
      const title = "title" in item ? String(item.title || "").trim() : "";
      const from = "from" in item ? Number(item.from || 0) || 0 : 0;
      if (!title || from < 0) {
        return [];
      }
      const to = "to" in item ? Number(item.to || 0) || 0 : 0;
      const source = "source" in item ? String(item.source || "") : "";
      return [{ title, from, to, source }];
    })
    .sort((a, b) => a.from - b.from);

  const unique: Chapter[] = [];
  const seen = new Set<string>();
  normalized.forEach((item) => {
    const key = `${Math.floor(item.from * 10)}|${item.title.toLowerCase()}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    unique.push(item);
  });

  return unique;
}
