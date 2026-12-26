import { onActiveHostChange } from "../shared/active-host.js";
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
import { getMarkdownTableWindowOpener } from "./table-viewer-opener.js";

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

function disposeDialogNow(dialog: HTMLDialogElement): void {
  if (activeDialog === dialog) {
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

onActiveHostChange(() => {
  if (activeDialog) {
    disposeDialogNow(activeDialog);
  }
});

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

async function openTableViewerFromSource(table: HTMLTableElement, trigger: HTMLElement): Promise<void> {
  const opener = getMarkdownTableWindowOpener();
  if (isNativeSidePanelDocument(table.ownerDocument) && opener) {
    try {
      const tableHtml = cloneTableForViewer(table).outerHTML;
      const opened = await opener({ tableHtml, mode: getEffectiveTableMode(table) }, (mode) => {
        setMarkdownTableOverride(table, mode);
      });
      if (opened) {
        return;
      }
    } catch {
    }
  }
  if (!table.isConnected) {
    return;
  }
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
