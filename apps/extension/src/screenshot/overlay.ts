import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { createAnnotationLayer } from "./annotation-layer.js";
import {
  MIN_SELECTION_SIZE,
  computeCropSourceRect,
  computeSizeLabelPosition,
  computeToolbarPosition,
  formatSelectionDimensions,
  isValidSelectionRect,
  moveSelectionRect,
  normalizeDragRect,
  resizeSelectionRect
} from "./geometry.js";
import { TEXT_EDITOR_CLASS, isOverlayTextEntryFocused } from "./text-editor.js";
import {
  RESIZE_HANDLES,
  isResizeHandle,
  type Point,
  type Rect,
  type ResizeHandle,
  type ScreenshotOverlayOptions,
  type ScreenshotOverlayResult,
  type ViewportSize
} from "./types.js";

type DragState =
  | { kind: "create"; start: Point; previousSelection: Rect | null }
  | { kind: "move"; start: Point; origin: Rect }
  | { kind: "resize"; start: Point; origin: Rect; handle: ResizeHandle };

const DEFAULT_TOOLBAR_FALLBACK_WIDTH = 96;
const DEFAULT_TOOLBAR_WITH_TOOLS_FALLBACK_WIDTH = 380;
const DEFAULT_TOOLBAR_FALLBACK_HEIGHT = 44;

function readViewportSize(win: Window, doc: Document): ViewportSize {
  const width = win.innerWidth || doc.documentElement?.clientWidth || 1;
  const height = win.innerHeight || doc.documentElement?.clientHeight || 1;
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

function exportCanvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      reject(new Error("当前环境不支持画布图片导出"));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("截图编码失败，请重试"));
      }
    }, "image/png");
  });
}

function setBoxStyle(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.width = `${Math.max(0, Math.round(width))}px`;
  el.style.height = `${Math.max(0, Math.round(height))}px`;
}

export function openScreenshotOverlay(options: ScreenshotOverlayOptions): Promise<ScreenshotOverlayResult> {
  const { doc, win, image, theme, palette, onMount } = options;

  return new Promise((resolve) => {
    let settled = false;
    let confirming = false;
    let selection: Rect | null = null;
    let drag: DragState | null = null;

    const initialViewport = readViewportSize(win, doc);
    const root = doc.createElement("div");
    root.className = "biliscript-screenshot-overlay";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "截图框选");
    root.dataset.theme = theme;
    root.dataset.palette = palette;
    root.tabIndex = -1;

    const backdropCanvas = doc.createElement("canvas");
    backdropCanvas.className = "biliscript-screenshot-backdrop";
    const naturalWidth = image.naturalWidth || image.width || initialViewport.width;
    const naturalHeight = image.naturalHeight || image.height || initialViewport.height;
    backdropCanvas.width = Math.max(1, Math.round(naturalWidth));
    backdropCanvas.height = Math.max(1, Math.round(naturalHeight));
    const backdropCtx = backdropCanvas.getContext("2d");
    if (backdropCtx) {
      backdropCtx.drawImage(image, 0, 0, backdropCanvas.width, backdropCanvas.height);
    }
    root.appendChild(backdropCanvas);

    const maskTop = doc.createElement("div");
    maskTop.className = "biliscript-screenshot-mask-band";
    const maskRight = doc.createElement("div");
    maskRight.className = "biliscript-screenshot-mask-band";
    const maskBottom = doc.createElement("div");
    maskBottom.className = "biliscript-screenshot-mask-band";
    const maskLeft = doc.createElement("div");
    maskLeft.className = "biliscript-screenshot-mask-band";
    root.append(maskTop, maskRight, maskBottom, maskLeft);

    const annotationStage = doc.createElement("div");
    annotationStage.className = "biliscript-screenshot-annotation-stage";
    annotationStage.hidden = true;
    root.appendChild(annotationStage);

    const selectionBox = doc.createElement("div");
    selectionBox.className = "biliscript-screenshot-selection";
    selectionBox.hidden = true;
    const handleEls: HTMLElement[] = [];
    for (const handle of RESIZE_HANDLES) {
      const handleEl = doc.createElement("div");
      handleEl.className = `biliscript-screenshot-handle biliscript-screenshot-handle-${handle}`;
      handleEl.dataset.handle = handle;
      handleEls.push(handleEl);
      selectionBox.appendChild(handleEl);
    }
    root.appendChild(selectionBox);

    const sizeBadge = doc.createElement("div");
    sizeBadge.className = "biliscript-screenshot-size-badge";
    sizeBadge.setAttribute("aria-live", "off");
    sizeBadge.hidden = true;
    root.appendChild(sizeBadge);

    const toolbar = doc.createElement("div");
    toolbar.className = "biliscript-screenshot-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "截图操作栏");
    toolbar.hidden = true;

    const toolsSlot = doc.createElement("div");
    toolsSlot.className = "biliscript-screenshot-toolbar-tools";
    toolsSlot.dataset.screenshotSlot = "tools";
    toolsSlot.hidden = true;

    const actionsGroup = doc.createElement("div");
    actionsGroup.className = "biliscript-screenshot-toolbar-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "biliscript-screenshot-action-btn biliscript-screenshot-cancel-btn";
    cancelBtn.title = "取消 (Esc)";
    cancelBtn.setAttribute("aria-label", "取消截图");
    cancelBtn.innerHTML = renderUiIcon("close");

    const confirmBtn = doc.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "biliscript-screenshot-action-btn biliscript-screenshot-confirm-btn";
    confirmBtn.title = "确认 (Enter)";
    confirmBtn.setAttribute("aria-label", "确认截图");
    confirmBtn.innerHTML = renderUiIcon("check");

    actionsGroup.append(cancelBtn, confirmBtn);
    toolbar.append(toolsSlot, actionsGroup);
    root.appendChild(toolbar);

    const htmlEl = doc.documentElement;
    const prevHtmlOverflow = htmlEl ? htmlEl.style.overflow : "";
    const prevBodyOverflow = doc.body ? doc.body.style.overflow : "";

    function syncVisualLayout(): void {
      const vp = readViewportSize(win, doc);
      const current = selection;
      if (!current || !isValidSelectionRect(current, 1)) {
        setBoxStyle(maskTop, 0, 0, vp.width, vp.height);
        setBoxStyle(maskRight, 0, 0, 0, 0);
        setBoxStyle(maskBottom, 0, 0, 0, 0);
        setBoxStyle(maskLeft, 0, 0, 0, 0);
        selectionBox.hidden = true;
        annotationStage.hidden = true;
        sizeBadge.hidden = true;
        toolbar.hidden = true;
        root.dataset.hasSelection = "0";
        return;
      }

      root.dataset.hasSelection = "1";
      const left = Math.round(current.x);
      const top = Math.round(current.y);
      const width = Math.round(current.width);
      const height = Math.round(current.height);
      const right = left + width;
      const bottom = top + height;

      setBoxStyle(maskTop, 0, 0, vp.width, top);
      setBoxStyle(maskBottom, 0, bottom, vp.width, Math.max(0, vp.height - bottom));
      setBoxStyle(maskLeft, 0, top, left, height);
      setBoxStyle(maskRight, right, top, Math.max(0, vp.width - right), height);

      selectionBox.hidden = false;
      setBoxStyle(selectionBox, left, top, width, height);

      annotationStage.hidden = false;
      setBoxStyle(annotationStage, left, top, width, height);

      sizeBadge.hidden = false;
      sizeBadge.textContent = formatSelectionDimensions(current);
      const badgeRect = sizeBadge.getBoundingClientRect();
      const badgePos = computeSizeLabelPosition(current, vp, {
        width: badgeRect.width > 0 ? badgeRect.width : 92,
        height: badgeRect.height > 0 ? badgeRect.height : 24
      });
      sizeBadge.style.left = `${Math.round(badgePos.x)}px`;
      sizeBadge.style.top = `${Math.round(badgePos.y)}px`;
      sizeBadge.dataset.inside = badgePos.inside ? "1" : "0";

      const showToolbar = drag === null && isValidSelectionRect(current, MIN_SELECTION_SIZE);
      toolbar.hidden = !showToolbar;
      toolsSlot.hidden = toolsSlot.childElementCount === 0;
      if (showToolbar) {
        const toolbarRect = toolbar.getBoundingClientRect();
        const fallbackWidth =
          toolsSlot.childElementCount > 0
            ? DEFAULT_TOOLBAR_WITH_TOOLS_FALLBACK_WIDTH
            : DEFAULT_TOOLBAR_FALLBACK_WIDTH;
        const toolbarPos = computeToolbarPosition(
          current,
          {
            width: toolbarRect.width > 0 ? toolbarRect.width : fallbackWidth,
            height: toolbarRect.height > 0 ? toolbarRect.height : DEFAULT_TOOLBAR_FALLBACK_HEIGHT
          },
          vp
        );
        toolbar.style.left = `${Math.round(toolbarPos.x)}px`;
        toolbar.style.top = `${Math.round(toolbarPos.y)}px`;
        toolbar.dataset.placement = toolbarPos.placement;
      }
    }

    function updateSelection(next: Rect | null): void {
      selection = next;
      syncVisualLayout();
      layer.handleSelectionChange(next);
    }

    function cleanup(): void {
      win.removeEventListener("pointermove", onPointerMove, true);
      win.removeEventListener("pointerup", onPointerUp, true);
      win.removeEventListener("pointercancel", onPointerUp, true);
      win.removeEventListener("keydown", onWindowKeyDown, true);
      win.removeEventListener("keyup", onWindowKeyBlock, true);
      win.removeEventListener("keypress", onWindowKeyBlock, true);
      win.removeEventListener("wheel", onScrollBlock, true);
      win.removeEventListener("touchmove", onScrollBlock, true);
      win.removeEventListener("resize", onWindowResize);
      root.removeEventListener("pointerdown", onRootPointerDown);
      for (const handleEl of handleEls) {
        handleEl.removeEventListener("mousedown", onHandleMouseDown);
      }
      selectionBox.removeEventListener("dblclick", onSelectionDoubleClick);
      cancelBtn.removeEventListener("click", onCancelClick);
      confirmBtn.removeEventListener("click", onConfirmClick);
      layer.dispose();
      if (htmlEl) {
        htmlEl.style.overflow = prevHtmlOverflow;
      }
      if (doc.body) {
        doc.body.style.overflow = prevBodyOverflow;
      }
      root.remove();
    }

    function finish(result: ScreenshotOverlayResult): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(result);
    }

    async function confirmSelection(): Promise<void> {
      if (settled || confirming || !selection || !isValidSelectionRect(selection, MIN_SELECTION_SIZE)) {
        return;
      }
      confirming = true;
      const lockedSelection = selection;
      const vp = readViewportSize(win, doc);
      const cropRect = computeCropSourceRect(lockedSelection, vp, {
        width: naturalWidth,
        height: naturalHeight
      });
      try {
        const exportCanvas = doc.createElement("canvas");
        exportCanvas.width = Math.max(1, Math.round(cropRect.width));
        exportCanvas.height = Math.max(1, Math.round(cropRect.height));
        const ctx = exportCanvas.getContext("2d");
        if (!ctx) {
          finish({ kind: "cancel", reason: "error" });
          return;
        }
        ctx.drawImage(
          image,
          cropRect.x,
          cropRect.y,
          cropRect.width,
          cropRect.height,
          0,
          0,
          exportCanvas.width,
          exportCanvas.height
        );
        layer.compositeOnto(
          ctx,
          lockedSelection,
          exportCanvas.width / lockedSelection.width,
          exportCanvas.height / lockedSelection.height
        );
        const blob = await exportCanvasToPngBlob(exportCanvas);
        finish({
          kind: "confirm",
          blob,
          rect: lockedSelection,
          width: exportCanvas.width,
          height: exportCanvas.height
        });
      } catch {
        finish({ kind: "cancel", reason: "error" });
      }
    }

    function onHandleMouseDown(event: MouseEvent): void {
      if (settled || confirming || event.button !== 0) {
        return;
      }
      event.preventDefault();
    }

    function onRootPointerDown(event: PointerEvent): void {
      layer.handlePointerDown(event);
      if (settled || confirming || event.button !== 0) {
        return;
      }
      const target = isElementNode(event.target) ? event.target : null;
      if (target?.closest(".biliscript-screenshot-toolbar")) {
        return;
      }
      if (target?.closest(`.${TEXT_EDITOR_CLASS}`)) {
        return;
      }
      if (event.defaultPrevented) {
        return;
      }
      const handleEl = target?.closest<HTMLElement>("[data-handle]");
      if (handleEl && selection) {
        const handleName = handleEl.dataset.handle;
        if (isResizeHandle(handleName)) {
          event.preventDefault();
          drag = {
            kind: "resize",
            start: { x: event.clientX, y: event.clientY },
            origin: { ...selection },
            handle: handleName
          };
          syncVisualLayout();
          return;
        }
      }
      if (target?.closest(".biliscript-screenshot-selection") && selection) {
        if (layer.isToolActive()) {
          return;
        }
        event.preventDefault();
        drag = {
          kind: "move",
          start: { x: event.clientX, y: event.clientY },
          origin: { ...selection }
        };
        syncVisualLayout();
        return;
      }
      if (layer.isToolActive() && target?.closest(".biliscript-screenshot-annotation-stage")) {
        return;
      }
      event.preventDefault();
      const start = { x: event.clientX, y: event.clientY };
      drag = {
        kind: "create",
        start,
        previousSelection: selection
      };
      updateSelection(normalizeDragRect(start, start, readViewportSize(win, doc)));
    }

    function onPointerMove(event: PointerEvent): void {
      layer.handlePointerMove(event);
      if (settled || !drag) {
        return;
      }
      event.preventDefault();
      const vp = readViewportSize(win, doc);
      switch (drag.kind) {
        case "create":
          updateSelection(normalizeDragRect(drag.start, { x: event.clientX, y: event.clientY }, vp));
          break;
        case "move":
          updateSelection(
            moveSelectionRect(
              drag.origin,
              event.clientX - drag.start.x,
              event.clientY - drag.start.y,
              vp
            )
          );
          break;
        case "resize":
          updateSelection(
            resizeSelectionRect(
              drag.origin,
              drag.handle,
              event.clientX - drag.start.x,
              event.clientY - drag.start.y,
              vp,
              MIN_SELECTION_SIZE
            )
          );
          break;
        default: {
          const exhaustive: never = drag;
          return exhaustive;
        }
      }
    }

    function onPointerUp(): void {
      layer.handlePointerUp();
      if (settled || !drag) {
        return;
      }
      const completedDrag = drag;
      drag = null;
      if (completedDrag.kind === "create") {
        if (!selection || !isValidSelectionRect(selection, MIN_SELECTION_SIZE)) {
          updateSelection(completedDrag.previousSelection);
          return;
        }
      }
      syncVisualLayout();
    }

    function onSelectionDoubleClick(event: MouseEvent): void {
      if (settled || confirming || layer.isToolActive()) {
        return;
      }
      const target = isElementNode(event.target) ? event.target : null;
      if (target?.closest("[data-handle]")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void confirmSelection();
    }

    function onCancelClick(event: MouseEvent): void {
      event.preventDefault();
      event.stopPropagation();
      finish({ kind: "cancel", reason: "user" });
    }

    function onConfirmClick(event: MouseEvent): void {
      event.preventDefault();
      event.stopPropagation();
      void confirmSelection();
    }

    function getFocusableElements(): HTMLElement[] {
      const candidates = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [role="option"], [tabindex]:not([tabindex="-1"])'
        )
      );
      return candidates.filter((el) => el !== root && !el.closest("[hidden]"));
    }

    function trapTabFocus(shiftKey: boolean): void {
      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        root.focus({ preventScroll: true });
        return;
      }
      const active = doc.activeElement;
      const currentIndex = active instanceof HTMLElement ? focusable.indexOf(active) : -1;
      const nextIndex = shiftKey
        ? currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1
        : currentIndex < 0 || currentIndex >= focusable.length - 1 ? 0 : currentIndex + 1;
      focusable[nextIndex]?.focus({ preventScroll: true });
    }

    function handleColorListboxKey(event: KeyboardEvent, target: Element | null): boolean {
      const listbox = target?.closest<HTMLElement>('.biliscript-screenshot-color-popover[role="listbox"]');
      if (!listbox || listbox.hidden) return false;
      const options = Array.from(
        listbox.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])')
      );
      if (options.length === 0) return false;
      const current = target?.closest<HTMLElement>('[role="option"]');
      const currentIndex = current ? options.indexOf(current) : -1;
      let nextIndex: number | null = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIndex = currentIndex <= 0 ? options.length - 1 : currentIndex - 1;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = options.length - 1;
      }
      if (nextIndex === null) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      options[nextIndex]?.focus({ preventScroll: true });
      return true;
    }

    function onWindowKeyDown(event: KeyboardEvent): void {
      if (settled) {
        return;
      }
      if (layer.handleKeyDown(event)) {
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish({ kind: "cancel", reason: "user" });
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        event.stopImmediatePropagation();
        trapTabFocus(event.shiftKey);
        return;
      }
      const target = isElementNode(event.target)
        ? event.target
        : isElementNode(doc.activeElement)
          ? doc.activeElement
          : null;
      if (handleColorListboxKey(event, target)) {
        return;
      }
      const inToolbarControl = Boolean(
        target?.closest('.biliscript-screenshot-toolbar, [role="option"]')
      );
      if (inToolbarControl && (event.key === "Enter" || event.key === " ")) {
        event.stopImmediatePropagation();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (
        event.key === "Enter" &&
        !inToolbarControl &&
        selection &&
        isValidSelectionRect(selection, MIN_SELECTION_SIZE)
      ) {
        void confirmSelection();
      }
    }

    function onWindowKeyBlock(event: KeyboardEvent): void {
      if (settled) {
        return;
      }
      if (isOverlayTextEntryFocused(root, doc, event.target)) {
        event.stopImmediatePropagation();
        return;
      }
      const target = isElementNode(event.target)
        ? event.target
        : isElementNode(doc.activeElement)
          ? doc.activeElement
          : null;
      if (
        target?.closest('.biliscript-screenshot-toolbar, [role="option"]') &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.stopImmediatePropagation();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function onScrollBlock(event: Event): void {
      if (settled) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }

    function onWindowResize(): void {
      finish({ kind: "cancel", reason: "resize" });
    }

    if (htmlEl) {
      htmlEl.style.overflow = "hidden";
    }
    if (doc.body) {
      doc.body.style.overflow = "hidden";
      doc.body.appendChild(root);
    } else if (htmlEl) {
      htmlEl.appendChild(root);
    }

    const layer = createAnnotationLayer({
      doc,
      win,
      image,
      overlayRoot: root,
      annotationStage,
      toolsSlot,
      getSelection: () => selection,
      getViewport: () => readViewportSize(win, doc)
    });

    root.addEventListener("pointerdown", onRootPointerDown);
    for (const handleEl of handleEls) {
      handleEl.addEventListener("mousedown", onHandleMouseDown);
    }
    selectionBox.addEventListener("dblclick", onSelectionDoubleClick);
    cancelBtn.addEventListener("click", onCancelClick);
    confirmBtn.addEventListener("click", onConfirmClick);
    win.addEventListener("pointermove", onPointerMove, true);
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pointercancel", onPointerUp, true);
    win.addEventListener("keydown", onWindowKeyDown, true);
    win.addEventListener("keyup", onWindowKeyBlock, true);
    win.addEventListener("keypress", onWindowKeyBlock, true);
    win.addEventListener("wheel", onScrollBlock, { passive: false, capture: true });
    win.addEventListener("touchmove", onScrollBlock, { passive: false, capture: true });
    win.addEventListener("resize", onWindowResize);

    syncVisualLayout();
    root.focus({ preventScroll: true });

    onMount?.({
      cancel: (reason = "user") => {
        finish({ kind: "cancel", reason });
      }
    });
  });
}
