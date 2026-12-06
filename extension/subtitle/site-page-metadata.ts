import { readBiliPageMetadata } from "../bilibili/host-adapter.js";
import type { SiteId } from "../shared/site.js";
import type { SitePageMetadata } from "../shared/video-dto.js";
import { readYoutubePageMetadata } from "../youtube/host-adapter.js";

export type { SitePageMetadata } from "../shared/video-dto.js";

export function readSitePageMetadata(
  site: SiteId,
  doc: Document = document
): SitePageMetadata {
  switch (site) {
    case "youtube":
      return readYoutubePageMetadata(doc);
    case "bilibili":
      return readBiliPageMetadata(doc);
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}
