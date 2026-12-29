import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import { isTagElement } from "../shared/cross-doc.js";
import { createCopyButton } from "./graphic-card-shell.js";
import { renderUiIcon } from "./icon-registry.js";
import {
  mountMarkdownTableViewer,
  readMarkdownTableSource,
  type MarkdownTableViewerHandle
} from "./markdown-table-layout.js";
import { bindOverlayScrollbars } from "./overlay-scrollbar.js";
import type { TableViewerAppearanceSnapshot } from "./table-viewer-opener.js";
import { animateTriggerEnter, animateTriggerExit, cancelTriggerExit } from "./trigger-motion.js";

const HOST_ATTR = "data-biliscript-table-viewer-host";
const SHADOW_ROOT_CLASS = "biliscript-table-viewer-shadow-root";
const TABLE_DIALOG_CLASS = "biliscript-md-table-dialog";
const TABLE_DIALOG_CARD_CLASS = "biliscript-md-table-dialog-card";
const CLOSE_ICON = renderUiIcon("close");

const BASE_SHADOW_CSS = `
:host {
  all: initial;
  display: contents;
  color-scheme: light dark;
}
.${SHADOW_ROOT_CLASS} {
  font-family: var(--biliscript-reader-font-sans, system-ui, sans-serif);
  font-size: var(--biliscript-font-size-base, 14px);
  color: var(--biliscript-reader-text);
}
.${SHADOW_ROOT_CLASS}[data-theme="dark"] {
  color-scheme: dark;
}
.${SHADOW_ROOT_CLASS}[data-theme="light"] {
  color-scheme: light;
}
.${SHADOW_ROOT_CLASS} table {
  color: inherit;
  font-size: inherit;
}
`;

export interface ShadowTableDialogOpenOptions {
  readonly doc: Document;
  readonly tableHtml: string;
  readonly mode: ReaderTableDisplay;
  readonly appearance: TableViewerAppearanceSnapshot;
  readonly cssTexts: readonly string[];
  readonly onModeChange?: (mode: ReaderTableDisplay) => void;
  readonly onClose?: () => void;
}

export interface ShadowTableDialogHandle {
  readonly host: HTMLElement;
  readonly dialog: HTMLDialogElement;
  setMode(mode: ReaderTableDisplay): void;
  update(options: Omit<ShadowTableDialogOpenOptions, "doc">): boolean;
  close(): void;
  destroy(): void;
}

const activeHandlesByDoc = new WeakMap<Document, ShadowTableDialogHandle>();

export function rewriteCssForShadowTableViewer(cssText: string): string {
  return cssText.replace(/:root\b/g, `.${SHADOW_ROOT_CLASS}`);
}

function normalizeFontScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(130, Math.max(70, scale)) : 100;
}

function applyAppearance(root: HTMLElement, appearance: TableViewerAppearanceSnapshot): void {
  root.setAttribute("data-biliscript-table-viewer", "1");
  root.setAttribute("data-theme", appearance.theme === "dark" ? "dark" : "light");
  root.setAttribute("data-palette", appearance.palette === "editorial" ? "editorial" : "flyme");
  root.style.setProperty("--biliscript-reader-font-scale", String(normalizeFontScale(appearance.fontSizeScale) / 100));
  if (appearance.reduceTransparency) {
    root.setAttribute("data-biliscript-reduce-transparency", "1");
  } else {
    root.removeAttribute("data-biliscript-reduce-transparency");
  }
}

function mountStyles(shadow: ShadowRoot, doc: Document, cssTexts: readonly string[]): void {
  const normalized = [BASE_SHADOW_CSS, ...cssTexts.map(rewriteCssForShadowTableViewer)];
  const view = doc.defaultView;
  const SheetCtor = view?.CSSStyleSheet ?? (typeof CSSStyleSheet !== "undefined" ? CSSStyleSheet : undefined);
  if (SheetCtor && "adoptedStyleSheets" in shadow) {
    try {
      const sheets = normalized.map((text) => {
        const sheet = new SheetCtor();
        sheet.replaceSync(text);
        return sheet;
      });
      shadow.adoptedStyleSheets = sheets;
      return;
    } catch {
    }
  }
  for (const existing of Array.from(shadow.querySelectorAll("style[data-biliscript-tv-style]"))) {
    existing.remove();
  }
  for (const text of normalized) {
    const style = doc.createElement("style");
    style.setAttribute("data-biliscript-tv-style", "1");
    style.textContent = text;
    shadow.appendChild(style);
  }
}

function parseTableFromHtml(doc: Document, html: string): HTMLTableElement | null {
  const template = doc.createElement("template");
  template.innerHTML = html;
  const table = template.content.querySelector("table");
  return isTagElement(table, "table") ? table : null;
}

export function destroyShadowTableDialogForDocument(doc: Document): void {
  const active = activeHandlesByDoc.get(doc);
  if (active) {
    active.destroy();
  }
}

export function openShadowTableDialog(options: ShadowTableDialogOpenOptions): ShadowTableDialogHandle | null {
  const { doc } = options;
  const existing = activeHandlesByDoc.get(doc);
  if (existing && existing.host.isConnected && existing.dialog.isConnected) {
    const updated = existing.update(options);
    if (updated) {
      return existing;
    }
    existing.destroy();
  }

  const parsedTable = parseTableFromHtml(doc, options.tableHtml);
  if (!parsedTable) {
    return null;
  }

  const host = doc.createElement("div");
  host.setAttribute(HOST_ATTR, "1");
  const shadow = host.attachShadow({ mode: "open" });
  mountStyles(shadow, doc, options.cssTexts);

  const root = doc.createElement("div");
  root.className = SHADOW_ROOT_CLASS;
  applyAppearance(root, options.appearance);

  const dialog = doc.createElement("dialog");
  dialog.className = TABLE_DIALOG_CLASS;
  dialog.setAttribute("aria-label", "展开表格");

  const card = doc.createElement("div");
  card.className = TABLE_DIALOG_CARD_CLASS;

  const header = doc.createElement("div");
  header.className = "biliscript-md-table-dialog-header";

  const toolbarSlot = doc.createElement("div");
  toolbarSlot.className = "biliscript-md-table-dialog-toolbar";

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "biliscript-md-table-dialog-close";
  closeBtn.setAttribute("aria-label", "关闭表格");
  closeBtn.setAttribute("title", "关闭");
  closeBtn.innerHTML = CLOSE_ICON;

  header.append(toolbarSlot, closeBtn);

  const body = doc.createElement("div");
  body.className = "biliscript-md-table-dialog-body markdown-body";

  card.append(header, body);
  dialog.appendChild(card);
  root.appendChild(dialog);
  shadow.appendChild(root);

  let viewerHandle: MarkdownTableViewerHandle | null = null;
  let copyButton: HTMLButtonElement | null = null;
  let currentOnModeChange = options.onModeChange;
  let currentOnClose = options.onClose;
  let destroyed = false;
  let lastCssKey = options.cssTexts.join("\n/*@*/\n");

  const unbindScrollbars = bindOverlayScrollbars(root, ".biliscript-md-table-dialog-body,.biliscript-md-table-scroll");

  const mountTableContent = (tableEl: HTMLTableElement, mode: ReaderTableDisplay): void => {
    viewerHandle?.destroy();
    viewerHandle = mountMarkdownTableViewer(body, tableEl, {
      mode,
      toolbarContainer: toolbarSlot,
      onModeChange: (nextMode) => {
        currentOnModeChange?.(nextMode);
      }
    });
    copyButton?.remove();
    const mountedTable = body.querySelector("table");
    if (isTagElement(mountedTable, "table")) {
      copyButton = createCopyButton(doc, {
        copyLabel: "复制表格 Markdown 源码",
        getSource: () => readMarkdownTableSource(mountedTable)
      });
      header.insertBefore(copyButton, closeBtn);
    } else {
      copyButton = null;
    }
  };

  const cleanupNow = (notifyClose: boolean): void => {
    if (destroyed) {
      return;
    }
    destroyed = true;
    if (activeHandlesByDoc.get(doc) === handle) {
      activeHandlesByDoc.delete(doc);
    }
    cancelTriggerExit(dialog);
    viewerHandle?.destroy();
    viewerHandle = null;
    unbindScrollbars();
    try {
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    } catch {
    }
    host.remove();
    if (notifyClose) {
      currentOnClose?.();
    }
  };

  const closeAnimated = (): void => {
    if (destroyed || dialog.hasAttribute("data-biliscript-closing")) {
      return;
    }
    animateTriggerExit({
      target: card,
      host: dialog,
      fallbackOrigin: "center",
      toScale: 0.96,
      durationMs: 130,
      onFinish: () => {
        cleanupNow(true);
      }
    });
  };

  closeBtn.addEventListener("click", () => closeAnimated());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeAnimated();
  });

  let pressedInsideCard = false;
  dialog.addEventListener("pointerdown", (event) => {
    pressedInsideCard = event.target !== dialog;
  });
  dialog.addEventListener("pointercancel", () => {
    pressedInsideCard = false;
  });
  dialog.addEventListener("click", (event) => {
    const shouldClose = event.target === dialog && !pressedInsideCard;
    pressedInsideCard = false;
    if (shouldClose) {
      closeAnimated();
    }
  });
  dialog.addEventListener("close", () => {
    cleanupNow(true);
  });

  const mountParent = doc.documentElement || doc.body;
  if (!mountParent) {
    unbindScrollbars();
    return null;
  }
  mountParent.appendChild(host);
  mountTableContent(parsedTable, options.mode);

  try {
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  } catch {
    cleanupNow(false);
    return null;
  }

  animateTriggerEnter({
    target: card,
    fallbackOrigin: "center",
    fromScale: 0.96,
    durationMs: 180
  });
  closeBtn.focus({ preventScroll: true });

  const handle: ShadowTableDialogHandle = {
    host,
    dialog,
    setMode(mode) {
      viewerHandle?.setMode(mode);
    },
    update(next) {
      if (destroyed || !host.isConnected) {
        return false;
      }
      const nextTable = parseTableFromHtml(doc, next.tableHtml);
      if (!nextTable) {
        return false;
      }
      currentOnModeChange = next.onModeChange;
      currentOnClose = next.onClose;
      const nextCssKey = next.cssTexts.join("\n/*@*/\n");
      if (next.cssTexts.length > 0 && nextCssKey !== lastCssKey) {
        mountStyles(shadow, doc, next.cssTexts);
        lastCssKey = nextCssKey;
      }
      applyAppearance(root, next.appearance);
      mountTableContent(nextTable, next.mode);
      if (!dialog.open) {
        try {
          if (typeof dialog.showModal === "function") {
            dialog.showModal();
          } else {
            dialog.setAttribute("open", "");
          }
        } catch {
          return false;
        }
      }
      closeBtn.focus({ preventScroll: true });
      return true;
    },
    close() {
      closeAnimated();
    },
    destroy() {
      cleanupNow(false);
    }
  };

  activeHandlesByDoc.set(doc, handle);
  return handle;
}
