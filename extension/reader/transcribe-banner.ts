import { state } from "../core/state.js";
import { getActiveAsrPreviewSession, isReaderTranscribing } from "../core/reader-transcribing.js";
import { activeById } from "../shared/active-host.js";
import { getSubtitleStatusPhase, subscribeSubtitleStatusPhase } from "../shared/subtitle-status-bus.js";
import { ids } from "./state.js";
import { computeTranscribeProgressState, hasTranscribeSkeleton } from "./transcribe-skeleton.js";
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

export function updateReadingTranscribeBanner(options?: { skipListProjection?: boolean }): void {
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
  const fillNode = banner.querySelector<HTMLElement>(".biliscript-reading-asr-fill");
  if (transcribing) {
    const copy = bannerCopyForPhase(getSubtitleStatusPhase());
    const titleNode = activeById(ids.readingTranscribeBannerTitle);
    if (titleNode && titleNode.textContent !== copy.title) {
      titleNode.textContent = copy.title;
    }
    const previewSession = getActiveAsrPreviewSession();
    const progress = computeTranscribeProgressState(
      previewSession,
      Number(state.clip.videoDuration) || 0
    );
    if (fillNode) {
      if (progress.determinate && progress.percent !== null) {
        fillNode.classList.add("is-determinate");
        fillNode.dataset.determinate = "true";
        const widthCss = `${progress.percent}%`;
        if (fillNode.style.width !== widthCss) {
          fillNode.style.width = widthCss;
        }
      } else {
        fillNode.classList.remove("is-determinate");
        delete fillNode.dataset.determinate;
        if (fillNode.style.width !== "") {
          fillNode.style.width = "";
        }
      }
    }
    const progressNode = activeById(ids.readingTranscribeProgress);
    const text = progress.text ?? (String(state.ui.statusText || "").trim() || "正在转写…");
    if (progressNode && progressNode.textContent !== text) {
      progressNode.textContent = text;
    }
  } else if (fillNode) {
    fillNode.classList.remove("is-determinate");
    delete fillNode.dataset.determinate;
    if (fillNode.style.width !== "") {
      fillNode.style.width = "";
    }
  }
  if (!options?.skipListProjection) {
    const subtitleList = activeById(ids.readingSubtitleList);
    if (subtitleList) {
      const skeletonMounted = hasTranscribeSkeleton(subtitleList);
      const searchMounted = subtitleList.dataset.transcribeSearchActive === "true";
      const transcribeListMounted =
        subtitleList.dataset.transcribeListActive === "true" || skeletonMounted || searchMounted;
      if ((transcribing && !transcribeListMounted) || (!transcribing && transcribeListMounted)) {
        projectReadingSubtitleList();
      }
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
