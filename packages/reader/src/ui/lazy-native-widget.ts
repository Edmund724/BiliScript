import { isElementNode, isNode } from "../shared/cross-doc.js";
import {
  NATIVE_WIDGET_BLOCK_ATTR,
  NATIVE_WIDGET_BLOCK_SELECTOR
} from "./markdown-block-constants.js";
import { hydrateNativeWidgetPlaceholders } from "./native-widget-render.js";
import {
  createViewportHydrator,
  resolveIntersectionObserver
} from "./viewport-hydrate.js";

const viewportHydrator = createViewportHydrator((block) => {
  hydrateNativeWidgetPlaceholders(block);
});

function collectNativeWidgetBlocks(root: ParentNode, onlyPending: boolean): Element[] {
  const selector = onlyPending
    ? `${NATIVE_WIDGET_BLOCK_SELECTOR}[${NATIVE_WIDGET_BLOCK_ATTR}="pending"]`
    : NATIVE_WIDGET_BLOCK_SELECTOR;
  if (isElementNode(root) && root.matches(selector)) {
    return [root, ...Array.from(root.querySelectorAll(selector))];
  }
  return Array.from(root.querySelectorAll(selector));
}

export function hydrateNativeWidgets(
  root: ParentNode | null | undefined,
  { force = false }: { force?: boolean } = {}
): void {
  if (!root || collectNativeWidgetBlocks(root, false).length === 0) {
    return;
  }
  const Obs = resolveIntersectionObserver(isNode(root) ? root : null);
  if (force || typeof Obs !== "function") {
    hydrateNativeWidgetPlaceholders(root);
    return;
  }
  const pendingBlocks = collectNativeWidgetBlocks(root, true);
  if (pendingBlocks.length === 0) {
    return;
  }
  viewportHydrator.schedule(pendingBlocks);
}
