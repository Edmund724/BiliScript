import { state } from "@biliscript/reader/state/page-state";
import { parseBvid, parseYoutubeVideoId } from "@biliscript/core/shared/brand";
import { decodeBiliEpisodeStorageKey, detectSiteFromUrl } from "@biliscript/reader/shared/site";
import { extractPageIndex, extractVideoId, parseBiliUrlTarget } from "../bilibili/video-id-shared.js";
import { resolveActiveVideoUrl } from "../shared/side-panel-runtime-hooks.js";

function doesClipMatchPage(href: string): boolean {
  const c = state.clip;
  const site = detectSiteFromUrl(href);
  if (c.site !== site) return false;
  if (site === "youtube") {
    const id = parseYoutubeVideoId(extractVideoId(href));
    return id !== null && parseYoutubeVideoId(c.bvid) === id;
  }
  const t = parseBiliUrlTarget(href);
  if (!t) return false;
  if (t.kind === "ugc") return parseBvid(t.bvid) !== null && parseBvid(c.bvid) === t.bvid && c.pageIndex === extractPageIndex(href);
  if (t.kind === "ugc-av") return parseBvid(c.bvid) !== null && c.contentKind === "ugc" && c.aid === t.aid && c.pageIndex === extractPageIndex(href);
  const dec = decodeBiliEpisodeStorageKey(c.bvid);
  if (!dec || dec.kind !== t.kind || c.contentKind !== t.kind) return false;
  return t.targetType === "ep" ? dec.epId === t.id : Boolean(c.seasonId) && c.seasonId === t.id;
}

export function isSubtitleInHandOrInFlight(): boolean {
  if (!doesClipMatchPage(resolveActiveVideoUrl())) return false;
  return (
    state.clip.subtitleBody.length > 0 ||
    state.clip.subtitleFetchState === "loading" ||
    state.clip.subtitleFetchState === "ready"
  );
}
