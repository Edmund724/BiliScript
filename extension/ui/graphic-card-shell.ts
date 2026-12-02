import {
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow,
  writeActiveClipboardText
} from "../shared/cross-doc.js";
import { flashCopySuccess } from "./copy-feedback.js";
import { READING_COPY_ICON } from "./reading-icons.js";

export const GRAPHIC_TOOLS_CLASS = "biliscript-md-graphic-tools";
export const GRAPHIC_TOGGLE_CLASS = "biliscript-md-graphic-toggle";
export const GRAPHIC_COPY_CLASS = "biliscript-md-graphic-copy";
export const GRAPHIC_SOURCE_OPEN_ATTR = "data-biliscript-source-open";

export interface GraphicCardToolbarOptions {
  getSource: () => string;
  canToggleSource?: boolean;
  showSourceLabel?: string;
  showGraphicLabel?: string;
  copyLabel?: string;
}

function syncToggleButton(
  button: HTMLButtonElement,
  isSourceOpen: boolean,
  showSourceLabel: string,
  showGraphicLabel: string
): void {
  const label = isSourceOpen ? showGraphicLabel : showSourceLabel;
  button.textContent = isSourceOpen ? "图形" : "源码";
  button.setAttribute("aria-pressed", isSourceOpen ? "true" : "false");
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
}

export function ensureGraphicCardToolbar(
  block: Element,
  options: GraphicCardToolbarOptions
): HTMLElement {
  const doc = resolveNodeDocument(block);
  const canToggleSource = options.canToggleSource !== false;
  const showSourceLabel = options.showSourceLabel ?? "查看源码";
  const showGraphicLabel = options.showGraphicLabel ?? "查看图形";
  const copyLabel = options.copyLabel ?? "复制代码";

  const existing = block.querySelector<HTMLElement>(`:scope > .${GRAPHIC_TOOLS_CLASS}`);
  if (existing) {
    const toggleBtn = existing.querySelector<HTMLButtonElement>(`.${GRAPHIC_TOGGLE_CLASS}`);
    if (toggleBtn) {
      toggleBtn.hidden = !canToggleSource;
      if (!canToggleSource) {
        block.removeAttribute(GRAPHIC_SOURCE_OPEN_ATTR);
      }
      syncToggleButton(
        toggleBtn,
        block.getAttribute(GRAPHIC_SOURCE_OPEN_ATTR) === "1",
        showSourceLabel,
        showGraphicLabel
      );
    }
    return existing;
  }

  const tools = doc.createElement("div");
  tools.className = GRAPHIC_TOOLS_CLASS;

  const toggleBtn = doc.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = GRAPHIC_TOGGLE_CLASS;
  toggleBtn.hidden = !canToggleSource;
  syncToggleButton(
    toggleBtn,
    block.getAttribute(GRAPHIC_SOURCE_OPEN_ATTR) === "1",
    showSourceLabel,
    showGraphicLabel
  );
  toggleBtn.addEventListener("click", () => {
    const nextOpen = block.getAttribute(GRAPHIC_SOURCE_OPEN_ATTR) !== "1";
    if (nextOpen) {
      block.setAttribute(GRAPHIC_SOURCE_OPEN_ATTR, "1");
    } else {
      block.removeAttribute(GRAPHIC_SOURCE_OPEN_ATTR);
    }
    syncToggleButton(toggleBtn, nextOpen, showSourceLabel, showGraphicLabel);
    if (!prefersActiveReducedMotion(block)) {
      const target = nextOpen
        ? block.querySelector<HTMLElement>("pre")
        : block.querySelector<HTMLElement>(
            ".biliscript-md-mermaid-svg, .biliscript-md-svg-host, .biliscript-md-widget-host, .biliscript-nw-root"
          );
      if (target && typeof target.animate === "function") {
        try {
          target.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 140,
            easing: "ease-out"
          });
        } catch {}
      }
    }
  });

  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = GRAPHIC_COPY_CLASS;
  copyBtn.setAttribute("aria-label", copyLabel);
  copyBtn.setAttribute("title", copyLabel);
  copyBtn.innerHTML = READING_COPY_ICON.trim();
  copyBtn.addEventListener("click", async () => {
    const source = options.getSource();
    if (!source) {
      return;
    }
    try {
      await writeActiveClipboardText(source, resolveNodeWindow(copyBtn));
      flashCopySuccess(copyBtn, {
        originalSvg: READING_COPY_ICON,
        originalLabel: copyLabel
      });
    } catch {
    }
  });

  tools.append(toggleBtn, copyBtn);
  block.insertBefore(tools, block.firstChild);
  return tools;
}
