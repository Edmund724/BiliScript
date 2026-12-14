import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { contentEventBus } from "./content-event-bus.js";
import { sendRuntimeMessage } from "./messaging.js";
import { supportsBrowserSidePanel } from "./runtime-capabilities.js";
import { watchStorageKeys } from "./watch-storage-keys.js";

const SIDE_PANEL_PAGE_STATE_SLOT_KEY = "__BILISCRIPT_SIDE_PANEL_PAGE_STATE__";

interface SidePanelPageStateSlot {
  readerSplitLayout: boolean;
  sidePanelOpen: boolean;
  preferenceKnown: boolean;
  initialized: boolean;
  preferenceGeneration: number;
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
      preferenceGeneration: 0
    };
    globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] = slot;
  }
  return slot;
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
    slot.sidePanelOpen = false;
    contentEventBus.emit("side-panel:state-changed", { open: false });
  }
}

export function setSidePanelOpenForTab(open: boolean): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  const slot = getSlot();
  slot.sidePanelOpen = Boolean(open);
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

  contentEventBus.on("side-panel:state-changed", ({ open }) => {
    slot.sidePanelOpen = Boolean(open);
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

  function reconcileSidePanelStateFromBackground(): void {
    const queryGen = slot.preferenceGeneration;
    void sendRuntimeMessage({ type: "side-panel-query-state" })
      .then((resp) => {
        if (!resp || !resp.ok) {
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
            contentEventBus.emit("side-panel:state-changed", { open: nextOpen });
          }
        }
      })
      .catch(() => {});
  }

  reconcileSidePanelStateFromBackground();

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onPageShow = (event: PageTransitionEvent) => {
      if (globalThis[SIDE_PANEL_PAGE_STATE_SLOT_KEY] !== slot) {
        window.removeEventListener("pageshow", onPageShow);
        return;
      }
      if (event.persisted && isBrowserSidePanelModeEnabled()) {
        reconcileSidePanelStateFromBackground();
      }
    };
    window.addEventListener("pageshow", onPageShow);
  }
}
