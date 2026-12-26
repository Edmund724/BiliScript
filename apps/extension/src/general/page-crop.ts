import { computeToolbarPosition, isValidSelectionRect, normalizeDragRect } from "../screenshot/geometry.js";
import type { Point, Rect, ViewportSize } from "../screenshot/types.js";
import { isPageDocument } from "./page-body.js";

export interface PageCrop {
  rect: Rect;
  viewport: ViewportSize;
}

function selectRegion(): Promise<PageCrop | null | false> {
  if (!isPageDocument(document) || document.hidden) return Promise.resolve(false);
  return new Promise((resolve) => {
    const viewport = { width: innerWidth, height: innerHeight };
    const overlay = document.createElement("dialog");
    overlay.setAttribute("aria-label", "拖动框选截图区域，按 Enter 确认或 Esc 取消");
    Object.assign(overlay.style, {
      all: "initial", display: "block", position: "fixed", inset: "0", margin: "0",
      width: "100vw", height: "100vh", overflow: "hidden", userSelect: "none",
      touchAction: "none", cursor: "crosshair", background: "transparent"
    });
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "absolute", pointerEvents: "none", outline: "2px solid Highlight",
      boxShadow: "0 0 0 200vmax color-mix(in srgb, CanvasText 35%, transparent)"
    });
    const toolbar = document.createElement("div");
    Object.assign(toolbar.style, {
      position: "absolute", left: "8px", top: "8px", gap: "6px", display: "flex",
      padding: "6px", alignItems: "center", background: "Canvas", color: "CanvasText",
      font: "menu", border: "1px solid ButtonBorder", cursor: "default"
    });
    const label = document.createElement("span");
    label.textContent = "拖动框选截图区域";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    const accept = document.createElement("button");
    accept.type = "button";
    accept.textContent = "确认截图";
    cancel.style.all = "revert";
    accept.style.all = "revert";
    accept.hidden = true;
    toolbar.append(label, cancel, accept);
    overlay.append(box, toolbar);
    const controller = new AbortController();
    const { signal } = controller;
    let start: Point | null = null;
    let rect: Rect | null = null;
    const close = () => {
      controller.abort();
      overlay.close();
      overlay.remove();
    };
    const abort = () => {
      close();
      resolve(null);
    };
    const confirm = (event: Event) => {
      if (!event.isTrusted || !rect || start || !isValidSelectionRect(rect)) return;
      const result = { rect, viewport };
      close();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(result)));
    };
    function update(event: PointerEvent): void {
      if (!start || !event.isTrusted || !event.isPrimary) return;
      rect = normalizeDragRect(start, { x: event.clientX, y: event.clientY }, viewport);
      const { x, y, width, height } = rect;
      Object.assign(box.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
    }
    overlay.addEventListener("pointerdown", (event) => {
      if (!event.isTrusted || !event.isPrimary || event.button || (event.target instanceof Node && toolbar.contains(event.target))) return;
      event.preventDefault();
      start = { x: event.clientX, y: event.clientY };
      toolbar.style.display = "none";
      overlay.setPointerCapture(event.pointerId);
      update(event);
    });
    overlay.addEventListener("pointermove", update);
    overlay.addEventListener("pointerup", (event) => {
      if (!start || !event.isTrusted || !event.isPrimary) return;
      update(event);
      start = null;
      if (!rect) return;
      const valid = isValidSelectionRect(rect);
      accept.hidden = !valid;
      label.hidden = valid;
      toolbar.style.display = "flex";
      const pos = computeToolbarPosition(rect, toolbar.getBoundingClientRect(), viewport);
      toolbar.style.left = pos.x + "px";
      toolbar.style.top = pos.y + "px";
      if (valid) accept.focus({ preventScroll: true });
    });
    cancel.addEventListener("click", abort);
    accept.addEventListener("click", confirm);
    overlay.addEventListener("cancel", abort);
    overlay.addEventListener("pointercancel", abort);
    overlay.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter" && event.target !== cancel) {
        event.preventDefault();
        confirm(event);
      }
    });
    document.addEventListener("visibilitychange", abort, { signal });
    window.addEventListener("resize", abort, { signal });
    window.addEventListener("pagehide", abort, { signal });
    document.documentElement.append(overlay);
    try {
      overlay.showModal();
    } catch {
      close();
      resolve(false);
    }
  });
}

export default selectRegion();
