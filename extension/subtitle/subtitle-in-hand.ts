import { state } from "../core/state.js";
import { parseBvid, parseYoutubeVideoId } from "../shared/brand.js";
import { detectSiteFromUrl } from "../shared/site.js";
import { extractPageIndex, extractVideoId } from "../bilibili/video-id-shared.js";

function doesClipMatchPage(href: string): boolean {
  const pageSite = detectSiteFromUrl(href);
  if (state.clip.site !== pageSite) {
    return false;
  }
  switch (pageSite) {
    case "youtube": {
      const pageVideoId = parseYoutubeVideoId(extractVideoId(href));
      const clipVideoId = parseYoutubeVideoId(state.clip.bvid);
      return pageVideoId !== null && clipVideoId === pageVideoId;
    }
    case "bilibili": {
      const pageBvid = parseBvid(extractVideoId(href));
      const clipBvid = parseBvid(state.clip.bvid);
      return pageBvid !== null && clipBvid === pageBvid && state.clip.pageIndex === extractPageIndex(href);
    }
    default: {
      const _exhaustive: never = pageSite;
      return _exhaustive;
    }
  }
}

export function isSubtitleInHandOrInFlight(): boolean {
  if (!doesClipMatchPage(location.href)) {
    return false;
  }
  return (
    state.clip.subtitleBody.length > 0 ||
    state.clip.subtitleFetchState === "loading" ||
    state.clip.subtitleFetchState === "ready"
  );
}
