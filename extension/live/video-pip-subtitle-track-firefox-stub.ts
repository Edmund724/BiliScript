import type {
  VideoPipClipSubtitleSnapshot,
  VideoPipExternalFollowState,
  VideoPipSubtitleCoordinator,
  VideoPipSubtitleCoordinatorPorts,
  VideoPipSubtitleSettingsSnapshot,
  VideoPipSupportOptions
} from "./video-pip-subtitle-track.js";

export type {
  VideoPipClipSubtitleSnapshot,
  VideoPipExternalFollowState,
  VideoPipSubtitleCoordinator,
  VideoPipSubtitleCoordinatorPorts,
  VideoPipSubtitleSettingsSnapshot,
  VideoPipSupportOptions
};

export function isVideoPipSubtitleSupported(_options?: VideoPipSupportOptions): boolean {
  return false;
}

export function createVideoPipSubtitleCoordinator(
  _ports: VideoPipSubtitleCoordinatorPorts
): VideoPipSubtitleCoordinator {
  return {
    sync() {},
    onInterpretStateChange() {},
    onUserModeApplied() {},
    onOverlayStopped() {},
    onPresenterEvent() {},
    getExternalFollowState(): VideoPipExternalFollowState {
      return { active: false, sessionKind: "idle" };
    },
    dispose() {}
  };
}
