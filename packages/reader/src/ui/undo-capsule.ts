import {
  isEditableTarget,
  isElementNode,
  isHtmlElement,
  isNode,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  scheduleMigratingFrame,
  type MigratingFrameHandle
} from "../shared/cross-doc.js";
import { renderUiIcon } from "./icon-registry.js";
import { isPanelResizing, prefersReducedMotion } from "./spring-motion.js";

export const UNDO_CAPSULE_DURATION_MS = 6000;
export const UNDO_CAPSULE_EXIT_DURATION_MS = 320;
export const UNDO_CAPSULE_BOTTOM_OFFSET_VAR = "--biliscript-undo-bottom-offset";
export const UNDO_CAPSULE_DEFAULT_BOTTOM_PX = 16;

export type UndoActionKind =
  | "chat-session"
  | "subtitle-highlight"
  | "note-draft"
  | "slash-skill"
  | "custom";

export type UndoFinalizeReason =
  | "timeout"
  | "preempted"
  | "invalidated"
  | "dismissed"
  | "destroyed";

export interface UndoAction {
  readonly label: string;
  readonly undoLabel?: string;
  readonly kind?: UndoActionKind;
  readonly scopeKey?: string;
  readonly videoKey?: string;
  readonly targetKey?: string;
  readonly durationMs?: number;
  readonly onUndo: () => void | Promise<void>;
  readonly onFinalize?: (reason: UndoFinalizeReason) => void;
}

export type UndoActionPredicate = (action: UndoAction) => boolean;

export interface UndoInvalidateFilter {
  readonly kind?: UndoActionKind;
  readonly scopeKey?: string;
  readonly videoKey?: string;
  readonly targetKey?: string;
}

export type UndoInvalidateMatcher = UndoActionPredicate | UndoInvalidateFilter;

export interface UndoCapsuleControllerOptions {
  readonly mountHost: HTMLElement;
  readonly defaultDurationMs?: number;
  readonly computeBottomOffsetPx?: (mountHost: HTMLElement) => number;
  readonly canTriggerShortcut?: (mountHost: HTMLElement, event: KeyboardEvent) => boolean;
  readonly onUndoError?: (error: unknown, action: UndoAction) => void;
  readonly onActiveChange?: (active: boolean) => void;
}

export interface UndoCapsuleController {
  readonly element: HTMLElement;
  push(action: UndoAction): void;
  invalidate(matcher?: UndoInvalidateMatcher): boolean;
  dismiss(): void;
  clear(): void;
  triggerUndo(): Promise<boolean>;
  isActive(): boolean;
  getActiveAction(): UndoAction | null;
  getRemainingMs(): number;
  isPaused(): boolean;
  updateBottomOffset(offsetPx?: number): number;
  syncHostDocument(): void;
  detachDocumentListeners(targetDoc?: Document | null): void;
  destroy(): void;
}

const EDITABLE_SEL =
  'input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';

const clampInt = (v: number | undefined, min: number, fb: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.round(v)) : fb;

function safeContains(container: Node, target: unknown): boolean {
  if (!isNode(target)) return false;
  try {
    return container.contains(target);
  } catch {
    return false;
  }
}

export function isUndoEditableTarget(value: unknown): boolean {
  if (!value) return false;
  if (isEditableTarget(value)) return true;
  if (isHtmlElement(value)) {
    return value.tagName.toLowerCase() === "select" || Boolean(value.closest?.(EDITABLE_SEL));
  }
  return isNode(value) && isElementNode(value.parentElement) && isUndoEditableTarget(value.parentElement);
}

function matchesMatcher(action: UndoAction, matcher?: UndoInvalidateMatcher): boolean {
  if (!matcher) return true;
  if (typeof matcher === "function") return Boolean(matcher(action));
  return (
    (matcher.kind === undefined || action.kind === matcher.kind) &&
    (matcher.scopeKey === undefined || action.scopeKey === matcher.scopeKey) &&
    (matcher.videoKey === undefined || action.videoKey === matcher.videoKey) &&
    (matcher.targetKey === undefined || action.targetKey === matcher.targetKey)
  );
}

export function createUndoCapsuleController(
  options: UndoCapsuleControllerOptions
): UndoCapsuleController {
  const { mountHost } = options;
  const fallbackMs = clampInt(options.defaultDurationMs, 100, UNDO_CAPSULE_DURATION_MS);
  const capsule = resolveNodeDocument(mountHost).createElement("div");
  const ds = capsule.dataset;
  capsule.className = "biliscript-undo-capsule";
  ds.state = "hidden";
  ds.cd = "a";
  capsule.hidden = true;
  capsule.innerHTML =
    `<span class="bs-undo-msg" role="status" aria-live="polite" aria-atomic="true"></span>` +
    `<button type="button" class="bs-undo-btn">` +
    `<span class="bs-undo-ico" aria-hidden="true">${renderUiIcon("undo", { size: 14 })}</span>` +
    `<span>撤销</span></button>` +
    `<span class="bs-undo-bar" aria-hidden="true"><span class="bs-undo-fill"></span></span>`;

  const statusEl = capsule.querySelector<HTMLElement>(".bs-undo-msg");
  const actionBtn = capsule.querySelector<HTMLButtonElement>(".bs-undo-btn");
  const actionLabelEl = actionBtn?.lastElementChild ?? null;

  let active: UndoAction | null = null;
  let slotId = 0;
  let inFlight = false;
  let destroyed = false;
  let durationMs = fallbackMs;
  let remainingMs = 0;
  let startedAt = 0;
  let hovered = false;
  let focusIn = false;
  let paused = false;
  let cycle: "a" | "b" = "a";
  let offsetPx = UNDO_CAPSULE_DEFAULT_BOTTOM_PX;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let enterFrame: MigratingFrameHandle | null = null;
  let exitListener: ((e: Event) => void) | null = null;
  let keydownDoc: Document | null = null;
  let reportedActive = false;

  const isInstant = () => prefersReducedMotion(capsule) || isPanelResizing(capsule);

  const notifyActive = (next: boolean) => {
    if (reportedActive === next) return;
    reportedActive = next;
    try {
      options.onActiveChange?.(next);
    } catch {
    }
  };

  const stopTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const stopExit = () => {
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    if (exitListener) {
      safeRemoveListener(capsule, "transitionend", exitListener);
      exitListener = null;
    }
  };

  const finalize = (action: UndoAction, reason: UndoFinalizeReason) => {
    try {
      action.onFinalize?.(reason);
    } catch {
    }
  };

  const liveRemaining = () =>
    !active ? 0 : paused ? Math.max(0, remainingMs) : Math.max(0, remainingMs - Math.max(0, Date.now() - startedAt));

  const setProgress = (total: number, elapsed: number) => {
    cycle = cycle === "a" ? "b" : "a";
    ds.cd = cycle;
    capsule.style.setProperty("--u-d", `${total}ms`);
    capsule.style.setProperty("--u-o", `-${Math.max(0, Math.min(total, Math.round(elapsed)))}ms`);
  };

  const finishExit = () => {
    stopExit();
    if (active !== null || ds.state !== "exiting") return;
    capsule.hidden = true;
    ds.state = "hidden";
    delete ds.paused;
  };

  const hideCapsule = (immediate: boolean) => {
    enterFrame?.cancel();
    enterFrame = null;
    stopExit();
    const focused = resolveNodeDocument(capsule).activeElement;
    if (safeContains(capsule, focused) && isHtmlElement(focused)) focused.blur();
    hovered = focusIn = paused = false;
    delete ds.paused;
    if (immediate || capsule.hidden || ds.state === "hidden" || isInstant()) {
      capsule.hidden = true;
      ds.state = "hidden";
      return;
    }
    ds.state = "exiting";
    exitListener = (e: Event) => {
      if (e.target === capsule) finishExit();
    };
    capsule.addEventListener("transitionend", exitListener);
    exitTimer = setTimeout(finishExit, UNDO_CAPSULE_EXIT_DURATION_MS + 40);
  };

  const settleClear = (reason: UndoFinalizeReason, immediate: boolean) => {
    stopTimer();
    slotId += 1;
    const target = active;
    active = null;
    remainingMs = 0;
    inFlight = false;
    actionBtn?.removeAttribute("aria-busy");
    notifyActive(false);
    hideCapsule(immediate);
    if (target) finalize(target, reason);
  };

  const armCountdown = (id: number, delay: number) => {
    stopTimer();
    startedAt = Date.now();
    timer = setTimeout(() => {
      timer = null;
      if (!destroyed && slotId === id && active && !inFlight && !paused) settleClear("timeout", false);
    }, Math.max(1, Math.round(delay)));
  };

  const syncPause = () => {
    if (destroyed || !active || inFlight) return;
    const next = hovered || focusIn;
    if (next === paused) return;
    paused = next;
    if (next) {
      remainingMs = Math.max(1, remainingMs - Math.max(0, Date.now() - startedAt));
      stopTimer();
      ds.paused = "1";
    } else {
      delete ds.paused;
      armCountdown(slotId, remainingMs);
    }
  };

  const updateBottomOffset = (overridePx?: number): number => {
    if (destroyed) return offsetPx;
    const raw = overridePx ?? options.computeBottomOffsetPx?.(mountHost);
    offsetPx = clampInt(raw, UNDO_CAPSULE_DEFAULT_BOTTOM_PX, UNDO_CAPSULE_DEFAULT_BOTTOM_PX);
    capsule.style.setProperty(UNDO_CAPSULE_BOTTOM_OFFSET_VAR, `${offsetPx}px`);
    return offsetPx;
  };

  const ensureMounted = () => {
    if (capsule.parentNode === mountHost) return;
    const doc = resolveNodeDocument(mountHost);
    if (capsule.ownerDocument !== doc) {
      try {
        doc.adoptNode?.(capsule);
      } catch {
      }
    }
    if (!safeContains(mountHost, capsule)) mountHost.appendChild(capsule);
  };

  const onHover = (next: boolean) => () => {
    if (!destroyed && active) {
      hovered = next;
      syncPause();
    }
  };
  const onEnter = onHover(true);
  const onLeave = onHover(false);
  const onFocusIn = () => {
    if (!destroyed && active) {
      focusIn = true;
      syncPause();
    }
  };
  const onFocusOut = (e: FocusEvent) => {
    if (!destroyed && active && !safeContains(capsule, e.relatedTarget)) {
      focusIn = false;
      syncPause();
    }
  };
  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void triggerUndo();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (
      destroyed ||
      !active ||
      inFlight ||
      e.defaultPrevented ||
      e.altKey ||
      e.shiftKey ||
      (!e.ctrlKey && !e.metaKey) ||
      e.key.toLowerCase() !== "z"
    ) {
      return;
    }
    const doc = resolveNodeDocument(mountHost);
    if (isUndoEditableTarget(e.target) || isUndoEditableTarget(doc.activeElement)) return;
    if (options.canTriggerShortcut && !options.canTriggerShortcut(mountHost, e)) return;
    e.preventDefault();
    e.stopPropagation();
    void triggerUndo();
  };

  const detachDocumentListeners = (targetDoc?: Document | null) => {
    if (!keydownDoc || (targetDoc && keydownDoc !== targetDoc)) return;
    safeRemoveListener(keydownDoc, "keydown", onKeyDown);
    keydownDoc = null;
  };

  const bindKeydown = () => {
    if (destroyed) return;
    const doc = resolveNodeDocument(mountHost);
    if (keydownDoc === doc) return;
    detachDocumentListeners();
    keydownDoc = doc;
    keydownDoc.addEventListener("keydown", onKeyDown);
  };

  const syncHostDocument = () => {
    if (destroyed) return;
    bindKeydown();
    if (!active) return;
    setProgress(durationMs, durationMs - liveRemaining());
    if (paused) ds.paused = "1";
    else delete ds.paused;
    updateBottomOffset();
  };

  const push = (action: UndoAction) => {
    if (destroyed) {
      finalize(action, "destroyed");
      return;
    }
    ensureMounted();
    bindKeydown();
    enterFrame?.cancel();
    enterFrame = null;
    stopExit();
    stopTimer();
    if (active) {
      const prev = active;
      active = null;
      finalize(prev, "preempted");
    }

    const wasClosed = capsule.hidden || ds.state === "hidden" || ds.state === "exiting";
    const id = ++slotId;
    active = action;
    inFlight = false;
    durationMs = clampInt(action.durationMs, 100, fallbackMs);
    remainingMs = durationMs;

    if (statusEl) statusEl.textContent = action.label;
    if (actionLabelEl) actionLabelEl.textContent = action.undoLabel?.trim() || "撤销";
    if (actionBtn) {
      actionBtn.disabled = false;
      actionBtn.removeAttribute("aria-busy");
    }
    updateBottomOffset();
    setProgress(durationMs, 0);

    focusIn = safeContains(capsule, resolveNodeDocument(capsule).activeElement);
    if (wasClosed) {
      hovered = false;
      capsule.hidden = false;
      if (isInstant()) {
        ds.state = "open";
      } else {
        ds.state = "entering";
        enterFrame = scheduleMigratingFrame(
          () => {
            enterFrame = null;
            if (!destroyed && slotId === id && active) ds.state = "open";
          },
          { targetNode: capsule, preferredWin: resolveNodeWindow(capsule) }
        );
      }
    } else if (ds.state !== "open" && ds.state !== "entering") {
      ds.state = "open";
    }

    paused = hovered || focusIn;
    if (paused) ds.paused = "1";
    else {
      delete ds.paused;
      armCountdown(id, remainingMs);
    }
    notifyActive(true);
  };

  const triggerUndo = async (): Promise<boolean> => {
    if (destroyed || !active || inFlight) return false;
    const action = active;
    const id = slotId;
    inFlight = true;
    stopTimer();
    ds.paused = "1";
    if (actionBtn) {
      actionBtn.disabled = true;
      actionBtn.setAttribute("aria-busy", "true");
    }
    try {
      await action.onUndo();
      if (destroyed || slotId !== id) {
        return true;
      }
      inFlight = false;
      active = null;
      remainingMs = 0;
      actionBtn?.removeAttribute("aria-busy");
      notifyActive(false);
      hideCapsule(false);
      return true;
    } catch (error) {
      options.onUndoError?.(error, action);
      if (destroyed || slotId !== id || active !== action) {
        return false;
      }
      inFlight = false;
      if (statusEl) {
        statusEl.textContent = "撤销失败，请重试";
      }
      if (actionLabelEl) {
        actionLabelEl.textContent = "重试";
      }
      if (actionBtn) {
        actionBtn.disabled = false;
        actionBtn.removeAttribute("aria-busy");
      }
      remainingMs = durationMs;
      setProgress(durationMs, 0);
      paused = hovered || focusIn;
      if (paused) {
        ds.paused = "1";
      } else {
        delete ds.paused;
        armCountdown(id, remainingMs);
      }
      return false;
    }
  };

  const events: ReadonlyArray<readonly [string, EventListener]> = [
    ["pointerenter", onEnter],
    ["pointerleave", onLeave],
    ["focusin", onFocusIn]
  ];
  for (const [t, fn] of events) capsule.addEventListener(t, fn);
  capsule.addEventListener("focusout", onFocusOut);
  actionBtn?.addEventListener("click", onClick);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    settleClear("destroyed", true);
    detachDocumentListeners();
    for (const [t, fn] of events) safeRemoveListener(capsule, t, fn);
    safeRemoveListener(capsule, "focusout", onFocusOut);
    safeRemoveListener(actionBtn, "click", onClick);
    capsule.remove();
  };

  ensureMounted();
  updateBottomOffset();
  bindKeydown();

  return {
    element: capsule,
    push,
    invalidate: (m) => {
      if (destroyed || !active || !matchesMatcher(active, m)) return false;
      settleClear("invalidated", false);
      return true;
    },
    dismiss: () => {
      if (!destroyed && active) settleClear("dismissed", false);
    },
    clear: () => settleClear("dismissed", true),
    triggerUndo,
    isActive: () => !destroyed && active !== null,
    getActiveAction: () => (destroyed ? null : active),
    getRemainingMs: () => (destroyed ? 0 : liveRemaining()),
    isPaused: () => !destroyed && active !== null && paused,
    updateBottomOffset,
    syncHostDocument,
    detachDocumentListeners,
    destroy
  };
}

let panelController: UndoCapsuleController | null = null;

export const registerPanelUndoController = (c: UndoCapsuleController | null): void => {
  panelController = c;
};
export const getPanelUndoController = (): UndoCapsuleController | null => panelController;
export const pushPanelUndoAction = (action: UndoAction): boolean => {
  if (!panelController) return false;
  panelController.push(action);
  return true;
};
export const invalidatePanelUndoAction = (matcher?: UndoInvalidateMatcher): boolean =>
  panelController ? panelController.invalidate(matcher) : false;
