import { state } from "../core/state.js";
import { isReaderTranscribing } from "../core/reader-transcribing.js";
import { activeById } from "../shared/active-host.js";
import { getSubtitleStatusPhase, subscribeSubtitleStatusPhase } from "../shared/subtitle-status-bus.js";
import { ids } from "./state.js";
import { hasTranscribeSkeleton } from "./transcribe-skeleton.js";
import { projectReadingSubtitleList } from "./view-render.js";

export { isReaderTranscribing };

export interface TranscribeBannerCopy {
  title: string;
}

const DEFAULT_TRANSCRIBE_BANNER_COPY: TranscribeBannerCopy = {
  title: "当前视频无字幕，正在进行语音转写…"
};

export const TRANSCRIBE_BANNER_COPY: {
  readonly "asr-transcribing": TranscribeBannerCopy;
  readonly [phase: string]: TranscribeBannerCopy | undefined;
} = {
  "asr-transcribing": DEFAULT_TRANSCRIBE_BANNER_COPY
};

function bannerCopyForPhase(phase: string): TranscribeBannerCopy {
  return TRANSCRIBE_BANNER_COPY[phase] ?? DEFAULT_TRANSCRIBE_BANNER_COPY;
}

export function updateReadingTranscribeBanner(): void {
  const banner = activeById(ids.readingTranscribeBanner);
  if (!banner) {
    return;
  }
  const transcribing = isReaderTranscribing();
  const nextHidden = !transcribing;
  if (banner.hidden !== nextHidden) {
    banner.hidden = nextHidden;
  }
  const tabBody = activeById(ids.readingTabBodySubtitle);
  tabBody?.classList.toggle("is-transcribing", transcribing);
  if (transcribing) {
    const copy = bannerCopyForPhase(getSubtitleStatusPhase());
    const titleNode = activeById(ids.readingTranscribeBannerTitle);
    if (titleNode && titleNode.textContent !== copy.title) {
      titleNode.textContent = copy.title;
    }
    const progressNode = activeById(ids.readingTranscribeProgress);
    const text = String(state.ui.statusText || "").trim() || "正在转写…";
    if (progressNode && progressNode.textContent !== text) {
      progressNode.textContent = text;
    }
  }
  const subtitleList = activeById(ids.readingSubtitleList);
  if (subtitleList) {
    const skeletonMounted = hasTranscribeSkeleton(subtitleList);
    if ((transcribing && !skeletonMounted) || (!transcribing && skeletonMounted)) {
      projectReadingSubtitleList();
    }
  }
}

let bannerStatusBound = false;
export function bindReadingTranscribeBanner(): void {
  if (bannerStatusBound) {
    return;
  }
  bannerStatusBound = true;
  subscribeSubtitleStatusPhase(() => {
    if (state.reader.readingViewOpen) {
      updateReadingTranscribeBanner();
    }
  });
}
