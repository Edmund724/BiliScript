import { state } from "../core/state.js";
import { isElementNode, isNode } from "../shared/cross-doc.js";
import { createLazyLoader } from "../shared/lazy-import.js";
import { logWarnAlways } from "@biliscript/core/shared/logging";
import { MERMAID_BLOCK_ATTR, MERMAID_BLOCK_SELECTOR } from "./markdown-block-constants.js";
import type { HydrateMermaidOptions } from "./mermaid-render.js";
import {
  createViewportHydrator,
  resolveIntersectionObserver
} from "./viewport-hydrate.js";

interface MermaidRenderModule {
  hydrateMermaidPlaceholders(root: ParentNode, options?: HydrateMermaidOptions): Promise<void>;
}

const loader = createLazyLoader<MermaidRenderModule>(() => import("./mermaid-render.js"));

async function hydrateMermaidNow(root: ParentNode, force: boolean): Promise<void> {
  try {
    const module = await loader.load();
    await module.hydrateMermaidPlaceholders(root, { theme: state.reader.readingTheme === "dark" ? "dark" : "light", force });
  } catch (error) {
    logWarnAlways("[BILISCRIPT] mermaid 懒加载失败：", error);
  }
}

const viewportHydrator = createViewportHydrator((block) => {
  void hydrateMermaidNow(block, false);
});

function collectMermaidBlocks(root: ParentNode, onlyPending: boolean): Element[] {
  const selector = onlyPending
    ? `${MERMAID_BLOCK_SELECTOR}[${MERMAID_BLOCK_ATTR}="pending"]`
    : MERMAID_BLOCK_SELECTOR;
  if (isElementNode(root) && root.matches(selector)) {
    return [root, ...Array.from(root.querySelectorAll(selector))];
  }
  return Array.from(root.querySelectorAll(selector));
}

export function hydrateMermaid(
  root: ParentNode | null | undefined,
  { force = false }: { force?: boolean } = {}
): void {
  if (!root || collectMermaidBlocks(root, false).length === 0) {
    return;
  }
  const Obs = resolveIntersectionObserver(isNode(root) ? root : null);
  if (force || typeof Obs !== "function") {
    void hydrateMermaidNow(root, force);
    return;
  }
  const pendingBlocks = collectMermaidBlocks(root, true);
  if (pendingBlocks.length === 0) {
    return;
  }
  viewportHydrator.schedule(pendingBlocks);
}
