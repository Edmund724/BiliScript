import { onActiveHostChange } from "../shared/active-host.js";
import {
  isElementNode,
  prefersActiveReducedMotion,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
} from "../shared/cross-doc.js";

const DRAG_HANDLE_SELECTOR = ".provider-row-drag-handle";
const ROW_SELECTOR = ".search-provider-row";
const DRAG_THRESHOLD_PX = 4;
const DRAGGING_CLASS = "search-provider-row-dragging";

export interface ProviderRowDragOptions {
  onCommit: (orderedRecordIds: string[]) => void | Promise<void>;
}

interface DragSession {
  row: HTMLElement;
  pointerId: number;
  startY: number;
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

export function wireProviderRowDrag(listNode: HTMLElement, { onCommit }: ProviderRowDragOptions): void {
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

  const activeRowAnims = new WeakMap<HTMLElement, Animation>();

  const captureRowTops = (rows: readonly HTMLElement[]): Map<HTMLElement, number> => {
    const tops = new Map<HTMLElement, number>();
    if (prefersActiveReducedMotion(listNode)) return tops;
    for (const row of rows) {
      if (typeof row.animate === "function") {
        tops.set(row, row.getBoundingClientRect().top);
      }
    }
    return tops;
  };

  const animateRowFlip = (
    rows: readonly HTMLElement[],
    beforeTops: Map<HTMLElement, number>,
    skipRow?: HTMLElement | null
  ): void => {
    if (beforeTops.size === 0 || prefersActiveReducedMotion(listNode)) return;
    for (const row of rows) {
      if (row === skipRow || typeof row.animate !== "function") continue;
      const prevTop = beforeTops.get(row);
      if (prevTop === undefined) continue;
      const dy = prevTop - row.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      try {
        activeRowAnims.get(row)?.cancel();
      } catch {}
      try {
        const anim = row.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
          { duration: 160, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }
        );
        activeRowAnims.set(row, anim);
      } catch {}
    }
  };

  const restore = (ids: readonly string[]): void => {
    const rows = recordRows();
    const beforeTops = captureRowTops(rows);
    const byId = new Map(rows.map((row) => [row.dataset.providerId || "", row]));
    ids.forEach((id) => {
      const row = byId.get(id);
      if (row) listNode.appendChild(row);
    });
    animateRowFlip(recordRows(), beforeTops);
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
    session = null;
    detachActiveListeners();
    current.row.classList.remove(DRAGGING_CLASS);
    try {
      listNode.releasePointerCapture?.(current.pointerId);
    } catch {}
    if (!current.dragging) return;
    if (!commit) {
      restore(current.originalOrder);
      return;
    }
    const ids = recordIds();
    if (sameIds(ids, current.originalOrder)) return;
    commitOrder(ids);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape") end(false);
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
    const beforeTops = captureRowTops(allRows);
    if (before) {
      listNode.insertBefore(current.row, before);
    } else if (listNode.lastElementChild !== current.row) {
      listNode.appendChild(current.row);
    }
    animateRowFlip(recordRows(), beforeTops, current.row);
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
      try {
        listNode.setPointerCapture?.(current.pointerId);
      } catch {}
      current.row.classList.add(DRAGGING_CLASS);
    }
    moveTo(current, event.clientY);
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
    const beforeTops = captureRowTops(rows);
    if (delta < 0) {
      listNode.insertBefore(row, targetRow);
    } else {
      const afterTarget = targetRow.nextElementSibling;
      listNode.insertBefore(row, afterTarget);
    }
    animateRowFlip(recordRows(), beforeTops);
    handle.focus({ preventScroll: true });
    const liveNode = ensureLiveStatusNode(listNode);
    if (liveNode) {
      const name = row.querySelector(".provider-row-name")?.textContent?.trim() || "当前平台";
      liveNode.textContent = `${name}已移至第 ${nextIndex + 1} 位，共 ${rows.length} 位`;
    }
    commitOrder(recordIds());
  };

  listNode.addEventListener("pointerdown", onPointerDown);
  listNode.addEventListener("keydown", onHandleKeyDown);
}
