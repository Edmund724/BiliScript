import { parseYoutubeRouteSurface } from "@biliscript/reader/shared/site";
import { findYoutubePlayerHost, getYoutubeWatchFlexy } from "./host-adapter.js";

const YOUTUBE_FULLSCREEN_PLAYER_SELECTOR =
  "#movie_player.ytp-fullscreen, .html5-video-player.ytp-fullscreen";
const YOUTUBE_IGNORED_FULLSCREEN_ANCESTOR_SELECTOR =
  "[hidden], ytd-miniplayer, .ytp-miniplayer-ui";

function hasTruthyHtmlAttr(el: Element | null, attr: string): boolean {
  if (!el || !el.hasAttribute(attr)) {
    return false;
  }
  const raw = String(el.getAttribute(attr) ?? "").trim().toLowerCase();
  return raw !== "false" && raw !== "0";
}

function hasDocumentFullscreenElement(doc: Document): boolean {
  if (doc.fullscreenElement) {
    return true;
  }
  return "webkitFullscreenElement" in doc && Boolean(Reflect.get(doc, "webkitFullscreenElement"));
}

export function isYoutubeSplitLayoutEligible(url: string): boolean {
  const route = parseYoutubeRouteSurface(url);
  return route !== null && (route.surface === "watch" || route.surface === "live");
}

export function isYoutubeSplitFullscreen(doc: Document): boolean {
  if (!doc) {
    return false;
  }
  if (hasDocumentFullscreenElement(doc)) {
    return true;
  }
  const flexy = getYoutubeWatchFlexy(doc);
  if (flexy && !flexy.closest("[hidden]") && hasTruthyHtmlAttr(flexy, "fullscreen")) {
    return true;
  }
  const player = findYoutubePlayerHost(doc);
  if (player?.classList.contains("ytp-fullscreen")) {
    return true;
  }
  const fullscreenPlayers = Array.from(
    doc.querySelectorAll<HTMLElement>(YOUTUBE_FULLSCREEN_PLAYER_SELECTOR)
  );
  return fullscreenPlayers.some(
    (node) => node.isConnected && !node.closest(YOUTUBE_IGNORED_FULLSCREEN_ANCESTOR_SELECTOR)
  );
}
