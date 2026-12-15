import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { contentEventBus } from "./content-event-bus.js";
import { sendRuntimeMessage } from "./messaging.js";
import {
  isExtensionContextInvalidated,
  supportsBrowserSidePanel
} from "./runtime-capabilities.js";
import { watchStorageKeys } from "./watch-storage-keys.js";

const SIDE_PANEL_PAGE_STATE_SLOT_KEY = "__BILISCRIPT_SIDE_PANEL_PAGE_STATE__";
const RECONCILE_SETTLE_DELAY_MS = 450;

interface SidePanelPageStateSlot {
  readerSplitLayout: boolean;
  sidePanelOpen: boolean;
  preferenceKnown: boolean;
  initialized: boolean;
  preferenceGeneration: number;
  reconcileTimer: ReturnType<typeof setTimeout> | null;
  syncOpenReconcileListeners?: () => void;
}

declare global {
  var __BILISCRIPT_SIDE_PANEL_PAGE_STATE__: SidePanelPageStateSlot | undefined;
}

function getSlot(): SidePanelPageStateSlot {
  let slot = globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY];
  if (!slot) {
    slot = {
      readerSplitLayout: Boolean(DEFAULT_SETTINGS.readerSplitLayout),
      sidePanelOpen: false,
      preferenceKnown: false,
      initialized: false,
      preferenceGeneration: 0,
      reconcileTimer: null
    };
    globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] = slot;
  }
  return slot;
}

function clearPendingReconcile(slot: SidePanelPageStateSlot): void {
  if (slot.reconcileTimer !== null) {
    clearTimeout(slot.reconcileTimer);
    slot.reconcileTimer = null;
  }
}

function reconcileSidePanelStateFromBackground(slot: SidePanelPageStateSlot): void {
  if (
    (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") ||
    globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] !== slot ||
    isExtensionContextInvalidated()
  ) {
    return;
  }
  const queryGen = slot.preferenceGeneration;
  void sendRuntimeMessage({ type: "side-panel-query-state" })
    .then((resp) => {
      if (globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] !== slot || !resp || !resp.ok) {
        return;
      }
      if (typeof resp.enabled === "boolean" && slot.preferenceGeneration === queryGen) {
        slot.readerSplitLayout = supportsBrowserSidePanel() && resp.enabled;
        slot.preferenceKnown = true;
      }
      if (typeof resp.open === "boolean") {
        const nextOpen = resp.open && isBrowserSidePanelModeEnabled();
        if (slot.sidePanelOpen !== nextOpen) {
          slot.sidePanelOpen = nextOpen;
          slot.syncOpenReconcileListeners?.();
          contentEventBus.emit("side-panel:state-changed", { open: nextOpen });
        }
      }
    })
    .catch(() => {});
}

export function isBrowserSidePanelModeEnabled(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  if (!supportsBrowserSidePanel()) {
    return false;
  }
  return getSlot().readerSplitLayout === true;
}

export function isSidePanelOpenForTab(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return isBrowserSidePanelModeEnabled() && getSlot().sidePanelOpen === true;
}

export function syncSidePanelModePreference(enabled: boolean): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  const slot = getSlot();
  const next = supportsBrowserSidePanel() && Boolean(enabled);
  const wasOpen = slot.sidePanelOpen;
  slot.readerSplitLayout = next;
  slot.preferenceKnown = true;
  slot.preferenceGeneration += 1;
  if (!next && wasOpen) {
    clearPendingReconcile(slot);
    slot.sidePanelOpen = false;
    slot.syncOpenReconcileListeners?.();
    contentEventBus.emit("side-panel:state-changed", { open: false });
  }
}

export function setSidePanelOpenForTab(open: boolean): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  const slot = getSlot();
  clearPendingReconcile(slot);
  slot.sidePanelOpen = Boolean(open);
  slot.syncOpenReconcileListeners?.();
}

export function scheduleSidePanelStateReconcile(delayMs = RECONCILE_SETTLE_DELAY_MS): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  if (!isSidePanelOpenForTab() || isExtensionContextInvalidated()) {
    return;
  }
  const slot = getSlot();
  clearPendingReconcile(slot);
  if (delayMs <= 0) {
    reconcileSidePanelStateFromBackground(slot);
    return;
  }
  slot.reconcileTimer = setTimeout(() => {
    slot.reconcileTimer = null;
    if (
      globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] !== slot ||
      !isSidePanelOpenForTab() ||
      isExtensionContextInvalidated()
    ) {
      return;
    }
    reconcileSidePanelStateFromBackground(slot);
  }, delayMs);
}

export function initSidePanelPageState(): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  const slot = getSlot();
  if (slot.initialized) {
    return;
  }
  slot.initialized = true;
  if (!supportsBrowserSidePanel()) {
    slot.readerSplitLayout = false;
    slot.sidePanelOpen = false;
    slot.preferenceKnown = true;
    return;
  }

  let openReconcileListenersBound = false;

  const isSlotStale = (): boolean =>
    globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] !== slot || isExtensionContextInvalidated();

  const detachOpenReconcileListeners = (): void => {
    clearPendingReconcile(slot);
    if (!openReconcileListenersBound) {
      return;
    }
    openReconcileListenersBound = false;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("resize", onWindowResize);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };

  const detachAllDomListeners = (): void => {
    detachOpenReconcileListeners();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pageshow", onPageShow);
    }
  };

  const syncOpenReconcileListeners = (): void => {
    if (isSlotStale()) {
      detachAllDomListeners();
      return;
    }
    if (!isSidePanelOpenForTab()) {
      detachOpenReconcileListeners();
      return;
    }
    if (openReconcileListenersBound) {
      return;
    }
    openReconcileListenersBound = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("focus", onWindowFocus);
      window.addEventListener("resize", onWindowResize);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (isSlotStale()) {
      detachAllDomListeners();
      return;
    }
    if (event.persisted && isBrowserSidePanelModeEnabled()) {
      reconcileSidePanelStateFromBackground(slot);
    }
  };

  const onVisibilityChange = () => {
    if (isSlotStale()) {
      detachAllDomListeners();
      return;
    }
    if (typeof document !== "undefined" && !document.hidden && isSidePanelOpenForTab()) {
      scheduleSidePanelStateReconcile();
    }
  };

  const onWindowFocus = () => {
    if (isSlotStale()) {
      detachAllDomListeners();
      return;
    }
    if (isSidePanelOpenForTab()) {
      scheduleSidePanelStateReconcile();
    }
  };

  const onWindowResize = () => {
    if (isSlotStale()) {
      detachAllDomListeners();
      return;
    }
    if (typeof document !== "undefined" && document.hidden) {
      return;
    }
    if (isSidePanelOpenForTab()) {
      scheduleSidePanelStateReconcile();
    }
  };

  slot.syncOpenReconcileListeners = syncOpenReconcileListeners;

  contentEventBus.on("side-panel:state-changed", ({ open }) => {
    clearPendingReconcile(slot);
    slot.sidePanelOpen = Boolean(open);
    syncOpenReconcileListeners();
  });

  watchStorageKeys(
    (changes) => {
      const change = changes.readerSplitLayout;
      if (!change) {
        return;
      }
      const next =
        change.newValue === undefined
          ? Boolean(DEFAULT_SETTINGS.readerSplitLayout)
          : Boolean(change.newValue);
      syncSidePanelModePreference(next);
    },
    { sync: ["readerSplitLayout"] }
  );

  const storageGen = slot.preferenceGeneration;
  void Promise.resolve(chrome.storage?.sync?.get?.("readerSplitLayout"))
    .then((data) => {
      if (slot.preferenceGeneration !== storageGen) {
        return;
      }
      if (data && Object.prototype.hasOwnProperty.call(data, "readerSplitLayout")) {
        syncSidePanelModePreference(Boolean(data.readerSplitLayout));
      }
    })
    .catch(() => {});

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pageshow", onPageShow);
  }
  syncOpenReconcileListeners();
  reconcileSidePanelStateFromBackground(slot);
}
