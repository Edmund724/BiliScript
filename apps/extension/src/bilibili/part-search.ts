import { pickBestPageTrack, type CrossVideoStoreLike } from "@biliscript/core/ai/cross-video-fetcher";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { collectPartHits } from "@biliscript/core/bilibili/part-hits";
import { searchBiliPartSubtitles, type BiliPartSearch } from "@biliscript/core/bilibili/part-search";

export { compactPartHit, partHitLabel, partHitUrl, type PartHit } from "@biliscript/core/bilibili/part-hits";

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
  return collectPartHits(results);
}
