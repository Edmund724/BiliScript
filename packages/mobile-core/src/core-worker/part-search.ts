import { createPartSearchTool, type PartSearchQuery } from "@biliscript/core/ai/part-search-tool";
import { createHttpStreamJsonTransport, type JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { fetchBiliPartDirectory } from "@biliscript/core/bilibili/part-directory";
import { collectPartHits } from "@biliscript/core/bilibili/part-hits";
import { searchBiliPartSubtitles, type BiliPartSearch } from "@biliscript/core/bilibili/part-search";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { isCid, parseBvid } from "@biliscript/core/shared/brand";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import { parseSubtitleCacheKey } from "@biliscript/core/subtitle/legacy-key";
import { isAsrVariantSourceKey } from "@biliscript/core/subtitle/source-key";
import { createSubtitleCacheAdapter, hasBiliSession, readingHeader } from "./native-subtitles";
import { subtitleKeys } from "./storage";

declare function __matchPartSubtitles(input: string): Promise<string>;

const matcher: NonNullable<BiliPartSearch["matcher"]> = {
  async titles(titles, keyword) {
    return JSON.parse(await __matchPartSubtitles(JSON.stringify({ titles, keyword })));
  },
  async subtitles(body, keyword) {
    return JSON.parse(await __matchPartSubtitles(JSON.stringify({ body, keyword })));
  }
};

const readCached: BiliPartSearch["readCached"] = async (bvid, cid, _signal, pageIndex) => {
  if (hasBiliSession()) return null;
  const clipKey = buildBilingualVideoKey("bilibili", bvid, cid);
  const cache = createSubtitleCacheAdapter(clipKey);
  const saved = readingHeader(buildCanonicalVideoUrl(bvid, pageIndex, "bilibili"));
  const trackId = saved?.clip.selectedSubtitleId;
  if (saved?.clipKey === clipKey && trackId && saved.clip.subtitleOptions?.some(t => t.id === trackId && t.source !== "asr")) {
    return cache.load(cache.getCacheKey({ site: "bilibili", bvid, cid, identity: { kind: "track", trackId } }));
  }
  for (const key of subtitleKeys(clipKey)) {
    const track = parseSubtitleCacheKey(key);
    if (track?.kind !== "raw" || track.bvid !== bvid || track.cid !== cid || isAsrVariantSourceKey(track.trackKey)) continue;
    const body = await cache.load(key);
    if (body?.length) return body;
  }
  return null;
};

async function search(
  http: HttpStreamPort, sign: ((url: string) => Promise<string>) | undefined,
  bvid: string, { scope, keyword, titleKeyword }: PartSearchQuery, signal?: AbortSignal
) {
  if (scope !== "video" && scope !== "season") throw new Error("请选择全部分 P 或合集。");
  if (!keyword.trim()) throw new Error("请输入字幕关键词。");
  const get = createHttpStreamJsonTransport(http);
  const transport: JsonTransport = async (url, options) => {
    const target = sign && url.includes("/x/player/wbi/") ? await sign(url).catch(() => url) : url;
    return get(target, options);
  };
  const directory = await fetchBiliPartDirectory(transport, { kind: scope, bvid }, signal);
  return searchBiliPartSubtitles(transport, {
    directory, keyword, matcher, readCached, ...(titleKeyword ? { titleKeyword } : {}), ...(signal ? { signal } : {})
  });
}

export function createReaderPartSearch(http: HttpStreamPort, sign?: (url: string) => Promise<string>) {
  return (clipKey: string, query: PartSearchQuery, signal?: AbortSignal) => {
    const [, id, cid] = clipKey.split("|");
    const bvid = parseBvid(id);
    if (!bvid || !isCid(cid) || clipKey !== buildBilingualVideoKey("bilibili", bvid, cid)) {
      throw new Error("请在 B 站多 P 视频或合集中搜索。");
    }
    return search(http, sign, bvid, query, signal);
  };
}

export function partSearchTools(
  http: HttpStreamPort, sign: ((url: string) => Promise<string>) | undefined,
  videoId: string | undefined, signal: AbortSignal
) {
  const bvid = parseBvid(videoId);
  if (!bvid || typeof __matchPartSubtitles !== "function") return [];
  return [createPartSearchTool(async (query, stop) =>
    collectPartHits(await search(http, sign, bvid, query, stop)), signal)];
}
