import { isElementNode } from "../shared/cross-doc.js";
import {
  cancelNavTransition,
  runHorizontalLayerTransition,
  supportsWebAnimations
} from "../ui/nav-motion.js";
import { ids } from "./state.js";

export type HistoryExitFocus = "trigger" | "input" | "none";

export interface CreateReaderChatPopoversDeps {
  historyPopover: HTMLElement;
  modelPanel: HTMLElement;
  historyBtn: HTMLElement;
  modelChipBtn: HTMLElement;
  historyBackBtn?: HTMLElement | null;
  conversationInput?: HTMLElement | null;
  historyExitFocusEl?: HTMLElement | null;
  moreBtn?: HTMLElement | null;
  moreMenu?: HTMLElement | null;
  toolsBtn?: HTMLElement | null;
  toolsMenu?: HTMLElement | null;
  renderHistoryList: (options?: { revealCurrent?: boolean }) => void;
  settlePendingDeletion: () => void;
  cancelPendingSwitch?: () => void;
  exitLiveHistoryDetail?: () => boolean;
  resetLiveHistoryDetail?: () => void;
  renderModelPanel: () => void;
  onToolsMenuOpen?: () => void;
  onToolsMenuClose?: () => void;
}

export interface ReaderChatPopovers {
  openHistoryPopover: () => void;
  toggleHistoryPopover: (event?: Event) => void;
  hideHistoryPopover: (options?: { focus?: HistoryExitFocus }) => void;
  toggleModelPanel: (event?: Event) => void;
  hideModelPanel: (options?: { restoreFocus?: boolean }) => void;
  toggleMoreMenu: (event?: Event) => void;
  hideMoreMenu: (options?: { restoreFocus?: boolean }) => void;
  toggleToolsMenu: (event?: Event) => void;
  hideToolsMenu: (options?: { restoreFocus?: boolean }) => void;
  handleDocumentClick: (event: MouseEvent) => void;
  handleEscapeKey: (event: KeyboardEvent) => void;
}

export function createReaderChatPopovers(deps: CreateReaderChatPopoversDeps): ReaderChatPopovers {
  const { historyPopover, modelPanel, moreBtn, moreMenu, toolsBtn, toolsMenu } = deps;

  function focusWithoutScroll(element: HTMLElement | null | undefined): void {
    element?.focus({ preventScroll: true });
  }

  function collectVisibleChatSiblings(): HTMLElement[] {
    const parent = historyPopover.parentElement;
    if (!parent) return [];
    const result: HTMLElement[] = [];
    for (const child of Array.from(parent.children)) {
      if (
        isElementNode(child) &&
        child !== historyPopover &&
        !(child as HTMLElement).hidden &&
        !child.classList.contains("chat-note-draft-drawer")
      ) {
        result.push(child as HTMLElement);
      }
    }
    return result;
  }

  function clearHistoryClosingState(): void {
    historyPopover.removeAttribute("data-biliscript-closing");
    historyPopover.inert = false;
  }

  function setHistoryHidden(hidden: boolean, focus: HistoryExitFocus = "none"): void {
    const wasOpen = !historyPopover.hidden;
    const scope = historyPopover.parentElement;
    if (scope) {
      cancelNavTransition(scope);
    }
    clearHistoryClosingState();
    historyPopover.hidden = hidden;
    deps.historyBtn.setAttribute("aria-expanded", String(!hidden));
    if (!hidden) {
      if (!wasOpen && scope && supportsWebAnimations(historyPopover)) {
        runHorizontalLayerTransition({
          scope,
          direction: "forward",
          incoming: [{ el: historyPopover, distancePx: 20 }],
          title: historyPopover.querySelector<HTMLElement>(".chat-history-popover-title"),
          durationEnterMs: 200,
          durationExitMs: 110,
          enterDelayMs: 0
        });
      }
      focusWithoutScroll(deps.historyBackBtn);
    } else {
      if (wasOpen) {
        deps.cancelPendingSwitch?.();
        deps.settlePendingDeletion();
        if (scope && supportsWebAnimations(historyPopover)) {
          historyPopover.setAttribute("data-biliscript-closing", "1");
          historyPopover.inert = true;
          const incomingSiblings = collectVisibleChatSiblings();
          runHorizontalLayerTransition({
            scope,
            direction: "backward",
            outgoing: [{ el: historyPopover, distancePx: 20 }],
            incoming: incomingSiblings.map((el) => ({ el, distancePx: 14 })),
            durationEnterMs: 190,
            durationExitMs: 110,
            enterDelayMs: 20,
            onExitDone: () => {
              clearHistoryClosingState();
              deps.resetLiveHistoryDetail?.();
            }
          });
        } else {
          deps.resetLiveHistoryDetail?.();
        }
      }
      if (wasOpen && focus === "trigger") {
        focusWithoutScroll(deps.historyExitFocusEl ?? deps.historyBtn);
      } else if (wasOpen && focus === "input") {
        focusWithoutScroll(deps.conversationInput);
      }
    }
  }

  function hideOthers(except: HTMLElement): void {
    if (historyPopover !== except) setHistoryHidden(true);
    if (modelPanel !== except) setModelPanelHidden(true);
    if (moreMenu && moreMenu !== except) setMoreMenuHidden(true);
    if (toolsMenu && toolsMenu !== except) setToolsMenuHidden(true);
  }

  function setModelPanelHidden(hidden: boolean, restoreFocus = false): void {
    const wasOpen = !modelPanel.hidden;
    modelPanel.hidden = hidden;
    deps.modelChipBtn.classList.toggle("is-open", !hidden);
    deps.modelChipBtn.setAttribute("aria-haspopup", "true");
    deps.modelChipBtn.setAttribute("aria-controls", modelPanel.id);
    deps.modelChipBtn.setAttribute("aria-expanded", String(!hidden));
    if (hidden && wasOpen && restoreFocus) {
      deps.modelChipBtn.focus({ preventScroll: true });
    }
  }

  function setMoreMenuHidden(hidden: boolean, restoreFocus = false): void {
    const wasOpen = Boolean(moreMenu && !moreMenu.hidden);
    if (moreMenu) moreMenu.hidden = hidden;
    if (moreBtn) {
      moreBtn.setAttribute("aria-expanded", String(!hidden));
      moreBtn.classList.toggle("is-active", !hidden);
    }
    if (!moreMenu) {
      return;
    }
    if (!hidden) {
      focusWithoutScroll(
        moreMenu.querySelector<HTMLElement>(
          ".biliscript-reading-chat-more-item:not([hidden]), button:not([hidden]), input:not([hidden])"
        )
      );
    } else if (wasOpen && restoreFocus) {
      focusWithoutScroll(moreBtn);
    }
  }

  function setToolsMenuHidden(hidden: boolean, restoreFocus = false): void {
    const wasOpen = Boolean(toolsMenu && !toolsMenu.hidden);
    if (toolsMenu) toolsMenu.hidden = hidden;
    if (toolsBtn) {
      toolsBtn.setAttribute("aria-expanded", String(!hidden));
      toolsBtn.classList.toggle("is-open", !hidden);
    }
    if (hidden && wasOpen) {
      deps.onToolsMenuClose?.();
      if (restoreFocus) {
        focusWithoutScroll(toolsBtn);
      }
    }
  }

  function openHistoryPopover(): void {
    hideOthers(historyPopover);
    if (historyPopover.hidden) {
      setHistoryHidden(false, "none");
    }
    deps.renderHistoryList({ revealCurrent: true });
  }

  function toggleHistoryPopover(event?: Event): void {
    event?.stopPropagation();
    const willShow = historyPopover.hidden;
    hideOthers(historyPopover);
    setHistoryHidden(!willShow, willShow ? "none" : "trigger");
    if (willShow) deps.renderHistoryList({ revealCurrent: true });
  }

  function hideHistoryPopover({ focus = "trigger" }: { focus?: HistoryExitFocus } = {}): void {
    setHistoryHidden(true, focus);
  }

  function toggleModelPanel(event?: Event): void {
    event?.stopPropagation();
    hideOthers(modelPanel);
    const willShow = modelPanel.hidden;
    setModelPanelHidden(!willShow, !willShow);
    if (willShow) deps.renderModelPanel();
  }

  function hideModelPanel({ restoreFocus = true }: { restoreFocus?: boolean } = {}): void {
    setModelPanelHidden(true, restoreFocus);
  }

  function toggleMoreMenu(event?: Event): void {
    event?.stopPropagation();
    if (!moreMenu) return;
    hideOthers(moreMenu);
    const willShow = moreMenu.hidden;
    setMoreMenuHidden(!willShow, !willShow);
  }

  function hideMoreMenu({ restoreFocus = false }: { restoreFocus?: boolean } = {}): void {
    setMoreMenuHidden(true, restoreFocus);
  }

  function toggleToolsMenu(event?: Event): void {
    event?.stopPropagation();
    if (!toolsMenu) return;
    hideOthers(toolsMenu);
    const willShow = toolsMenu.hidden;
    setToolsMenuHidden(!willShow, !willShow);
    if (willShow) deps.onToolsMenuOpen?.();
  }

  function hideToolsMenu({ restoreFocus = false }: { restoreFocus?: boolean } = {}): void {
    setToolsMenuHidden(true, restoreFocus);
  }

  function handleDocumentClick(event: MouseEvent): void {
    const target = isElementNode(event.target) ? event.target : null;
    if (!historyPopover.hidden) {
      if (target?.closest(`#${ids.readingChatHistoryPopover}, #${ids.readingChatHistoryBtn}`)) return;
      hideHistoryPopover();
      return;
    }
    if (!modelPanel.hidden) {
      if (target?.closest(`#${ids.readingChatModelPanel}, #${ids.readingChatModelChip}`)) return;
      setModelPanelHidden(true);
      return;
    }
    if (moreMenu && !moreMenu.hidden) {
      if (target?.closest(`#${ids.readingChatMoreMenu}, #${ids.readingChatMoreBtn}`)) return;
      hideMoreMenu();
      return;
    }
    if (toolsMenu && !toolsMenu.hidden) {
      if (target?.closest(`#${ids.readingChatToolsMenu}, #${ids.readingChatToolsBtn}`)) return;
      hideToolsMenu();
    }
  }

  function handleEscapeKey(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    if (!historyPopover.hidden) {
      event.preventDefault();
      if (deps.exitLiveHistoryDetail?.()) {
        return;
      }
      hideHistoryPopover();
      return;
    }
    if (!modelPanel.hidden) {
      event.preventDefault();
      hideModelPanel();
      return;
    }
    if (moreMenu && !moreMenu.hidden) {
      event.preventDefault();
      hideMoreMenu({ restoreFocus: true });
      return;
    }
    if (toolsMenu && !toolsMenu.hidden) {
      event.preventDefault();
      hideToolsMenu({ restoreFocus: true });
    }
  }

  return {
    openHistoryPopover,
    toggleHistoryPopover,
    hideHistoryPopover,
    toggleModelPanel,
    hideModelPanel,
    toggleMoreMenu,
    hideMoreMenu,
    toggleToolsMenu,
    hideToolsMenu,
    handleDocumentClick,
    handleEscapeKey
  };
}
