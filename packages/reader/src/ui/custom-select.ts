import { getActiveReaderDocument, onActiveHostChange, registerDetachedDocumentCleanup } from "../shared/active-host.js";
import {
  dispatchCrossDocEvent,
  isElementNode,
  isHtmlElement,
  isTagElement,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  scheduleMigratingFrame,
  type MigratingFrameHandle
} from "../shared/cross-doc.js";
import { renderControlIcon } from "./icon-registry.js";
import { renderProviderLogoSvg } from "./provider-logo.js";
import { setSplitLabel } from "./split-label.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit,
  TRIGGER_EXIT_DURATION_MS
} from "./trigger-motion.js";

let customSelectSeq = 0;

const shellOps = new WeakMap<
  HTMLSelectElement,
  {
    rebuild: () => HTMLLIElement[];
    syncDisplay: () => void;
    state: (next: CustomSelectState) => void;
    slots: (next: CustomSelectSlots) => void;
    dismiss: () => void;
  }
>();

const dropdownClosers = new WeakMap<
  HTMLElement,
  (opts?: { refocus?: boolean; animate?: boolean; durationMs?: number }) => void
>();

export interface CustomSelectState {
  disabled?: boolean;
  busy?: boolean;
}

export function setCustomSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value;
  shellOps.get(select)?.syncDisplay();
}

export function setCustomSelectState(select: HTMLSelectElement, next: CustomSelectState): void {
  shellOps.get(select)?.state(next);
}

export interface CustomSelectSlots {
  optionsHost?: HTMLElement;
  extras?: readonly HTMLElement[];
  triggerExtra?: HTMLElement | null;
}

export function setCustomSelectSlots(select: HTMLSelectElement, slots: CustomSelectSlots): void {
  shellOps.get(select)?.slots(slots);
}

export function rebuildCustomSelectOptions(select: HTMLSelectElement): void {
  const ops = shellOps.get(select);
  if (!ops) return;
  const wrapper = select.closest<HTMLElement>(".custom-select-wrapper");
  const dropdown = wrapper?.querySelector<HTMLElement>(".custom-select-dropdown");
  const doc = resolveNodeDocument(select);
  const active = doc.activeElement;
  const hadListFocus = !!dropdown && !dropdown.hidden && isHtmlElement(active) && dropdown.contains(active);
  const options = ops.rebuild();
  if (!hadListFocus || !dropdown) return;
  if (dropdown.querySelector(".custom-select-search-input") === doc.activeElement) return;
  (options.find((option) => option.dataset.value === select.value) ?? options[0])?.focus();
}

export function resetFloatingDropdownElement(dropdown: HTMLElement): void {
  if (typeof dropdown.hidePopover === "function") {
    try {
      dropdown.hidePopover();
    } catch {
    }
  }
  delete dropdown.dataset.placement;
  delete dropdown.dataset.floating;
  dropdown.style.removeProperty("top");
  dropdown.style.removeProperty("bottom");
  dropdown.style.removeProperty("left");
  dropdown.style.removeProperty("right");
  dropdown.style.removeProperty("width");
  dropdown.style.removeProperty("min-width");
  dropdown.style.removeProperty("max-height");
}

export interface FloatingDropdownConfig {
  dropdown: HTMLElement;
  getAnchor: () => HTMLElement;
  matchAnchorWidth?: boolean;
  alignRight?: () => boolean;
}

export interface FloatingDropdownController {
  open(): void;
  reposition(): void;
  detachListeners(): void;
  close(): void;
  dispose(): void;
}

const FLOATING_DROPDOWN_MAX_HEIGHT = 320;
const FLOATING_DROPDOWN_EDGE_MARGIN = 14;
const FLOATING_DROPDOWN_FLIP_THRESHOLD = 220;
const FLOATING_DROPDOWN_MIN_HEIGHT = 80;
const FLOATING_DROPDOWN_OFFSET = 6;
const FLOATING_DROPDOWN_VIEWPORT_GUTTER = 8;

export function createFloatingDropdownPositioner({
  dropdown,
  getAnchor,
  matchAnchorWidth = false,
  alignRight
}: FloatingDropdownConfig): FloatingDropdownController {
  let listenersBound = false;
  let boundDoc: Document | null = null;
  let boundWin: Window | null = null;
  let scrollFrame: MigratingFrameHandle | null = null;
  let disposed = false;

  const detachListeners = (): void => {
    if (!listenersBound) return;
    scrollFrame?.cancel();
    scrollFrame = null;
    safeRemoveListener(boundDoc, "scroll", onScroll, true);
    safeRemoveListener(boundWin, "resize", onViewportChange);
    boundDoc = null;
    boundWin = null;
    listenersBound = false;
  };

  const onViewportChange = (): void => {
    if (disposed || dropdown.hidden || !dropdown.isConnected) {
      detachListeners();
      return;
    }
    reposition();
  };

  const onScroll = (event: Event): void => {
    if (scrollFrame || (isElementNode(event.target) && dropdown.contains(event.target))) return;
    scrollFrame = scheduleMigratingFrame(() => {
      scrollFrame = null;
      onViewportChange();
    }, { targetNode: dropdown });
  };

  const attachListeners = (): void => {
    if (listenersBound) return;
    const doc = resolveNodeDocument(dropdown);
    const currentWin = resolveNodeWindow(dropdown);
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    currentWin?.addEventListener("resize", onViewportChange, { passive: true });
    boundDoc = doc;
    boundWin = currentWin;
    listenersBound = true;
  };

  const promoteToTopLayer = (): boolean => {
    if (typeof dropdown.showPopover !== "function" || !dropdown.isConnected) {
      return false;
    }
    try {
      if (!dropdown.hasAttribute("popover")) {
        dropdown.setAttribute("popover", "manual");
      }
      let alreadyOpen = false;
      try {
        alreadyOpen = dropdown.matches(":popover-open");
      } catch {
        alreadyOpen = false;
      }
      if (!alreadyOpen) {
        dropdown.showPopover();
      }
      dropdown.dataset.floating = "true";
      dropdown.style.right = "auto";
      attachListeners();
      return true;
    } catch {
      delete dropdown.dataset.floating;
      return false;
    }
  };

  const reposition = (): void => {
    if (disposed || dropdown.hidden) return;
    const anchor = getAnchor();
    const anchorRect = anchor.getBoundingClientRect();
    if (anchorRect.width === 0 && anchorRect.height === 0 && anchorRect.top === 0 && anchorRect.bottom === 0) {
      delete dropdown.dataset.placement;
      dropdown.style.removeProperty("max-height");
      return;
    }

    const doc = resolveNodeDocument(dropdown);
    const currentWin = resolveNodeWindow(dropdown);
    const viewportHeight = currentWin?.innerHeight || doc.documentElement?.clientHeight || 0;
    const viewportWidth = currentWin?.innerWidth || doc.documentElement?.clientWidth || 0;
    const isFloating = dropdown.dataset.floating === "true";

    let clipTop = 0;
    let clipBottom = viewportHeight;

    if (!isFloating) {
      let parent = anchor.parentElement;
      while (parent && parent !== doc.documentElement && parent !== doc.body) {
        const style = currentWin?.getComputedStyle?.(parent);
        const overflowY = style?.overflowY || style?.overflow || "";
        if (/^(auto|scroll|hidden|clip)$/.test(overflowY)) {
          const rect = parent.getBoundingClientRect();
          if (rect.height > 0) {
            clipTop = Math.max(clipTop, rect.top);
            clipBottom = clipBottom > 0 ? Math.min(clipBottom, rect.bottom) : rect.bottom;
          }
        }
        parent = parent.parentElement;
      }
    }

    if (clipBottom <= clipTop) {
      delete dropdown.dataset.placement;
      dropdown.style.removeProperty("max-height");
      return;
    }

    const spaceBelow = Math.max(0, clipBottom - anchorRect.bottom - FLOATING_DROPDOWN_EDGE_MARGIN);
    const spaceAbove = Math.max(0, anchorRect.top - clipTop - FLOATING_DROPDOWN_EDGE_MARGIN);
    const anchorWidth = Math.max(0, Math.round(anchorRect.width));
    if (isFloating) {
      const widthProperty = matchAnchorWidth ? "width" : "minWidth";
      const width = `${anchorWidth}px`;
      if (dropdown.style[widthProperty] !== width) dropdown.style[widthProperty] = width;
    }
    const naturalHeight = Math.min(FLOATING_DROPDOWN_MAX_HEIGHT, Math.max(dropdown.scrollHeight, 0));
    const measuredWidth = isFloating && !matchAnchorWidth
      ? Math.max(anchorWidth, Math.round(dropdown.getBoundingClientRect().width || dropdown.offsetWidth || 0))
      : anchorWidth;
    const wantsRight = isFloating && alignRight?.();

    const fitsBelow = naturalHeight > 0 && spaceBelow >= naturalHeight;
    const shouldFlipTop = !fitsBelow && spaceBelow < FLOATING_DROPDOWN_FLIP_THRESHOLD && spaceAbove > spaceBelow;
    const placement = shouldFlipTop ? "top" : "bottom";
    if (dropdown.dataset.placement !== placement) dropdown.dataset.placement = placement;

    if (isFloating) {
      const preferredLeft = wantsRight ? anchorRect.right - measuredWidth : anchorRect.left;
      const maxLeft = viewportWidth > 0
        ? Math.max(FLOATING_DROPDOWN_VIEWPORT_GUTTER, viewportWidth - measuredWidth - FLOATING_DROPDOWN_VIEWPORT_GUTTER)
        : Math.round(preferredLeft);
      const left = Math.max(FLOATING_DROPDOWN_VIEWPORT_GUTTER, Math.min(Math.round(preferredLeft), maxLeft));
      dropdown.style.left = `${left}px`;

      if (placement === "top") {
        dropdown.style.removeProperty("top");
        dropdown.style.bottom = `${Math.max(
          FLOATING_DROPDOWN_VIEWPORT_GUTTER,
          Math.round(viewportHeight - anchorRect.top + FLOATING_DROPDOWN_OFFSET)
        )}px`;
      } else {
        dropdown.style.removeProperty("bottom");
        dropdown.style.top = `${Math.max(
          FLOATING_DROPDOWN_VIEWPORT_GUTTER,
          Math.round(anchorRect.bottom + FLOATING_DROPDOWN_OFFSET)
        )}px`;
      }
    }

    const available = placement === "top" ? spaceAbove : spaceBelow;
    if (available > 0 && available < FLOATING_DROPDOWN_MAX_HEIGHT) {
      dropdown.style.maxHeight = `${Math.max(FLOATING_DROPDOWN_MIN_HEIGHT, Math.floor(available))}px`;
    } else {
      dropdown.style.removeProperty("max-height");
    }
  };

  const open = (): void => {
    if (disposed) return;
    promoteToTopLayer();
    reposition();
  };

  const close = (): void => {
    detachListeners();
    resetFloatingDropdownElement(dropdown);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    close();
  };

  return { open, reposition, detachListeners, close, dispose };
}

export function closeAllCustomSelects(
  except?: HTMLElement,
  options: { animate?: boolean; durationMs?: number } = {}
): void {
  const animate = options.animate !== false;
  getActiveReaderDocument()
    .querySelectorAll<HTMLElement>('.custom-select-dropdown:not([data-inline="true"])')
    .forEach((dropdown) => {
      if (dropdown === except) return;
      const closeManaged = dropdownClosers.get(dropdown);
      if (closeManaged) {
        closeManaged({
          refocus: false,
          animate,
          ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {})
        });
        return;
      }
      cancelTriggerAnimations(dropdown);
      cancelTriggerExit(dropdown);
      resetFloatingDropdownElement(dropdown);
      dropdown.hidden = true;
      dropdown.closest(".custom-select-wrapper")?.querySelector<HTMLButtonElement>(".custom-select-trigger")?.setAttribute("aria-expanded", "false");
    });
  customSelectDismissal.sync();
}

export interface OutsideClickDismissalConfig {
  wrapperSelector: string;
  openDropdownSelector: string;
  triggerSelector: string;
  closeAll: (opts?: { animate?: boolean }) => void;
  closeOnEscape?: (dropdown: HTMLElement) => void;
}

export interface OutsideClickDismissalController {
  observeDropdown: (dropdown: HTMLElement) => void;
  sync: () => void;
  dispose: () => void;
}

export function createOutsideClickDismissal({
  wrapperSelector,
  openDropdownSelector,
  triggerSelector,
  closeAll,
  closeOnEscape
}: OutsideClickDismissalConfig): OutsideClickDismissalController {
  const observedDropdowns = new WeakSet<HTMLElement>();
  const trackedDropdowns = new Set<HTMLElement>();
  const openDropdowns = new Set<HTMLElement>();
  let listening = false;
  let boundDoc: Document | null = null;
  let disposed = false;

  const detachListeners = (): void => {
    if (!listening) return;
    safeRemoveListener(boundDoc, "click", onDocumentClickCapture, true);
    safeRemoveListener(boundDoc, "keydown", onDocumentKeyDownCapture, true);
    boundDoc = null;
    listening = false;
  };

  const attachListeners = (doc: Document): void => {
    boundDoc = doc;
    boundDoc.addEventListener("click", onDocumentClickCapture, true);
    boundDoc.addEventListener("keydown", onDocumentKeyDownCapture, true);
    listening = true;
  };

  const sync = (): void => {
    if (disposed) return;
    for (const node of [...trackedDropdowns]) {
      try {
        if (!node.isConnected) {
          trackedDropdowns.delete(node);
          openDropdowns.delete(node);
          continue;
        }
        if (node.hidden) {
          openDropdowns.delete(node);
        } else {
          openDropdowns.add(node);
        }
      } catch {
        trackedDropdowns.delete(node);
        openDropdowns.delete(node);
      }
    }
    for (const node of [...openDropdowns]) {
      try {
        if (node.hidden || !node.isConnected) {
          openDropdowns.delete(node);
        }
      } catch {
        openDropdowns.delete(node);
      }
    }
    const activeDoc = getActiveReaderDocument();
    const hasOpen = openDropdowns.size > 0 || activeDoc.querySelector(openDropdownSelector) !== null;
    if (hasOpen) {
      if (!listening) {
        attachListeners(activeDoc);
      } else if (boundDoc !== activeDoc) {
        detachListeners();
        attachListeners(activeDoc);
      }
    } else if (listening) {
      detachListeners();
    }
  };

  const observersByHost = new WeakMap<Document, MutationObserver>();
  const trackedObserverHosts = new Set<WeakRef<Document>>();

  const disconnectHostObserver = (doc: Document): void => {
    const observer = observersByHost.get(doc);
    if (observer) {
      try {
        observer.disconnect();
      } catch {
      }
      observersByHost.delete(doc);
    }
    for (const ref of [...trackedObserverHosts]) {
      const current = ref.deref();
      if (!current || current === doc) {
        trackedObserverHosts.delete(ref);
      }
    }
  };

  const getDropdownObserver = (dropdown: HTMLElement): MutationObserver | null => {
    const doc = resolveNodeDocument(dropdown);
    const existing = observersByHost.get(doc);
    if (existing) {
      return existing;
    }
    const win = resolveNodeWindow(dropdown) as Window & {
      MutationObserver?: typeof MutationObserver;
    };
    const Ctor =
      win?.MutationObserver ??
      (typeof MutationObserver === "function" ? MutationObserver : undefined);
    if (typeof Ctor !== "function") {
      return null;
    }
    const observer = new Ctor((records) => {
      if (disposed) return;
      for (const record of records) {
        try {
          const target = record.target;
          if (!isHtmlElement(target)) continue;
          if (target.hidden || !target.isConnected) {
            openDropdowns.delete(target);
          } else {
            openDropdowns.add(target);
          }
        } catch {
        }
      }
      sync();
    });
    observersByHost.set(doc, observer);
    if (typeof WeakRef === "function") {
      trackedObserverHosts.add(new WeakRef(doc));
    }
    return observer;
  };

  const onDocumentClickCapture = (event: MouseEvent): void => {
    const activeDoc = getActiveReaderDocument();
    if (activeDoc.querySelector(openDropdownSelector) === null) {
      sync();
      return;
    }
    if (isElementNode(event.target) && event.target.closest(wrapperSelector)) return;
    event.stopImmediatePropagation();
    closeAll();
    sync();
  };

  const onDocumentKeyDownCapture = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    const activeDoc = getActiveReaderDocument();
    const dropdown = activeDoc.querySelector<HTMLElement>(openDropdownSelector);
    if (!dropdown) {
      sync();
      return;
    }
    const trigger = dropdown.closest(wrapperSelector)?.querySelector<HTMLElement>(triggerSelector) ?? null;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (closeOnEscape) {
      closeOnEscape(dropdown);
    } else {
      closeAll();
    }
    sync();
    trigger?.focus({ preventScroll: true });
    if (isHtmlElement(activeDoc.activeElement) && dropdown.contains(activeDoc.activeElement)) {
      activeDoc.activeElement.blur();
    }
  };

  const stopHostWatch = onActiveHostChange(() => {
    if (disposed) return;
    detachListeners();
    for (const node of [...trackedDropdowns]) {
      try {
        if (!node.isConnected) {
          trackedDropdowns.delete(node);
          openDropdowns.delete(node);
          continue;
        }
        if (!node.hidden) {
          node.hidden = true;
          node.closest(wrapperSelector)?.querySelector<HTMLElement>(triggerSelector)?.setAttribute("aria-expanded", "false");
        }
      } catch {
        trackedDropdowns.delete(node);
        openDropdowns.delete(node);
      }
    }
    for (const node of [...openDropdowns]) {
      try {
        if (!node.hidden) {
          node.hidden = true;
          node.closest(wrapperSelector)?.querySelector<HTMLElement>(triggerSelector)?.setAttribute("aria-expanded", "false");
        }
      } catch {
      }
    }
    openDropdowns.clear();
    closeAll({ animate: false });
    sync();
  });

  const observeDropdown = (dropdown: HTMLElement): void => {
    if (disposed) return;
    trackedDropdowns.add(dropdown);
    if (observedDropdowns.has(dropdown)) {
      if (!dropdown.hidden) openDropdowns.add(dropdown);
      sync();
      return;
    }
    observedDropdowns.add(dropdown);
    try {
      getDropdownObserver(dropdown)?.observe(dropdown, {
        attributes: true,
        attributeFilter: ["hidden"]
      });
    } catch {
    }
    if (!dropdown.hidden) {
      openDropdowns.add(dropdown);
    }
    sync();
  };

  const stopDocCleanup = registerDetachedDocumentCleanup((targetDoc) => {
    if (disposed) return;
    if (boundDoc === targetDoc) {
      detachListeners();
    }
    disconnectHostObserver(targetDoc);
    for (const node of [...trackedDropdowns]) {
      try {
        if (node.ownerDocument === targetDoc || !node.isConnected) {
          trackedDropdowns.delete(node);
          openDropdowns.delete(node);
          observedDropdowns.delete(node);
        }
      } catch {
        trackedDropdowns.delete(node);
        openDropdowns.delete(node);
        observedDropdowns.delete(node);
      }
    }
    for (const node of [...openDropdowns]) {
      try {
        if (node.ownerDocument === targetDoc || !node.isConnected) {
          openDropdowns.delete(node);
        }
      } catch {
        openDropdowns.delete(node);
      }
    }
  });

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopHostWatch();
    stopDocCleanup();
    for (const ref of [...trackedObserverHosts]) {
      const doc = ref.deref();
      if (doc) {
        disconnectHostObserver(doc);
      }
    }
    trackedObserverHosts.clear();
    trackedDropdowns.clear();
    openDropdowns.clear();
    detachListeners();
  };

  return { observeDropdown, sync, dispose };
}

const customSelectDismissal = createOutsideClickDismissal({
  wrapperSelector: ".custom-select-wrapper",
  openDropdownSelector: '.custom-select-dropdown:not([hidden]):not([data-inline="true"])',
  triggerSelector: ".custom-select-trigger",
  closeAll: (opts) => closeAllCustomSelects(undefined, opts),
  closeOnEscape: (dropdown) => {
    const select = dropdown.closest(".custom-select-wrapper")?.querySelector<HTMLSelectElement>("select");
    const dismiss = select ? shellOps.get(select)?.dismiss : undefined;
    if (dismiss) {
      dismiss();
    } else {
      closeAllCustomSelects();
    }
  }
});

export interface SearchableOptionListConfig {
  dropdown: HTMLElement;
  searchItemClass: string;
  searchInputClass: string;
  placeholder: string;
  ariaLabel: string;
  emptyItemClass: string;
  getOptions: () => HTMLLIElement[];
  isSearchEnabled: () => boolean;
  onSelect: (option: HTMLLIElement) => void;
  onClose: (refocusTrigger: boolean) => void;
  onTab?: () => void;
  isDisabled?: () => boolean;
  preferSelectedOnSearchEnter?: boolean;
  fallbackToSelectedOnRove?: boolean;
  enableHomeEnd?: boolean;
  enableSpaceSelect?: boolean;
  onFilter?: (visibleCount: number, totalCount: number, keyword: string) => void;
  signal?: AbortSignal;
}

export interface SearchableOptionListController {
  readonly searchItem: HTMLLIElement;
  readonly searchInput: HTMLInputElement;
  readonly emptyItem: HTMLLIElement;
  isSearchEnabled: () => boolean;
  filter: () => void;
  reset: () => void;
  syncHost: (host: HTMLElement) => void;
}

export function createSearchableOptionList(config: SearchableOptionListConfig): SearchableOptionListController {
  const doc = resolveCreationDocument(config.dropdown);
  const searchItem = doc.createElement("li");
  searchItem.className = config.searchItemClass;
  searchItem.setAttribute("role", "presentation");
  const searchInput = doc.createElement("input");
  searchInput.type = "text";
  searchInput.className = config.searchInputClass;
  searchInput.placeholder = config.placeholder;
  searchInput.setAttribute("aria-label", config.ariaLabel);
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchItem.appendChild(searchInput);

  const emptyItem = doc.createElement("li");
  emptyItem.className = config.emptyItemClass;
  emptyItem.setAttribute("role", "presentation");
  emptyItem.textContent = "无匹配选项";
  emptyItem.hidden = true;
  emptyItem.style.display = "none";

  const filter = (): void => {
    const kw = searchInput.value.trim().toLowerCase();
    const options = config.getOptions();
    let visibleCount = 0;
    options.forEach((node) => {
      const text = (node.textContent || "").toLowerCase();
      const match = !kw || text.includes(kw);
      node.hidden = !match;
      node.style.display = match ? "" : "none";
      if (match) visibleCount++;
    });
    emptyItem.hidden = visibleCount > 0;
    emptyItem.style.display = visibleCount > 0 ? "none" : "";
    config.onFilter?.(visibleCount, options.length, kw);
  };

  const reset = (): void => {
    if (!config.isSearchEnabled()) return;
    searchInput.value = "";
    config.getOptions().forEach((node) => {
      node.hidden = false;
      node.style.display = "";
    });
    emptyItem.hidden = true;
    emptyItem.style.display = "none";
  };

  const syncHost = (host: HTMLElement): void => {
    const enabled = config.isSearchEnabled();
    if (enabled) {
      if (searchItem.parentElement !== host) {
        host.prepend(searchItem);
      }
    } else {
      searchItem.remove();
    }
    config.getOptions().forEach((node) => {
      if (node.parentElement !== host) host.appendChild(node);
    });
    if (enabled) {
      if (emptyItem.parentElement !== host) {
        host.appendChild(emptyItem);
      }
    } else {
      emptyItem.remove();
    }
  };

  const onSearchClick = (e: MouseEvent): void => e.stopPropagation();
  const onSearchInput = (e: Event): void => {
    e.stopPropagation();
    filter();
  };
  const onSearchKeyDown = (e: KeyboardEvent): void => {
    if (config.isDisabled?.()) return;
    if (e.isComposing) return;
    const options = config.getOptions();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      options.find((o) => !o.hidden)?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target =
        (config.preferSelectedOnSearchEnter
          ? options.find((o) => !o.hidden && o.dataset.selected === "true")
          : undefined) || options.find((o) => !o.hidden);
      if (target) config.onSelect(target);
    } else if (e.key === "Escape") {
      e.preventDefault();
      config.onClose(true);
    } else if (e.key === "Tab") {
      config.onTab?.();
    }
  };

  function getOuterOpenDropdown(dropdown: HTMLElement): HTMLElement {
    let current = dropdown;
    while (true) {
      const parentDropdown = current.parentElement?.closest<HTMLElement>(".custom-select-dropdown:not([hidden])");
      if (!parentDropdown || parentDropdown === current) {
        return current;
      }
      current = parentDropdown;
    }
  }

  function isHiddenInScope(el: HTMLElement, scopeRoot: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur && cur !== scopeRoot) {
      if (cur.hidden) {
        return true;
      }
      cur = cur.parentElement;
    }
    return Boolean(scopeRoot.hidden);
  }

  function getVisibleOptionColumns(scopeRoot: HTMLElement): HTMLElement[] {
    const candidates = Array.from(
      scopeRoot.querySelectorAll<HTMLElement>(".custom-select-list, .biliscript-bilingual-list, .custom-select-dropdown")
    );
    return candidates.filter((col) => {
      if (isHiddenInScope(col, scopeRoot)) return false;
      return Array.from(col.querySelectorAll<HTMLElement>(".custom-select-option")).some(
        (opt) =>
          !opt.hidden &&
          opt.getAttribute("aria-disabled") !== "true" &&
          opt.closest(".custom-select-list, .biliscript-bilingual-list, .custom-select-dropdown") === col
      );
    });
  }

  function getPreferredColumnOption(column: HTMLElement): HTMLElement | null {
    const options = Array.from(column.querySelectorAll<HTMLElement>(".custom-select-option")).filter(
      (opt) =>
        !opt.hidden &&
        opt.getAttribute("aria-disabled") !== "true" &&
        opt.closest(".custom-select-list, .biliscript-bilingual-list, .custom-select-dropdown") === column
    );
    return options.find((opt) => opt.dataset.selected === "true") ?? options[0] ?? null;
  }

  function getInternalTabbables(scopeRoot: HTMLElement): HTMLElement[] {
    const selector =
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(scopeRoot.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.getAttribute("aria-disabled") === "true") return false;
      if (isHiddenInScope(el, scopeRoot)) return false;
      if (el.classList.contains("custom-select-trigger")) return false;
      return true;
    });
  }

  const onDropdownKeyDown = (e: KeyboardEvent): void => {
    if (config.isDisabled?.()) return;
    const activeDoc = resolveNodeDocument(config.dropdown);
    if (activeDoc.activeElement === searchInput) return;
    const outerDropdown = getOuterOpenDropdown(config.dropdown);
    const isNested = outerDropdown !== config.dropdown;
    const active = activeDoc.activeElement;
    const isForeignInteractiveControl =
      isHtmlElement(active) &&
      active !== config.dropdown &&
      config.dropdown.contains(active) &&
      !active.classList.contains("custom-select-option") &&
      !config.getOptions().some((opt) => opt === active);

    if (e.key === "Escape") {
      if (isNested) return;
      e.preventDefault();
      config.onClose(true);
      return;
    }

    if (e.key === "Tab") {
      if (isNested) return;
      const tabbables = getInternalTabbables(outerDropdown);
      const hasTargetInside =
        isHtmlElement(active) && outerDropdown.contains(active)
          ? tabbables.some((el) => {
              if (el === active) return false;
              const pos = active.compareDocumentPosition(el);
              return e.shiftKey
                ? Boolean(pos & 2)
                : Boolean(pos & 4);
            })
          : false;
      if (!hasTargetInside) {
        config.onTab?.();
      }
      return;
    }

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const columns = getVisibleOptionColumns(outerDropdown);
      if (columns.length > 1 && isHtmlElement(active)) {
        const currentCol = active.closest(".custom-select-list, .biliscript-bilingual-list, .custom-select-dropdown");
        const colIdx = isHtmlElement(currentCol) ? columns.indexOf(currentCol) : -1;
        if (colIdx !== -1) {
          const targetIdx = e.key === "ArrowRight" ? colIdx + 1 : colIdx - 1;
          const targetColumn = columns[targetIdx];
          if (targetColumn) {
            const targetOption = getPreferredColumnOption(targetColumn);
            if (targetOption) {
              e.preventDefault();
              e.stopPropagation();
              targetOption.focus();
            }
          }
        }
      }
      return;
    }

    if (isForeignInteractiveControl) {
      return;
    }

    const visibleOptions = config.getOptions().filter((o) => !o.hidden);
    if (visibleOptions.length === 0) {
      return;
    }
    const current =
      isTagElement(active, "li") && visibleOptions.includes(active)
        ? visibleOptions.indexOf(active)
        : config.fallbackToSelectedOnRove
          ? visibleOptions.findIndex((o) => o.dataset.selected === "true")
          : -1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (isNested) e.stopPropagation();
      if (e.key === "ArrowUp" && current <= 0) {
        if (config.isSearchEnabled()) {
          searchInput.focus();
        } else if (current === 0) {
          visibleOptions[0]?.focus();
        }
      } else {
        const next =
          e.key === "ArrowDown"
            ? visibleOptions[Math.min(visibleOptions.length - 1, current === -1 ? 0 : current + 1)]
            : visibleOptions[Math.max(0, current - 1)];
        next?.focus();
      }
    } else if (e.key === "Home" && config.enableHomeEnd) {
      e.preventDefault();
      if (isNested) e.stopPropagation();
      visibleOptions[0]?.focus();
    } else if (e.key === "End" && config.enableHomeEnd) {
      e.preventDefault();
      if (isNested) e.stopPropagation();
      visibleOptions[visibleOptions.length - 1]?.focus();
    } else if (e.key === "Enter" || (e.key === " " && config.enableSpaceSelect)) {
      e.preventDefault();
      if (isNested) e.stopPropagation();
      const option = current >= 0 ? visibleOptions[current] : visibleOptions[0];
      if (option) config.onSelect(option);
    }
  };

  const cleanup = (): void => {
    safeRemoveListener(searchInput, "click", onSearchClick);
    safeRemoveListener(searchInput, "input", onSearchInput);
    safeRemoveListener(searchInput, "keydown", onSearchKeyDown);
    safeRemoveListener(config.dropdown, "keydown", onDropdownKeyDown);
    if (config.signal) {
      safeRemoveListener(config.signal, "abort", cleanup);
    }
  };

  if (!config.signal?.aborted) {
    searchInput.addEventListener("click", onSearchClick);
    searchInput.addEventListener("input", onSearchInput);
    searchInput.addEventListener("keydown", onSearchKeyDown);
    config.dropdown.addEventListener("keydown", onDropdownKeyDown);
    config.signal?.addEventListener("abort", cleanup, { once: true });
  }

  return {
    searchItem,
    searchInput,
    emptyItem,
    isSearchEnabled: config.isSearchEnabled,
    filter,
    reset,
    syncHost
  };
}

function resolveFieldLabel(select: HTMLSelectElement): HTMLLabelElement | null {
  const doc = resolveNodeDocument(select);
  const explicit = select.labels?.[0] ?? (select.id ? doc.querySelector<HTMLLabelElement>(`label[for="${select.id}"]`) : null);
  if (explicit) return explicit;
  const prev = select.previousElementSibling;
  return isTagElement(prev, "label") ? prev : null;
}

function buildOptionNode(option: HTMLOptionElement, renderLogo: typeof renderProviderLogoSvg | undefined): HTMLLIElement {
  const doc = resolveCreationDocument(option);
  const li = doc.createElement("li");
  li.className = "custom-select-option";
  li.dataset.value = option.value;
  if (option.dataset.triggerLabel) {
    li.dataset.triggerLabel = option.dataset.triggerLabel;
  }
  if (option.dataset.group) {
    li.dataset.group = option.dataset.group;
  }
  if (option.dir) {
    li.dir = option.dir;
  }
  if (option.dataset.labelSuffix) {
    li.dataset.labelSuffix = option.dataset.labelSuffix;
  }
  const providerLogo = option.dataset.providerLogo;
  if (providerLogo && renderLogo) {
    const icon = doc.createElement("span");
    icon.className = "custom-select-option-icon";
    icon.innerHTML = renderLogo(providerLogo);
    const label = doc.createElement("span");
    label.className = "custom-select-option-label";
    setSplitLabel(label, option.textContent || option.value, option.dataset.labelSuffix);
    li.classList.add("has-icon");
    li.append(icon, label);
  } else {
    setSplitLabel(li, option.textContent || option.value, option.dataset.labelSuffix);
  }
  li.setAttribute("role", "option");
  li.tabIndex = -1;
  const selected = option.selected;
  li.dataset.selected = selected ? "true" : "false";
  li.setAttribute("aria-selected", selected ? "true" : "false");
  return li;
}

export interface CustomSelectOptions {
  onChange?: (select: HTMLSelectElement) => void;
  searchable?: boolean;
  inline?: boolean;
}

export const CUSTOM_SELECT_SEARCH_THRESHOLD = 8;
const DEFAULT_WRAPPER_CLASS = "custom-select-wrapper";

export function initTextSelect(select: HTMLSelectElement): void {
  initSelect(select, DEFAULT_WRAPPER_CLASS, {}, undefined);
}

export function initCustomSelect(
  select: HTMLSelectElement,
  wrapperClass = DEFAULT_WRAPPER_CLASS,
  options: CustomSelectOptions = {}
): void {
  initSelect(select, wrapperClass, options, renderProviderLogoSvg);
}

function initSelect(
  select: HTMLSelectElement,
  wrapperClass: string,
  options: CustomSelectOptions,
  renderLogo: typeof renderProviderLogoSvg | undefined
): void {
  const parent = select.parentElement;
  if (!parent) return;
  if (select.dataset.customSelectInitialized === "1") return;
  select.dataset.customSelectInitialized = "1";

  const inline = options.inline === true;
  const onChange = options.onChange;
  if (onChange) {
    select.addEventListener("change", () => onChange(select));
  }

  const doc = resolveCreationDocument(select);

  const wrapper = doc.createElement("div");
  wrapper.className = wrapperClass;

  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.className = "custom-select-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", inline ? "true" : "false");

  const fieldLabel = resolveFieldLabel(select);
  const selectLabel = select.getAttribute("aria-label");
  if (fieldLabel) {
    if (!fieldLabel.id) {
      fieldLabel.id = `custom-select-label-${++customSelectSeq}`;
    }
    trigger.id = `custom-select-trigger-${++customSelectSeq}`;
    fieldLabel.htmlFor = trigger.id;
  }

  const valueSpan = doc.createElement("span");
  valueSpan.className = "custom-select-value";
  if (fieldLabel) {
    valueSpan.id = `custom-select-value-${++customSelectSeq}`;
    trigger.setAttribute("aria-labelledby", `${fieldLabel.id} ${valueSpan.id}`);
  }
  const syncLabelBasedName = (): void => {
    if (fieldLabel || !selectLabel) return;
    trigger.setAttribute("aria-label", `${selectLabel} ${valueSpan.textContent}`.trim());
  };

  const arrow = doc.createElement("span");
  arrow.className = "custom-select-arrow";
  arrow.innerHTML = renderControlIcon("chevronDown");

  trigger.appendChild(valueSpan);
  trigger.appendChild(arrow);

  const dropdown = doc.createElement("ul");
  dropdown.className = "custom-select-dropdown";
  if (inline) {
    dropdown.dataset.inline = "true";
    dropdown.hidden = false;
  } else {
    dropdown.hidden = true;
  }
  dropdown.id = `custom-select-dropdown-${++customSelectSeq}`;
  dropdown.setAttribute("role", "listbox");
  if (fieldLabel) {
    dropdown.setAttribute("aria-labelledby", fieldLabel.id);
  } else if (selectLabel) {
    dropdown.setAttribute("aria-label", selectLabel);
  }
  trigger.setAttribute("aria-controls", dropdown.id);

  let optionNodes: HTMLLIElement[] = [];
  let groupHeaders: Array<{ group: string; el: HTMLLIElement }> = [];

  const syncGroupHeaderVisibility = (): void => {
    for (const { group, el } of groupHeaders) {
      const hasVisible = optionNodes.some((node) => node.dataset.group === group && !node.hidden);
      el.hidden = !hasVisible;
      el.style.display = hasVisible ? "" : "none";
    }
  };

  parent.insertBefore(wrapper, select);
  wrapper.appendChild(select);
  select.style.display = "none";
  wrapper.appendChild(trigger);
  wrapper.appendChild(dropdown);
  if (!inline) {
    customSelectDismissal.observeDropdown(dropdown);
  }

  const setExpanded = (open: boolean): void => {
    trigger.setAttribute("aria-expanded", open ? "true" : "false");
  };

  const markSelected = (option: HTMLElement): void => {
    optionNodes.forEach((o) => {
      o.dataset.selected = "false";
      o.setAttribute("aria-selected", "false");
    });
    option.dataset.selected = "true";
    option.setAttribute("aria-selected", "true");
  };

  const syncDisplayFromValue = (): void => {
    const option = optionNodes.find((o) => o.dataset.value === select.value);
    const active = option ?? optionNodes[0];
    setSplitLabel(valueSpan, active?.dataset.triggerLabel || active?.textContent || "", active?.dataset.labelSuffix);
    if (option) {
      markSelected(option);
    } else {
      optionNodes.forEach((o) => {
        o.dataset.selected = "false";
        o.setAttribute("aria-selected", "false");
      });
    }
    if (active?.dir) {
      valueSpan.dir = active.dir;
    } else {
      valueSpan.removeAttribute("dir");
    }
    syncLabelBasedName();
  };
  let slots: CustomSelectSlots = {};
  let placedTriggerExtra: HTMLElement | null = null;

  const shouldEnableSearch = (): boolean =>
    options.searchable !== undefined
      ? options.searchable
      : select.options.length >= CUSTOM_SELECT_SEARCH_THRESHOLD;

  const shouldAlignRight = (): boolean =>
    dropdown.querySelector(":scope > .biliscript-bilingual-popover") !== null ||
    Boolean(wrapper.closest(".biliscript-set-row"));

  const resolveDropdownOrigin = (): string => {
    const vertical = dropdown.dataset.placement === "top" ? "bottom" : "top";
    const horizontal = shouldAlignRight() ? "right" : "left";
    return `${vertical} ${horizontal}`;
  };

  const floatingDropdown = inline
    ? null
    : createFloatingDropdownPositioner({
        dropdown,
        getAnchor: () => wrapper,
        matchAnchorWidth: false,
        alignRight: shouldAlignRight
      });

  const closeList = (
    refocusTrigger: boolean,
    closeOpts: { animate?: boolean; durationMs?: number } = {}
  ): void => {
    if (inline) {
      searchableList.reset();
      syncGroupHeaderVisibility();
      return;
    }
    const wasOpen = !dropdown.hidden;
    const animate = closeOpts.animate !== false;
    const fallbackOrigin = resolveDropdownOrigin();
    dropdown.hidden = true;
    customSelectDismissal.sync();
    setExpanded(false);
    searchableList.reset();
    syncGroupHeaderVisibility();
    if (refocusTrigger) {
      trigger.focus({ preventScroll: true });
      const activeEl = resolveNodeDocument(dropdown).activeElement;
      if (isHtmlElement(activeEl) && dropdown.contains(activeEl)) {
        activeEl.blur();
      }
    }
    if (!wasOpen) {
      if (!animate) {
        cancelTriggerAnimations(dropdown);
        cancelTriggerExit(dropdown);
        floatingDropdown?.close();
      }
      return;
    }
    if (!animate) {
      cancelTriggerAnimations(dropdown);
      cancelTriggerExit(dropdown);
      floatingDropdown?.close();
      return;
    }
    floatingDropdown?.detachListeners();
    animateTriggerExit({
      target: dropdown,
      trigger,
      fallbackOrigin,
      durationMs: closeOpts.durationMs ?? TRIGGER_EXIT_DURATION_MS,
      onFinish: () => {
        if (dropdown.hidden) {
          floatingDropdown?.close();
        }
      }
    });
  };

  if (!inline) {
    dropdownClosers.set(dropdown, (opts) =>
      closeList(opts?.refocus ?? false, {
        ...(opts?.animate !== undefined ? { animate: opts.animate } : {}),
        ...(opts?.durationMs !== undefined ? { durationMs: opts.durationMs } : {})
      })
    );
  }

  const chooseOption = (option: HTMLElement): void => {
    const value = option.dataset.value;
    if (value === undefined) return;
    setCustomSelectValue(select, value);
    closeList(true);
    dispatchCrossDocEvent(select, "change", { bubbles: true });
  };

  const searchableList = createSearchableOptionList({
    dropdown,
    searchItemClass: "custom-select-search-item",
    searchInputClass: "custom-select-search-input",
    placeholder: "搜索...",
    ariaLabel: "搜索选项",
    emptyItemClass: "custom-select-empty",
    getOptions: () => optionNodes,
    isSearchEnabled: shouldEnableSearch,
    onSelect: chooseOption,
    onClose: closeList,
    onTab: () => closeList(true),
    onFilter: () => syncGroupHeaderVisibility(),
    isDisabled: () => trigger.disabled || trigger.getAttribute("aria-busy") === "true",
    preferSelectedOnSearchEnter: true,
    fallbackToSelectedOnRove: true,
    enableHomeEnd: true,
    enableSpaceSelect: true
  });

  const applySlots = (): void => {
    (slots.extras ?? []).forEach((extra) => {
      if (extra.parentElement !== dropdown) dropdown.appendChild(extra);
    });
    const triggerExtra = slots.triggerExtra ?? null;
    if (placedTriggerExtra && placedTriggerExtra !== triggerExtra) {
      if (placedTriggerExtra.id && trigger.getAttribute("aria-describedby") === placedTriggerExtra.id) {
        trigger.removeAttribute("aria-describedby");
      }
      placedTriggerExtra.remove();
    }
    placedTriggerExtra = triggerExtra;
    if (triggerExtra) {
      if (triggerExtra.parentElement !== trigger) trigger.insertBefore(triggerExtra, arrow);
      if (triggerExtra.id) trigger.setAttribute("aria-describedby", triggerExtra.id);
    }
    const host = slots.optionsHost ?? dropdown;
    searchableList.syncHost(host);
    for (const { group, el } of groupHeaders) {
      const firstInGroup = optionNodes.find((node) => node.dataset.group === group);
      if (firstInGroup && firstInGroup.parentElement === host) {
        host.insertBefore(el, firstInGroup);
      }
    }
    syncGroupHeaderVisibility();
  };

  const refreshOptionNodes = (): HTMLLIElement[] => {
    groupHeaders.forEach(({ el }) => el.remove());
    groupHeaders = [];
    optionNodes.forEach((node) => node.remove());
    optionNodes = Array.from(select.options).map((option) => buildOptionNode(option, renderLogo));
    const seenGroups = new Set<string>();
    for (const node of optionNodes) {
      const group = node.dataset.group || "";
      if (group && !seenGroups.has(group)) {
        seenGroups.add(group);
        const header = doc.createElement("li");
        header.className = "custom-select-group-label";
        header.setAttribute("role", "presentation");
        header.textContent = group;
        groupHeaders.push({ group, el: header });
      }
    }
    applySlots();
    syncDisplayFromValue();
    return optionNodes;
  };

  refreshOptionNodes();

  const isBusy = (): boolean => trigger.getAttribute("aria-busy") === "true";

  const applyState = (next: CustomSelectState): void => {
    if (next.disabled !== undefined) {
      trigger.disabled = next.disabled;
      select.disabled = next.disabled;
      if (next.disabled && !inline) closeList(true);
    }
    if (next.busy !== undefined) {
      trigger.setAttribute("aria-busy", next.busy ? "true" : "false");
    }
  };

  shellOps.set(select, {
    rebuild: refreshOptionNodes,
    syncDisplay: syncDisplayFromValue,
    state: applyState,
    slots: (next) => {
      slots = next;
      applySlots();
    },
    dismiss: () => closeList(true)
  });

  const openList = (): void => {
    if (inline || trigger.disabled || isBusy()) return;
    const wasOpen = !dropdown.hidden;
    closeAllCustomSelects(dropdown, { animate: true, durationMs: 120 });
    dropdown.hidden = false;
    dropdown.inert = false;
    if (dropdown.getAttribute("aria-hidden") === "true") {
      dropdown.removeAttribute("aria-hidden");
    }
    floatingDropdown?.open();
    customSelectDismissal.sync();
    setExpanded(true);
    searchableList.reset();
    syncGroupHeaderVisibility();
    if (!wasOpen) {
      animateTriggerEnter({
        target: dropdown,
        trigger,
        fallbackOrigin: resolveDropdownOrigin()
      });
    }
    if (shouldEnableSearch()) {
      searchableList.searchInput.focus({ preventScroll: true });
    } else {
      (optionNodes.find((o) => o.dataset.selected === "true") || optionNodes[0])?.focus({ preventScroll: true });
    }
  };

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    if (inline || trigger.disabled || isBusy()) return;
    if (dropdown.hidden) {
      openList();
    } else {
      closeList(true);
    }
  });

  trigger.addEventListener("keydown", (e) => {
    if (inline || trigger.disabled || isBusy()) return;
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openList();
    }
  });

  dropdown.addEventListener("click", (e) => {
    const option = isElementNode(e.target) ? e.target.closest<HTMLElement>(".custom-select-option") : null;
    if (!option) return;
    e.stopPropagation();
    if (trigger.disabled || isBusy()) return;
    chooseOption(option);
  });
}
