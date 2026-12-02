import {
  resolveNodeDocument,
  resolveNodeWindow,
  writeActiveClipboardText
} from "../shared/cross-doc.js";
import { flashCopySuccess } from "./copy-feedback.js";
import { READING_COPY_ICON } from "./reading-icons.js";

export const GRAPHIC_TOOLS_CLASS = "biliscript-md-graphic-tools";
export const GRAPHIC_COPY_CLASS = "biliscript-md-graphic-copy";

export interface GraphicCardToolbarOptions {
  getSource: () => string;
  copyLabel?: string;
}

export function ensureGraphicCardToolbar(
  block: Element,
  options: GraphicCardToolbarOptions
): HTMLElement {
  const doc = resolveNodeDocument(block);
  const copyLabel = options.copyLabel ?? "复制代码";

  const existing = block.querySelector<HTMLElement>(`:scope > .${GRAPHIC_TOOLS_CLASS}`);
  if (existing) {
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
  block.appendChild(tools);
  return tools;
}
