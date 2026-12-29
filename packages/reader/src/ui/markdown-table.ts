import {
  getOpenerDocument,
  getOpenerWindow,
  isReaderDetached,
  onActiveHostChange
} from "../shared/active-host.js";
import { isHtmlElement, isTagElement } from "../shared/cross-doc.js";
import { renderUiIcon } from "./icon-registry.js";
import { createCopyButton, createMarkdownToolbarTitle } from "./graphic-card-shell.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "./trigger-motion.js";
import {
  TABLE_SHELL_CLASS,
  cloneTableForViewer,
  createModeGroup,
  getEffectiveTableMode,
  mountMarkdownTableViewer,
  mountTableShell,
  readMarkdownTableSource,
  setMarkdownTableOverride
} from "./markdown-table-layout.js";
import {
  getMarkdownTableWindowOpener,
  shouldOpenDetachedTableInOpener,
  type TableViewerAppearanceSnapshot
} from "./table-viewer-opener.js";
import {
  openShadowTableDialog,
  type ShadowTableDialogHandle
} from "./table-viewer-shadow.js";

export {
  TABLE_SHELL_CLASS,
  mountMarkdownTableViewer,
  refreshMarkdownTableLayouts,
  setMarkdownTableOverride
} from "./markdown-table-layout.js";
export { setMarkdownTableWindowOpener } from "./table-viewer-opener.js";
export type { MarkdownTableViewerHandle } from "./markdown-table-layout.js";

const TABLE_SCROLL_CLASS = "biliscript-md-table-scroll";
const TABLE_TOOLS_CLASS = "biliscript-md-table-tools";
const TABLE_MODE_GROUP_CLASS = "biliscript-md-table-mode-group";
const TABLE_EXPAND_CLASS = "biliscript-md-table-expand";
const TABLE_DIALOG_CLASS = "biliscript-md-table-dialog";
const TABLE_DIALOG_CARD_CLASS = "biliscript-md-table-dialog-card";
const EXPAND_ICON = renderUiIcon("expand");
const CLOSE_ICON = renderUiIcon("close");

let activeDialog: HTMLDialogElement | null = null;
let activeDialogHandle: { destroy(): void } | null = null;
let activeDialogHostUnsub: (() => void) | null = null;
let activeShadowDialog: ShadowTableDialogHandle | null = null;
let activeShadowHostUnsub: (() => void) | null = null;

function disposeShadowDialogNow(): void {
  activeShadowHostUnsub?.();
  activeShadowHostUnsub = null;
  if (!activeShadowDialog) {
    return;
  }
  const handle = activeShadowDialog;
  activeShadowDialog = null;
  handle.destroy();
}

function disposeDialogNow(dialog: HTMLDialogElement): void {
  if (activeDialog === dialog) {
    activeDialogHostUnsub?.();
    activeDialogHostUnsub = null;
    activeDialogHandle?.destroy();
    activeDialog = null;
    activeDialogHandle = null;
  }
  cancelTriggerExit(dialog);
  try {
    if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
  } catch {
  }
  dialog.remove();
}

function createTableCopyButton(doc: Document, table: HTMLTableElement): HTMLButtonElement {
  return createCopyButton(doc, {
    copyLabel: "复制表格 Markdown 源码",
    getSource: () => readMarkdownTableSource(table)
  });
}

function createExpandButton(doc: Document, table: HTMLTableElement): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = TABLE_EXPAND_CLASS;
  button.setAttribute("aria-label", "展开表格");
  button.setAttribute("title", "展开表格");
  button.innerHTML = EXPAND_ICON;
  button.addEventListener("click", () => {
    void openTableViewerFromSource(table, button);
  });
  return button;
}

function buildInlineModeGroup(shell: HTMLElement, scroll: HTMLElement, doc: Document): HTMLElement {
  let tools = Array.from(shell.children).find(
    (el): el is HTMLElement => isHtmlElement(el) && el.classList.contains(TABLE_TOOLS_CLASS)
  ) ?? null;
  if (!tools) {
    tools = doc.createElement("div");
    tools.className = TABLE_TOOLS_CLASS;
    tools.appendChild(createMarkdownToolbarTitle(doc, "表格"));
    shell.insertBefore(tools, scroll);
  }
  let modeGroup = Array.from(tools.children).find(
    (el): el is HTMLElement => isHtmlElement(el) && el.classList.contains(TABLE_MODE_GROUP_CLASS)
  ) ?? null;
  if (!modeGroup) {
    modeGroup = createModeGroup(doc);
    tools.insertBefore(modeGroup, tools.querySelector(`.${TABLE_EXPAND_CLASS}`));
  }
  if (!tools.querySelector(`.${TABLE_EXPAND_CLASS}`)) {
    const table = tableOfShell(shell);
    tools.append(createTableCopyButton(doc, table), createExpandButton(doc, table));
  }
  return modeGroup;
}

function tableOfShell(shell: HTMLElement): HTMLTableElement {
  const found = shell.querySelector("table");
  if (!found) {
    throw new Error("Missing table inside Markdown table shell");
  }
  return found;
}

function closeTableDialog(dialog: HTMLDialogElement, trigger?: HTMLElement, restoreFocus = true): void {
  if (dialog.hasAttribute("data-biliscript-closing")) {
    return;
  }
  const isCurrent = activeDialog === dialog;
  const viewerHandle = isCurrent ? activeDialogHandle : null;
  if (isCurrent) {
    activeDialogHostUnsub?.();
    activeDialogHostUnsub = null;
    activeDialog = null;
    activeDialogHandle = null;
  }
  const card = dialog.querySelector<HTMLElement>(`.${TABLE_DIALOG_CARD_CLASS}`);
  animateTriggerExit({
    target: card ?? dialog,
    host: dialog,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "top right",
    toScale: 0.95,
    durationMs: 130,
    onFinish: () => {
      viewerHandle?.destroy();
      if (typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove();
      if (isCurrent && activeDialog === null && restoreFocus && trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
  });
}

function openInlineTableDialog(table: HTMLTableElement, trigger?: HTMLElement): void {
  if (activeDialog) {
    disposeDialogNow(activeDialog);
  }
  const doc = table.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = TABLE_DIALOG_CLASS;
  dialog.setAttribute("aria-label", "展开表格");
  const card = doc.createElement("div");
  card.className = TABLE_DIALOG_CARD_CLASS;
  const header = doc.createElement("div");
  header.className = "biliscript-md-table-dialog-header";
  const toolbarSlot = doc.createElement("div");
  toolbarSlot.className = "biliscript-md-table-dialog-toolbar";
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "biliscript-md-table-dialog-close";
  close.setAttribute("aria-label", "关闭表格");
  close.setAttribute("title", "关闭");
  close.innerHTML = CLOSE_ICON;
  close.addEventListener("click", () => closeTableDialog(dialog, trigger, true));
  header.append(toolbarSlot, close);

  const body = doc.createElement("div");
  body.className = "biliscript-md-table-dialog-body markdown-body";
  card.append(header, body);
  dialog.appendChild(card);

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeTableDialog(dialog, trigger, true);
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
      closeTableDialog(dialog, trigger, true);
    }
  });
  dialog.addEventListener("close", () => {
    const isCurrent = activeDialog === dialog;
    if (isCurrent) {
      activeDialogHostUnsub?.();
      activeDialogHostUnsub = null;
      activeDialog = null;
      activeDialogHandle?.destroy();
      activeDialogHandle = null;
    }
    dialog.remove();
    if (isCurrent && trigger?.isConnected) {
      trigger.focus();
    }
  });

  activeDialog = dialog;
  activeDialogHostUnsub?.();
  activeDialogHostUnsub = onActiveHostChange(() => {
    if (activeDialog === dialog) {
      disposeDialogNow(dialog);
    }
  });
  const host = table.closest("#biliscript-reading-view") || doc.body;
  host.appendChild(dialog);
  activeDialogHandle = mountMarkdownTableViewer(body, table, {
    mode: getEffectiveTableMode(table),
    toolbarContainer: toolbarSlot,
    onModeChange: (mode) => {
      setMarkdownTableOverride(table, mode);
    }
  });
  header.insertBefore(createTableCopyButton(doc, tableOfShell(body)), close);
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
  animateTriggerEnter({
    target: card,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "top right",
    fromScale: 0.96,
    durationMs: 180
  });
  close.focus({ preventScroll: true });
}

function isNativeSidePanelDocument(doc: Document): boolean {
  return doc.documentElement.dataset.biliscriptSidePanel === "1";
}

function readTableViewerAppearance(table: HTMLTableElement): TableViewerAppearanceSnapshot {
  const doc = table.ownerDocument;
  const view = doc.defaultView;
  const scope = table.closest<HTMLElement>("#biliscript-reading-view") ?? doc.documentElement;
  const root = doc.documentElement;
  const rawTheme = scope?.getAttribute("data-theme") ?? root?.getAttribute("data-theme");
  const theme: "light" | "dark" =
    rawTheme === "dark" || rawTheme === "light"
      ? rawTheme
      : view?.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  const rawPalette = scope?.getAttribute("data-palette") ?? root?.getAttribute("data-palette");
  const palette: "flyme" | "editorial" = rawPalette === "editorial" ? "editorial" : "flyme";
  const rawScale =
    (scope && view ? view.getComputedStyle(scope).getPropertyValue("--biliscript-reader-font-scale").trim() : "") ||
    (root && view ? view.getComputedStyle(root).getPropertyValue("--biliscript-reader-font-scale").trim() : "");
  const parsedScale = Number.parseFloat(rawScale);
  const fontSizeScale = Number.isFinite(parsedScale) && parsedScale > 0
    ? Math.round(parsedScale * 100)
    : 100;
  const reduceTransparency =
    scope?.getAttribute("data-biliscript-reduce-transparency") === "1" ||
    root?.getAttribute("data-biliscript-reduce-transparency") === "1";
  return { theme, palette, fontSizeScale, reduceTransparency };
}

function collectReaderStylesFromDocument(doc: Document): string[] {
  const results: string[] = [];
  const seen = new Set<CSSStyleSheet>();
  const readSheet = (sheet: CSSStyleSheet): void => {
    if (seen.has(sheet)) {
      return;
    }
    seen.add(sheet);
    try {
      const rules = sheet.cssRules;
      if (!rules || rules.length === 0) {
        return;
      }
      const text = Array.from(rules, (rule) => rule.cssText).join("\n");
      if (text.includes("biliscript") || text.includes("markdown-body")) {
        results.push(text);
      }
    } catch {
    }
  };
  if (Array.isArray(doc.adoptedStyleSheets)) {
    for (const sheet of doc.adoptedStyleSheets) {
      readSheet(sheet);
    }
  }
  for (const sheet of Array.from(doc.styleSheets ?? [])) {
    readSheet(sheet);
  }
  return results;
}

function tryOpenDetachedTableInOpener(
  table: HTMLTableElement,
  trigger: HTMLElement,
  appearance: TableViewerAppearanceSnapshot
): boolean {
  if (!isReaderDetached()) {
    return false;
  }
  const activeDoc = table.ownerDocument;
  const activeWin = activeDoc.defaultView;
  const openerDoc = getOpenerDocument();
  const openerWin = getOpenerWindow();
  if (!activeWin || !openerDoc || !openerWin || openerDoc === activeDoc || openerWin === activeWin) {
    return false;
  }
  let openerClosed = false;
  try {
    openerClosed = openerWin.closed === true;
  } catch {
    openerClosed = true;
  }
  if (openerClosed) {
    return false;
  }
  const openerVisible = openerDoc.visibilityState !== "hidden";
  if (
    !shouldOpenDetachedTableInOpener({
      detachedWidth: activeWin.innerWidth,
      openerWidth: openerWin.innerWidth,
      openerVisible
    })
  ) {
    return false;
  }
  if (activeDialog) {
    disposeDialogNow(activeDialog);
  }
  const cssTexts = collectReaderStylesFromDocument(activeDoc);
  const tableHtml = cloneTableForViewer(table).outerHTML;
  const handle = openShadowTableDialog({
    doc: openerDoc,
    tableHtml,
    mode: getEffectiveTableMode(table),
    appearance,
    cssTexts,
    onModeChange: (mode) => {
      setMarkdownTableOverride(table, mode);
    },
    onClose: () => {
      if (activeShadowDialog === handle) {
        activeShadowHostUnsub?.();
        activeShadowHostUnsub = null;
        activeShadowDialog = null;
      }
      try {
        activeWin.focus?.();
      } catch {
      }
      if (trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
  });
  if (!handle) {
    return false;
  }
  activeShadowDialog = handle;
  activeShadowHostUnsub?.();
  activeShadowHostUnsub = onActiveHostChange(() => {
    disposeShadowDialogNow();
  });
  try {
    openerWin.focus?.();
  } catch {
  }
  return true;
}

async function openTableViewerFromSource(table: HTMLTableElement, trigger: HTMLElement): Promise<void> {
  const appearance = readTableViewerAppearance(table);
  const opener = getMarkdownTableWindowOpener();
  if (isNativeSidePanelDocument(table.ownerDocument) && opener) {
    try {
      const tableHtml = cloneTableForViewer(table).outerHTML;
      const opened = await opener(
        { tableHtml, mode: getEffectiveTableMode(table), appearance },
        (mode) => {
          setMarkdownTableOverride(table, mode);
        }
      );
      if (opened) {
        return;
      }
    } catch {
    }
  }
  if (!table.isConnected) {
    return;
  }
  if (tryOpenDetachedTableInOpener(table, trigger, appearance)) {
    return;
  }
  disposeShadowDialogNow();
  openInlineTableDialog(table, trigger);
}

export function enhanceMarkdownTables(root: ParentNode): void {
  const ownerTable = isTagElement(root, "tr") ? root.closest("table") : null;
  const tables = isTagElement(root, "table") ? [root] : ownerTable ? [ownerTable] : Array.from(root.querySelectorAll("table"));
  for (const table of tables) {
    if (table.closest(`.${TABLE_DIALOG_CLASS}`) || table.closest(".biliscript-table-viewer-body")) {
      continue;
    }
    mountTableShell(table, { buildModeGroup: buildInlineModeGroup });
  }
}
