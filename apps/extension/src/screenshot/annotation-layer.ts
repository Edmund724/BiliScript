import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { renderUiIcon, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import {
  isMeaningfulAnnotation,
  renderAnnotationList,
  shouldAppendPenPoint
} from "./annotation-renderer.js";
import {
  ANNOTATION_COLOR_SPECS,
  DEFAULT_ANNOTATION_COLOR,
  DEFAULT_ANNOTATION_STROKE_WIDTH,
  DEFAULT_MOSAIC_BLOCK_SIZE,
  DEFAULT_MOSAIC_BRUSH_RADIUS,
  TEXT_TOOL_ID,
  type AnnotationColorId,
  type AnnotationDrawToolId,
  type AnnotationItem,
  type AnnotationToolId,
  type MosaicCell
} from "./annotation-types.js";
import { clampPointToViewport, isPointInsideRect } from "./geometry.js";
import {
  collectMosaicCellsAlongSegment,
  createMosaicColorSampler,
  type MosaicColorSampler
} from "./mosaic.js";
import {
  TEXT_EDITOR_CLASS,
  createTextEditor,
  isOverlayTextEntryFocused
} from "./text-editor.js";
import type { Point, Rect, ViewportSize } from "./types.js";

interface ToolDefinition {
  readonly id: AnnotationToolId;
  readonly label: string;
  readonly icon: UiIconName;
}

const DRAW_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  { id: "rect", label: "矩形", icon: "annotateRect" },
  { id: "ellipse", label: "椭圆", icon: "annotateEllipse" },
  { id: "arrow", label: "箭头", icon: "annotateArrow" },
  { id: "pen", label: "画笔", icon: "pencil" },
  { id: "mosaic", label: "马赛克", icon: "annotateMosaic" }
];

const TEXT_TOOL_DEFINITION: ToolDefinition = { id: TEXT_TOOL_ID, label: "文字", icon: "annotateText" };

const POPOVER_GAP = 6;
const POPOVER_EDGE_PADDING = 8;
const POPOVER_FALLBACK_WIDTH = 156;
const POPOVER_FALLBACK_HEIGHT = 44;

type ActiveDrawDraft =
  | { kind: "rect"; color: AnnotationColorId; start: Point; end: Point; strokeWidth: number }
  | { kind: "ellipse"; color: AnnotationColorId; start: Point; end: Point; strokeWidth: number }
  | { kind: "arrow"; color: AnnotationColorId; start: Point; end: Point; strokeWidth: number }
  | { kind: "pen"; color: AnnotationColorId; points: Point[]; strokeWidth: number }
  | {
      kind: "mosaic";
      blockSize: number;
      visited: Set<string>;
      cells: MosaicCell[];
      lastPoint: Point;
    };

export interface AnnotationLayerHost {
  doc: Document;
  win: Window;
  image: HTMLImageElement;
  overlayRoot: HTMLElement;
  annotationStage: HTMLElement;
  toolsSlot: HTMLElement;
  getSelection: () => Rect | null;
  getViewport: () => ViewportSize;
}

export interface AnnotationLayer {
  handlePointerDown: (event: PointerEvent) => void;
  handlePointerMove: (event: PointerEvent) => void;
  handlePointerUp: () => void;
  handleSelectionChange: (selection: Rect | null) => void;
  handleKeyDown: (event: KeyboardEvent) => boolean;
  isToolActive: () => boolean;
  compositeOnto: (
    ctx: CanvasRenderingContext2D,
    selection: Rect,
    scaleX: number,
    scaleY: number
  ) => void;
  dispose: () => void;
}

function toPreviewAnnotation(draft: ActiveDrawDraft): AnnotationItem {
  switch (draft.kind) {
    case "rect":
    case "ellipse":
    case "arrow":
      return {
        kind: draft.kind,
        color: draft.color,
        start: draft.start,
        end: draft.end,
        strokeWidth: draft.strokeWidth
      };
    case "pen":
      return {
        kind: "pen",
        color: draft.color,
        points: draft.points,
        strokeWidth: draft.strokeWidth
      };
    case "mosaic":
      return {
        kind: "mosaic",
        blockSize: draft.blockSize,
        cells: draft.cells
      };
    default: {
      const exhaustive: never = draft;
      return exhaustive;
    }
  }
}

function createDraft(
  tool: AnnotationDrawToolId,
  color: AnnotationColorId,
  start: Point,
  viewport: ViewportSize
): ActiveDrawDraft {
  switch (tool) {
    case "rect":
    case "ellipse":
    case "arrow":
      return {
        kind: tool,
        color,
        start,
        end: start,
        strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
      };
    case "pen":
      return {
        kind: "pen",
        color,
        points: [start],
        strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
      };
    case "mosaic": {
      const visited = new Set<string>();
      const cells: MosaicCell[] = [];
      collectMosaicCellsAlongSegment(
        start,
        start,
        DEFAULT_MOSAIC_BRUSH_RADIUS,
        DEFAULT_MOSAIC_BLOCK_SIZE,
        viewport,
        visited,
        cells
      );
      return {
        kind: "mosaic",
        blockSize: DEFAULT_MOSAIC_BLOCK_SIZE,
        visited,
        cells,
        lastPoint: start
      };
    }
    default: {
      const exhaustive: never = tool;
      return exhaustive;
    }
  }
}

export function createAnnotationLayer(host: AnnotationLayerHost): AnnotationLayer {
  const { doc, win, overlayRoot, annotationStage, toolsSlot } = host;

  const toolButtons = new Map<AnnotationToolId, HTMLButtonElement>();
  const colorButtons = new Map<AnnotationColorId, HTMLButtonElement>();
  const cleanups: Array<() => void> = [];

  let activeToolId: AnnotationToolId | null = null;
  let activeColor: AnnotationColorId = DEFAULT_ANNOTATION_COLOR;
  let colorPopoverOpen = false;
  let annotations: AnnotationItem[] = [];
  let activeDraft: ActiveDrawDraft | null = null;
  let mosaicSampler: MosaicColorSampler | null = null;

  const previewCanvas = doc.createElement("canvas");
  previewCanvas.className = "biliscript-screenshot-annotation-canvas";
  annotationStage.appendChild(previewCanvas);

  const textEditor = createTextEditor({
    doc,
    overlayRoot,
    getViewport: host.getViewport,
    getColor: () => activeColor,
    commit: pushAnnotation
  });

  function addListener<K extends keyof HTMLElementEventMap>(
    element: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void
  ): void {
    element.addEventListener(type, listener);
    cleanups.push(() => element.removeEventListener(type, listener));
  }

  function createToolButton(def: ToolDefinition): HTMLButtonElement {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "biliscript-screenshot-action-btn biliscript-screenshot-tool-btn";
    btn.dataset.tool = def.id;
    btn.title = def.label;
    btn.setAttribute("aria-label", def.label);
    btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = renderUiIcon(def.icon);
    addListener(btn, "click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setActiveToolId(activeToolId === def.id ? null : def.id);
    });
    toolButtons.set(def.id, btn);
    return btn;
  }

  for (const def of DRAW_TOOL_DEFINITIONS) {
    toolsSlot.appendChild(createToolButton(def));
  }

  const extraToolsSlot = doc.createElement("div");
  extraToolsSlot.className = "biliscript-screenshot-toolbar-extra-tools";
  extraToolsSlot.dataset.screenshotSlot = "extra-tools";
  extraToolsSlot.appendChild(createToolButton(TEXT_TOOL_DEFINITION));
  toolsSlot.appendChild(extraToolsSlot);

  const separator = doc.createElement("span");
  separator.className = "biliscript-screenshot-toolbar-sep";
  separator.setAttribute("aria-hidden", "true");
  toolsSlot.appendChild(separator);

  const colorWrap = doc.createElement("div");
  colorWrap.className = "biliscript-screenshot-color-wrap";
  const preserveFocus = (event: MouseEvent): void => {
    if (event.button === 0) {
      event.preventDefault();
    }
  };
  addListener(colorWrap, "mousedown", preserveFocus);
  addListener(colorWrap, "pointerdown", preserveFocus);

  const colorTrigger = doc.createElement("button");
  colorTrigger.type = "button";
  colorTrigger.className = "biliscript-screenshot-action-btn biliscript-screenshot-color-trigger";
  colorTrigger.title = "标注颜色";
  colorTrigger.setAttribute("aria-label", "标注颜色");
  colorTrigger.setAttribute("aria-haspopup", "listbox");
  colorTrigger.setAttribute("aria-expanded", "false");

  const colorDot = doc.createElement("span");
  colorDot.className = "biliscript-screenshot-color-dot";
  colorDot.dataset.color = activeColor;
  colorTrigger.appendChild(colorDot);

  const caretWrap = doc.createElement("span");
  caretWrap.className = "biliscript-screenshot-color-caret";
  caretWrap.innerHTML = renderUiIcon("chevronDown");
  colorTrigger.appendChild(caretWrap);

  addListener(colorTrigger, "click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (colorPopoverOpen) {
      closeColorPopover(false);
    } else {
      openColorPopover();
    }
  });

  const colorPopover = doc.createElement("div");
  colorPopover.className = "biliscript-screenshot-color-popover";
  colorPopover.setAttribute("role", "listbox");
  colorPopover.setAttribute("aria-label", "选择标注颜色");
  colorPopover.hidden = true;

  for (const spec of ANNOTATION_COLOR_SPECS) {
    const optBtn = doc.createElement("button");
    optBtn.type = "button";
    optBtn.className = "biliscript-screenshot-color-option";
    optBtn.setAttribute("role", "option");
    optBtn.dataset.color = spec.id;
    optBtn.title = spec.label;
    optBtn.setAttribute("aria-label", spec.label);

    const swatch = doc.createElement("span");
    swatch.className = "biliscript-screenshot-color-swatch";
    swatch.dataset.color = spec.id;
    optBtn.appendChild(swatch);

    addListener(optBtn, "click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setColor(spec.id);
    });
    colorButtons.set(spec.id, optBtn);
    colorPopover.appendChild(optBtn);
  }

  colorWrap.append(colorTrigger, colorPopover);
  toolsSlot.appendChild(colorWrap);

  const undoBtn = doc.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "biliscript-screenshot-action-btn biliscript-screenshot-undo-btn";
  undoBtn.title = "撤回 (Ctrl+Z)";
  undoBtn.setAttribute("aria-label", "撤回");
  undoBtn.innerHTML = renderUiIcon("undo");
  addListener(undoBtn, "click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeColorPopover(false);
    undoLastAnnotation();
  });
  toolsSlot.appendChild(undoBtn);

  syncToolButtons();
  syncColorUi();
  syncUndoButton();

  function getMosaicSampler(): MosaicColorSampler {
    if (!mosaicSampler) {
      mosaicSampler = createMosaicColorSampler(
        host.image,
        host.getViewport(),
        doc,
        DEFAULT_MOSAIC_BLOCK_SIZE
      );
    }
    return mosaicSampler;
  }

  function syncUndoButton(): void {
    undoBtn.disabled = annotations.length === 0;
  }

  function syncToolButtons(): void {
    for (const [id, button] of toolButtons) {
      const active = activeToolId === id;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.classList.toggle("is-active", active);
    }
    if (activeToolId) {
      overlayRoot.dataset.annotationActive = "1";
      overlayRoot.dataset.annotationTool = activeToolId;
    } else {
      delete overlayRoot.dataset.annotationActive;
      delete overlayRoot.dataset.annotationTool;
    }
  }

  function syncColorUi(): void {
    colorDot.dataset.color = activeColor;
    for (const [id, button] of colorButtons) {
      const selected = id === activeColor;
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.classList.toggle("is-selected", selected);
    }
  }

  function closeColorPopover(restoreFocus: boolean): void {
    if (!colorPopoverOpen) {
      return;
    }
    colorPopoverOpen = false;
    colorPopover.hidden = true;
    colorPopover.style.transform = "";
    colorTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      colorTrigger.focus({ preventScroll: true });
    }
  }

  function positionColorPopover(): void {
    colorPopover.style.transform = "";
    const vp = host.getViewport();
    const triggerRect = colorTrigger.getBoundingClientRect();
    const popRect = colorPopover.getBoundingClientRect();
    const popWidth = popRect.width > 0 ? popRect.width : POPOVER_FALLBACK_WIDTH;
    const popHeight = popRect.height > 0 ? popRect.height : POPOVER_FALLBACK_HEIGHT;

    if (triggerRect.height > 0) {
      const spaceBelow = vp.height - triggerRect.bottom - POPOVER_GAP - POPOVER_EDGE_PADDING;
      const spaceAbove = triggerRect.top - POPOVER_GAP - POPOVER_EDGE_PADDING;
      const openAbove = spaceBelow < popHeight && spaceAbove >= spaceBelow;
      colorPopover.dataset.placement = openAbove ? "above" : "below";
    } else {
      const toolbar = colorTrigger.closest<HTMLElement>(".biliscript-screenshot-toolbar");
      colorPopover.dataset.placement = toolbar?.dataset.placement === "above" ? "above" : "below";
    }

    if (triggerRect.width > 0) {
      const idealLeft = triggerRect.left + triggerRect.width / 2 - popWidth / 2;
      const maxLeft = Math.max(POPOVER_EDGE_PADDING, vp.width - popWidth - POPOVER_EDGE_PADDING);
      const clampedLeft = Math.min(Math.max(POPOVER_EDGE_PADDING, idealLeft), maxLeft);
      const shift = Math.round(clampedLeft - idealLeft);
      if (shift !== 0) {
        colorPopover.style.transform = `translateX(calc(-50% + ${shift}px))`;
      }
    }
  }

  function openColorPopover(): void {
    colorPopoverOpen = true;
    colorPopover.hidden = false;
    colorTrigger.setAttribute("aria-expanded", "true");
    positionColorPopover();
  }

  function setActiveToolId(nextToolId: AnnotationToolId | null): void {
    closeColorPopover(false);
    if (activeToolId === nextToolId) {
      return;
    }
    activeDraft = null;
    activeToolId = nextToolId;
    syncToolButtons();
    if (nextToolId !== TEXT_TOOL_ID) {
      textEditor.commit();
    }
    redrawPreviewCanvas();
  }

  function setColor(nextColor: AnnotationColorId): void {
    activeColor = nextColor;
    syncColorUi();
    closeColorPopover(false);
    textEditor.setColor(nextColor);
  }

  function pushAnnotation(item: AnnotationItem): void {
    annotations = [...annotations, item];
    syncUndoButton();
    redrawPreviewCanvas();
  }

  function undoLastAnnotation(): void {
    if (activeDraft) {
      activeDraft = null;
      redrawPreviewCanvas();
      return;
    }
    if (annotations.length === 0) {
      return;
    }
    annotations = annotations.slice(0, -1);
    syncUndoButton();
    redrawPreviewCanvas();
  }

  function redrawPreviewCanvas(): void {
    const selection = host.getSelection();
    if (!selection || selection.width < 1 || selection.height < 1) {
      return;
    }
    const stageLeft = Math.round(selection.x);
    const stageTop = Math.round(selection.y);
    const stageWidth = Math.max(1, Math.round(selection.width));
    const stageHeight = Math.max(1, Math.round(selection.height));
    const dpr = Math.max(1, win.devicePixelRatio || 1);
    const targetWidth = Math.max(1, Math.round(stageWidth * dpr));
    const targetHeight = Math.max(1, Math.round(stageHeight * dpr));

    if (previewCanvas.width !== targetWidth) {
      previewCanvas.width = targetWidth;
    }
    if (previewCanvas.height !== targetHeight) {
      previewCanvas.height = targetHeight;
    }

    const canvasCtx = previewCanvas.getContext("2d");
    if (!canvasCtx) {
      return;
    }
    canvasCtx.clearRect(0, 0, targetWidth, targetHeight);
    const draftItem = activeDraft ? toPreviewAnnotation(activeDraft) : null;
    if (annotations.length === 0 && !draftItem) {
      return;
    }
    renderAnnotationList(
      canvasCtx,
      annotations,
      {
        originX: stageLeft,
        originY: stageTop,
        scaleX: targetWidth / stageWidth,
        scaleY: targetHeight / stageHeight
      },
      getMosaicSampler(),
      draftItem
    );
  }

  function handlePointerDown(event: PointerEvent): void {
    const target = isElementNode(event.target) ? event.target : null;
    if (colorPopoverOpen && (!target || !colorWrap.contains(target))) {
      closeColorPopover(false);
    }
    if (event.button !== 0) {
      return;
    }
    if (
      target?.closest(`.${TEXT_EDITOR_CLASS}`) ||
      target?.closest(".biliscript-screenshot-color-wrap") ||
      target?.closest("[data-handle]")
    ) {
      return;
    }
    if (target?.closest(".biliscript-screenshot-toolbar")) {
      textEditor.commit();
      return;
    }

    const selection = host.getSelection();
    const viewport = host.getViewport();
    const point = clampPointToViewport({ x: event.clientX, y: event.clientY }, viewport);
    const insideSelection = Boolean(selection && isPointInsideRect(point, selection));

    if (activeToolId === TEXT_TOOL_ID && insideSelection) {
      event.preventDefault();
      textEditor.openAt(point);
      return;
    }
    if (activeToolId && activeToolId !== TEXT_TOOL_ID && insideSelection) {
      event.preventDefault();
      activeDraft = createDraft(activeToolId, activeColor, point, viewport);
      redrawPreviewCanvas();
      return;
    }
    if (textEditor.isOpen()) {
      event.preventDefault();
      textEditor.commit();
      overlayRoot.focus({ preventScroll: true });
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    if (!activeDraft) {
      return;
    }
    event.preventDefault();
    const viewport = host.getViewport();
    const point = clampPointToViewport({ x: event.clientX, y: event.clientY }, viewport);

    switch (activeDraft.kind) {
      case "rect":
      case "ellipse":
      case "arrow":
        activeDraft.end = point;
        break;
      case "pen":
        if (shouldAppendPenPoint(activeDraft.points, point)) {
          activeDraft.points.push(point);
        }
        break;
      case "mosaic":
        collectMosaicCellsAlongSegment(
          activeDraft.lastPoint,
          point,
          DEFAULT_MOSAIC_BRUSH_RADIUS,
          activeDraft.blockSize,
          viewport,
          activeDraft.visited,
          activeDraft.cells
        );
        activeDraft.lastPoint = point;
        break;
      default: {
        const exhaustive: never = activeDraft;
        return exhaustive;
      }
    }
    redrawPreviewCanvas();
  }

  function handlePointerUp(): void {
    if (!activeDraft) {
      return;
    }
    const candidate = toPreviewAnnotation(activeDraft);
    activeDraft = null;
    if (isMeaningfulAnnotation(candidate)) {
      annotations = [...annotations, candidate];
      syncUndoButton();
    }
    redrawPreviewCanvas();
  }

  function handleSelectionChange(selection: Rect | null): void {
    closeColorPopover(false);
    textEditor.handleSelectionChange(selection);
    redrawPreviewCanvas();
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (colorPopoverOpen && event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeColorPopover(!isOverlayTextEntryFocused(overlayRoot, doc));
      return true;
    }
    if (textEditor.handleKeyDown(event)) {
      return true;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeColorPopover(false);
      undoLastAnnotation();
      return true;
    }
    return false;
  }

  function compositeOnto(
    ctx: CanvasRenderingContext2D,
    selection: Rect,
    scaleX: number,
    scaleY: number
  ): void {
    textEditor.commit();
    if (annotations.length === 0) {
      return;
    }
    renderAnnotationList(
      ctx,
      annotations,
      { originX: selection.x, originY: selection.y, scaleX, scaleY },
      getMosaicSampler()
    );
  }

  function dispose(): void {
    textEditor.dispose();
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
    delete overlayRoot.dataset.annotationActive;
    delete overlayRoot.dataset.annotationTool;
    previewCanvas.remove();
  }

  return {
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleSelectionChange,
    handleKeyDown,
    isToolActive: () => activeToolId !== null,
    compositeOnto,
    dispose
  };
}
