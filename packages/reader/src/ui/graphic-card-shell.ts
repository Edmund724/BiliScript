import { onActiveHostChange } from "../shared/active-host.js";
import {
  resolveCreationDocument,
  resolveNodeWindow,
  setInnerHtmlPreservingOpenerRealm,
  writeActiveClipboardText
} from "../shared/cross-doc.js";
import { flashCopyFailure, flashCopySuccess } from "./copy-feedback.js";
import { createFocusScope } from "./focus-scope.js";
import { renderUiIcon } from "./icon-registry.js";

export const GRAPHIC_TOOLS_CLASS = "biliscript-md-graphic-tools";
export const GRAPHIC_COPY_CLASS = "biliscript-md-graphic-copy";
export const GRAPHIC_EXPAND_CLASS = "biliscript-md-graphic-expand";

const GRAPHIC_EXPAND_ICON = renderUiIcon("expand");

interface GraphicCopyOptions {
  getSource: () => string;
  copyLabel?: string;
  sweepTarget?: HTMLElement;
}

export interface GraphicCardToolbarOptions extends GraphicCopyOptions {
  title: string;
  onExpand?: (trigger: HTMLButtonElement) => void;
  expandLabel?: string;
}

export function createMarkdownToolbarTitle(doc: Document, text: string): HTMLSpanElement {
  const title = doc.createElement("span");
  title.className = "biliscript-md-toolbar-title";
  title.textContent = text;
  return title;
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
  const doc = resolveCreationDocument(block);
  const expandLabel = options.expandLabel ?? "展开查看";

  const existing = block.querySelector<HTMLElement>(`:scope > .${GRAPHIC_TOOLS_CLASS}`);
  if (existing) {
    existing.querySelector(`:scope > .${GRAPHIC_EXPAND_CLASS}`)?.remove();
    if (options.onExpand) {
      existing.appendChild(createExpandButton(doc, expandLabel, options.onExpand));
    }
    block.prepend(existing);
    return existing;
  }

  const tools = doc.createElement("div");
  tools.className = GRAPHIC_TOOLS_CLASS;
  const title = createMarkdownToolbarTitle(doc, options.title);
  if (block.classList.contains("biliscript-md-code")) title.classList.add("biliscript-md-code-lang");
  tools.append(title, createCopyButton(doc, options));
  if (options.onExpand) {
    tools.append(createExpandButton(doc, expandLabel, options.onExpand));
  }
  block.prepend(tools);
  return tools;
}

export function createCopyButton(doc: Document, options: GraphicCopyOptions): HTMLButtonElement {
  const copyLabel = options.copyLabel ?? "复制代码";
  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = GRAPHIC_COPY_CLASS;
  copyBtn.setAttribute("aria-label", copyLabel);
  copyBtn.setAttribute("title", copyLabel);
  const copyIcon = renderUiIcon("copy");
  copyBtn.innerHTML = copyIcon;
  copyBtn.addEventListener("click", async () => {
    const source = options.getSource();
    if (!source) {
      return;
    }
    try {
      await writeActiveClipboardText(source, resolveNodeWindow(copyBtn));
      flashCopySuccess(copyBtn, {
        originalSvg: copyIcon,
        originalLabel: copyLabel,
        sweepTarget: options.sweepTarget ?? null
      });
    } catch {
      flashCopyFailure(copyBtn, { originalLabel: copyLabel });
    }
  });

  return copyBtn;
}

export function expandGraphic(
  content: HTMLElement,
  title: string,
  trigger: HTMLButtonElement,
  kind: "biliscript-nw-dialog" | "biliscript-widget-dialog" | "biliscript-md-code-dialog",
  getSource?: () => string,
  onClose?: () => void
): void {
  const doc = trigger.ownerDocument;
  const host = trigger.closest("#biliscript-reading-view");
  const parent = content.parentElement;
  if (!host || !parent || !content.isConnected) return;
  const dialog = doc.createElement("dialog");
  dialog.className = "biliscript-md-svg-dialog " + kind;
  dialog.setAttribute("aria-label", title);
  const header = doc.createElement("header");
  header.className = "biliscript-md-svg-dialog-header";
  const heading = doc.createElement("strong");
  heading.className = "biliscript-md-svg-dialog-title";
  heading.textContent = title;
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "biliscript-md-svg-dialog-close";
  close.setAttribute("aria-label", "关闭放大视图");
  setInnerHtmlPreservingOpenerRealm(close, renderUiIcon("close"));
  header.append(heading);
  if (getSource) header.append(createCopyButton(doc, { getSource }));
  header.append(close);
  const body = doc.createElement("div");
  body.className = "biliscript-md-svg-dialog-body";
  dialog.append(header, body);
  host.appendChild(dialog);

  const spacer = kind === "biliscript-md-code-dialog" ? null : doc.createElement("div");
  function move(target: Element, before: Element | null): void {
    if (typeof target.moveBefore === "function" && content.isConnected && target.isConnected) {
      target.moveBefore(content, before);
    } else {
      target.insertBefore(content, before);
    }
  }
  if (spacer) {
    spacer.style.height = `${content.offsetHeight}px`;
    parent.insertBefore(spacer, content);
    move(body, null);
  } else {
    body.appendChild(content.cloneNode(true));
  }
  trigger.setAttribute("aria-expanded", "true");
  dialog.showModal();
  const scope = createFocusScope(dialog, { initialFocus: close, returnFocus: trigger, onEscape: dismiss });
  const stopWatching = onActiveHostChange(dismiss);
  const observer = new MutationObserver(() => {
    if (!(spacer ?? content).isConnected || !dialog.isConnected) dismiss();
  });
  observer.observe(host, { childList: true, subtree: true });

  let closed = false;
  function dismiss(): void {
    if (closed) return;
    closed = true;
    observer.disconnect();
    stopWatching();
    dialog.removeEventListener("close", dismiss);
    if (spacer?.parentElement) move(spacer.parentElement, spacer);
    spacer?.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (dialog.open) dialog.close();
    dialog.remove();
    scope.dispose();
    onClose?.();
  }
  close.addEventListener("click", dismiss);
  dialog.addEventListener("close", dismiss, { once: true });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dismiss();
  });
}
