import { WIDGET_BLOCK_ATTR } from "@biliscript/reader/ui/markdown-block-constants";
import { createBlockViewportHydrator } from "@biliscript/reader/ui/viewport-hydrate";
import {
  WIDGET_MAX_ACTIVE_INSTANCES,
  disposeAllWidgets,
  hydrateWidgetPlaceholders,
  setWidgetSeekHandler,
  syncMountedWidgetThemes
} from "./widget-render.js";

export {
  WIDGET_MAX_ACTIVE_INSTANCES,
  disposeAllWidgets,
  setWidgetSeekHandler,
  syncMountedWidgetThemes
};

export const {
  hydrate: hydrateWidget,
  reset: resetWidgetHydratorForTests
} = createBlockViewportHydrator(WIDGET_BLOCK_ATTR, hydrateWidgetPlaceholders);
