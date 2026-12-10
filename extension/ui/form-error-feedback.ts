import { onActiveHostChange } from "../shared/active-host.js";
import {
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener
} from "../shared/cross-doc.js";
import {
  isPanelResizing,
  prefersReducedMotion
} from "./spring-motion.js";

export const FORM_ERROR_SHAKE_DURATION_MS = 270;
export const FORM_ERROR_SLOT_COLLAPSE_FALLBACK_MS = 240;

export const FORM_ERROR_SHAKE_KEYFRAMES: readonly Keyframe[] = Object.freeze([
  { transform: "translateX(0px)", offset: 0 },
  { transform: "translateX(-5px)", offset: 0.18 },
  { transform: "translateX(5px)", offset: 0.36 },
  { transform: "translateX(-3.5px)", offset: 0.54 },
  { transform: "translateX(3.5px)", offset: 0.72 },
  { transform: "translateX(-1.5px)", offset: 0.88 },
  { transform: "translateX(0px)", offset: 1 }
]);

export type FormErrorTone = "error" | "neutral" | "success";
export type FormErrorSlotPhase = "closed" | "open" | "collapsing";

export interface FormErrorSlotOptions {
  role?: "alert" | "status";
  ariaLive?: "assertive" | "polite";
  manageHidden?: boolean;
  toneMode?: "error" | "status";
  slotClassName?: string;
  fallbackCollapseMs?: number;
}

export interface CreateFormErrorSlotOptions extends FormErrorSlotOptions {
  id?: string;
  className?: string;
  tagName?: "p" | "span" | "div";
}

export interface FormErrorShowOptions {
  isError?: boolean;
  tone?: FormErrorTone;
}

export interface FormErrorSlotController {
  readonly slot: HTMLElement;
  readonly inner: HTMLElement;
  readonly textEl: HTMLElement;
  isOpen(): boolean;
  getPhase(): FormErrorSlotPhase;
  show(message: string, options?: FormErrorShowOptions): void;
  clear(options?: { immediate?: boolean }): void;
  syncFromDom(options?: { immediate?: boolean; isError?: boolean; tone?: FormErrorTone }): void;
  destroy(): void;
}

export interface ControlInvalidStateOptions {
  describedById?: string;
  clearMode?: "remove" | "false";
}

interface ActiveShakeHandle {
  animation: Animation | null;
  token: number;
  clearTimer: (() => void) | null;
}

const activeShakes = new WeakMap<HTMLElement, ActiveShakeHandle>();
const slotControllers = new WeakMap<HTMLElement, FormErrorSlotController>();
let shakeTokenCounter = 0;

function scheduleNodeTimeout(node: Node, callback: () => void, delayMs: number): () => void {
  const win = resolveNodeWindow(node);
  let active = true;
  let winTimer: number | null = null;
  let globalTimer: ReturnType<typeof setTimeout> | null = null;
  let timerWin: Window | null = null;

  const run = () => {
    if (!active) return;
    active = false;
    winTimer = null;
    globalTimer = null;
    timerWin = null;
    callback();
  };

  try {
    if (win && win.closed !== true && typeof win.setTimeout === "function") {
      timerWin = win;
      winTimer = win.setTimeout(run, delayMs);
    } else {
      globalTimer = setTimeout(run, delayMs);
    }
  } catch {
    timerWin = null;
    winTimer = null;
    globalTimer = setTimeout(run, delayMs);
  }

  return () => {
    if (!active) return;
    active = false;
    const w = timerWin;
    const wt = winTimer;
    const gt = globalTimer;
    timerWin = null;
    winTimer = null;
    globalTimer = null;
    if (wt !== null && w) {
      try {
        w.clearTimeout(wt);
        return;
      } catch {}
    }
    try {
      if (gt !== null) clearTimeout(gt);
      else if (wt !== null) clearTimeout(wt);
    } catch {}
  };
}

export function shouldSkipFormMotion(target?: Node | null): boolean {
  return prefersReducedMotion(target) || isPanelResizing(target);
}

export function cancelFormShake(target: HTMLElement | null | undefined): void {
  if (!target) return;
  const active = activeShakes.get(target);
  activeShakes.delete(target);
  delete target.dataset.biliscriptFormShaking;
  if (!active) return;
  active.clearTimer?.();
  if (active.animation) {
    active.animation.onfinish = null;
    active.animation.oncancel = null;
    try {
      active.animation.cancel();
    } catch {}
  }
}

export function shakeFormTarget(target: HTMLElement | null | undefined): boolean {
  if (!target || !target.isConnected || shouldSkipFormMotion(target)) {
    cancelFormShake(target);
    return false;
  }

  cancelFormShake(target);

  const token = ++shakeTokenCounter;
  target.dataset.biliscriptFormShaking = "1";

  const finalize = (): void => {
    const current = activeShakes.get(target);
    if (!current || current.token !== token) return;
    activeShakes.delete(target);
    current.clearTimer?.();
    if (current.animation) {
      current.animation.onfinish = null;
      current.animation.oncancel = null;
    }
    delete target.dataset.biliscriptFormShaking;
  };

  let animation: Animation | null = null;
  if (typeof target.animate === "function") {
    try {
      animation = target.animate([...FORM_ERROR_SHAKE_KEYFRAMES], {
        duration: FORM_ERROR_SHAKE_DURATION_MS,
        easing: "ease-out",
        iterations: 1
      });
    } catch {
      animation = null;
    }
  }

  const clearTimer = scheduleNodeTimeout(target, finalize, FORM_ERROR_SHAKE_DURATION_MS + 40);
  activeShakes.set(target, { animation, token, clearTimer });
  if (animation) {
    animation.onfinish = finalize;
    animation.oncancel = finalize;
  }
  return true;
}

export function shakeFormTargets(targets: Iterable<HTMLElement | null | undefined>): number {
  const unique = new Set<HTMLElement>();
  for (const target of targets) {
    if (target) unique.add(target);
  }
  let count = 0;
  for (const target of unique) {
    if (shakeFormTarget(target)) count += 1;
  }
  return count;
}

export function setControlInvalidState(
  control: HTMLElement | null | undefined,
  invalid: boolean,
  options?: ControlInvalidStateOptions
): void {
  if (!control) return;
  const describedById = options?.describedById;
  if (invalid) {
    control.setAttribute("aria-invalid", "true");
    control.dataset.formInvalid = "true";
    if (describedById) control.setAttribute("aria-describedby", describedById);
    return;
  }
  if (options?.clearMode === "false") {
    control.setAttribute("aria-invalid", "false");
  } else {
    control.removeAttribute("aria-invalid");
  }
  delete control.dataset.formInvalid;
  if (describedById && control.getAttribute("aria-describedby") === describedById) {
    control.removeAttribute("aria-describedby");
  }
}

function resolveTone(options?: FormErrorShowOptions): FormErrorTone {
  return options?.tone ?? (options?.isError === false ? "neutral" : "error");
}

export function upgradeFormErrorSlot(
  textEl: HTMLElement,
  options?: FormErrorSlotOptions
): FormErrorSlotController {
  const existing = slotControllers.get(textEl);
  if (existing) return existing;

  const doc = resolveNodeDocument(textEl);
  const manageHidden = options?.manageHidden !== false;
  const toneMode = options?.toneMode ?? (options?.role === "status" ? "status" : "error");
  const defaultRole = options?.role ?? "alert";
  const defaultLive = options?.ariaLive ?? (defaultRole === "alert" ? "assertive" : "polite");
  const fallbackCollapseMs =
    typeof options?.fallbackCollapseMs === "number" && Number.isFinite(options.fallbackCollapseMs) && options.fallbackCollapseMs >= 0
      ? Math.round(options.fallbackCollapseMs)
      : FORM_ERROR_SLOT_COLLAPSE_FALLBACK_MS;

  let slot: HTMLElement;
  let inner: HTMLElement;
  const existingInner = textEl.parentElement;
  const existingSlot = existingInner?.parentElement ?? null;
  if (
    existingInner?.classList.contains("biliscript-form-error-inner") &&
    existingSlot?.classList.contains("biliscript-form-error-slot")
  ) {
    slot = existingSlot;
    inner = existingInner;
  } else {
    slot = doc.createElement("div");
    slot.className = options?.slotClassName
      ? `biliscript-form-error-slot ${options.slotClassName}`
      : "biliscript-form-error-slot";
    inner = doc.createElement("div");
    inner.className = "biliscript-form-error-inner";
    slot.appendChild(inner);
    if (textEl.parentNode) textEl.parentNode.insertBefore(slot, textEl);
    inner.appendChild(textEl);
  }

  if (!textEl.hasAttribute("role")) textEl.setAttribute("role", defaultRole);
  if (!textEl.hasAttribute("aria-live")) textEl.setAttribute("aria-live", defaultLive);

  const initialText = textEl.textContent?.trim() ?? "";
  const initiallyVisible = Boolean(initialText) && (!manageHidden || !textEl.hidden);
  let open = initiallyVisible;
  let phase: FormErrorSlotPhase = initiallyVisible ? "open" : "closed";
  let lastVisibleText = initiallyVisible ? initialText : "";
  let destroyed = false;
  let collapseEpoch = 0;
  let clearPendingCollapse: (() => void) | null = null;

  slot.dataset.errorOpen = open ? "true" : "false";
  slot.dataset.errorPhase = phase;
  if (initiallyVisible && textEl.dataset.error === "true") {
    slot.dataset.errorTone = "error";
  }

  function cancelPendingCollapse(): void {
    collapseEpoch += 1;
    const cancel = clearPendingCollapse;
    clearPendingCollapse = null;
    cancel?.();
  }

  function applyRoleForTone(tone: FormErrorTone): void {
    if (toneMode === "status") {
      textEl.setAttribute("role", tone === "error" ? "alert" : "status");
      textEl.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
      return;
    }
    textEl.setAttribute("role", defaultRole);
    textEl.setAttribute("aria-live", defaultLive);
  }

  function finishCollapse(epoch: number): void {
    if (destroyed || epoch !== collapseEpoch) return;
    cancelPendingCollapse();
    phase = "closed";
    slot.dataset.errorPhase = "closed";
    delete inner.dataset.collapsingText;
  }

  function beginCollapse(prevText: string, immediate: boolean): void {
    cancelPendingCollapse();
    open = false;
    slot.dataset.errorOpen = "false";
    if (immediate || !prevText || !slot.isConnected || shouldSkipFormMotion(slot)) {
      phase = "closed";
      slot.dataset.errorPhase = "closed";
      delete inner.dataset.collapsingText;
      return;
    }

    const epoch = collapseEpoch;
    inner.dataset.collapsingText = prevText;
    phase = "collapsing";
    slot.dataset.errorPhase = "collapsing";

    const onDone = (event: Event): void => {
      if (destroyed || epoch !== collapseEpoch || event.target !== slot) return;
      if ("propertyName" in event && typeof event.propertyName === "string" && event.propertyName !== "" && event.propertyName !== "grid-template-rows") {
        return;
      }
      finishCollapse(epoch);
    };

    slot.addEventListener("transitionend", onDone);
    slot.addEventListener("transitioncancel", onDone);
    const cancelFallback = scheduleNodeTimeout(slot, () => finishCollapse(epoch), fallbackCollapseMs);
    const stopHostWatch = onActiveHostChange(() => finishCollapse(epoch));

    clearPendingCollapse = () => {
      safeRemoveListener(slot, "transitionend", onDone);
      safeRemoveListener(slot, "transitioncancel", onDone);
      cancelFallback();
      stopHostWatch();
    };
  }

  function openWithState(text: string, tone: FormErrorTone): void {
    cancelPendingCollapse();
    delete inner.dataset.collapsingText;
    lastVisibleText = text;
    open = true;
    phase = "open";
    slot.dataset.errorTone = tone;
    slot.dataset.errorOpen = "true";
    slot.dataset.errorPhase = "open";
    applyRoleForTone(tone);
  }

  function show(message: string, showOptions?: FormErrorShowOptions): void {
    if (destroyed) return;
    const trimmed = message.trim();
    if (!trimmed) {
      clear();
      return;
    }
    const tone = resolveTone(showOptions);
    textEl.textContent = message;
    if (manageHidden) textEl.hidden = false;
    if (toneMode === "status") {
      textEl.dataset.error = tone === "error" ? "true" : "false";
      if ("success" in textEl.dataset || tone === "success") {
        textEl.dataset.success = tone === "success" ? "true" : "false";
      }
    }
    openWithState(trimmed, tone);
  }

  function clear(clearOptions?: { immediate?: boolean }): void {
    if (destroyed) return;
    const prevText = textEl.textContent?.trim() || lastVisibleText;
    lastVisibleText = "";
    textEl.textContent = "";
    if (manageHidden) textEl.hidden = true;
    if (toneMode === "status") {
      textEl.dataset.error = "false";
      if ("success" in textEl.dataset) textEl.dataset.success = "false";
      textEl.setAttribute("role", "status");
      textEl.setAttribute("aria-live", "polite");
    }
    if (!open && phase === "closed") {
      slot.dataset.errorOpen = "false";
      slot.dataset.errorPhase = "closed";
      delete inner.dataset.collapsingText;
      return;
    }
    beginCollapse(prevText, Boolean(clearOptions?.immediate));
  }

  function syncFromDom(syncOptions?: { immediate?: boolean; isError?: boolean; tone?: FormErrorTone }): void {
    if (destroyed) return;
    const currentText = textEl.textContent?.trim() ?? "";
    if (currentText && (!manageHidden || !textEl.hidden)) {
      const tone =
        syncOptions?.tone ??
        (syncOptions?.isError === false
          ? "neutral"
          : textEl.dataset.error === "false"
            ? textEl.dataset.success === "true"
              ? "success"
              : "neutral"
            : "error");
      openWithState(currentText, tone);
      return;
    }
    const prevText = lastVisibleText;
    lastVisibleText = "";
    if (toneMode === "status") {
      textEl.setAttribute("role", "status");
      textEl.setAttribute("aria-live", "polite");
    }
    if (!open && phase === "closed") {
      slot.dataset.errorOpen = "false";
      slot.dataset.errorPhase = "closed";
      delete inner.dataset.collapsingText;
      return;
    }
    beginCollapse(prevText, Boolean(syncOptions?.immediate));
  }

  function destroy(): void {
    if (destroyed) return;
    cancelPendingCollapse();
    destroyed = true;
    slotControllers.delete(textEl);
  }

  const controller: FormErrorSlotController = {
    slot,
    inner,
    textEl,
    isOpen: () => open,
    getPhase: () => phase,
    show,
    clear,
    syncFromDom,
    destroy
  };
  slotControllers.set(textEl, controller);
  return controller;
}

export function createFormErrorSlot(
  doc: Document,
  options?: CreateFormErrorSlotOptions
): FormErrorSlotController {
  const textEl = doc.createElement(options?.tagName ?? "p");
  if (options?.id) textEl.id = options.id;
  textEl.className = options?.className
    ? `biliscript-form-error-text ${options.className}`
    : "biliscript-form-error-text";
  if (options?.manageHidden !== false) textEl.hidden = true;
  return upgradeFormErrorSlot(textEl, options);
}
