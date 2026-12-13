import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
import { jumpReadingTarget } from "../reader/sync.js";
import { getActiveVideoPlayerController } from "../reader/video-player-controller.js";
import { hydrateWidget, setWidgetSeekHandler } from "./lazy-widget.js";

export function installDesktopReaderWidgets(): void {
  setWidgetSeekHandler(jumpReadingTarget);
  setWidgetHost({
    hydrateWidget,
    getController: getActiveVideoPlayerController,
    seek: jumpReadingTarget
  });
}
