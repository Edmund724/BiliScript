import { onActiveHostChange } from "../shared/active-host.js";
import { isElementNode, isNode } from "../shared/cross-doc.js";
import { SVG_BLOCK_ATTR, SVG_BLOCK_SELECTOR } from "./markdown-block-constants.js";
import { hydrateSvgPlaceholders } from "./svg-render.js";
import {
  createViewportHydrator,
  resolveIntersectionObserver
} from "./viewport-hydrate.js";

const viewportHydrator = createViewportHydrator((block) => {
  hydrateSvgPlaceholders(block);
});

function collectSvgBlocks(root: ParentNode, onlyPending: boolean): Element[] {
  const selector = onlyPending
    ? `${SVG_BLOCK_SELECTOR}[${SVG_BLOCK_ATTR}="pending"]`
    : SVG_BLOCK_SELECTOR;
  if (isElementNode(root) && root.matches(selector)) {
    return [root, ...Array.from(root.querySelectorAll(selector))];
  }
  return Array.from(root.querySelectorAll(selector));
}

export function hydrateSvg(
  root: ParentNode | null | undefined,
  { force = false }: { force?: boolean } = {}
): void {
  if (!root || collectSvgBlocks(root, false).length === 0) {
    return;
  }
  const Obs = resolveIntersectionObserver(isNode(root) ? root : null);
  if (force || typeof Obs !== "function") {
    hydrateSvgPlaceholders(root);
    return;
  }
  const pendingBlocks = collectSvgBlocks(root, true);
  if (pendingBlocks.length === 0) {
    return;
  }
  stopHostWatch();
  stopHostWatch = onActiveHostChange(handleSvgHostChange);
  viewportHydrator.schedule(pendingBlocks);
}

const handleSvgHostChange = ({ doc }: { doc: Document }): void => {
  hydrateSvg(doc);
};

let stopHostWatch = onActiveHostChange(handleSvgHostChange);
