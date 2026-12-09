import { isElementNode } from "../shared/cross-doc.js";
import { renderUiIcon, type UiIconName } from "../ui/icon-registry.js";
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
  isAnnotationDrawToolId,
  resolveAnnotationStrokeColor,
  type AnnotationColorId,
  type AnnotationDrawToolId,
  type AnnotationItem,
  type MosaicCell,
  type ScreenshotAnnotationExtensionOptions,
  type ScreenshotAnnotationSubToolHost
} from "./annotation-types.js";
import {
  collectMosaicCellsAlongSegment,
  createMosaicColorSampler,
  type MosaicColorSampler
} from "./mosaic.js";
import type {
  Point,
  Rect,
  ScreenshotCompositeContext,
  ScreenshotOverlayExtension,
  ScreenshotOverlayExtensionContext,
  ViewportSize
} from "./types.js";

interface DrawToolDefinition {
  readonly id: AnnotationDrawToolId;
  readonly label: string;
  readonly icon: UiIconName;
}

const DRAW_TOOL_DEFINITIONS: readonly DrawToolDefinition[] = [
  { id: "rect", label: "矩形", icon: "annotateRect" },
  { id: "ellipse", label: "椭圆", icon: "annotateEllipse" },
  { id: "arrow", label: "箭头", icon: "annotateArrow" },
  { id: "pen", label: "画笔", icon: "pencil" },
  { id: "mosaic", label: "马赛克", icon: "annotateMosaic" }
] as const;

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

function clampPointToViewport(point: Point, viewport: ViewportSize): Point {
  return {
    x: Math.min(Math.max(0, point.x), Math.max(1, viewport.width)),
    y: Math.min(Math.max(0, point.y), Math.max(1, viewport.height))
  };
}

function isPointInsideRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function toPreviewAnnotation(draft: ActiveDrawDraft): AnnotationItem {
  switch (draft.kind) {
    case "rect":
      return {
        kind: "rect",
        color: draft.color,
        start: draft.start,
        end: draft.end,
        strokeWidth: draft.strokeWidth
      };
    case "ellipse":
      return {
        kind: "ellipse",
        color: draft.color,
        start: draft.start,
        end: draft.end,
        strokeWidth: draft.strokeWidth
      };
    case "arrow":
      return {
        kind: "arrow",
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

export function createScreenshotAnnotationExtension(
  options: ScreenshotAnnotationExtensionOptions = {}
): ScreenshotOverlayExtension {
  const subTools = options.subTools ?? [];

  let ctx: ScreenshotOverlayExtensionContext | null = null;
  let previewCanvas: HTMLCanvasElement | null = null;
  let extraToolsSlot: HTMLDivElement | null = null;
  let colorWrap: HTMLDivElement | null = null;
  let colorTrigger: HTMLButtonElement | null = null;
  let colorDot: HTMLSpanElement | null = null;
  let colorPopover: HTMLDivElement | null = null;
  let undoBtn: HTMLButtonElement | null = null;

  const toolButtons = new Map<AnnotationDrawToolId, HTMLButtonElement>();
  const colorButtons = new Map<AnnotationColorId, HTMLButtonElement>();
  const cleanups: Array<() => void> = [];

  let activeToolId: string | null = null;
  let activeColor: AnnotationColorId = DEFAULT_ANNOTATION_COLOR;
  let colorPopoverOpen = false;
  let annotations: AnnotationItem[] = [];
  let activeDraft: ActiveDrawDraft | null = null;
  let mosaicSampler: MosaicColorSampler | null = null;

  function getMosaicSampler(): MosaicColorSampler | null {
    if (!ctx) {
      return null;
    }
    if (!mosaicSampler) {
      mosaicSampler = createMosaicColorSampler(
        ctx.getSourceImage(),
        ctx.getViewport(),
        ctx.doc,
        DEFAULT_MOSAIC_BLOCK_SIZE
      );
    }
    return mosaicSampler;
  }

  function syncUndoButton(): void {
    if (!undoBtn) {
      return;
    }
    undoBtn.disabled = annotations.length === 0;
  }

  function syncExtraToolsSlotVisibility(): void {
    if (!extraToolsSlot) {
      return;
    }
    extraToolsSlot.hidden = extraToolsSlot.childElementCount === 0;
  }

  function syncToolButtons(): void {
    for (const [id, button] of toolButtons) {
      const active = activeToolId === id;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.classList.toggle("is-active", active);
    }
    if (ctx) {
      if (activeToolId) {
        ctx.overlayRoot.dataset.annotationActive = "1";
        ctx.overlayRoot.dataset.annotationTool = activeToolId;
      } else {
        delete ctx.overlayRoot.dataset.annotationActive;
        delete ctx.overlayRoot.dataset.annotationTool;
      }
    }
  }

  function syncColorUi(): void {
    if (colorDot) {
      colorDot.dataset.color = activeColor;
    }
    for (const [id, button] of colorButtons) {
      const selected = id === activeColor;
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.classList.toggle("is-selected", selected);
    }
  }

  function closeColorPopover(restoreFocus = false): void {
    if (!colorPopoverOpen) {
      return;
    }
    colorPopoverOpen = false;
    if (colorPopover) {
      colorPopover.hidden = true;
      colorPopover.style.transform = "";
    }
    if (colorTrigger) {
      colorTrigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) {
        colorTrigger.focus({ preventScroll: true });
      }
    }
  }

  function positionColorPopover(): void {
    if (!ctx || !colorTrigger || !colorPopover) {
      return;
    }
    colorPopover.style.transform = "";
    const vp = ctx.getViewport();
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
    if (!colorPopover || !colorTrigger) {
      return;
    }
    colorPopoverOpen = true;
    colorPopover.hidden = false;
    colorTrigger.setAttribute("aria-expanded", "true");
    positionColorPopover();
  }

  function setActiveToolId(nextToolId: string | null): void {
    if (activeToolId === nextToolId) {
      return;
    }
    closeColorPopover(false);
    activeDraft = null;
    activeToolId = nextToolId;
    syncToolButtons();
    for (const subTool of subTools) {
      subTool.onActiveToolChange?.(activeToolId);
    }
    redrawPreviewCanvas();
  }

  function toggleDrawTool(toolId: AnnotationDrawToolId): void {
    closeColorPopover(false);
    setActiveToolId(activeToolId === toolId ? null : toolId);
  }

  function setColor(nextColor: AnnotationColorId): void {
    activeColor = nextColor;
    syncColorUi();
    closeColorPopover(false);
    for (const subTool of subTools) {
      subTool.onColorChange?.(nextColor);
    }
  }

  function pushAnnotation(item: AnnotationItem): void {
    annotations = [...annotations, item];
    syncUndoButton();
    redrawPreviewCanvas();
  }

  function undoLastAnnotation(): boolean {
    if (activeDraft) {
      activeDraft = null;
      redrawPreviewCanvas();
      return true;
    }
    if (annotations.length === 0) {
      return false;
    }
    annotations = annotations.slice(0, -1);
    syncUndoButton();
    redrawPreviewCanvas();
    return true;
  }

  function redrawPreviewCanvas(): void {
    if (!ctx || !previewCanvas) {
      return;
    }
    const selection = ctx.getSelection();
    if (!selection || selection.width < 1 || selection.height < 1) {
      return;
    }
    const stageLeft = Math.round(selection.x);
    const stageTop = Math.round(selection.y);
    const stageWidth = Math.max(1, Math.round(selection.width));
    const stageHeight = Math.max(1, Math.round(selection.height));
    const dpr = Math.max(1, ctx.win.devicePixelRatio || 1);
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
    const sampler = getMosaicSampler();
    if (!sampler) {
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
      sampler,
      draftItem
    );
  }

  function onOverlayPointerDown(event: PointerEvent): void {
    if (!ctx) {
      return;
    }
    const target = isElementNode(event.target) ? event.target : null;
    if (colorPopoverOpen && (!colorWrap || !target || !colorWrap.contains(target))) {
      closeColorPopover(false);
    }
    if (event.button !== 0) {
      return;
    }
    if (!activeToolId || !isAnnotationDrawToolId(activeToolId)) {
      return;
    }
    if (target?.closest(".biliscript-screenshot-toolbar") || target?.closest("[data-handle]")) {
      return;
    }
    const selection = ctx.getSelection();
    if (!selection) {
      return;
    }
    const viewport = ctx.getViewport();
    const start = clampPointToViewport({ x: event.clientX, y: event.clientY }, viewport);
    if (!isPointInsideRect(start, selection)) {
      return;
    }
    event.preventDefault();

    switch (activeToolId) {
      case "rect":
        activeDraft = {
          kind: "rect",
          color: activeColor,
          start,
          end: start,
          strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
        };
        break;
      case "ellipse":
        activeDraft = {
          kind: "ellipse",
          color: activeColor,
          start,
          end: start,
          strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
        };
        break;
      case "arrow":
        activeDraft = {
          kind: "arrow",
          color: activeColor,
          start,
          end: start,
          strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
        };
        break;
      case "pen":
        activeDraft = {
          kind: "pen",
          color: activeColor,
          points: [start],
          strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH
        };
        break;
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
        activeDraft = {
          kind: "mosaic",
          blockSize: DEFAULT_MOSAIC_BLOCK_SIZE,
          visited,
          cells,
          lastPoint: start
        };
        break;
      }
      default: {
        const exhaustive: never = activeToolId;
        return exhaustive;
      }
    }
    redrawPreviewCanvas();
  }

  function onWindowPointerMove(event: PointerEvent): void {
    if (!ctx || !activeDraft) {
      return;
    }
    event.preventDefault();
    const viewport = ctx.getViewport();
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

  function onWindowPointerUp(): void {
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

  function mount(extensionContext: ScreenshotOverlayExtensionContext): void {
    ctx = extensionContext;
    const { doc, win, overlayRoot, annotationStage, toolsSlot } = extensionContext;

    previewCanvas = doc.createElement("canvas");
    previewCanvas.className = "biliscript-screenshot-annotation-canvas";
    annotationStage.appendChild(previewCanvas);

    for (const def of DRAW_TOOL_DEFINITIONS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "biliscript-screenshot-action-btn biliscript-screenshot-tool-btn";
      btn.dataset.tool = def.id;
      btn.title = def.label;
      btn.setAttribute("aria-label", def.label);
      btn.setAttribute("aria-pressed", "false");
      btn.innerHTML = renderUiIcon(def.icon);
      const onClick = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopPropagation();
        toggleDrawTool(def.id);
      };
      btn.addEventListener("click", onClick);
      cleanups.push(() => btn.removeEventListener("click", onClick));
      toolButtons.set(def.id, btn);
      toolsSlot.appendChild(btn);
    }

    extraToolsSlot = doc.createElement("div");
    extraToolsSlot.className = "biliscript-screenshot-toolbar-extra-tools";
    extraToolsSlot.dataset.screenshotSlot = "extra-tools";
    extraToolsSlot.hidden = true;
    toolsSlot.appendChild(extraToolsSlot);

    const separator = doc.createElement("span");
    separator.className = "biliscript-screenshot-toolbar-sep";
    separator.setAttribute("aria-hidden", "true");
    toolsSlot.appendChild(separator);

    colorWrap = doc.createElement("div");
    colorWrap.className = "biliscript-screenshot-color-wrap";
    const onColorWrapPreserveFocus = (event: MouseEvent): void => {
      if (event.button === 0) {
        event.preventDefault();
      }
    };
    colorWrap.addEventListener("mousedown", onColorWrapPreserveFocus);
    colorWrap.addEventListener("pointerdown", onColorWrapPreserveFocus);
    cleanups.push(() => {
      colorWrap?.removeEventListener("mousedown", onColorWrapPreserveFocus);
      colorWrap?.removeEventListener("pointerdown", onColorWrapPreserveFocus);
    });

    colorTrigger = doc.createElement("button");
    colorTrigger.type = "button";
    colorTrigger.className = "biliscript-screenshot-action-btn biliscript-screenshot-color-trigger";
    colorTrigger.title = "标注颜色";
    colorTrigger.setAttribute("aria-label", "标注颜色");
    colorTrigger.setAttribute("aria-haspopup", "listbox");
    colorTrigger.setAttribute("aria-expanded", "false");

    colorDot = doc.createElement("span");
    colorDot.className = "biliscript-screenshot-color-dot";
    colorDot.dataset.color = activeColor;
    colorTrigger.appendChild(colorDot);

    const caretWrap = doc.createElement("span");
    caretWrap.className = "biliscript-screenshot-color-caret";
    caretWrap.innerHTML = renderUiIcon("chevronDown");
    colorTrigger.appendChild(caretWrap);

    const onTriggerClick = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (colorPopoverOpen) {
        closeColorPopover(false);
      } else {
        openColorPopover();
      }
    };
    colorTrigger.addEventListener("click", onTriggerClick);
    cleanups.push(() => colorTrigger?.removeEventListener("click", onTriggerClick));

    colorPopover = doc.createElement("div");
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
      optBtn.setAttribute("aria-selected", spec.id === activeColor ? "true" : "false");
      if (spec.id === activeColor) {
        optBtn.classList.add("is-selected");
      }

      const swatch = doc.createElement("span");
      swatch.className = "biliscript-screenshot-color-swatch";
      swatch.dataset.color = spec.id;
      optBtn.appendChild(swatch);

      const onOptionClick = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopPropagation();
        setColor(spec.id);
      };
      optBtn.addEventListener("click", onOptionClick);
      cleanups.push(() => optBtn.removeEventListener("click", onOptionClick));
      colorButtons.set(spec.id, optBtn);
      colorPopover.appendChild(optBtn);
    }

    colorWrap.append(colorTrigger, colorPopover);
    toolsSlot.appendChild(colorWrap);

    undoBtn = doc.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "biliscript-screenshot-action-btn biliscript-screenshot-undo-btn";
    undoBtn.title = "撤回 (Ctrl+Z)";
    undoBtn.setAttribute("aria-label", "撤回");
    undoBtn.disabled = true;
    undoBtn.innerHTML = renderUiIcon("undo");
    const onUndoClick = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      closeColorPopover(false);
      undoLastAnnotation();
    };
    undoBtn.addEventListener("click", onUndoClick);
    cleanups.push(() => undoBtn?.removeEventListener("click", onUndoClick));
    toolsSlot.appendChild(undoBtn);

    const subToolHost: ScreenshotAnnotationSubToolHost = {
      doc,
      win,
      overlayRoot,
      annotationStage,
      extraToolsSlot,
      getSelection: extensionContext.getSelection,
      getViewport: extensionContext.getViewport,
      getActiveToolId: () => activeToolId,
      setActiveToolId,
      getColor: () => activeColor,
      getStrokeColor: (color = activeColor) => resolveAnnotationStrokeColor(color),
      pushAnnotation,
      requestRedraw: redrawPreviewCanvas,
      requestLayoutSync: extensionContext.requestLayoutSync
    };

    for (const subTool of subTools) {
      subTool.mount(subToolHost);
    }
    syncExtraToolsSlotVisibility();

    overlayRoot.addEventListener("pointerdown", onOverlayPointerDown);
    win.addEventListener("pointermove", onWindowPointerMove, true);
    win.addEventListener("pointerup", onWindowPointerUp, true);
    win.addEventListener("pointercancel", onWindowPointerUp, true);
    cleanups.push(() => {
      overlayRoot.removeEventListener("pointerdown", onOverlayPointerDown);
      win.removeEventListener("pointermove", onWindowPointerMove, true);
      win.removeEventListener("pointerup", onWindowPointerUp, true);
      win.removeEventListener("pointercancel", onWindowPointerUp, true);
    });

    syncToolButtons();
    syncColorUi();
    syncUndoButton();
    extensionContext.requestLayoutSync();
  }

  function onSelectionChange(selection: Rect | null): void {
    closeColorPopover(false);
    for (const subTool of subTools) {
      subTool.onSelectionChange?.(selection);
    }
    redrawPreviewCanvas();
  }

  function isPointerLockedToAnnotation(): boolean {
    return activeToolId !== null;
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (colorPopoverOpen && event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const active = ctx?.doc.activeElement;
      const editingText = Boolean(
        active &&
          ctx?.overlayRoot.contains(active) &&
          (active.tagName === "TEXTAREA" || active.tagName === "INPUT")
      );
      closeColorPopover(!editingText);
      return true;
    }
    for (const subTool of subTools) {
      if (subTool.handleKeyDown?.(event)) {
        return true;
      }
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

  function compositeToCanvas(compositeContext: ScreenshotCompositeContext): void {
    for (const subTool of subTools) {
      subTool.onBeforeConfirm?.();
    }
    if (annotations.length === 0) {
      return;
    }
    const sampler = getMosaicSampler();
    if (!sampler) {
      return;
    }
    renderAnnotationList(
      compositeContext.ctx,
      annotations,
      {
        originX: compositeContext.selection.x,
        originY: compositeContext.selection.y,
        scaleX: compositeContext.scaleX,
        scaleY: compositeContext.scaleY
      },
      sampler
    );
  }

  function dispose(): void {
    for (const subTool of subTools) {
      try {
        subTool.dispose?.();
      } catch {
      }
    }
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
    toolButtons.clear();
    colorButtons.clear();
    activeDraft = null;
    annotations = [];
    mosaicSampler = null;
    if (ctx) {
      delete ctx.overlayRoot.dataset.annotationActive;
      delete ctx.overlayRoot.dataset.annotationTool;
    }
    previewCanvas?.remove();
    previewCanvas = null;
    extraToolsSlot = null;
    colorWrap = null;
    colorTrigger = null;
    colorDot = null;
    colorPopover = null;
    undoBtn = null;
    ctx = null;
  }

  return {
    mount,
    onSelectionChange,
    isPointerLockedToAnnotation,
    handleKeyDown,
    compositeToCanvas,
    dispose
  };
}
