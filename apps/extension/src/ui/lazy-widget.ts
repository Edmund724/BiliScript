import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isElementNode, isNode } from "@biliscript/reader/shared/cross-doc";
import { WIDGET_BLOCK_ATTR, WIDGET_BLOCK_SELECTOR } from "@biliscript/reader/ui/markdown-block-constants";
import {
  createViewportHydrator,
  resolveIntersectionObserver
} from "@biliscript/reader/ui/viewport-hydrate";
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

const viewportHydrator = createViewportHydrator((block) => {
  hydrateWidgetPlaceholders(block);
});

function collectWidgetBlocks(root: ParentNode, onlyPending: boolean): Element[] {
  const selector = onlyPending
    ? `${WIDGET_BLOCK_SELECTOR}[${WIDGET_BLOCK_ATTR}="pending"]`
    : WIDGET_BLOCK_SELECTOR;
  if (isElementNode(root) && root.matches(selector)) {
    return [root, ...Array.from(root.querySelectorAll(selector))];
  }
  return Array.from(root.querySelectorAll(selector));
}

export function hydrateWidget(
  root: ParentNode | null | undefined,
  { force = false }: { force?: boolean } = {}
): void {
  if (!root || collectWidgetBlocks(root, false).length === 0) {
    return;
  }
  const Obs = resolveIntersectionObserver(isNode(root) ? root : null);
  if (force || typeof Obs !== "function") {
    hydrateWidgetPlaceholders(root);
    return;
  }
  const pendingBlocks = collectWidgetBlocks(root, true);
  if (pendingBlocks.length === 0) {
    return;
  }
  viewportHydrator.schedule(pendingBlocks);
}

export function resetWidgetHydratorForTests(): void {
  viewportHydrator.reset();
  stopHostWatch();
  stopHostWatch = onActiveHostChange(handleWidgetHostChange);
}

const handleWidgetHostChange = ({ doc }: { doc: Document }): void => {
  hydrateWidget(doc);
};

let stopHostWatch = onActiveHostChange(handleWidgetHostChange);
