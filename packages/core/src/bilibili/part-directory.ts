import { parseBvid, parseCid } from "../shared/brand.js";
import { isRecord } from "../shared/record.js";
import { encodeBiliEpisodeStorageKey } from "../shared/site.js";
import { fetchBiliTargetMeta } from "./video-api.js";
import { buildBiliApiError } from "./bili-api-shared.js";
import { resolveJsonTransport, type BiliJsonTransport, type JsonTransport } from "./gateway-core.js";

type ArchiveList =
  | { kind: "season"; mid: string; seasonId: string }
  | { kind: "series"; mid: string; seriesId: string };

export type BiliDirectorySource =
  | { kind: "video" | "season"; bvid: string }
  | { kind: "cheese"; epId: string }
  | ArchiveList;

export interface BiliDirectoryEntry {
  index: number;
  bvid: string;
  aid: string;
  title: string;
  duration: number;
  blocked?: boolean;
}

export interface BiliDirectoryPart extends BiliDirectoryEntry {
  cid: string;
  pageIndex: number;
}

export interface BiliPartDirectory {
  videoTitle?: string;
  entries: (BiliDirectoryEntry | BiliDirectoryPart)[];
  totalDuration: number;
}

const API = "https://api.bilibili.com/x/";

function numericId(value: unknown) {
  const id = String(value ?? "").trim();
  if (!/^[1-9]\d*$/.test(id) || (typeof value === "number" && !Number.isSafeInteger(value))) {
    throw new Error("B 站目录编号无效，请检查链接。");
  }
  return id;
}

function duration(value: unknown) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("B 站目录缺少有效视频时长。");
  return seconds;
}

async function requestData(get: JsonTransport, path: string) {
  const response = await get(API + path);
  if (!isRecord(response) || response.code !== 0 || !isRecord(response.data)) {
    throw buildBiliApiError(response, "无法读取 B 站视频目录。");
  }
  return response.data;
}

function readEntry(raw: Record<string, unknown>, index: number): BiliDirectoryEntry {
  const bvid = parseBvid(raw.bvid);
  if (!bvid) throw new Error("B 站目录缺少有效 BV 号。");
  return {
    index, bvid, aid: numericId(raw.aid), title: String(raw.title ?? "").trim(),
    duration: duration(raw.duration),
    ...((raw.is_upower_exclusive && !raw.is_upower_play) || raw.is_upower_preview || raw.is_ugc_pay_preview
      ? { blocked: true } : {})
  };
}

function partsOf(raw: Record<string, unknown>, archive?: BiliDirectoryEntry): BiliDirectoryPart[] {
  const video = readEntry(raw, archive?.index ?? 1);
  if (archive && (archive.bvid !== video.bvid || archive.aid !== video.aid)) throw new Error("B 站视频与目录不匹配。");
  const pages = Array.isArray(raw.pages) && raw.pages.length ? raw.pages : [raw];
  const parts = new Map<string, BiliDirectoryPart>();
  for (const [i, page] of pages.entries()) {
    const cid = isRecord(page) && parseCid(page.cid);
    if (!cid) throw new Error("B 站分 P 缺少有效 cid。");
    const pageIndex = Number(page.page ?? i + 1);
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 1) throw new Error("B 站分 P 序号无效。");
    const part = String(page.part ?? "").trim();
    const title = archive?.title || video.title;
    if (!parts.has(cid)) parts.set(cid, {
      ...video, index: archive?.index ?? pageIndex, cid, pageIndex,
      title: pages.length > 1 && part ? (archive ? title + " · " + part : part) : title || part,
      duration: duration(page.duration ?? (pages.length === 1 ? video.duration : undefined))
    });
  }
  if (Number(raw.videos) > parts.size) throw new Error("B 站分 P 目录不完整。");
  return [...parts.values()];
}

function embeddedSeason(season: Record<string, unknown>) {
  const entries = new Map<string, BiliDirectoryPart>();
  const sections = Array.isArray(season.sections) ? season.sections : [];
  let index = 0;
  for (const section of sections) {
    if (!isRecord(section) || !Array.isArray(section.episodes)) return null;
    for (const episode of section.episodes) {
      if (!isRecord(episode)) return null;
      const arc = isRecord(episode.arc) ? episode.arc : {};
      const page = isRecord(episode.page) ? episode.page : null;
      const raw = {
        ...arc, ...episode,
        duration: arc.duration ?? episode.duration ?? page?.duration,
        pages: episode.pages ?? arc.pages ?? (page ? [page] : [])
      };
      let parts: BiliDirectoryPart[];
      try {
        parts = partsOf(raw, readEntry(raw, ++index));
      } catch {
        return null;
      }
      for (const part of parts) {
        const key = part.bvid + ":" + part.cid;
        if (!entries.has(key)) entries.set(key, part);
      }
    }
  }
  return entries.size && index >= Number(season.ep_count ?? 0) ? [...entries.values()] : null;
}

async function archiveList(get: JsonTransport, source: ArchiveList) {
  const mid = numericId(source.mid);
  const entries = new Map<string, BiliDirectoryEntry>();
  for (let pn = 1; ; pn++) {
    const path = source.kind === "series"
      ? `series/archives?mid=${mid}&series_id=${numericId(source.seriesId)}&pn=${pn}&ps=20`
      : `polymer/web-space/seasons_archives_list?mid=${mid}&season_id=${numericId(source.seasonId)}&page_num=${pn}&page_size=30`;
    const { archives, page } = await requestData(get, path);
    const total = isRecord(page) ? Number(page.total) : NaN;
    if (!Array.isArray(archives) || !isRecord(page) || Number(page.num ?? page.page_num) !== pn ||
        !Number.isSafeInteger(total) || total < 0) throw new Error("B 站目录分页信息无效。");
    const count = entries.size;
    for (const archive of archives) {
      if (!isRecord(archive)) throw new Error("B 站目录视频信息无效。");
      const entry = readEntry(archive, entries.size + 1);
      if (!entries.has(entry.bvid)) entries.set(entry.bvid, entry);
    }
    if (entries.size === total) return [...entries.values()];
    if (entries.size === count || entries.size > total) throw new Error("B 站目录不完整，请重新获取。");
  }
}

async function view(get: JsonTransport, bvid: string) {
  const id = parseBvid(bvid);
  if (!id) throw new Error("请提供有效的 BV 号。");
  const video = await requestData(get, "web-interface/view?bvid=" + id);
  if (video.bvid !== id) throw new Error("B 站返回的视频与请求不匹配。");
  return video;
}

export async function expandBiliDirectoryEntry(get: JsonTransport, entry: BiliDirectoryEntry | BiliDirectoryPart) {
  if ("cid" in entry) return [entry];
  return partsOf(await view(get, entry.bvid), entry);
}

async function readDirectory(get: JsonTransport, source: BiliDirectorySource) {
  if (source.kind === "cheese") {
    const meta = await fetchBiliTargetMeta(get, { kind: "cheese", targetType: "ep", id: numericId(source.epId) });
    const entries = meta.pages.map((page): BiliDirectoryPart => {
      const bvid = encodeBiliEpisodeStorageKey("cheese", numericId(page.epId));
      const cid = parseCid(page.cid);
      return {
        index: page.page, pageIndex: page.page, title: page.part || `第 ${page.page} 课`,
        bvid, aid: page.aid ?? "", cid: cid || "", duration: duration(page.duration),
        ...(page.isPreview || !page.aid || !cid ? { blocked: true } : {})
      };
    });
    return { entries, videoTitle: meta.seasonTitle ?? "" };
  }
  if (!("bvid" in source)) return { entries: await archiveList(get, source) };
  const video = await view(get, source.bvid);
  if (source.kind === "video") {
    const entries = partsOf(video);
    const videoTitle = String(video.title ?? "").trim();
    return { entries, ...(entries.length > 1 && videoTitle ? { videoTitle } : {}) };
  }
  const season = isRecord(video.ugc_season) ? video.ugc_season : {};
  if (!season.id && !video.season_id && !season.sections) throw new Error("当前视频没有可读取的合集。");
  const embedded = embeddedSeason(season);
  if (embedded) return { entries: embedded };
  const entries = await archiveList(get, {
    kind: "season",
    mid: numericId(season.mid ?? (isRecord(video.owner) ? video.owner.mid : undefined)),
    seasonId: numericId(season.id ?? video.season_id)
  });
  if (entries.length < Number(season.ep_count)) throw new Error("B 站合集目录不完整。");
  return { entries };
}

export async function withPartTransport<T>(
  transport: BiliJsonTransport, signal: AbortSignal | undefined, run: (get: JsonTransport) => Promise<T>
): Promise<T> {
  const get = resolveJsonTransport(transport);
  if (!signal) return run(get);
  signal.throwIfAborted();
  const operation = run(async (url, options) => {
    signal.throwIfAborted();
    const value = await get(url, { ...options, signal });
    signal.throwIfAborted();
    return value;
  });
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

export async function fetchBiliPartDirectory(
  transport: BiliJsonTransport, source: BiliDirectorySource, signal?: AbortSignal
): Promise<BiliPartDirectory> {
  const directory = await withPartTransport(transport, signal, get => readDirectory(get, source));
  return { ...directory, totalDuration: directory.entries.reduce((sum, entry) => sum + entry.duration, 0) };
}
