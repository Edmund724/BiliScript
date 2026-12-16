import { NATIVE_WIDGET_BLOCK_ATTR } from "./markdown-block-constants.js";
import { hydrateNativeWidgetPlaceholders } from "./native-widget-render.js";
import { createBlockViewportHydrator } from "./viewport-hydrate.js";

export const { hydrate: hydrateNativeWidgets } = createBlockViewportHydrator(
  NATIVE_WIDGET_BLOCK_ATTR,
  hydrateNativeWidgetPlaceholders
);
