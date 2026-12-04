import type {
  VideoPipSubtitleCueSource,
  VideoPipSubtitleTrackController,
  VideoPipSubtitleTrackDeps,
  VideoPipSupportOptions
} from "./video-pip-subtitle-track.js";

export type {
  VideoPipSubtitleCueSource,
  VideoPipSubtitleTrackController,
  VideoPipSubtitleTrackDeps,
  VideoPipSupportOptions
};

export function isVideoPipSubtitleSupported(_options?: VideoPipSupportOptions): boolean {
  return false;
}

export function formatVideoPipCueText(): string {
  return "";
}

export function createVideoPipSubtitleTrackController(
  _deps: VideoPipSubtitleTrackDeps
): VideoPipSubtitleTrackController {
  return {
    attachVideo() {},
    sync() {},
    clearCues() {},
    isInPictureInPicture() {
      return false;
    },
    getBoundVideo() {
      return null;
    },
    dispose() {}
  };
}
