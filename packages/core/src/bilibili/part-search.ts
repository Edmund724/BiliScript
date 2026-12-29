import type { SubtitleBodyItem } from "../shared/video-dto.js";
import { validateSubtitleByDuration } from "../subtitle/duration-validation.js";
import { normalizeSubtitleItems } from "../subtitle/signature.js";
import { normalizeSubtitleTracks } from "../subtitle/track-selection-core.js";
import { BILI_SUBTITLE_CDN, type BiliJsonTransport, type JsonTransport } from "./gateway-core.js";
import {
  expandBiliDirectoryEntry, withPartTransport,
  type BiliDirectoryEntry, type BiliDirectoryPart, type BiliPartDirectory
} from "./part-directory.js";
import { inspectBiliSubtitles } from "./subtitle-inspection.js";
import { fetchSubtitleBodyJson } from "./video-api.js";

export interface BiliPartSearch {
  directory: BiliPartDirectory;
  keyword: string;
  titleKeyword?: string;
  readCached: (
    bvid: string, cid: string, signal: AbortSignal | undefined, pageIndex: number
  ) => Promise<readonly SubtitleBodyItem[] | null | undefined>;
  readPublicTrack?: (aid: string, cid: string, trackPath: string) => Promise<unknown>;
  matcher?: {
    titles: (titles: string[], keyword: string) => Promise<boolean[]>;
    subtitles: (body: SubtitleBodyItem[], keyword: string) => Promise<SubtitleHit[]>;
  };
  signal?: AbortSignal;
}

interface SubtitleHit {
  from: number;
  to: number;
  content: string;
  before?: string;
  after?: string;
}

export type BiliPartSearchResult =
  | { entry: BiliDirectoryPart; status: "covered"; source: "cache" | "native"; hits: SubtitleHit[] }
  | { entry: BiliDirectoryEntry | BiliDirectoryPart; status: "filtered" | "failed" | "blocked" | "no-subtitles" };

const CONCURRENCY = 4;

function match(body: SubtitleBodyItem[], keyword: string) {
  const hits: SubtitleHit[] = [];
  body.sort((a, b) => a.from - b.from);
  for (const [index, { from, to, content }] of body.entries()) {
    if (!content.toLowerCase().includes(keyword)) continue;
    const before = body[index - 1]?.content;
    const after = body[index + 1]?.content;
    hits.push({ from, to, content, ...(before ? { before } : {}), ...(after ? { after } : {}) });
  }
  return hits;
}

function validatedBody(raw: unknown, duration: number) {
  const body = normalizeSubtitleItems(raw);
  return validateSubtitleByDuration(body, duration).ok ? body : null;
}

async function searchPart(
  entry: BiliDirectoryPart, keyword: string, get: JsonTransport, { readCached, readPublicTrack, signal, matcher }: BiliPartSearch
): Promise<BiliPartSearchResult> {
  signal?.throwIfAborted();
  if (entry.blocked) return { entry, status: "blocked" };
  const { bvid, aid, cid, duration } = entry;
  const find = matcher?.subtitles ?? match;
  const local = await readCached(bvid, cid, signal, entry.pageIndex).catch(() => null);
  signal?.throwIfAborted();
  const cached = validatedBody(local, duration);
  if (cached) return { entry, status: "covered", source: "cache", hits: await find(cached, keyword) };

  const { bundle, failed, blocker, empty } = await inspectBiliSubtitles({
    meta: {}, isPreview: false, subtitleBundleParams: { bvid, aid, cid }
  }, get);
  signal?.throwIfAborted();
  if (!bundle || failed) return { entry, status: "failed" };
  if (empty) return { entry, status: "no-subtitles" };
  if (blocker === "upower-exclusive" || (blocker && !bundle.tracks.length)) return { entry, status: "blocked" };
  for (const track of normalizeSubtitleTracks(bundle.tracks)) {
    const url = track.subtitleUrl.replace(/^http:\/\//i, "https://");
    if (!url.startsWith(BILI_SUBTITLE_CDN)) continue;
    const load = readPublicTrack && track.source === "dm-view"
      ? () => readPublicTrack(aid, cid, new URL(url).pathname)
      : get;
    const raw = await fetchSubtitleBodyJson(load, url).catch(() => null);
    signal?.throwIfAborted();
    const body = validatedBody(raw, duration);
    if (body) return { entry, status: "covered", source: "native", hits: await find(body, keyword) };
  }
  return { entry, status: "failed" };
}

export async function searchBiliPartSubtitles(
  transport: BiliJsonTransport, input: BiliPartSearch
): Promise<BiliPartSearchResult[]> {
  const { directory, signal } = input;
  const keyword = input.keyword.trim().toLowerCase();
  if (!keyword) throw new Error("请输入跨分 P 检索的字幕关键词。");
  const title = input.titleKeyword?.trim().toLowerCase();
  return withPartTransport(transport, signal, async get => {
    const candidates = title && input.matcher
      ? await input.matcher.titles(directory.entries.map(entry => entry.title), title) : null;
    const queue = directory.entries.entries();
    const results: BiliPartSearchResult[][] = [];
    async function worker() {
      for (const [index, entry] of queue) {
        signal?.throwIfAborted();
        const filtered = candidates ? !candidates[index] : title && !entry.title.toLowerCase().includes(title);
        if (filtered || entry.blocked) {
          results[index] = [{ entry, status: filtered ? "filtered" : "blocked" }];
          continue;
        }
        const parts = await expandBiliDirectoryEntry(get, entry).catch(() => null);
        signal?.throwIfAborted();
        if (!parts) {
          results[index] = [{ entry, status: "failed" }];
          continue;
        }
        const group: BiliPartSearchResult[] = [];
        for (const part of parts) group.push(await searchPart(part, keyword, get, input));
        results[index] = group;
      }
    }
    const count = Math.min(CONCURRENCY, directory.entries.length);
    await Promise.all(Array.from({ length: count }, worker));
    return results.flat();
  });
}
