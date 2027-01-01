import { state } from "@biliscript/reader/state/page-state";
import { activeById, getActiveReaderDocument } from "@biliscript/reader/shared/active-host";
import { isHtmlElement } from "@biliscript/reader/shared/cross-doc";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { hasReaderSettingsDropdownOpen } from "@biliscript/reader/views/settings-dropdown-open";
import { invalidateReaderSetupFlows } from "./setup-resume.js";

export { hasReaderSettingsDropdownOpen };
import { closeQuoteShareModal, isQuoteShareModalOpen } from "@biliscript/reader/views/quote-share-modal";
import {
  cancelNavTransition,
  runHorizontalLayerTransition,
  supportsWebAnimations
} from "@biliscript/reader/ui/nav-motion";
import { cancelPanelOverlapTransition } from "@biliscript/reader/ui/panel-switch-motion";

type SettingsBackInterceptor = () => boolean;
type SettingsCloseListener = () => void;

let settingsReturnFocus: HTMLElement | null = null;
let settingsBackInterceptor: SettingsBackInterceptor | null = null;
let settingsCloseListener: SettingsCloseListener | null = null;
const settingsClosedObservers = new Set<SettingsCloseListener>();
const settingsOpenedObservers = new Set<() => void>();

export function onReaderSettingsOpened(listener: () => void): () => void {
  settingsOpenedObservers.add(listener);
  return () => { settingsOpenedObservers.delete(listener); };
}

export function onReaderSettingsClosed(listener: SettingsCloseListener): () => void {
  settingsClosedObservers.add(listener);
  return () => {
    settingsClosedObservers.delete(listener);
  };
}

export function registerReaderSettingsBackInterceptor(
  interceptor: SettingsBackInterceptor | null
): () => void {
  settingsBackInterceptor = interceptor;
  return () => {
    if (settingsBackInterceptor === interceptor) {
      settingsBackInterceptor = null;
    }
  };
}

export function registerReaderSettingsCloseListener(
  listener: SettingsCloseListener | null
): () => void {
  settingsCloseListener = listener;
  return () => {
    if (settingsCloseListener === listener) {
      settingsCloseListener = null;
    }
  };
}

export function stepBackReaderSettings(): void {
  if (settingsBackInterceptor?.()) return;
  closeReaderSettingsMode();
}

export function focusWithoutScroll(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true });
}

function tryFocusReaderControl(control: HTMLElement | null): boolean {
  if (!control?.isConnected || control.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  focusWithoutScroll(control);
  return control.ownerDocument.activeElement === control;
}

export function focusReaderNavigation(): void {
  if (tryFocusReaderControl(activeById(ids.readingChatHistoryBtn))) return;
  const sidebar = activeById(ids.readingView)?.querySelector<HTMLElement>(".workspace-sidebar-toggle");
  if (tryFocusReaderControl(sidebar ?? null)) return;
  if (!tryFocusReaderControl(activeById(ids.readingChatInput))) {
    focusWithoutScroll(activeById(ids.readingCloseBtn));
  }
}

function collectActiveMainLayers(scriptPanel: HTMLElement): HTMLElement[] {
  return Array.from(scriptPanel.querySelectorAll<HTMLElement>(
    ":scope > .biliscript-reading-header:not([hidden]), :scope > .biliscript-reading-tab-body.is-active:not([hidden])"
  ));
}

export function projectReaderSettingsMode(options: { onExitSettled?: () => void } = {}): void {
  const expanded = state.reader.readingSettingsExpanded;
  const settingsPanel = activeById(ids.readingSettingsPanel);
  const settingsButton = activeById(ids.readingSettingsBtn);
  const scriptPanel = activeById(ids.readingScriptPanel);

  settingsButton?.classList.toggle("is-active", expanded);
  settingsButton?.setAttribute("aria-pressed", expanded ? "true" : "false");
  if (expanded) {
    scriptPanel?.setAttribute("data-biliscript-settings-open", "1");
  } else {
    scriptPanel?.removeAttribute("data-biliscript-settings-open");
  }

  if (!settingsPanel) {
    if (!expanded) {
      options.onExitSettled?.();
    }
    return;
  }

  const wasExpanded = !settingsPanel.hidden;
  if (wasExpanded === expanded) {
    if (!expanded) {
      options.onExitSettled?.();
    }
    return;
  }

  if (scriptPanel) {
    cancelNavTransition(scriptPanel);
    cancelPanelOverlapTransition(scriptPanel);
  }

  if (expanded) {
    settingsPanel.hidden = false;
    if (scriptPanel && supportsWebAnimations(settingsPanel)) {
      const outgoingMain = collectActiveMainLayers(scriptPanel);
      scriptPanel.setAttribute("data-biliscript-settings-motion", "opening");
      runHorizontalLayerTransition({
        scope: scriptPanel,
        direction: "forward",
        outgoing: outgoingMain.map((el) => ({ el, distancePx: 14 })),
        incoming: [{ el: settingsPanel, distancePx: 22 }],
        durationEnterMs: 230,
        durationExitMs: 110,
        enterDelayMs: 20,
        onExitDone: () => {
          if (scriptPanel.getAttribute("data-biliscript-settings-motion") === "opening") {
            scriptPanel.removeAttribute("data-biliscript-settings-motion");
          }
        }
      });
    }
    return;
  }

  if (scriptPanel && supportsWebAnimations(settingsPanel)) {
    settingsPanel.inert = true;
    settingsPanel.setAttribute("data-biliscript-settings-leaving", "1");
    settingsPanel.hidden = true;
    const incomingMain = collectActiveMainLayers(scriptPanel);
    scriptPanel.setAttribute("data-biliscript-settings-motion", "closing");
    runHorizontalLayerTransition({
      scope: scriptPanel,
      direction: "backward",
      outgoing: [{ el: settingsPanel, distancePx: 22 }],
      incoming: incomingMain.map((el) => ({ el, distancePx: 14 })),
      durationEnterMs: 190,
      durationExitMs: 120,
      enterDelayMs: 30,
      onExitDone: () => {
        settingsPanel.removeAttribute("data-biliscript-settings-leaving");
        settingsPanel.inert = false;
        options.onExitSettled?.();
      },
      onAllDone: () => {
        if (scriptPanel.getAttribute("data-biliscript-settings-motion") === "closing") {
          scriptPanel.removeAttribute("data-biliscript-settings-motion");
        }
      }
    });
  } else {
    settingsPanel.hidden = true;
    options.onExitSettled?.();
  }
}

export function openReaderSettingsMode(): void {
  if (isQuoteShareModalOpen()) {
    closeQuoteShareModal({ restoreFocus: true });
  }
  const activeDoc = getActiveReaderDocument();
  if (!state.reader.readingSettingsExpanded) {
    for (const listener of settingsOpenedObservers) listener();
    const activeElement = activeDoc.activeElement;
    settingsReturnFocus = isHtmlElement(activeElement)
      && activeElement.id !== ids.readingSettingsBtn
      && activeById(ids.readingView)?.contains(activeElement)
      ? activeElement
      : null;
  }
  state.reader.setSettingsExpanded(true);
  projectReaderSettingsMode();
  focusWithoutScroll(activeById(ids.readingSettingsBackBtn));
}

export function hasReaderSettingsOverlayOpen(): boolean {
  return (
    hasReaderSettingsDropdownOpen() ||
    getActiveReaderDocument().querySelector(
      '[data-panel-modal-host="1"]:not([data-biliscript-closing="1"])'
    ) !== null
  );
}

export function closeReaderSettingsMode({ restoreFocus = true }: { restoreFocus?: boolean } = {}): void {
  if (!state.reader.readingSettingsExpanded) return;
  state.reader.setSettingsExpanded(false);
  const closeListener = settingsCloseListener;
  projectReaderSettingsMode({
    onExitSettled: () => closeListener?.()
  });
  invalidateReaderSetupFlows("all");
  for (const observer of [...settingsClosedObservers]) {
    try {
      observer();
    } catch {
    }
  }
  if (restoreFocus) {
    if (!tryFocusReaderControl(settingsReturnFocus)) {
      const activeDoc = getActiveReaderDocument();
      const settingsPanel = activeById(ids.readingSettingsPanel);
      const active = activeDoc.activeElement;
      const focusAlreadyOutsideSettings =
        isHtmlElement(active)
        && active !== activeDoc.body
        && (!settingsPanel || !settingsPanel.contains(active));
      if (!focusAlreadyOutsideSettings) {
        focusReaderNavigation();
      }
    }
  }
  settingsReturnFocus = null;
}
