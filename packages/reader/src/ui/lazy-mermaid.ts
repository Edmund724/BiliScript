import { state } from "../state/page-state.js";
import { createLazyLoader } from "../shared/lazy-import.js";
import { logWarnAlways } from "@biliscript/core/shared/logging";
import { ensureGraphicCardToolbar } from "./graphic-card-shell.js";
import { MERMAID_BLOCK_ATTR, MERMAID_SOURCE_SELECTOR } from "./markdown-block-constants.js";
import type { HydrateMermaidOptions } from "./mermaid-render.js";
import { createBlockViewportHydrator } from "./viewport-hydrate.js";

interface MermaidRenderModule {
  hydrateMermaidPlaceholders(root: ParentNode, options?: HydrateMermaidOptions): Promise<void>;
}

const loader = createLazyLoader<MermaidRenderModule>(() => import("./mermaid-render.js"));

async function hydrateMermaidNow(root: ParentNode, force: boolean): Promise<void> {
  for (const pre of root.querySelectorAll(MERMAID_SOURCE_SELECTOR)) {
    const block = pre.parentElement;
    if (block?.getAttribute(MERMAID_BLOCK_ATTR) !== "pending" || !pre.textContent.trim()) continue;
    ensureGraphicCardToolbar(block, {
      title: "Mermaid 图",
      copyLabel: "复制 Mermaid 源码",
      getSource: () => pre.textContent.trim()
    });
  }
  try {
    const module = await loader.load();
    await module.hydrateMermaidPlaceholders(root, { theme: state.reader.readingTheme === "dark" ? "dark" : "light", force });
  } catch (error) {
    logWarnAlways("[BILISCRIPT] mermaid 懒加载失败：", error);
  }
}

export const { hydrate: hydrateMermaid } = createBlockViewportHydrator(
  MERMAID_BLOCK_ATTR,
  hydrateMermaidNow
);
