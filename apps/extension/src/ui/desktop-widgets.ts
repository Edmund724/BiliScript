import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import { resolveStaticEvidenceProvenance } from "@biliscript/core/shared/provenance";
import { jumpReadingTarget } from "../reader/sync.js";
import { getActiveVideoPlayerController } from "../reader/video-player-controller.js";
import { hydrateWidget, setWidgetSeekHandler } from "./lazy-widget.js";
import { hasWidgetFollowUpHandler, quoteWidgetStateParameters } from "./widget-actions.js";

function getDiagramSeekLimit(): number | null {
  const { contextData, currentContextKey, liveContextKey } = chatSessionState;
  if (!contextData || contextData.isVideoContext === false || !currentContextKey || currentContextKey !== liveContextKey) return null;
  const duration = contextData.videoDuration;
  return duration && duration > 0 ? duration : null;
}

function canSeekDiagram(seconds: number): boolean {
  const { contextData, currentContextKey, liveContextKey } = chatSessionState;
  if (!contextData || contextData.isVideoContext === false || !currentContextKey || currentContextKey !== liveContextKey) return false;
  const duration = contextData.videoDuration;
  if (duration && duration > 0 && seconds > duration) return false;
  return resolveStaticEvidenceProvenance(contextData).timestampsReliable;
}

export function installDesktopReaderWidgets(): void {
  setWidgetSeekHandler(seconds => {
    if (canSeekDiagram(seconds)) void jumpReadingTarget(seconds);
  });
  setWidgetHost({
    quizProgress: {
      getQuizProgress: id => resolveActiveSubtitleStore().getQuizProgress(id),
      patchQuizProgress: (id, patch) => resolveActiveSubtitleStore().patchQuizProgress(id, patch)
    },
    hydrateWidget,
    canSeekDiagram,
    getDiagramSeekLimit,
    getController: getActiveVideoPlayerController,
    seek: jumpReadingTarget,
    canQuoteWidgetState: hasWidgetFollowUpHandler,
    quoteWidgetState: quoteWidgetStateParameters
  });
}
