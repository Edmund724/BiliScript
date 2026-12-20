import { isNonNullObject } from "../shared/record.js";
import { parseBiliStorageId, parseBvid, type BiliStorageId } from "../shared/brand.js";
import { formatClock, parseClock } from "../shared/clock-text.js";
import {
  decodeBiliEpisodeStorageKey,
  detectSiteFromUrl,
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  formatBiliStorageDisplayId,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import {
  createBiliVideoRef,
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  type VideoRef
} from "../shared/video-ref.js";
import { sanitizeFileName } from "../shared/string-utils.js";
import { formatLocalDate } from "../shared/utils.js";
import { normalizeChapters } from "../subtitle/chapters.js";
import { scanMarkdownBodyLines } from "./markdown-scan.js";
import {
  buildSubtitleSectionLines,
  shouldShowHoursInNote,
  type NoteRenderMeta,
  type NoteRenderSettings,
  type SecondaryLineResolver,
  type SubtitleBodyItemLike
} from "./section-lines.js";
import {
  getDefaultNoteTemplate,
  isDefaultNoteTemplate
} from "./template-defaults.js";

export {
  DEFAULT_NOTE_TEMPLATE,
  DEFAULT_YOUTUBE_NOTE_TEMPLATE,
  LEGACY_DEFAULT_NOTE_TEMPLATE,
  getDefaultNoteTemplate,
  isDefaultNoteTemplate
} from "./template-defaults.js";

export type NoteHighlightSource = "subtitle" | "overview";

export interface NoteHighlightItem {
  id: string;
  text: string;
  from: number | null;
  source: NoteHighlightSource;
  subtitleIndex?: number;
  createdAt: number;
}

export interface NoteTemplateChapterLike {
  title?: unknown;
  from?: unknown;
  to?: unknown;
  summary?: unknown;
}

export interface NoteTemplateQuoteLike {
  content?: unknown;
  from?: unknown;
}

export interface NoteTemplateVariables {
  title: string;
  bvid: string;
  videoId: string;
  site: SiteId;
  author: string;
  url: string;
  date: string;
  summary: string;
  ai_note: string;
  chapters: string;
  quotes: string;
  notes: string;
  subtitles: string;
}

export type NoteTemplateVariableKey = keyof NoteTemplateVariables;

export interface BuildNoteTemplateVariablesInput {
  meta: NoteRenderMeta & {
    site?: SiteId | unknown;
    title?: unknown;
    bvid?: unknown;
    videoId?: unknown;
    author?: unknown;
    url?: unknown;
    uploadDate?: unknown;
  };
  body?: readonly SubtitleBodyItemLike[] | null;
  settings?: NoteRenderSettings;
  secondaryFor?: SecondaryLineResolver;
  overview?: {
    summary?: unknown;
    chapters?: unknown;
    quotes?: unknown;
  } | null;
  highlights?: readonly NoteHighlightItem[];
  aiNote?: unknown;
}

const BILI_ORIGIN = "https://www.bilibili.com";
const BILI_PLAY_EP_PATH_RE = /^\/(bangumi|cheese)\/play\/ep([1-9]\d*)\/?$/i;
const BILI_MEDIALIST_BVID_PATH_RE = /^\/medialist\/play\/[^/]+\/(BV[0-9A-Za-z]+)(?:\/|$)/;
const BILI_PREFIXED_EP_RE = /^(bangumi|pgc|cheese|pugv):ep([1-9]\d*)$/i;

function tryParseUrl(raw: unknown): URL | null {
  try {
    return new URL(String(raw || ""));
  } catch {
    return null;
  }
}

function normalizeBiliHostUrl(raw: string): URL | null {
  const parsed = tryParseUrl(raw);
  if (!parsed) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "www.bilibili.com" || host === "bilibili.com" || host === "m.bilibili.com") {
    return parsed;
  }
  return null;
}

function extractBiliStorageIdFromUrl(rawUrl: string): BiliStorageId | null {
  const safe = String(rawUrl || "").trim();
  if (!safe) {
    return null;
  }
  const direct = safe.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
  if (direct) {
    return parseBiliStorageId(direct);
  }
  const parsed = normalizeBiliHostUrl(safe);
  if (!parsed) {
    return null;
  }
  const fromPath =
    parsed.pathname.match(BILI_MEDIALIST_BVID_PATH_RE)?.[1] ||
    parseBvid(parsed.searchParams.get("bvid")) ||
    "";
  if (fromPath) {
    return parseBiliStorageId(fromPath);
  }
  const playMatch = parsed.pathname.match(BILI_PLAY_EP_PATH_RE);
  if (playMatch?.[1] && playMatch[2]) {
    const kind = playMatch[1].toLowerCase() === "bangumi" ? "bangumi" : "cheese";
    return parseBiliStorageId(encodeBiliEpisodeStorageKey(kind, playMatch[2]));
  }
  return null;
}

function extractNotePageIndexFromUrl(url: string): number {
  const page = Number(tryParseUrl(url)?.searchParams.get("p") || "1");
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function buildCanonicalNoteVideoUrl(
  ref: VideoRef,
  pageIndex: number,
  timeSec: number
): string {
  const t = Number.isFinite(timeSec) && timeSec >= 0 ? Math.floor(timeSec) : -1;
  switch (ref.site) {
    case "youtube":
      return `https://www.youtube.com/watch?v=${encodeURIComponent(ref.videoId)}${t >= 0 ? `&t=${t}s` : ""}`;
    case "bilibili": {
      const ep = decodeBiliEpisodeStorageKey(ref.bvid);
      if (ep) {
        return `${BILI_ORIGIN}/${ep.kind}/play/ep${ep.epId}${t >= 0 ? `?t=${t}` : ""}`;
      }
      const p = Number(pageIndex);
      const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
      return `${BILI_ORIGIN}/video/${ref.bvid}/${q ? `?${q}` : ""}`;
    }
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

function formatChaptersMarkdown(
  overviewChapters: readonly unknown[] | undefined,
  nativeChapters: unknown[] | undefined,
  withHours: boolean
): string {
  const hours = withHours ? "always" : "never";
  const aiItems = Array.isArray(overviewChapters)
    ? overviewChapters.filter(
        (item): item is Record<string, unknown> => isNonNullObject(item) && Boolean(String(item.title || "").trim())
      )
    : [];
  if (aiItems.length > 0) {
    return aiItems
      .map((item) => {
        const from = Number(item.from) || 0;
        const stamp = formatClock(from, { hours });
        const title = String(item.title || "").trim();
        const summary = String(item.summary || "").trim();
        const heading = `- \`${stamp}\` **${title}**`;
        if (!summary) return heading;
        if (!/\n|^[-•] /.test(summary)) return `${heading}：${summary}`;
        const body = summary.replace(/\r\n/g, "\n").replace(/^• /gm, "- ").replace(/^(?=.)/gm, "  ");
        return `${heading}\n\n${body}`;
      })
      .join("\n");
  }

  const nativeItems = normalizeChapters(nativeChapters);
  if (nativeItems.length === 0) {
    return "";
  }
  return nativeItems
    .map((item) => `- \`${formatClock(item.from, { hours })}\` ${item.title}`)
    .join("\n");
}

function formatQuotesMarkdown(
  quotes: readonly unknown[] | undefined,
  withHours: boolean
): string {
  const list = Array.isArray(quotes)
    ? quotes.filter(
        (item): item is Record<string, unknown> => isNonNullObject(item) && Boolean(String(item.content || "").trim())
      )
    : [];
  if (list.length === 0) {
    return "";
  }
  const hours = withHours ? "always" : "never";
  return list
    .map((item) => {
      const from = Number(item.from) || 0;
      const content = String(item.content || "").trim();
      return `> \`${formatClock(from, { hours })}\` ${content}`;
    })
    .join("\n\n");
}

function formatHighlightsMarkdown(
  highlights: readonly NoteHighlightItem[] | undefined,
  withHours: boolean
): string {
  if (!Array.isArray(highlights) || highlights.length === 0) {
    return "";
  }
  const hours = withHours ? "always" : "never";
  return highlights
    .map((item) => {
      const text = String(item?.text || "").trim();
      if (!text) {
        return "";
      }
      if (item.from !== null && Number.isFinite(item.from)) {
        return `- \`${formatClock(item.from, { hours })}\` ${text}`;
      }
      return `- ${text}`;
    })
    .filter(Boolean)
    .join("\n");
}

function resolveBiliNoteStorageId(primaryId: string, rawUrl: string): BiliStorageId | null {
  const direct = parseBiliStorageId(primaryId);
  if (direct) {
    return direct;
  }
  if (primaryId) {
    const bv = parseBvid(primaryId);
    if (bv) {
      return parseBiliStorageId(bv);
    }
    const epKey = decodeBiliEpisodeStorageKey(primaryId);
    if (epKey) {
      return parseBiliStorageId(encodeBiliEpisodeStorageKey(epKey.kind, epKey.epId));
    }
    const prefixed = primaryId.match(BILI_PREFIXED_EP_RE);
    if (prefixed?.[1] && prefixed[2]) {
      const ns = prefixed[1].toLowerCase();
      const kind = ns === "bangumi" || ns === "pgc" ? "bangumi" : "cheese";
      return parseBiliStorageId(encodeBiliEpisodeStorageKey(kind, prefixed[2]));
    }
    const fromPrimaryUrl = extractBiliStorageIdFromUrl(primaryId);
    if (fromPrimaryUrl) {
      return fromPrimaryUrl;
    }
  }
  return extractBiliStorageIdFromUrl(rawUrl);
}

function parseNoteVideoRef(input: {
  site?: SiteId | unknown;
  bvid?: unknown;
  videoId?: unknown;
  url?: string;
}): VideoRef | null {
  const rawUrl = String(input.url || "").trim();
  const hasExplicitSite =
    input.site !== undefined && input.site !== null && String(input.site).trim() !== "";
  const explicitSite = hasExplicitSite ? normalizeSiteId(input.site) : undefined;
  const rawVideoId = String(input.videoId || "").trim();
  const rawBvid = String(input.bvid || "").trim();
  const primaryId =
    explicitSite === "bilibili" ? rawBvid || rawVideoId : rawVideoId || rawBvid;

  const fromPair = fromLegacyVideoStoragePair({
    ...(explicitSite !== undefined ? { site: explicitSite } : {}),
    bvid: primaryId
  });
  if (fromPair) {
    return fromPair;
  }

  const inferredSite: SiteId = explicitSite ?? (rawUrl ? detectSiteFromUrl(rawUrl) : "bilibili");
  switch (inferredSite) {
    case "youtube": {
      const urlId = extractYoutubeVideoId(rawUrl);
      return urlId ? createYoutubeVideoRef(urlId) : null;
    }
    case "bilibili": {
      const storageId = resolveBiliNoteStorageId(primaryId, rawUrl);
      return storageId ? createBiliVideoRef({ bvid: storageId, cid: 1 }) : null;
    }
    default: {
      const _exhaustive: never = inferredSite;
      return _exhaustive;
    }
  }
}

export function buildNoteTemplateVariables(
  input: BuildNoteTemplateVariablesInput
): NoteTemplateVariables {
  const meta = input.meta || {};
  const body = Array.isArray(input.body) ? input.body : [];
  const withHours = shouldShowHoursInNote(meta, body);

  const rawIdInput = String(meta.videoId || meta.bvid || "").trim();
  const url = String(meta.url || "").trim();
  const hasExplicitSite = meta.site !== undefined && meta.site !== null && String(meta.site).trim() !== "";
  const ref = parseNoteVideoRef({
    site: meta.site,
    bvid: meta.bvid,
    videoId: meta.videoId,
    url
  });
  let site: SiteId;
  let externalId: string;
  if (ref) {
    switch (ref.site) {
      case "youtube":
        site = "youtube";
        externalId = ref.videoId;
        break;
      case "bilibili":
        site = "bilibili";
        externalId = formatBiliStorageDisplayId(ref.bvid);
        break;
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  } else {
    site = hasExplicitSite
      ? normalizeSiteId(meta.site)
      : url && detectSiteFromUrl(url) === "youtube"
        ? "youtube"
        : "bilibili";
    externalId = formatBiliStorageDisplayId(rawIdInput);
  }
  const title = String(meta.title || "").trim() || externalId || "未命名视频";
  const bvid = externalId;
  const videoId = externalId;
  const author = String(meta.author || "").trim();
  const date = String(meta.uploadDate || "").trim() || formatLocalDate();

  const ai_note = String(input.aiNote ?? "").replace(/\r\n?/g, "\n").trim();
  const overviewSummary = String(input.overview?.summary || "").trim();
  const description = String(meta.description || "").trim();
  const summary = overviewSummary || (ai_note ? "" : description);

  const chapters = formatChaptersMarkdown(
    Array.isArray(input.overview?.chapters) ? input.overview.chapters : undefined,
    meta.chapters,
    withHours
  );
  const quotes = formatQuotesMarkdown(
    Array.isArray(input.overview?.quotes) ? input.overview.quotes : undefined,
    withHours
  );
  const notes = formatHighlightsMarkdown(input.highlights, withHours);

  const subtitleLines =
    body.length > 0
      ? buildSubtitleSectionLines(
          body,
          meta.chapters || [],
          {
            ...input.settings,
            includeTimestampInBody: true
          },
          withHours,
          input.secondaryFor
        )
      : [];
  const subtitles = subtitleLines.join("\n");

  return {
    title,
    bvid,
    videoId,
    site,
    author,
    url,
    date,
    summary,
    ai_note,
    chapters,
    quotes,
    notes,
    subtitles
  };
}

export function renderNoteTemplate(
  template: string | null | undefined,
  variables: NoteTemplateVariables | Partial<Record<string, string>>
): string {
  const trimmed = String(template || "").replace(/\r\n?/g, "\n").trim();
  const site = normalizeSiteId(variables.site);
  const source = isDefaultNoteTemplate(trimmed) ? getDefaultNoteTemplate(site) : trimmed;
  const table = new Map<string, unknown>(Object.entries(variables));
  const lookup = (key: string): string => {
    const val = table.get(key);
    return typeof val === "string" ? val : "";
  };

  const afterIf = source.replace(
    /\{\{#if\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_match, key: string, inner: string) => {
      return lookup(key).trim() ? inner.replace(/^\r?\n/, "").replace(/\r?\n$/, "") : "";
    }
  );

  const replaced = afterIf.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) =>
    lookup(key)
  );

  return replaced
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface BuildObsidianUriInput {
  vault?: string;
  folder?: string;
  fileName: string;
  content: string;
  maxUriLength?: number;
}

export interface ObsidianUriResult {
  uri: string;
  usedClipboardFallback: boolean;
}

export const DEFAULT_OBSIDIAN_MAX_URI_LENGTH = 6000;

function normalizeObsidianFolder(folder?: string): string {
  return String(folder || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export function buildObsidianUri(input: BuildObsidianUriInput): ObsidianUriResult {
  const vault = String(input.vault || "").trim();
  const folder = normalizeObsidianFolder(input.folder);
  const safeBaseName = sanitizeFileName(input.fileName || "BiliScript-Note").replace(/\.md$/i, "") || "BiliScript-Note";
  const maxUriLength = input.maxUriLength ?? DEFAULT_OBSIDIAN_MAX_URI_LENGTH;

  const baseParams: string[] = [];
  if (vault) {
    baseParams.push(`vault=${encodeURIComponent(vault)}`);
  }
  if (folder) {
    baseParams.push(`file=${encodeURIComponent(`${folder}/${safeBaseName}`)}`);
  } else {
    baseParams.push(`name=${encodeURIComponent(safeBaseName)}`);
  }

  const contentParam = `content=${encodeURIComponent(String(input.content || ""))}`;
  const directUri = `obsidian://new?${[...baseParams, contentParam].join("&")}`;
  if (directUri.length <= maxUriLength) {
    return { uri: directUri, usedClipboardFallback: false };
  }

  const clipboardUri = `obsidian://new?${[...baseParams, "clipboard=true"].join("&")}`;
  return { uri: clipboardUri, usedClipboardFallback: true };
}

export interface NoteTimestampLinkContext {
  site: SiteId | unknown;
  pageUrl: string;
  bvid?: string;
  videoId?: string;
}

const CLOCK_TOKEN_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const LINE_PREFIX_CLOCK_CODE_RE =
  /^(\s*(?:(?:[-*+]|\d+\.)\s+|>\s+)*)`(\d{1,2}:\d{2}(?::\d{2})?)`(?=\s|$)/;

export function buildNoteTimestampDeepLink(
  seconds: number,
  context: NoteTimestampLinkContext
): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "";
  }
  return createTimestampLink(context)?.(seconds) ?? "";
}

function createTimestampLink(context: NoteTimestampLinkContext): ((seconds: number) => string) | null {
  const pageUrl = String(context.pageUrl || "").trim();
  const ref = parseNoteVideoRef({
    site: context.site,
    bvid: context.bvid,
    videoId: context.videoId,
    url: pageUrl
  });
  if (!ref) return null;
  const pageIndex = ref.site === "bilibili" ? extractNotePageIndexFromUrl(pageUrl) : 1;
  return (seconds) => buildCanonicalNoteVideoUrl(ref, pageIndex, seconds);
}

function findMatchingDelimiter(
  text: string,
  openIndex: number,
  openChar: string,
  closeChar: string
): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
      continue;
    }
    if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findClosingBackticks(text: string, startIndex: number, tickCount: number): number {
  let i = startIndex;
  while (i < text.length) {
    if (text[i] !== "`") {
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd < text.length && text[runEnd] === "`") {
      runEnd += 1;
    }
    if (runEnd - i === tickCount) {
      return runEnd;
    }
    i = runEnd;
  }
  return -1;
}

function linkifyInlineMarkdownLine(line: string, buildLink: (seconds: number) => string): string {
  let prefixOut = "";
  let cursorStart = 0;

  const prefixMatch = line.match(LINE_PREFIX_CLOCK_CODE_RE);
  if (prefixMatch) {
    const clock = prefixMatch[2];
    const seconds = parseClock(clock);
    if (seconds !== null) {
      const deepLink = buildLink(seconds);
      if (deepLink) {
        prefixOut = `${prefixMatch[1]}[${clock}](${deepLink})`;
        cursorStart = prefixMatch[0].length;
      }
    }
  }

  let out = prefixOut;
  let i = cursorStart;
  const len = line.length;

  while (i < len) {
    const ch = line[i];

    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < len && line[tickEnd] === "`") {
        tickEnd += 1;
      }
      const tickCount = tickEnd - i;
      const closeEnd = findClosingBackticks(line, tickEnd, tickCount);
      if (closeEnd !== -1) {
        out += line.slice(i, closeEnd);
        i = closeEnd;
        continue;
      }
      out += line.slice(i, tickEnd);
      i = tickEnd;
      continue;
    }

    if (ch === "!" && line[i + 1] === "[") {
      const closeBracket = findMatchingDelimiter(line, i + 1, "[", "]");
      if (closeBracket !== -1 && line[closeBracket + 1] === "(") {
        const closeParen = findMatchingDelimiter(line, closeBracket + 1, "(", ")");
        if (closeParen !== -1) {
          out += line.slice(i, closeParen + 1);
          i = closeParen + 1;
          continue;
        }
      }
      out += "![";
      i += 2;
      continue;
    }

    if (ch === "[") {
      const closeBracket = findMatchingDelimiter(line, i, "[", "]");
      if (closeBracket !== -1) {
        const nextChar = line[closeBracket + 1];
        if (nextChar === "(") {
          const closeParen = findMatchingDelimiter(line, closeBracket + 1, "(", ")");
          if (closeParen !== -1) {
            out += line.slice(i, closeParen + 1);
            i = closeParen + 1;
            continue;
          }
        }
        if (nextChar === "[") {
          const closeRef = findMatchingDelimiter(line, closeBracket + 1, "[", "]");
          if (closeRef !== -1) {
            out += line.slice(i, closeRef + 1);
            i = closeRef + 1;
            continue;
          }
        }
        const inner = line.slice(i + 1, closeBracket);
        if (CLOCK_TOKEN_RE.test(inner)) {
          const seconds = parseClock(inner);
          if (seconds !== null) {
            const deepLink = buildLink(seconds);
            if (deepLink) {
              out += `[${inner}](${deepLink})`;
              i = closeBracket + 1;
              continue;
            }
          }
        }
      }
      out += "[";
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function linkifyNoteTimestamps(
  markdown: string,
  context: NoteTimestampLinkContext
): string {
  const source = String(markdown ?? "");
  const buildLink = source && createTimestampLink(context);
  if (!buildLink) {
    return source;
  }

  const lineBreak = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const output: string[] = [];
  scanMarkdownBodyLines(lines, (line, _index, inBody) => {
    output.push(inBody ? linkifyInlineMarkdownLine(line, buildLink) : line);
  });

  return output.join(lineBreak);
}
