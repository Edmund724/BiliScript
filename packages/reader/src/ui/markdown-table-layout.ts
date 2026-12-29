import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import { isHtmlElement, isTagElement } from "../shared/cross-doc.js";
import { attachSegmentedControl } from "./segmented-control.js";

export const TABLE_SHELL_CLASS = "biliscript-md-table";
const TABLE_SCROLL_CLASS = "biliscript-md-table-scroll";
const TABLE_DIALOG_CARD_SELECTOR = ".biliscript-md-table-dialog-card";
const TABLE_CARDS_CLASS = "biliscript-md-table-cards";
const TABLE_CELL_LABEL_CLASS = "biliscript-md-table-cell-label";
const TABLE_MODE_GROUP_CLASS = "biliscript-md-table-mode-group";
const TABLE_MODE_BTN_CLASS = "biliscript-md-table-mode-btn";
const TABLE_COL_MAX_WIDTH_VAR = "--biliscript-table-col-max-width";
const TABLE_COL_MIN_WRAP_EM = 18;
const TABLE_FALLBACK_WIDTH_PX = 360;
const TABLE_FALLBACK_FONT_SIZE_PX = 14;
const TABLE_FALLBACK_PADDING_X_PX = 24;
const MIN_FLAT_WRAP_CHARS = 8;
const MATRIX_MAX_MEDIAN_UNITS = 6;
const MATRIX_SHORT_CELL_UNITS = 8;
const MATRIX_SHORT_CELL_RATIO = 0.8;

export type TableLayoutKind = "scroll" | "wrap" | "cards";

interface TableModeOption {
  readonly value: ReaderTableDisplay;
  readonly label: string;
  readonly title: string;
  readonly ariaLabel: string;
}

const TABLE_MODE_OPTIONS: readonly TableModeOption[] = [
  {
    value: "auto",
    label: "自动",
    title: "自动：优先整表不横向滚动，多列短词或数值矩阵保留横向滚动",
    ariaLabel: "自动（表格显示方式）"
  },
  {
    value: "wrap",
    label: "换行",
    title: "自动换行：整表不横向滚动，自动在单元格换行与字段卡片间选择",
    ariaLabel: "自动换行（表格显示方式）"
  },
  {
    value: "scroll",
    label: "横滚",
    title: "横向滚动：保持平铺表格，超出宽度时在表格内横向滚动",
    ariaLabel: "横向滚动（表格显示方式）"
  }
];

export interface TableShellController {
  readonly shell: HTMLElement;
  readonly table: HTMLTableElement;
  readonly scroll: HTMLElement;
  syncMode?: (mode: ReaderTableDisplay) => void;
  readonly abort: AbortController;
  overrideMode: ReaderTableDisplay | null;
  onLocalModeChange?: (mode: ReaderTableDisplay) => void;
  layout: TableLayoutKind | null;
  effectiveMode: ReaderTableDisplay | null;
  resizeObserver: ResizeObserver | null;
  destroyed: boolean;
}

interface TableShellOptions {
  initialMode?: ReaderTableDisplay | undefined;
  onLocalModeChange?: ((mode: ReaderTableDisplay) => void) | undefined;
  buildModeGroup?: ((shell: HTMLElement, scroll: HTMLElement, doc: Document) => HTMLElement) | undefined;
}

interface TableLayout {
  readonly kind: TableLayoutKind;
  readonly columnCaps: readonly (number | null)[];
  readonly wrapCellWidthPx?: number;
}

export interface MarkdownTableViewerHandle {
  setMode(mode: ReaderTableDisplay): void;
  getMode(): ReaderTableDisplay;
  refresh(): void;
  destroy(): void;
}

const controllersByShell = new WeakMap<HTMLElement, TableShellController>();
const controllersByTable = new WeakMap<HTMLTableElement, TableShellController>();

export function normalizeTableDisplay(value: unknown): ReaderTableDisplay {
  return value === "wrap" || value === "scroll" || value === "auto" ? value : "auto";
}

function cellContentText(cell: HTMLTableCellElement): string {
  let text = "";
  for (const node of Array.from(cell.childNodes)) {
    if (isHtmlElement(node) && node.classList.contains(TABLE_CELL_LABEL_CLASS)) {
      continue;
    }
    text += node.textContent || "";
  }
  return text.trim();
}

export function readMarkdownTableSource(table: HTMLTableElement): string {
  const lines = Array.from(table.rows, (row) => {
    if (row.dataset.mdRow) return row.dataset.mdRow;
    const cells = Array.from(row.cells, cell => cellContentText(cell).replaceAll("|", "\\|").replace(/\r?\n/g, "<br>"));
    return `| ${cells.join(" | ")} |`;
  });
  const header = table.rows[0];
  if (header && !header.dataset.mdRow) {
    lines.splice(1, 0, `|${" --- |".repeat(header.cells.length)}`);
  }
  return lines.join("\n");
}

function estimateTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 1 : 0.55;
  }
  return units;
}

function median(sorted: number[]): number {
  if (sorted.length === 0) {
    return 0;
  }
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index] ?? 0;
}

function resolveColumnCount(table: HTMLTableElement): number {
  const headerCount = table.tHead?.rows[0]?.cells.length ?? 0;
  if (headerCount > 0) {
    return headerCount;
  }
  return table.tBodies[0]?.rows[0]?.cells.length ?? table.rows[0]?.cells.length ?? 0;
}

function measureTableColumns(table: HTMLTableElement, columnCount: number, mode: "auto" | "scroll") {
  const columns: number[][] = Array.from({ length: columnCount }, () => []);
  const allUnits: number[] = [];
  for (const tbody of table.tBodies) {
    for (const row of tbody.rows) {
      for (const [index, cell] of Array.from(row.cells).entries()) {
        const units = estimateTextUnits(cellContentText(cell));
        columns[index]?.push(units);
        if (mode === "auto") allUnits.push(units);
      }
    }
  }
  for (const column of columns) {
    column.sort((a, b) => a - b);
  }
  return { columns, allUnits };
}

function isShortMatrix(allUnits: number[]): boolean {
  if (!allUnits.length) return false;
  const shortCount = allUnits.filter((units) => units <= MATRIX_SHORT_CELL_UNITS).length;
  return shortCount / allUnits.length >= MATRIX_SHORT_CELL_RATIO &&
    median(allUnits.sort((a, b) => a - b)) <= MATRIX_MAX_MEDIAN_UNITS;
}

function estimateNaturalWidthUnits(table: HTMLTableElement, columns: number[][]): number {
  const headerCells = table.tHead?.rows[0]?.cells;
  let naturalWidthUnits = 0;
  for (const [col, colUnits] of columns.entries()) {
    const headerUnits = estimateTextUnits(headerCells?.[col]?.textContent?.trim() || "");
    const typicalUnits = Math.max(headerUnits, percentile(colUnits, 0.75));
    naturalWidthUnits += Math.min(Math.max(typicalUnits + 2, 4), 30);
  }
  return naturalWidthUnits;
}

function resolveShellMetrics(shell: HTMLElement, table: HTMLTableElement): { width: number; fontSizePx: number; paddingX: number } {
  const view = table.ownerDocument.defaultView;
  let fontSizePx = TABLE_FALLBACK_FONT_SIZE_PX;
  let paddingX = TABLE_FALLBACK_PADDING_X_PX;
  if (view && typeof view.getComputedStyle === "function") {
    const tableFont = Number.parseFloat(view.getComputedStyle(table).fontSize);
    if (Number.isFinite(tableFont) && tableFont > 0) {
      fontSizePx = tableFont;
    }
    const headerCells = Array.from(table.tHead?.rows[0]?.cells ?? []);
    const sampleCells = headerCells.length > 0 ? headerCells : Array.from(table.tBodies[0]?.rows[0]?.cells ?? []);
    if (sampleCells.length > 0) {
      let totalPadding = 0;
      let counted = 0;
      for (const cell of sampleCells.slice(0, 6)) {
        const cellStyle = view.getComputedStyle(cell);
        const horizontal = (Number.parseFloat(cellStyle.paddingLeft) || 0) + (Number.parseFloat(cellStyle.paddingRight) || 0);
        if (horizontal > 0) {
          totalPadding += horizontal;
          counted += 1;
        }
      }
      if (counted > 0) {
        paddingX = totalPadding / counted;
      }
    }
  }
  const card = shell.closest<HTMLElement>(TABLE_DIALOG_CARD_SELECTOR);
  const dialog = card?.parentElement;
  if (view && card && dialog?.clientWidth) {
    const style = view.getComputedStyle(dialog);
    const available = dialog.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const rawLimit = view.getComputedStyle(card).maxWidth;
    const parsedLimit = rawLimit.endsWith("px") ? Number.parseFloat(rawLimit) : Number.NaN;
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : available;
    const width = Math.min(available, limit) - (card.offsetWidth - shell.clientWidth);
    return { width, fontSizePx, paddingX };
  }
  const width = shell.clientWidth || table.parentElement?.clientWidth || TABLE_FALLBACK_WIDTH_PX;
  return { width, fontSizePx, paddingX };
}

function chooseTableLayout(table: HTMLTableElement, shell: HTMLElement, mode: ReaderTableDisplay): TableLayout {
  const columnCount = resolveColumnCount(table);
  if (mode === "scroll") {
    return scrollLayout(measureTableColumns(table, columnCount, mode).columns);
  }
  const { width, fontSizePx, paddingX } = resolveShellMetrics(shell, table);
  if (columnCount <= 1) {
    return { kind: "wrap", columnCaps: [], wrapCellWidthPx: width };
  }
  if (mode === "auto" && columnCount >= 4) {
    const { columns, allUnits } = measureTableColumns(table, columnCount, mode);
    if (isShortMatrix(allUnits) && estimateNaturalWidthUnits(table, columns) * fontSizePx > width * 1.08) {
      return scrollLayout(columns);
    }
  }
  const averageContentWidth = (width - columnCount * paddingX) / columnCount;
  if (averageContentWidth < fontSizePx * MIN_FLAT_WRAP_CHARS) {
    return { kind: "cards", columnCaps: [] };
  }
  return { kind: "wrap", columnCaps: [], wrapCellWidthPx: averageContentWidth };
}

function syncLabels(table: HTMLTableElement): void {
  const doc = table.ownerDocument;
  const headerCells = Array.from(table.tHead?.rows[0]?.cells ?? []);
  const headers = headerCells.map((cell) => cell.textContent?.trim() || "");
  const bodyRows = Array.from(table.tBodies).flatMap((tbody) => Array.from(tbody.rows));
  for (const row of bodyRows) {
    Array.from(row.cells).forEach((cell, index) => {
      let label = Array.from(cell.children).find((child) => child.classList.contains(TABLE_CELL_LABEL_CLASS)) ?? null;
      if (!label) {
        label = doc.createElement("span");
        label.className = TABLE_CELL_LABEL_CLASS;
        cell.insertBefore(label, cell.firstChild);
      }
      const labelText = headers[index] || `第 ${index + 1} 列`;
      if (label.textContent !== labelText) {
        label.textContent = labelText;
      }
    });
  }
}

function scrollBaseColumnCapEm(columnCount: number): number {
  if (columnCount >= 4) {
    return 24;
  }
  if (columnCount === 3) {
    return 28;
  }
  return 34;
}

function computeOutlierColumnCapEm(sorted: number[], baseCapEm: number): number | null {
  if (sorted.length < 2) {
    return null;
  }
  const maxUnits = sorted[sorted.length - 1] ?? 0;
  if (maxUnits <= baseCapEm) {
    return null;
  }
  const typicalUnits = median(sorted);
  if (typicalUnits > baseCapEm * 0.85 || typicalUnits > maxUnits * 0.65) {
    return null;
  }
  const wrapLines = Math.ceil(maxUnits / baseCapEm);
  const balancedEm = Math.ceil(maxUnits / wrapLines) + 2;
  const typicalEm = Math.ceil(typicalUnits) + 2;
  const targetEm = Math.min(baseCapEm, Math.max(TABLE_COL_MIN_WRAP_EM, balancedEm, typicalEm));
  return targetEm < baseCapEm - 1 ? targetEm : null;
}

function scrollLayout(columns: number[][]): TableLayout {
  const baseCapEm = scrollBaseColumnCapEm(columns.length);
  return { kind: "scroll", columnCaps: columns.map((column) => computeOutlierColumnCapEm(column, baseCapEm)) };
}

function syncColumnCaps({ shell, table }: TableShellController, { columnCaps, wrapCellWidthPx }: TableLayout): void {
  if (wrapCellWidthPx !== undefined) {
    shell.style.setProperty(TABLE_COL_MAX_WIDTH_VAR, `${wrapCellWidthPx}px`);
  } else {
    shell.style.removeProperty(TABLE_COL_MAX_WIDTH_VAR);
  }
  for (const row of Array.from(table.rows)) {
    Array.from(row.cells).forEach((cell, index) => {
      const capEm = columnCaps[index] ?? null;
      if (capEm !== null) {
        cell.style.setProperty(TABLE_COL_MAX_WIDTH_VAR, `${capEm}em`);
      } else {
        cell.style.removeProperty(TABLE_COL_MAX_WIDTH_VAR);
      }
    });
  }
}

function resolveGlobalDisplayForElement(el: HTMLElement): ReaderTableDisplay {
  const viewRoot = el.closest<HTMLElement>("#biliscript-reading-view");
  const raw = viewRoot?.dataset.biliscriptTableDisplay ?? el.ownerDocument.documentElement.dataset.biliscriptTableDisplay;
  return normalizeTableDisplay(raw);
}

export function resolveGlobalDisplayForTable(table: HTMLTableElement): ReaderTableDisplay {
  return resolveGlobalDisplayForElement(table);
}

function effectiveDisplay(controller: TableShellController): ReaderTableDisplay {
  return controller.overrideMode ?? resolveGlobalDisplayForElement(controller.shell);
}

export function createModeGroup(doc: Document): HTMLElement {
  const group = doc.createElement("div");
  group.className = TABLE_MODE_GROUP_CLASS;
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "表格显示方式");
  for (const option of TABLE_MODE_OPTIONS) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = TABLE_MODE_BTN_CLASS;
    button.dataset.tableDisplayMode = option.value;
    button.textContent = option.label;
    button.title = option.title;
    button.setAttribute("aria-label", option.ariaLabel);
    button.setAttribute("role", "radio");
    group.appendChild(button);
  }
  return group;
}

function bindModeGroup(controller: TableShellController, group: HTMLElement): void {
  const buttons = Array.from(group.querySelectorAll("button"));
  const { signal } = controller.abort;
  const select = (index: number, moveFocus: boolean) => {
    const button = buttons[index];
    if (!button) return;
    setControllerOverride(controller, normalizeTableDisplay(button.dataset.tableDisplayMode), true);
    if (moveFocus) button.focus({ preventScroll: true });
  };
  const syncButtons = (mode: ReaderTableDisplay) => {
    for (const button of buttons) {
      const selected = button.dataset.tableDisplayMode === mode;
      button.setAttribute("aria-checked", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  };
  syncButtons(effectiveDisplay(controller));
  const control = attachSegmentedControl({
    tablist: group,
    getTabs: () => buttons,
    getActiveIndex: () => buttons.findIndex(button => button.tabIndex === 0),
    onSelect: (index, { moveFocus }) => select(index, moveFocus)
  });
  for (const [index, button] of buttons.entries()) {
    button.addEventListener("click", () => select(index, false), { signal });
  }
  controller.syncMode = (mode) => {
    syncButtons(mode);
    control.sync();
  };
  signal.addEventListener("abort", () => control.destroy(), { once: true });
}

function updateScrollState(controller: TableShellController, layout: TableLayoutKind): void {
  const { scroll, shell } = controller;
  if (layout === "scroll") {
    if (scroll.tabIndex !== 0) {
      scroll.tabIndex = 0;
    }
    if (scroll.getAttribute("role") !== "region") {
      scroll.setAttribute("role", "region");
    }
    scroll.setAttribute("aria-label", "表格，可横向滚动");
    const remaining = scroll.scrollWidth - scroll.clientWidth - Math.abs(scroll.scrollLeft);
    const hasMore = scroll.scrollWidth > scroll.clientWidth + 1 && remaining > 2;
    if (hasMore !== (shell.getAttribute("data-table-scroll-more") === "1")) {
      if (hasMore) {
        shell.setAttribute("data-table-scroll-more", "1");
      } else {
        shell.removeAttribute("data-table-scroll-more");
      }
    }
    return;
  }
  if (scroll.hasAttribute("tabindex")) {
    scroll.removeAttribute("tabindex");
  }
  if (scroll.hasAttribute("role")) {
    scroll.removeAttribute("role");
  }
  if (scroll.hasAttribute("aria-label")) {
    scroll.removeAttribute("aria-label");
  }
  if (shell.hasAttribute("data-table-scroll-more")) {
    shell.removeAttribute("data-table-scroll-more");
  }
}

function applyController(controller: TableShellController): void {
  if (controller.destroyed) {
    return;
  }
  const effectiveMode = effectiveDisplay(controller);
  const layout = chooseTableLayout(controller.table, controller.shell, effectiveMode);
  const nextLayout = layout.kind;
  if (controller.effectiveMode !== null && controller.effectiveMode !== effectiveMode) {
    controller.syncMode?.(effectiveMode);
  }
  if (controller.layout !== nextLayout || controller.effectiveMode !== effectiveMode) {
    controller.layout = nextLayout;
    controller.effectiveMode = effectiveMode;
    if (controller.shell.dataset.tableLayout !== nextLayout) {
      controller.shell.dataset.tableLayout = nextLayout;
    }
    controller.shell.classList.toggle(TABLE_CARDS_CLASS, nextLayout === "cards");
  }
  syncLabels(controller.table);
  syncColumnCaps(controller, layout);
  updateScrollState(controller, nextLayout);
}

function setControllerOverride(controller: TableShellController, mode: ReaderTableDisplay, notifyLocal: boolean): void {
  controller.overrideMode = mode;
  controller.shell.dataset.tableDisplayOverride = mode;
  applyController(controller);
  if (notifyLocal) {
    controller.onLocalModeChange?.(mode);
  }
}

export function destroyTableController(controller: TableShellController): void {
  if (controller.destroyed) {
    return;
  }
  controller.destroyed = true;
  controller.resizeObserver?.disconnect();
  controller.resizeObserver = null;
  controller.abort.abort();
  controllersByShell.delete(controller.shell);
  if (controllersByTable.get(controller.table) === controller) {
    controllersByTable.delete(controller.table);
  }
}

function observeShellWidth(controller: TableShellController): void {
  if (typeof ResizeObserver === "undefined") {
    return;
  }
  try {
    const observer = new ResizeObserver(() => {
      if (!controller.shell.isConnected) {
        destroyTableController(controller);
        return;
      }
      applyController(controller);
    });
    observer.observe(controller.shell);
    const dialog = controller.shell.closest(TABLE_DIALOG_CARD_SELECTOR)?.parentElement;
    if (dialog) observer.observe(dialog);
    controller.resizeObserver = observer;
  } catch {
    controller.resizeObserver = null;
  }
}

export function mountTableShell(table: HTMLTableElement, options: TableShellOptions): TableShellController {
  const existingController = controllersByTable.get(table);
  if (existingController && !existingController.destroyed && existingController.table === table) {
    if (options.onLocalModeChange !== undefined) {
      existingController.onLocalModeChange = options.onLocalModeChange;
    }
    if (options.initialMode !== undefined) {
      setControllerOverride(existingController, options.initialMode, false);
    } else {
      applyController(existingController);
    }
    return existingController;
  }

  const doc = table.ownerDocument;
  let shell: HTMLElement | null = null;
  let scroll: HTMLElement | null = null;
  const parent = table.parentElement;
  if (parent?.classList.contains(TABLE_SCROLL_CLASS) && parent.parentElement?.classList.contains(TABLE_SHELL_CLASS)) {
    scroll = parent;
    shell = parent.parentElement;
  }
  if (!shell || !scroll) {
    shell = doc.createElement("div");
    shell.className = TABLE_SHELL_CLASS;
    scroll = doc.createElement("div");
    scroll.className = TABLE_SCROLL_CLASS;
    table.replaceWith(shell);
    scroll.appendChild(table);
    shell.appendChild(scroll);
  }

  const existingShellController = controllersByShell.get(shell);
  if (existingShellController) {
    return existingShellController;
  }

  const view = doc.defaultView;
  const AbortCtor = view?.AbortController ?? AbortController;
  const controller: TableShellController = {
    shell,
    table,
    scroll,
    abort: new AbortCtor(),
    overrideMode: options.initialMode ?? null,
    layout: null,
    effectiveMode: null,
    resizeObserver: null,
    destroyed: false
  };
  if (options.initialMode !== undefined) {
    controller.overrideMode = options.initialMode;
    shell.dataset.tableDisplayOverride = options.initialMode;
  } else {
    delete shell.dataset.tableDisplayOverride;
  }
  if (options.onLocalModeChange !== undefined) {
    controller.onLocalModeChange = options.onLocalModeChange;
  }

  if (options.buildModeGroup) {
    const modeGroup = options.buildModeGroup(shell, scroll, doc);
    bindModeGroup(controller, modeGroup);
  }
  scroll.addEventListener("scroll", () => {
    if (controller.layout !== null) {
      updateScrollState(controller, controller.layout);
    }
  }, { passive: true, signal: controller.abort.signal });

  controllersByShell.set(shell, controller);
  controllersByTable.set(table, controller);
  applyController(controller);
  observeShellWidth(controller);
  return controller;
}

export function getTableController(table: HTMLTableElement): TableShellController | undefined {
  return controllersByTable.get(table);
}

export function getEffectiveTableMode(table: HTMLTableElement): ReaderTableDisplay {
  const controller = controllersByTable.get(table);
  return controller ? effectiveDisplay(controller) : resolveGlobalDisplayForTable(table);
}

export function refreshMarkdownTableLayouts(root: ParentNode): void {
  const shells: HTMLElement[] = [];
  if (isHtmlElement(root) && root.classList.contains(TABLE_SHELL_CLASS)) {
    shells.push(root);
  }
  shells.push(...Array.from(root.querySelectorAll<HTMLElement>(`.${TABLE_SHELL_CLASS}`)));
  for (const shell of shells) {
    const controller = controllersByShell.get(shell);
    if (controller) {
      applyController(controller);
    }
  }
}

export function setMarkdownTableOverride(table: HTMLTableElement, mode: ReaderTableDisplay): void {
  const controller = controllersByTable.get(table);
  if (controller) {
    setControllerOverride(controller, mode, false);
  }
}

export function cloneTableForViewer(table: HTMLTableElement): HTMLTableElement {
  const cloned = table.cloneNode(true);
  if (!isTagElement(cloned, "table")) {
    throw new Error("Failed to clone Markdown table");
  }
  for (const label of Array.from(cloned.querySelectorAll(`.${TABLE_CELL_LABEL_CLASS}`))) {
    label.remove();
  }
  for (const cell of Array.from(cloned.querySelectorAll("th, td"))) {
    if (isHtmlElement(cell)) {
      cell.style.removeProperty(TABLE_COL_MAX_WIDTH_VAR);
    }
  }
  for (const button of Array.from(cloned.querySelectorAll("button"))) {
    button.replaceWith(...Array.from(button.childNodes));
  }
  return cloned;
}

export function mountMarkdownTableViewer(
  container: HTMLElement,
  sourceTable: HTMLTableElement,
  options: {
    mode: ReaderTableDisplay;
    toolbarContainer?: HTMLElement;
    onModeChange?: (mode: ReaderTableDisplay) => void;
  }
): MarkdownTableViewerHandle {
  const doc = container.ownerDocument;
  const clone = cloneTableForViewer(sourceTable);
  container.replaceChildren(clone);
  const controller = mountTableShell(clone, {
    initialMode: options.mode,
    onLocalModeChange: options.onModeChange
  });
  if (options.toolbarContainer) {
    const group = createModeGroup(doc);
    options.toolbarContainer.replaceChildren(group);
    bindModeGroup(controller, group);
  }
  return {
    setMode(mode) {
      setControllerOverride(controller, normalizeTableDisplay(mode), false);
    },
    getMode() {
      return effectiveDisplay(controller);
    },
    refresh() {
      applyController(controller);
    },
    destroy() {
      destroyTableController(controller);
    }
  };
}
