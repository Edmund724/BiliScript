import { onActiveHostChange } from "../shared/active-host.js";
import {
  isElementNode,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
} from "../shared/cross-doc.js";
import {
  animateFlip,
  cancelFlipAnimation,
  captureFlipSnapshot,
  FLIP_MIN_DELTA_PX,
  formatPx,
} from "./flip-motion.js";
import {
  isPanelResizing,
  prefersReducedMotion,
  sampleSpringLinear,
  springFromResponse,
} from "./spring-motion.js";

const DRAG_HANDLE_SELECTOR = ".provider-row-drag-handle";
const ROW_SELECTOR = ".search-provider-row, .biliscript-fallback-model";
const DRAG_THRESHOLD_PX = 4;
const DRAGGING_CLASS = "search-provider-row-dragging";
const DRAG_LIFT_SCALE = 1.008;

export const ROW_REORDER_SPRING = springFromResponse(0.28, 0.82);

export interface ProviderRowDragOptions {
  onCommit: (orderedRecordIds: string[]) => void | Promise<void>;
}

interface DragSession {
  row: HTMLElement;
  pointerId: number;
  startY: number;
  latestY: number;
  originSlotTop: number;
  slotTop: number;
  appliedOffsetY: number;
  frame: number | null;
  dragging: boolean;
  originalOrder: string[];
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function ensureLiveStatusNode(listNode: HTMLElement): HTMLElement | null {
  const parent = listNode.parentElement;
  if (!parent) return null;
  const existing = parent.querySelector<HTMLElement>('[data-search-order-live="1"]');
  if (existing) return existing;
  const node = resolveCreationDocument(listNode).createElement("p");
  node.className = "biliscript-sr-only search-order-live-status";
  node.setAttribute("aria-live", "polite");
  node.setAttribute("aria-atomic", "true");
  node.dataset.searchOrderLive = "1";
  listNode.insertAdjacentElement("afterend", node);
  return node;
}

function shouldSuppressMotion(el: Element): boolean {
  return prefersReducedMotion(el) || isPanelResizing(el);
}

function readSlotTop(row: HTMLElement): number {
  const prevTransform = row.style.transform;
  if (prevTransform) {
    row.style.transform = "";
  }
  const top = row.getBoundingClientRect().top;
  if (prevTransform) {
    row.style.transform = prevTransform;
  }
  return top;
}

function applyDraggedTransform(current: DragSession): void {
  const offsetY = current.latestY - current.startY - (current.slotTop - current.originSlotTop);
  current.appliedOffsetY = offsetY;
  if (shouldSuppressMotion(current.row)) {
    current.row.style.transform = "";
    return;
  }
  current.row.style.transform = `translate3d(0px, ${formatPx(offsetY)}, 0) scale(${DRAG_LIFT_SCALE})`;
}

function settleDraggedRow(row: HTMLElement, fromOffsetY: number): void {
  if (shouldSuppressMotion(row) || typeof row.animate !== "function") {
    return;
  }
  if (Math.abs(fromOffsetY) < FLIP_MIN_DELTA_PX) {
    return;
  }
  const sample = sampleSpringLinear(ROW_REORDER_SPRING);
  try {
    row.animate(
      [
        { transform: `translate3d(0px, ${formatPx(fromOffsetY)}, 0) scale(${DRAG_LIFT_SCALE})` },
        { transform: "translate3d(0px, 0px, 0) scale(1)" }
      ],
      {
        duration: sample.durationMs,
        easing: sample.easing,
        fill: "none"
      }
    );
  } catch {}
}

export function wireProviderRowDrag(listNode: HTMLElement, { onCommit }: ProviderRowDragOptions): () => void {
  let session: DragSession | null = null;
  let boundDragDoc: Document | null = null;
  let boundDragWin: Window | null = null;
  let stopHostWatch: (() => void) | null = null;

  const recordRows = (): HTMLElement[] =>
    Array.from(listNode.querySelectorAll<HTMLElement>(ROW_SELECTOR)).filter(
      (row) => row.querySelector(DRAG_HANDLE_SELECTOR) !== null
    );
  const recordIds = (): string[] => recordRows().map((row) => row.dataset.providerId || "");

  const commitOrder = (ids: string[]): void => {
    try {
      const pending: unknown = onCommit(ids);
      if (pending && (typeof pending === "object" || typeof pending === "function") && "catch" in pending && typeof pending.catch === "function") {
        void Promise.resolve(pending).catch(() => {});
      }
    } catch {}
  };

  const restore = (ids: readonly string[], draggedRow: HTMLElement, draggedOffsetY: number): void => {
    const rows = recordRows();
    const others = rows.filter((row) => row !== draggedRow);
    const byId = new Map(rows.map((row) => [row.dataset.providerId || "", row]));
    const oldSlotTop = readSlotTop(draggedRow);
    const snapshot = captureFlipSnapshot(others);
    ids.forEach((id) => {
      const row = byId.get(id);
      if (row) listNode.appendChild(row);
    });
    const nextSlotTop = readSlotTop(draggedRow);
    snapshot.play({ spring: ROW_REORDER_SPRING, axis: "y" });
    settleDraggedRow(draggedRow, draggedOffsetY + (oldSlotTop - nextSlotTop));
  };

  function detachActiveListeners(): void {
    stopHostWatch?.();
    stopHostWatch = null;
    safeRemoveListener(boundDragDoc, "keydown", onKeyDown, true);
    safeRemoveListener(boundDragWin, "pointermove", onPointerMove);
    safeRemoveListener(boundDragWin, "pointerup", onPointerUp);
    safeRemoveListener(boundDragWin, "pointercancel", onPointerCancel);
    boundDragDoc = null;
    boundDragWin = null;
  }

  function end(commit: boolean): void {
    const current = session;
    if (!current) return;
    if (current.frame !== null) {
      boundDragWin?.cancelAnimationFrame(current.frame);
      if (commit) moveTo(current, current.latestY);
    }
    session = null;
    detachActiveListeners();
    const releasedOffsetY = current.appliedOffsetY;
    current.row.classList.remove(DRAGGING_CLASS);
    current.row.style.transform = "";
    try {
      listNode.releasePointerCapture?.(current.pointerId);
    } catch {}
    if (!current.dragging) return;
    if (!commit) {
      restore(current.originalOrder, current.row, releasedOffsetY);
      return;
    }
    settleDraggedRow(current.row, releasedOffsetY);
    const ids = recordIds();
    if (sameIds(ids, current.originalOrder)) return;
    commitOrder(ids);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    end(false);
  }

  function moveTo(current: DragSession, clientY: number): void {
    const allRows = recordRows();
    const others = allRows.filter((row) => row !== current.row);
    let before: HTMLElement | null = null;
    for (const row of others) {
      const rect = row.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        before = row;
        break;
      }
    }
    const unchanged = before
      ? current.row.nextElementSibling === before
      : listNode.lastElementChild === current.row;
    if (unchanged) return;
    const snapshot = captureFlipSnapshot(others);
    if (before) {
      listNode.insertBefore(current.row, before);
    } else if (listNode.lastElementChild !== current.row) {
      listNode.appendChild(current.row);
    }
    current.slotTop = readSlotTop(current.row);
    applyDraggedTransform(current);
    snapshot.play({ spring: ROW_REORDER_SPRING, axis: "y" });
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (session || event.button !== 0) return;
    const target = event.target;
    if (!isElementNode(target)) return;
    const handle = target.closest<HTMLElement>(DRAG_HANDLE_SELECTOR);
    if (!handle || !listNode.contains(handle)) return;
    const row = handle.closest<HTMLElement>(ROW_SELECTOR);
    if (!row || row.parentElement !== listNode) return;
    session = {
      row,
      pointerId: event.pointerId,
      startY: event.clientY,
      latestY: event.clientY,
      originSlotTop: 0,
      slotTop: 0,
      appliedOffsetY: 0,
      frame: null,
      dragging: false,
      originalOrder: recordIds()
    };
    boundDragDoc = resolveNodeDocument(listNode);
    boundDragWin = resolveNodeWindow(listNode);
    boundDragDoc.addEventListener("keydown", onKeyDown, true);
    boundDragWin?.addEventListener("pointermove", onPointerMove);
    boundDragWin?.addEventListener("pointerup", onPointerUp);
    boundDragWin?.addEventListener("pointercancel", onPointerCancel);
    stopHostWatch?.();
    stopHostWatch = onActiveHostChange(() => end(false));
  };

  const onPointerMove = (event: PointerEvent): void => {
    const current = session;
    if (!current || event.pointerId !== current.pointerId) return;
    if (!current.dragging) {
      if (Math.abs(event.clientY - current.startY) < DRAG_THRESHOLD_PX) return;
      current.dragging = true;
      cancelFlipAnimation(current.row);
      current.originSlotTop = readSlotTop(current.row);
      current.slotTop = current.originSlotTop;
      try {
        listNode.setPointerCapture?.(current.pointerId);
      } catch {}
      current.row.classList.add(DRAGGING_CLASS);
    }
    current.latestY = event.clientY;
    applyDraggedTransform(current);
    if (current.frame !== null || !boundDragWin) return;
    current.frame = boundDragWin.requestAnimationFrame(() => {
      current.frame = null;
      if (session === current) moveTo(current, current.latestY);
    });
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) return;
    end(true);
  };

  const onPointerCancel = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) return;
    end(false);
  };

  const onHandleKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (listNode.classList.contains("search-chain-single-mode")) return;
    const target = event.target;
    if (!isElementNode(target)) return;
    const handle = target.closest<HTMLElement>(DRAG_HANDLE_SELECTOR);
    if (!handle || !listNode.contains(handle)) return;
    const row = handle.closest<HTMLElement>(ROW_SELECTOR);
    if (!row || row.parentElement !== listNode) return;

    const rows = recordRows();
    const index = rows.indexOf(row);
    if (index < 0) return;

    const delta = event.key === "ArrowUp" ? -1 : 1;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= rows.length) {
      event.preventDefault();
      return;
    }

    const targetRow = rows[nextIndex];
    if (!targetRow) {
      return;
    }
    event.preventDefault();
    animateFlip(
      rows,
      () => {
        if (delta < 0) {
          listNode.insertBefore(row, targetRow);
        } else {
          const afterTarget = targetRow.nextElementSibling;
          listNode.insertBefore(row, afterTarget);
        }
      },
      { spring: ROW_REORDER_SPRING, axis: "y" }
    );
    handle.focus({ preventScroll: true });
    const liveNode = ensureLiveStatusNode(listNode);
    if (liveNode) {
      const name = row.querySelector(".provider-row-name, label")?.textContent?.trim() || "当前平台";
      liveNode.textContent = `${name}已移至第 ${nextIndex + 1} 位，共 ${rows.length} 位`;
    }
    commitOrder(recordIds());
  };

  listNode.addEventListener("pointerdown", onPointerDown);
  listNode.addEventListener("keydown", onHandleKeyDown);
  return () => {
    end(false);
    listNode.removeEventListener("pointerdown", onPointerDown);
    listNode.removeEventListener("keydown", onHandleKeyDown);
  };
}
