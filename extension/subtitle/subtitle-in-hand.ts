import { state } from "../core/state.js";
import { parseBiliStorageId, parseBvid, parseYoutubeVideoId } from "../shared/brand.js";
import { decodeBiliEpisodeStorageKey, detectSiteFromUrl } from "../shared/site.js";
import { extractPageIndex, extractVideoId, parseBiliUrlTarget } from "../bilibili/video-id-shared.js";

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
      const target = parseBiliUrlTarget(href);
      if (!target) {
        return false;
      }
      switch (target.kind) {
        case "ugc": {
          const pageBvid = parseBvid(target.bvid);
          const clipBvid = parseBvid(state.clip.bvid);
          return (
            pageBvid !== null &&
            clipBvid === pageBvid &&
            state.clip.pageIndex === extractPageIndex(href)
          );
        }
        case "ugc-av": {
          const clipBvid = parseBvid(state.clip.bvid);
          return (
            clipBvid !== null &&
            state.clip.contentKind === "ugc" &&
            state.clip.aid === target.aid &&
            state.clip.pageIndex === extractPageIndex(href)
          );
        }
        case "bangumi":
        case "cheese": {
          const clipStorageId = parseBiliStorageId(state.clip.bvid);
          const decoded = decodeBiliEpisodeStorageKey(clipStorageId);
          if (!decoded || decoded.kind !== target.kind || state.clip.contentKind !== target.kind) {
            return false;
          }
          if (target.targetType === "ep") {
            return decoded.epId === target.id;
          }
          return Boolean(state.clip.seasonId) && state.clip.seasonId === target.id;
        }
        default: {
          const _exhaustive: never = target;
          return _exhaustive;
        }
      }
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
