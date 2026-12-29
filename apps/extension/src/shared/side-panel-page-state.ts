import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { contentEventBus } from "./content-event-bus.js";
import { sendRuntimeMessage } from "./messaging.js";
import {
  isExtensionContextInvalidated,
  isFirefoxRuntime,
  supportsBrowserSidePanel
} from "./runtime-capabilities.js";
import { watchStorageKeys } from "./watch-storage-keys.js";

const SIDE_PANEL_PAGE_STATE_SLOT_KEY = "__BILISCRIPT_SIDE_PANEL_PAGE_STATE__";
const RECONCILE_SETTLE_DELAY_MS = 450;

interface SidePanelPageStateSlot {
  readerSplitLayout: boolean;
  sidePanelOpen: boolean;
  restoreAfterFullscreen: boolean;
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
      restoreAfterFullscreen: false,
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
        const nextOpen = resp.open && slot.readerSplitLayout;
        if (slot.sidePanelOpen !== nextOpen) {
          setSidePanelOpenForTab(nextOpen);
          contentEventBus.emit("side-panel:state-changed", { open: nextOpen });
        }
      }
    })
    .catch(() => {});
}

export function isBrowserSidePanelModeEnabled(): boolean {
  const slot = getSlot();
  return slot.readerSplitLayout && (!isFirefoxRuntime() || slot.sidePanelOpen);
}

export function isSidePanelOpenForTab(): boolean {
  return getSlot().readerSplitLayout && getSlot().sidePanelOpen;
}

export function syncSidePanelModePreference(enabled: boolean): void {
  const slot = getSlot();
  const next = supportsBrowserSidePanel() && Boolean(enabled);
  const wasOpen = slot.sidePanelOpen;
  slot.readerSplitLayout = next;
  slot.preferenceKnown = true;
  slot.preferenceGeneration += 1;
  if (!next) slot.restoreAfterFullscreen = false;
  if (!next && wasOpen) {
    clearPendingReconcile(slot);
    slot.sidePanelOpen = false;
    slot.syncOpenReconcileListeners?.();
    contentEventBus.emit("side-panel:state-changed", { open: false });
  }
}

export function setSidePanelOpenForTab(open: boolean): void {
  const slot = getSlot();
  clearPendingReconcile(slot);
  if (open) {
    slot.restoreAfterFullscreen = false;
  } else if (slot.sidePanelOpen && slot.readerSplitLayout && !isFirefoxRuntime()) {
    const host = document.fullscreenElement;
    slot.restoreAfterFullscreen = !!host && (host.matches("video") || !!host.querySelector("video"));
  }
  slot.sidePanelOpen = Boolean(open);
  slot.syncOpenReconcileListeners?.();
}

export function scheduleSidePanelStateReconcile(delayMs = RECONCILE_SETTLE_DELAY_MS): void {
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
      document.removeEventListener("fullscreenchange", onFullscreenChange);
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
    if (event.persisted && slot.readerSplitLayout) {
      reconcileSidePanelStateFromBackground(slot);
    }
  };

  const onFullscreenChange = () => {
    if (!slot.restoreAfterFullscreen || document.fullscreenElement) return;
    slot.restoreAfterFullscreen = false;
    if (isSlotStale() || document.hidden || !slot.readerSplitLayout || slot.sidePanelOpen) return;
    void sendRuntimeMessage({ type: "side-panel-open-request" }).catch(() => {});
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

  contentEventBus.on("side-panel:state-changed", ({ open }) => setSidePanelOpenForTab(open));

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
    document.addEventListener("fullscreenchange", onFullscreenChange);
  }
  syncOpenReconcileListeners();
  reconcileSidePanelStateFromBackground(slot);
}
