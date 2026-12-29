import { pickBestPageTrack, type CrossVideoStoreLike } from "@biliscript/core/ai/cross-video-fetcher";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import type { BiliDirectoryPart } from "@biliscript/core/bilibili/part-directory";
import { searchBiliPartSubtitles, type BiliPartSearch, type BiliPartSearchResult } from "@biliscript/core/bilibili/part-search";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { formatClock } from "@biliscript/core/shared/clock-text";

type Match = Extract<BiliPartSearchResult, { status: "covered" }>["hits"][number];
export interface PartHit {
  entry: BiliDirectoryPart;
  hit: Match;
}

export async function findPartHits(
  transport: JsonTransport,
  input: Omit<BiliPartSearch, "readCached">,
  readPage: CrossVideoStoreLike["getPageRecord"]
) {
  const results = await searchBiliPartSubtitles(transport, {
    ...input,
    async readCached(bvid, cid) {
      const page = await readPage(bvid, cid);
      return page ? pickBestPageTrack(page, "off") : null;
    }
  });
  const coverage = { covered: 0, filtered: 0, failed: 0, blocked: 0, "no-subtitles": 0 };
  const hits: PartHit[] = [];
  for (const result of results) {
    coverage[result.status]++;
    if (result.status !== "covered") continue;
    for (const hit of result.hits) hits.push({ entry: result.entry, hit });
  }
  return { coverage, hits };
}

export function partHitUrl({ entry, hit }: PartHit): string {
  return buildCanonicalVideoUrl(entry.bvid, entry.pageIndex, "bilibili", hit.from);
}

export function partHitLabel({ entry, hit }: PartHit, scope: "video" | "season" | "series"): string {
  const episode = scope === "video" ? "" : `第 ${entry.index} 集 · `;
  return `${episode}P${entry.pageIndex} · ${formatClock(hit.from, { hours: "auto" })}`;
}

export function compactPartHit(match: PartHit, keyword: string) {
  const { entry, hit } = match;
  const start = Math.max(0, hit.content.toLowerCase().indexOf(keyword.toLowerCase()) - 80);
  return {
    index: entry.index, bvid: entry.bvid, page: entry.pageIndex, title: entry.title.slice(0, 120),
    from: hit.from, to: hit.to, url: partHitUrl(match),
    content: hit.content.slice(start, start + 240),
    before: hit.before?.slice(-80), after: hit.after?.slice(0, 80)
  };
}
