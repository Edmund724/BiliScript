import { createSubtitleSearch as createSearch, type SubtitleSearchDeps } from "@biliscript/reader/reader/subtitle-search";
import { subtitleScrollFollow } from "./subtitle-scroll-follow.js";

export {
  TRANSCRIBING_SEARCH_COUNT_TEXT,
  TRANSCRIBING_SEARCH_EMPTY_CLASS,
  TRANSCRIBING_SEARCH_EMPTY_TEXT,
  compileSubtitleQuery,
  type SubtitleSearch,
  type SubtitleSearchDeps
} from "@biliscript/reader/reader/subtitle-search";

export function createSubtitleSearch(deps: SubtitleSearchDeps) {
  return createSearch({
    ...deps,
    scrollToMatch(list, targetTop) {
      const token = subtitleScrollFollow.beginProgrammaticScroll({
        behavior: "smooth",
        startTop: list.scrollTop,
        targetTop
      });
      const scrollResult = list.scrollTo?.({ top: targetTop, behavior: "smooth" });
      subtitleScrollFollow.attachProgrammaticScrollPromise(token, scrollResult);
    }
  });
}
