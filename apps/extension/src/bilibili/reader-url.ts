import { clipState } from "@biliscript/reader/state/page-state";
import { computeCurrentClipSignature, isReaderMode, type ClipSignatureEpisodeHint } from "./video-id-shared.js";
import { isBrowserSidePanelModeEnabled } from "../shared/side-panel-page-state.js";
import { logWarn } from "@biliscript/core/shared/logging";

export { buildReaderModeUrl } from "./video-id-shared.js";

function currentEpisodeHint(): ClipSignatureEpisodeHint | undefined {
  if (clipState.contentKind !== "bangumi" && clipState.contentKind !== "cheese") {
    return undefined;
  }
  if (!clipState.epId && !clipState.cid) {
    return undefined;
  }
  return {
    kind: clipState.contentKind,
    ...(clipState.epId ? { epId: clipState.epId } : {}),
    ...(clipState.cid ? { cid: clipState.cid } : {})
  };
}

export function replaceReaderModeUrl(nextUrl: unknown): void {
  const targetUrl = String(nextUrl || "").trim();
  if (!targetUrl || targetUrl === location.href) {
    return;
  }
  if (isBrowserSidePanelModeEnabled() && isReaderMode(targetUrl)) {
    return;
  }

  try {
    const hint = currentEpisodeHint();
    clipState.setCurrentUrl(targetUrl);
    clipState.setCurrentClipSignature(computeCurrentClipSignature(targetUrl, hint));
    history.replaceState(history.state, "", targetUrl);
    clipState.setCurrentUrl(location.href);
    clipState.setCurrentClipSignature(computeCurrentClipSignature(location.href, hint));
  } catch (error) {
    logWarn("[BILISCRIPT] failed to replace reader mode url", error);
  }
}
