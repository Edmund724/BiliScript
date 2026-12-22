import searchIndexJson from "./search-index.json";

export type SettingsSearchPlatform = "extension" | "android";

export type SettingsSearchCapability =
  | "live"
  | "asr"
  | "ocr"
  | "agent"
  | "sidePanel"
  | "playerAiQuickAction"
  | "watchLaterRemove"
  | "extraPlaybackRates"
  | "enhancedSubtitles"
  | "tts";

export interface SettingsSearchPlatformMeta {
  readonly view?: string;
  readonly section?: string;
  readonly segment?: string;
  readonly capability?: SettingsSearchCapability;
  readonly title?: string;
  readonly path?: readonly string[];
}

export interface SettingsSearchItem {
  readonly id: string;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly path: readonly string[];
  readonly platforms: {
    readonly extension?: SettingsSearchPlatformMeta;
    readonly android?: SettingsSearchPlatformMeta;
  };
}

export interface SettingsSearchIndex {
  readonly version: number;
  readonly items: readonly SettingsSearchItem[];
}

export interface ResolvedSettingsSearchEntry {
  readonly item: SettingsSearchItem;
  readonly platform: SettingsSearchPlatform;
  readonly meta: SettingsSearchPlatformMeta;
  readonly title: string;
  readonly path: readonly string[];
  readonly index: number;
}

export interface SettingsSearchHit {
  readonly entry: ResolvedSettingsSearchEntry;
  readonly score: number;
}

export interface SettingsSearchSegment {
  readonly text: string;
  readonly highlighted: boolean;
}

const CAPABILITIES: ReadonlySet<string> = new Set<SettingsSearchCapability>([
  "live",
  "asr",
  "ocr",
  "agent",
  "sidePanel",
  "playerAiQuickAction",
  "watchLaterRemove",
  "extraPlaybackRates",
  "enhancedSubtitles",
  "tts"
]);

function isSettingsSearchCapability(value: unknown): value is SettingsSearchCapability {
  return typeof value === "string" && CAPABILITIES.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parsePlatformMeta(raw: unknown): SettingsSearchPlatformMeta | undefined {
  if (!isRecord(raw)) return undefined;
  const view = raw.view;
  const section = raw.section;
  const segment = raw.segment;
  const capability = raw.capability;
  const title = raw.title;
  const path = raw.path;
  if (view !== undefined && typeof view !== "string") return undefined;
  if (section !== undefined && typeof section !== "string") return undefined;
  if (segment !== undefined && typeof segment !== "string") return undefined;
  if (capability !== undefined && !isSettingsSearchCapability(capability)) {
    return undefined;
  }
  if (title !== undefined && typeof title !== "string") return undefined;
  if (path !== undefined && !isStringArray(path)) return undefined;
  return {
    ...(typeof view === "string" ? { view } : {}),
    ...(typeof section === "string" ? { section } : {}),
    ...(typeof segment === "string" ? { segment } : {}),
    ...(capability !== undefined ? { capability } : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(path !== undefined ? { path } : {})
  };
}

function parseSearchItems(raw: unknown): readonly SettingsSearchItem[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid settings search index: items must be an array");
  }
  const seen = new Set<string>();
  return raw.map((entry) => {
    if (!isRecord(entry)) {
      throw new Error("Invalid settings search index: item must be an object");
    }
    const { id, title, aliases, path, platforms } = entry;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new Error("Invalid settings search index: id is required");
    }
    if (seen.has(id)) {
      throw new Error(`Invalid settings search index: duplicate id ${id}`);
    }
    seen.add(id);
    if (typeof title !== "string" || title.trim().length === 0) {
      throw new Error(`Invalid settings search index: title missing for ${id}`);
    }
    if (!isStringArray(aliases)) {
      throw new Error(`Invalid settings search index: aliases invalid for ${id}`);
    }
    if (!isStringArray(path)) {
      throw new Error(`Invalid settings search index: path invalid for ${id}`);
    }
    if (!isRecord(platforms)) {
      throw new Error(`Invalid settings search index: platforms missing for ${id}`);
    }
    const extension = parsePlatformMeta(platforms.extension);
    const android = parsePlatformMeta(platforms.android);
    if (platforms.extension !== undefined && extension === undefined) {
      throw new Error(`Invalid settings search index: extension metadata invalid for ${id}`);
    }
    if (platforms.android !== undefined && android === undefined) {
      throw new Error(`Invalid settings search index: android metadata invalid for ${id}`);
    }
    if (!extension && !android) {
      throw new Error(`Invalid settings search index: no platform metadata for ${id}`);
    }
    return {
      id,
      title,
      aliases,
      path,
      platforms: {
        ...(extension ? { extension } : {}),
        ...(android ? { android } : {})
      }
    };
  });
}

export function parseSettingsSearchIndex(raw: unknown): SettingsSearchIndex {
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error("Invalid settings search index: unsupported version");
  }
  return {
    version: 1,
    items: parseSearchItems(raw.items)
  };
}

export const SETTINGS_SEARCH_INDEX = parseSettingsSearchIndex(searchIndexJson);

export function resolveSettingsSearchEntries(
  platform: SettingsSearchPlatform,
  capabilities: Partial<Record<SettingsSearchCapability, boolean>> = {},
  index: SettingsSearchIndex = SETTINGS_SEARCH_INDEX
): ResolvedSettingsSearchEntry[] {
  const entries: ResolvedSettingsSearchEntry[] = [];
  index.items.forEach((item, position) => {
    const meta = item.platforms[platform];
    if (!meta) return;
    if (meta.capability && capabilities[meta.capability] !== true) return;
    entries.push({
      item,
      platform,
      meta,
      title: meta.title ?? item.title,
      path: meta.path ?? item.path,
      index: position
    });
  });
  return entries;
}

export function splitSettingsSearchTokens(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const tokens: string[] = [];
  for (const token of normalized.split(/\s+/)) {
    if (token && !tokens.includes(token)) {
      tokens.push(token);
    }
  }
  return tokens;
}

function tokenTier(entry: ResolvedSettingsSearchEntry, token: string): number | null {
  const title = entry.title.toLowerCase();
  if (title === token) return 0;
  if (title.startsWith(token)) return 1;
  if (title.includes(token)) return 2;
  if (entry.item.aliases.some((alias) => alias.toLowerCase().includes(token))) return 3;
  if (entry.path.some((segment) => segment.toLowerCase().includes(token))) return 4;
  return null;
}

export function searchSettingsEntries(
  entries: readonly ResolvedSettingsSearchEntry[],
  query: string
): SettingsSearchHit[] {
  const tokens = splitSettingsSearchTokens(query);
  if (tokens.length === 0) return [];
  const hits: Array<{ entry: ResolvedSettingsSearchEntry; score: number }> = [];
  for (const entry of entries) {
    let worstTier = 0;
    let matched = true;
    for (const token of tokens) {
      const tier = tokenTier(entry, token);
      if (tier === null) {
        matched = false;
        break;
      }
      if (tier > worstTier) worstTier = tier;
    }
    if (!matched) continue;
    hits.push({ entry, score: worstTier });
  }
  hits.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.entry.title.length !== b.entry.title.length) {
      return a.entry.title.length - b.entry.title.length;
    }
    return a.entry.index - b.entry.index;
  });
  return hits;
}

export function searchSettings(
  platform: SettingsSearchPlatform,
  query: string,
  capabilities: Partial<Record<SettingsSearchCapability, boolean>> = {},
  index: SettingsSearchIndex = SETTINGS_SEARCH_INDEX
): SettingsSearchHit[] {
  return searchSettingsEntries(resolveSettingsSearchEntries(platform, capabilities, index), query);
}

export function highlightSettingsSearchText(text: string, query: string): SettingsSearchSegment[] {
  const tokens = splitSettingsSearchTokens(query);
  if (tokens.length === 0 || text.length === 0) {
    return [{ text, highlighted: false }];
  }
  const lower = text.toLowerCase();
  const ranges: Array<{ start: number; end: number }> = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const start = lower.indexOf(token, from);
      if (start === -1) break;
      ranges.push({ start, end: start + token.length });
      from = start + Math.max(1, token.length);
    }
  }
  if (ranges.length === 0) {
    return [{ text, highlighted: false }];
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  const segments: SettingsSearchSegment[] = [];
  let cursor = 0;
  for (const range of merged) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start), highlighted: false });
    }
    segments.push({ text: text.slice(range.start, range.end), highlighted: true });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlighted: false });
  }
  return segments;
}
