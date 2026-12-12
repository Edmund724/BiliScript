import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
import { jumpReadingTarget } from "../reader/sync.js";
import { getActiveVideoPlayerController } from "../reader/video-player-controller.js";
import { hydrateWidget } from "./lazy-widget.js";

export function installDesktopReaderWidgets(): void {
  setWidgetHost({
    hydrateWidget,
    getController: getActiveVideoPlayerController,
    seek: (seconds) => jumpReadingTarget(seconds) !== null
  });
}
