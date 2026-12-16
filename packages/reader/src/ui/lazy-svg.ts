import { SVG_BLOCK_ATTR } from "./markdown-block-constants.js";
import { hydrateSvgPlaceholders } from "./svg-render.js";
import { createBlockViewportHydrator } from "./viewport-hydrate.js";

export const { hydrate: hydrateSvg } = createBlockViewportHydrator(
  SVG_BLOCK_ATTR,
  hydrateSvgPlaceholders
);
