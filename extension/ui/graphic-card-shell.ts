import {
  resolveNodeDocument,
  resolveNodeWindow,
  writeActiveClipboardText
} from "../shared/cross-doc.js";
import { flashCopySuccess } from "./copy-feedback.js";
import { renderUiIcon } from "./icon-registry.js";
import { READING_COPY_ICON } from "./reading-icons.js";

export const GRAPHIC_TOOLS_CLASS = "biliscript-md-graphic-tools";
export const GRAPHIC_COPY_CLASS = "biliscript-md-graphic-copy";
export const GRAPHIC_EXPAND_CLASS = "biliscript-md-graphic-expand";

const GRAPHIC_EXPAND_ICON = renderUiIcon("expand");

export interface GraphicCardToolbarOptions {
  getSource: () => string;
  copyLabel?: string;
  onExpand?: (trigger: HTMLButtonElement) => void;
  expandLabel?: string;
}

function createExpandButton(
  doc: Document,
  label: string,
  onExpand: (trigger: HTMLButtonElement) => void
): HTMLButtonElement {
  const expandBtn = doc.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = GRAPHIC_EXPAND_CLASS;
  expandBtn.setAttribute("aria-label", label);
  expandBtn.setAttribute("title", label);
  expandBtn.innerHTML = GRAPHIC_EXPAND_ICON.trim();
  expandBtn.addEventListener("click", () => {
    onExpand(expandBtn);
  });
  return expandBtn;
}

export function ensureGraphicCardToolbar(
  block: Element,
  options: GraphicCardToolbarOptions
): HTMLElement {
  const doc = resolveNodeDocument(block);
  const copyLabel = options.copyLabel ?? "复制代码";
  const expandLabel = options.expandLabel ?? "展开查看";

  const existing = block.querySelector<HTMLElement>(`:scope > .${GRAPHIC_TOOLS_CLASS}`);
  if (existing) {
    existing.querySelector(`:scope > .${GRAPHIC_EXPAND_CLASS}`)?.remove();
    if (options.onExpand) {
      existing.appendChild(createExpandButton(doc, expandLabel, options.onExpand));
    }
    block.appendChild(existing);
    return existing;
  }

  const tools = doc.createElement("div");
  tools.className = GRAPHIC_TOOLS_CLASS;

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

  tools.append(copyBtn);
  if (options.onExpand) {
    tools.append(createExpandButton(doc, expandLabel, options.onExpand));
  }
  block.appendChild(tools);
  return tools;
}
