import { readBiliPageMetadata } from "../bilibili/host-adapter.js";
import type { SiteId } from "@biliscript/reader/shared/site";
import type { SitePageMetadata } from "@biliscript/core/shared/video-dto";
import { readYoutubePageMetadata } from "../youtube/host-adapter.js";

export type { SitePageMetadata } from "@biliscript/core/shared/video-dto";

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
