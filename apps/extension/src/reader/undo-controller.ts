import { activeById, getOpenerDocument, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isHtmlElement,
  resolveNodeWindow,
  safeRemoveListener,
  scheduleMigratingFrame,
  type MigratingFrameHandle
} from "@biliscript/reader/shared/cross-doc";
import { logWarn } from "@biliscript/core/shared/logging";
import { isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";
import {
  UNDO_CAPSULE_DEFAULT_BOTTOM_PX,
  createUndoCapsuleController,
  getPanelUndoController,
  registerPanelUndoController,
  type UndoAction,
  type UndoCapsuleController,
  type UndoInvalidateMatcher
} from "@biliscript/reader/ui/undo-capsule";
import { registerDetachedDocumentCleanup } from "./window/detached.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { isReaderViewOpen } from "@biliscript/reader/state/page-state";

const MODAL_SEL = '[data-panel-modal-host="1"]:not([data-biliscript-closing="1"]),.confirm-dialog-host,dialog[open]';
const LAYOUT_ATTRS = ["hidden", "class", "data-biliscript-reader-follow", "data-biliscript-reader-ready", "data-biliscript-closing"];

let mountedView: HTMLElement | null = null;
let ctrl: UndoCapsuleController | null = null;
let stopHost: (() => void) | null = null;
let stopDetached: (() => void) | null = null;
let mutObs: MutationObserver | null = null;
let resObs: ResizeObserver | null = null;
let resWin: Window | null = null;
let frame: MigratingFrameHandle | null = null;

const q = (r: ParentNode, s: string) => r.querySelector<HTMLElement>(s);

function isVis(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.hidden || el.getAttribute("data-biliscript-closing") === "1") return false;
  try {
    const s = resolveNodeWindow(el)?.getComputedStyle?.(el);
    return !s || (s.display !== "none" && s.visibility !== "hidden");
  } catch {
    return true;
  }
}

function collectObstructors(view: HTMLElement): HTMLElement[] {
  if (isVis(q(view, `#${ids.readingSettingsPanel}`))) return [];
  const out: HTMLElement[] = [];
  const chat = q(view, `#${ids.readingTabBodyChat}`);
  if (chat?.classList.contains("is-active") && isVis(chat)) {
    const note = q(view, `#${ids.readingChatNoteDraftDrawer}`);
    if (isVis(note)) {
      const f = q(note, ".chat-note-draft-footer");
      if (isVis(f)) out.push(f);
    } else if (!isVis(q(view, `#${ids.readingChatHistoryPopover}`))) {
      for (const s of [".chat-footer", ".chat-scroll-bottom"]) {
        const el = q(chat, s);
        if (isVis(el)) out.push(el);
      }
    }
  }
  const sub = q(view, `#${ids.readingTabBodySubtitle}`);
  if (
    sub?.classList.contains("is-active") &&
    !sub.classList.contains("is-transcribing") &&
    isVis(sub) &&
    view.getAttribute("data-biliscript-reader-follow") === "manual"
  ) {
    const btn = q(view, `#${ids.readingFollowBtn}`);
    if (isVis(btn)) out.push(btn);
  }
  return out;
}

export function computeReaderUndoBottomOffsetPx(view: HTMLElement): number {
  const items = collectObstructors(view);
  if (!items.length) return UNDO_CAPSULE_DEFAULT_BOTTOM_PX;
  const hr = view.getBoundingClientRect();
  let req = UNDO_CAPSULE_DEFAULT_BOTTOM_PX;
  for (const el of items) {
    const r = el.getBoundingClientRect();
    if (hr.height > 0 && r.height > 0) req = Math.max(req, Math.ceil(Math.max(0, hr.bottom - r.top) + 12));
    else if (el.offsetHeight > 0) req = Math.max(req, Math.ceil(el.offsetHeight + 28));
  }
  return hr.height > 0
    ? Math.min(req, Math.max(UNDO_CAPSULE_DEFAULT_BOTTOM_PX, Math.floor(hr.height * 0.6)))
    : req;
}

export const canTriggerReaderUndoShortcut = (view: HTMLElement): boolean =>
  view.isConnected &&
  !view.hidden &&
  !view.inert &&
  (isReaderViewOpen() || view.classList.contains("open")) &&
  !view.classList.contains("closing") &&
  !isConfirmDialogOpen() &&
  !view.querySelector(MODAL_SEL);

const unbindResize = (doc?: Document | null) => {
  if (!resWin || (doc && resWin !== doc.defaultView)) return;
  safeRemoveListener(resWin, "resize", scheduleSync);
  resWin = null;
};

const refreshResize = () => {
  if (!resObs || !mountedView) return;
  resObs.disconnect();
  try {
    resObs.observe(mountedView);
    for (const el of collectObstructors(mountedView)) resObs.observe(el);
  } catch {
  }
};

function scheduleSync(): void {
  if (!ctrl?.isActive() || !mountedView || frame) return;
  frame = scheduleMigratingFrame(
    () => {
      frame = null;
      if (!ctrl?.isActive()) return;
      ctrl.updateBottomOffset();
      refreshResize();
    },
    { targetNode: mountedView, preferredWin: resolveNodeWindow(mountedView) }
  );
}

function stopObs(): void {
  frame?.cancel();
  frame = null;
  mutObs?.disconnect();
  mutObs = null;
  resObs?.disconnect();
  resObs = null;
  unbindResize();
}

function startObs(view: HTMLElement): void {
  stopObs();
  const win = resolveNodeWindow(view);
  if (win && typeof win.addEventListener === "function") {
    resWin = win;
    resWin.addEventListener("resize", scheduleSync, { passive: true });
  }
  if (typeof MutationObserver === "function") {
    mutObs = new MutationObserver(scheduleSync);
    try {
      mutObs.observe(view, { attributes: true, attributeFilter: LAYOUT_ATTRS, subtree: true });
    } catch {
    }
  }
  if (typeof ResizeObserver === "function") {
    resObs = new ResizeObserver(scheduleSync);
    refreshResize();
  }
}

function dispose(): void {
  stopObs();
  if (ctrl) {
    if (getPanelUndoController() === ctrl) registerPanelUndoController(null);
    ctrl.destroy();
    ctrl = null;
  }
  mountedView = null;
}

export function ensureReaderUndoCapsule(view?: HTMLElement | null): UndoCapsuleController | null {
  const host = isHtmlElement(view)
    ? view
    : activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView);
  if (!host) return null;
  stopHost ??= onActiveHostChange(syncReaderUndoCapsuleHost);
  stopDetached ??= registerDetachedDocumentCleanup((doc) => {
    ctrl?.detachDocumentListeners(doc);
    unbindResize(doc);
  });
  if (ctrl && mountedView === host) {
    ctrl.syncHostDocument();
    return ctrl;
  }
  if (ctrl) dispose();
  mountedView = host;
  ctrl = createUndoCapsuleController({
    mountHost: host,
    computeBottomOffsetPx: computeReaderUndoBottomOffsetPx,
    canTriggerShortcut: canTriggerReaderUndoShortcut,
    onUndoError: (err, act) => logWarn(`[BILISCRIPT] undo failed (${act.kind ?? "custom"})`, err),
    onActiveChange: (active) => {
      if (active && mountedView) startObs(mountedView);
      else stopObs();
    }
  });
  registerPanelUndoController(ctrl);
  return ctrl;
}

export const getReaderUndoCapsule = (): UndoCapsuleController | null => ctrl;

export function pushReaderUndoAction(action: UndoAction): boolean {
  const active = ensureReaderUndoCapsule();
  if (!active) return false;
  active.push(action);
  return true;
}

export const invalidateReaderUndoAction = (matcher?: UndoInvalidateMatcher): boolean =>
  ctrl ? ctrl.invalidate(matcher) : false;

export const dismissReaderUndoCapsule = (): void => {
  ctrl?.dismiss();
};

export const clearReaderUndoCapsule = (): void => {
  stopObs();
  ctrl?.clear();
};

export function syncReaderUndoCapsuleHost(): void {
  if (!ctrl || !mountedView) return;
  ctrl.syncHostDocument();
  if (ctrl.isActive()) {
    startObs(mountedView);
    ctrl.updateBottomOffset();
  }
}

export function syncReaderUndoCapsuleLayout(): void {
  const active = ensureReaderUndoCapsule();
  if (active?.isActive()) {
    active.updateBottomOffset();
    refreshResize();
  }
}

export function resetReaderUndoControllerForTests(): void {
  dispose();
  stopHost?.();
  stopHost = null;
  stopDetached?.();
  stopDetached = null;
}
