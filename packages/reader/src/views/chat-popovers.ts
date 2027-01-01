import { isElementNode, isHtmlElement } from "../shared/cross-doc.js";
import {
  cancelNavTransition,
  runDrawerTransition,
  runHorizontalLayerTransition,
  supportsWebAnimations
} from "../ui/nav-motion.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit,
  TRIGGER_EXIT_DURATION_MS
} from "../ui/trigger-motion.js";

export type ChatSurfaceKind = "sheet" | "popover" | "inline-menu";
export type ChatSurfaceCloseScope = "all" | "host-change" | "new-chat";
export type ChatSurfaceFocusTarget = "trigger" | "input" | "none" | HTMLElement | null;
export type ChatSurfaceCloseReason =
  | "toggle"
  | "outside-click"
  | "escape"
  | "mutual-exclusion"
  | "scope"
  | "explicit";

export interface ChatSurfaceOpenOptions {
  focus?: boolean;
}

export interface ChatSurfaceCloseOptions {
  restoreFocus?: boolean;
  focus?: ChatSurfaceFocusTarget;
  reason?: ChatSurfaceCloseReason;
  animate?: boolean;
}

export type ChatSurfaceFocusResolver =
  | HTMLElement
  | null
  | (() => HTMLElement | null | undefined);

export interface ChatSurfaceSpec {
  id: string;
  kind: ChatSurfaceKind;
  element?: HTMLElement | null;
  trigger?: HTMLElement | null;
  triggerActiveClass?: string;
  syncTriggerPopupAria?: boolean;
  parentId?: string;
  escPriority: number;
  sheetTitleSelector?: string;
  sheetTransition?: "layer" | "drawer-left";
  sheetScrim?: HTMLElement | null;
  fallbackOrigin?: string;
  dismissOnOutsideClick?: boolean;
  isOpen?: () => boolean;
  containsTarget?: (target: Element) => boolean;
  openFocusTarget?: ChatSurfaceFocusResolver;
  exitFocusTarget?: ChatSurfaceFocusResolver;
  inputFocusTarget?: HTMLElement | null;
  outsideClickFocus?: "trigger" | "none";
  onOpen?: (opts: ChatSurfaceOpenOptions) => void;
  onClose?: (opts: ChatSurfaceCloseOptions & { wasOpen: boolean }) => boolean | void;
  onExitAnimationDone?: () => void;
  onEscape?: (event: KeyboardEvent) => boolean | void;
}

export interface ChatSurfaceStack {
  register(spec: ChatSurfaceSpec): void;
  isOpen(id: string): boolean;
  open(id: string, opts?: ChatSurfaceOpenOptions): void;
  toggle(id: string, event?: Event, opts?: ChatSurfaceOpenOptions): boolean;
  close(id: string, opts?: ChatSurfaceCloseOptions): void;
  closeAll(scope?: ChatSurfaceCloseScope): void;
  handleOutsideClick(event: MouseEvent): void;
  handleEscapeKey(event: KeyboardEvent): boolean;
}

function focusWithoutScroll(element: HTMLElement | null | undefined): void {
  element?.focus({ preventScroll: true });
}

function resolveFocusTarget(target: ChatSurfaceFocusResolver | undefined): HTMLElement | null {
  if (!target) {
    return null;
  }
  const resolved = typeof target === "function" ? target() : target;
  return resolved ?? null;
}

const CHAT_ACTIVE_SHEET_ATTR = "data-chat-active-sheet";
const CHAT_SHEET_OPEN_ATTR = "data-chat-sheet-open";

export function syncChatSheetStateAttributes(
  sheetEl: HTMLElement | null | undefined,
  activeSheetId: string | null,
  options?: { onlyIfActiveId?: string }
): void {
  if (!sheetEl) {
    return;
  }
  const chatRoot = sheetEl.closest<HTMLElement>(".biliscript-reading-chat");
  const scriptPanel = chatRoot?.closest<HTMLElement>(".biliscript-reading-script-panel");
  if (activeSheetId) {
    chatRoot?.setAttribute(CHAT_ACTIVE_SHEET_ATTR, activeSheetId);
    scriptPanel?.setAttribute(CHAT_SHEET_OPEN_ATTR, "1");
    return;
  }
  if (
    options?.onlyIfActiveId &&
    chatRoot &&
    chatRoot.hasAttribute(CHAT_ACTIVE_SHEET_ATTR) &&
    chatRoot.getAttribute(CHAT_ACTIVE_SHEET_ATTR) !== options.onlyIfActiveId
  ) {
    return;
  }
  chatRoot?.removeAttribute(CHAT_ACTIVE_SHEET_ATTR);
  scriptPanel?.removeAttribute(CHAT_SHEET_OPEN_ATTR);
}

function clearSheetClosingState(sheetEl: HTMLElement): void {
  sheetEl.removeAttribute("data-biliscript-closing");
  sheetEl.inert = false;
}

export function createChatSurfaceStack(): ChatSurfaceStack {
  const surfaces = new Map<string, ChatSurfaceSpec>();

  function isSurfaceOpen(spec: ChatSurfaceSpec): boolean {
    if (spec.isOpen) {
      return spec.isOpen();
    }
    return Boolean(spec.element && !spec.element.hidden);
  }

  function isAncestorOf(candidateAncestorId: string, surfaceId: string): boolean {
    let cursor = surfaces.get(surfaceId)?.parentId;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor)) {
      if (cursor === candidateAncestorId) {
        return true;
      }
      visited.add(cursor);
      cursor = surfaces.get(cursor)?.parentId;
    }
    return false;
  }

  function syncTriggerState(spec: ChatSurfaceSpec, open: boolean): void {
    const { trigger } = spec;
    if (!trigger) {
      return;
    }
    if (spec.syncTriggerPopupAria && spec.element) {
      trigger.setAttribute("aria-haspopup", "true");
      trigger.setAttribute("aria-controls", spec.element.id);
    }
    trigger.setAttribute("aria-expanded", String(open));
    if (spec.triggerActiveClass) {
      trigger.classList.toggle(spec.triggerActiveClass, open);
    }
  }

  function collectVisibleSheetSiblings(sheetEl: HTMLElement): HTMLElement[] {
    const parent = sheetEl.parentElement;
    if (!parent) {
      return [];
    }
    const sheetElements = new Set<HTMLElement>();
    for (const entry of surfaces.values()) {
      if (entry.kind === "sheet" && entry.element) {
        sheetElements.add(entry.element);
      }
    }
    const result: HTMLElement[] = [];
    for (const child of Array.from(parent.children)) {
      if (isHtmlElement(child) && !sheetElements.has(child) && !child.hidden) {
        result.push(child);
      }
    }
    return result;
  }

  function clearClosingStateInScope(scope: HTMLElement): void {
    for (const entry of surfaces.values()) {
      if (entry.kind === "sheet" && entry.element && entry.element.parentElement === scope) {
        clearSheetClosingState(entry.element);
      }
    }
  }

  function syncSheetHostState(sheetEl: HTMLElement): void {
    const scope = sheetEl.parentElement;
    let activeSheetId: string | null = null;
    for (const entry of surfaces.values()) {
      if (entry.kind !== "sheet" || !entry.element) {
        continue;
      }
      if (scope && entry.element.parentElement !== scope) {
        continue;
      }
      if (isSurfaceOpen(entry)) {
        activeSheetId = entry.id;
        break;
      }
    }
    syncChatSheetStateAttributes(sheetEl, activeSheetId);
  }

  function containsEventTarget(spec: ChatSurfaceSpec, target: Element): boolean {
    if (spec.containsTarget) {
      return spec.containsTarget(target);
    }
    if (spec.element && spec.element.contains(target)) {
      return true;
    }
    if (spec.trigger && spec.trigger.contains(target)) {
      return true;
    }
    return false;
  }

  function getOpenSurfacesByPriority(): ChatSurfaceSpec[] {
    const openList: ChatSurfaceSpec[] = [];
    for (const spec of surfaces.values()) {
      if (isSurfaceOpen(spec)) {
        openList.push(spec);
      }
    }
    openList.sort((a, b) => b.escPriority - a.escPriority);
    return openList;
  }

  function closeDescendants(parentId: string, reason: ChatSurfaceCloseReason): void {
    for (const spec of surfaces.values()) {
      if (spec.parentId === parentId && isSurfaceOpen(spec)) {
        close(spec.id, { restoreFocus: false, focus: "none", reason, animate: false });
      }
    }
  }

  function closePeersForOpen(openingSpec: ChatSurfaceSpec): void {
    const openingSheet = openingSpec.kind === "sheet";
    for (const spec of surfaces.values()) {
      if (spec.id === openingSpec.id) {
        continue;
      }
      if (isAncestorOf(spec.id, openingSpec.id)) {
        continue;
      }
      if (!isSurfaceOpen(spec)) {
        if (openingSheet && spec.kind === "popover" && spec.element) {
          cancelTriggerExit(spec.element);
        }
        continue;
      }
      close(spec.id, {
        restoreFocus: false,
        focus: "none",
        reason: "mutual-exclusion",
        animate: !(openingSheet && (spec.kind === "sheet" || spec.kind === "popover"))
      });
    }
  }

  function register(spec: ChatSurfaceSpec): void {
    surfaces.set(spec.id, spec);
  }

  function isOpen(id: string): boolean {
    const spec = surfaces.get(id);
    return spec ? isSurfaceOpen(spec) : false;
  }

  function open(id: string, opts: ChatSurfaceOpenOptions = {}): void {
    const spec = surfaces.get(id);
    if (!spec) {
      return;
    }
    if ((spec.kind === "sheet" || spec.kind === "popover") && !spec.element) {
      return;
    }
    closePeersForOpen(spec);
    const el = spec.element ?? null;
    const wasOpen = isSurfaceOpen(spec);

    if (spec.kind === "sheet" && el) {
      const scope = el.parentElement;
      if (scope) {
        cancelNavTransition(scope);
        clearClosingStateInScope(scope);
      } else {
        clearSheetClosingState(el);
      }
      el.hidden = false;
      syncSheetHostState(el);
      syncTriggerState(spec, true);
      spec.onOpen?.(opts);
      if (!wasOpen && scope && supportsWebAnimations(el)) {
        if (spec.sheetTransition === "drawer-left") {
          runDrawerTransition({
            scope,
            drawer: el,
            scrim: spec.sheetScrim ?? null,
            direction: "open"
          });
        } else {
          runHorizontalLayerTransition({
            scope,
            direction: "forward",
            incoming: [{ el, distancePx: 20 }],
            title: spec.sheetTitleSelector ? el.querySelector<HTMLElement>(spec.sheetTitleSelector) : null,
            durationEnterMs: 200,
            durationExitMs: 110,
            enterDelayMs: 0
          });
        }
      }
      if (opts.focus !== false) {
        focusWithoutScroll(resolveFocusTarget(spec.openFocusTarget));
      }
      return;
    }

    if (spec.kind === "popover" && el) {
      el.hidden = false;
      el.inert = false;
      if (el.getAttribute("aria-hidden") === "true") {
        el.removeAttribute("aria-hidden");
      }
      syncTriggerState(spec, true);
      spec.onOpen?.(opts);
      if (!wasOpen) {
        animateTriggerEnter({
          target: el,
          trigger: spec.trigger ?? null,
          fallbackOrigin: spec.fallbackOrigin ?? "top right"
        });
      } else {
        el.removeAttribute("data-biliscript-closing");
        el.style.pointerEvents = "";
      }
      if (opts.focus !== false) {
        focusWithoutScroll(resolveFocusTarget(spec.openFocusTarget));
      }
      return;
    }

    spec.onOpen?.(opts);
  }

  function close(id: string, opts: ChatSurfaceCloseOptions = {}): void {
    const spec = surfaces.get(id);
    if (!spec) {
      return;
    }
    const reason: ChatSurfaceCloseReason = opts.reason ?? "explicit";
    const wasOpen = isSurfaceOpen(spec);
    closeDescendants(spec.id, reason);

    const el = spec.element ?? null;
    if (spec.kind === "sheet" && el) {
      const scope = el.parentElement;
      if (scope) {
        cancelNavTransition(scope);
      }
      clearSheetClosingState(el);
      el.hidden = true;
      syncSheetHostState(el);
      syncTriggerState(spec, false);
      if (!wasOpen) {
        return;
      }
      const focusHandled = spec.onClose?.({ ...opts, reason, wasOpen: true }) === true;
      if (opts.animate !== false && scope && supportsWebAnimations(el)) {
        el.setAttribute("data-biliscript-closing", "1");
        el.inert = true;
        if (spec.sheetTransition === "drawer-left") {
          runDrawerTransition({
            scope,
            drawer: el,
            scrim: spec.sheetScrim ?? null,
            direction: "close",
            onDone: () => {
              clearSheetClosingState(el);
              spec.onExitAnimationDone?.();
            }
          });
        } else {
          const incomingSiblings = collectVisibleSheetSiblings(el);
          runHorizontalLayerTransition({
            scope,
            direction: "backward",
            outgoing: [{ el, distancePx: 20 }],
            incoming: incomingSiblings.map((sibling) => ({ el: sibling, distancePx: 14 })),
            durationEnterMs: 190,
            durationExitMs: 110,
            enterDelayMs: 20,
            onExitDone: () => {
              clearSheetClosingState(el);
              spec.onExitAnimationDone?.();
            }
          });
        }
      } else {
        spec.onExitAnimationDone?.();
      }
      applyExitFocus(spec, opts, focusHandled);
      return;
    }

    if (spec.kind === "popover" && el) {
      el.hidden = true;
      syncTriggerState(spec, false);
      if (!wasOpen) {
        if (opts.animate === false) {
          cancelTriggerAnimations(el);
          cancelTriggerExit(el);
        }
        return;
      }
      const focusHandled = spec.onClose?.({ ...opts, reason, wasOpen: true }) === true;
      applyExitFocus(spec, opts, focusHandled);
      if (opts.animate !== false) {
        animateTriggerExit({
          target: el,
          trigger: spec.trigger ?? null,
          fallbackOrigin: spec.fallbackOrigin ?? "top right",
          durationMs: reason === "mutual-exclusion" ? 120 : TRIGGER_EXIT_DURATION_MS,
          onFinish: () => {
            spec.onExitAnimationDone?.();
          }
        });
      } else {
        cancelTriggerAnimations(el);
        cancelTriggerExit(el);
        spec.onExitAnimationDone?.();
      }
      return;
    }

    if (!wasOpen) {
      return;
    }
    const focusHandled = spec.onClose?.({ ...opts, reason, wasOpen: true }) === true;
    applyExitFocus(spec, opts, focusHandled);
  }

  function applyExitFocus(
    spec: ChatSurfaceSpec,
    opts: ChatSurfaceCloseOptions,
    focusHandled: boolean
  ): void {
    if (focusHandled) {
      return;
    }
    const requestedFocus: ChatSurfaceFocusTarget =
      opts.focus !== undefined ? opts.focus : opts.restoreFocus ? "trigger" : "none";
    if (requestedFocus === "none" || requestedFocus === null) {
      return;
    }
    if (requestedFocus === "trigger") {
      focusWithoutScroll(resolveFocusTarget(spec.exitFocusTarget) ?? spec.trigger);
      return;
    }
    if (requestedFocus === "input") {
      focusWithoutScroll(spec.inputFocusTarget);
      return;
    }
    focusWithoutScroll(requestedFocus);
  }

  function toggle(id: string, event?: Event, opts: ChatSurfaceOpenOptions = {}): boolean {
    event?.stopPropagation();
    const spec = surfaces.get(id);
    if (!spec) {
      return false;
    }
    if ((spec.kind === "sheet" || spec.kind === "popover") && !spec.element) {
      return false;
    }
    if (isSurfaceOpen(spec)) {
      close(id, { restoreFocus: true, focus: "trigger", reason: "toggle" });
      return false;
    }
    open(id, opts);
    return true;
  }

  function closeAll(scope: ChatSurfaceCloseScope = "all"): void {
    const animate = scope !== "host-change";
    for (const spec of surfaces.values()) {
      if (scope === "host-change" && spec.kind === "sheet") {
        continue;
      }
      if (!isSurfaceOpen(spec)) {
        continue;
      }
      close(spec.id, {
        restoreFocus: false,
        focus: "none",
        reason: "scope",
        animate
      });
    }
  }

  function handleOutsideClick(event: MouseEvent): void {
    const target = isElementNode(event.target) ? event.target : null;
    const openSurfaces = getOpenSurfacesByPriority();
    for (const spec of openSurfaces) {
      if (spec.dismissOnOutsideClick === false) {
        continue;
      }
      if (target && containsEventTarget(spec, target)) {
        return;
      }
      const parentSpec = spec.parentId ? surfaces.get(spec.parentId) : undefined;
      if (parentSpec && isSurfaceOpen(parentSpec)) {
        if (!target || !containsEventTarget(parentSpec, target)) {
          continue;
        }
        close(spec.id, {
          restoreFocus: false,
          focus: spec.outsideClickFocus ?? "none",
          reason: "outside-click"
        });
        return;
      }
      close(spec.id, {
        restoreFocus: spec.outsideClickFocus === "trigger",
        focus: spec.outsideClickFocus ?? "none",
        reason: "outside-click"
      });
      return;
    }
  }

  function handleEscapeKey(event: KeyboardEvent): boolean {
    if (event.key !== "Escape") {
      return false;
    }
    const openSurfaces = getOpenSurfacesByPriority();
    const top = openSurfaces[0];
    if (!top) {
      return false;
    }
    event.preventDefault();
    if (top.onEscape?.(event) === true) {
      return true;
    }
    close(top.id, {
      restoreFocus: true,
      focus: "trigger",
      reason: "escape"
    });
    return true;
  }

  return {
    register,
    isOpen,
    open,
    toggle,
    close,
    closeAll,
    handleOutsideClick,
    handleEscapeKey
  };
}
