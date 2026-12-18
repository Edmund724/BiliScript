import { getRuntimeVideoElement } from "../bilibili/video-probe.js";
import { findPlayerHostFromVideo, findPlayerHostWithVideoArea } from "../bilibili/host-adapter.js";
import { state } from "@biliscript/reader/state/page-state";
import { isVisibleReaderControl } from "@biliscript/reader/shared/dom-utils";
import { detectActiveSite, getSiteCapabilities, type SiteCapabilities } from "@biliscript/reader/shared/site";
import { ensurePlayerAiStyles, removePlayerAiStyles } from "../shared/style-injector.js";
import { findYoutubePlayerHost, getYoutubeVideoElement } from "../youtube/host-adapter.js";

const PLAYER_AI_STYLE_DEPENDENT_SELECTOR =
  "#biliscript-fullscreen-live-overlay, .biliscript-fullscreen-live-mini-capsule, #biliscript-interpret-menu, .biliscript-interpret-notice";

const playerAiStyleOwners = new Set<string>();

export function retainPlayerAiStyles(owner: string): void {
  playerAiStyleOwners.add(owner);
  ensurePlayerAiStyles();
}

export function releasePlayerAiStyles(owner: string): void {
  playerAiStyleOwners.delete(owner);
  if (
    playerAiStyleOwners.size === 0 &&
    !document.querySelector(PLAYER_AI_STYLE_DEPENDENT_SELECTOR)
  ) {
    removePlayerAiStyles();
  }
}

export function isYoutubeActiveSite(): boolean {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube";
}

export function getActivePlayerSiteCapabilities(): SiteCapabilities {
  return getSiteCapabilities(isYoutubeActiveSite() ? "youtube" : "bilibili");
}

function findYoutubePlayerQuickActionHost(): HTMLElement | null {
  const direct = findYoutubePlayerHost(document);
  if (direct && isVisibleReaderControl(direct)) {
    return direct;
  }

  const video = getYoutubeVideoElement(document);
  if (!video) {
    return null;
  }

  const host = video.closest<HTMLElement>("#movie_player, ytd-player");
  if (host && isVisibleReaderControl(host)) {
    return host;
  }

  return null;
}

export function findActivePlayerHost(): HTMLElement | null {
  if (isYoutubeActiveSite()) {
    return findYoutubePlayerQuickActionHost();
  }

  const direct = findPlayerHostWithVideoArea(document, (node) => isVisibleReaderControl(node));
  if (direct) {
    return direct;
  }

  const video = getRuntimeVideoElement();
  if (!video) {
    return null;
  }

  const host = findPlayerHostFromVideo(video, { includeWrapFallbacks: true });
  if (host instanceof HTMLElement && isVisibleReaderControl(host)) {
    return host;
  }

  return null;
}
