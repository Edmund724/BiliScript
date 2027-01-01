import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import type { NotePromptPreset } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import { normalizeNotePromptPreset } from "@biliscript/core/settings/validators";
import { getNotePromptPresetLabel, NOTE_PROMPT_PRESET_OPTIONS } from "@biliscript/core/notes/note-prompts";
import { isElementNode, resolveNodeDocument, setInnerHtmlPreservingOpenerRealm } from "@biliscript/reader/shared/cross-doc";
import { pinOpenerRealmWrappers } from "../window/detached.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  createCollapsibleController,
  type CollapsibleController
} from "@biliscript/reader/ui/collapsible-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import type { ChatSurfaceStack } from "@biliscript/reader/views/chat-popovers";

export interface CreateChatNoteBarDeps {
  host: HTMLElement | null;
  hasSelectableModels: () => boolean;
  onPickVideoNote: () => void;
  onPresetChange?: (preset: NotePromptPreset) => void;
  onOpenMenu?: () => void;
  surfaceStack?: ChatSurfaceStack;
  parentSurfaceId?: string;
}

export interface ChatNoteBar {
  refresh: () => void;
  closeMenu: (options?: { restoreFocus?: boolean; immediate?: boolean }) => void;
  isMenuOpen: () => boolean;
  handleOutsideClick: (event: Event) => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

function currentNotePreset(): NotePromptPreset {
  return normalizeNotePromptPreset(state.settings?.notePromptPreset);
}

function buildAccordionNoteHtml(preset: NotePromptPreset, panelId: string): string {
  const label = getNotePromptPresetLabel(preset);
  const fullLabel = `生成视频笔记 · ${label}`;
  const optionsHtml = NOTE_PROMPT_PRESET_OPTIONS.map((option) => {
    const active = option.value === preset;
    return `<button type="button" class="chat-note-preset-item${active ? " is-active" : ""}" role="radio" aria-checked="${active ? "true" : "false"}" data-note-preset="${option.value}"><span class="chat-note-preset-item-label">${escapeHtml(option.label)}</span></button>`;
  }).join("");
  return (
    `<div class="chat-tools-note-accordion">` +
    `<div class="chat-tools-note-row">` +
    `<button type="button" class="chat-tools-note-main" title="${escapeHtml(fullLabel)}" aria-label="${escapeHtml(fullLabel)}">${renderUiIcon("notebookPen")}<span class="chat-tools-item-label chat-tools-note-label">${escapeHtml(fullLabel)}</span></button>` +
    `<button type="button" class="chat-tools-note-toggle" aria-controls="${escapeHtml(panelId)}" aria-expanded="false" aria-label="切换视频笔记预设" title="切换视频笔记预设">${READING_CHEVRON_DOWN_ICON}</button>` +
    `</div>` +
    `<div id="${escapeHtml(panelId)}" class="chat-tools-note-presets" role="radiogroup" aria-label="视频笔记预设" hidden><div class="chat-tools-note-presets-inner"><div class="chat-tools-note-presets-list">${optionsHtml}</div></div></div>` +
    `</div>`
  );
}

export function createChatNoteBar(deps: CreateChatNoteBarDeps): ChatNoteBar {
  let menuOpen = false;
  let rendered = false;
  let presetsCollapsible: CollapsibleController | null = null;
  const panelId = `${deps.host?.id || "biliscript-reading-chat-note-bar"}-presets`;

  function shouldShow(): boolean {
    return Boolean(
      deps.host
      && !chatSessionState.videoContextRemoved
      && chatSessionState.contextData
      && chatSessionState.contextData.isVideoContext !== false
      && chatSessionState.providers.length > 0
      && deps.hasSelectableModels()
    );
  }

  function getParts(): {
    accordion: HTMLElement | null;
    mainBtn: HTMLButtonElement | null;
    mainLabel: HTMLElement | null;
    toggle: HTMLButtonElement | null;
    presetsPanel: HTMLElement | null;
    items: HTMLButtonElement[];
  } {
    const accordion = deps.host?.querySelector<HTMLElement>(".chat-tools-note-accordion") ?? null;
    const mainBtn = accordion?.querySelector<HTMLButtonElement>(".chat-tools-note-main") ?? null;
    const mainLabel = mainBtn?.querySelector<HTMLElement>(".chat-tools-note-label") ?? null;
    const toggle = accordion?.querySelector<HTMLButtonElement>(".chat-tools-note-toggle") ?? null;
    const presetsPanel = accordion?.querySelector<HTMLElement>(".chat-tools-note-presets") ?? null;
    const items = presetsPanel ? [...presetsPanel.querySelectorAll<HTMLButtonElement>(".chat-note-preset-item")] : [];
    return { accordion, mainBtn, mainLabel, toggle, presetsPanel, items };
  }

  function syncMenuDom(immediate = false): void {
    const { accordion, toggle, presetsPanel } = getParts();
    if (!accordion || !toggle || !presetsPanel) {
      menuOpen = false;
      return;
    }
    accordion.classList.toggle("is-open", menuOpen);
    if (presetsCollapsible) {
      presetsCollapsible.setExpanded(menuOpen, { immediate });
    } else {
      toggle.setAttribute("aria-expanded", menuOpen ? "true" : "false");
    }
    presetsPanel.hidden = !menuOpen;
  }

  function openMenu(focusTarget: "none" | "first" | "last" = "none"): void {
    if (!rendered) {
      return;
    }
    deps.onOpenMenu?.();
    if (deps.surfaceStack) {
      deps.surfaceStack.open("note-bar", { focus: false });
    }
    menuOpen = true;
    syncMenuDom(false);
    if (focusTarget !== "none") {
      const { items } = getParts();
      const target = focusTarget === "last" ? items[items.length - 1] : items[0];
      target?.focus({ preventScroll: true });
    }
  }

  function closeMenu({
    restoreFocus = false,
    immediate = false
  }: { restoreFocus?: boolean; immediate?: boolean } = {}): void {
    if (!menuOpen) {
      if (immediate) {
        presetsCollapsible?.setExpanded(false, { immediate: true });
      }
      return;
    }
    const { toggle } = getParts();
    menuOpen = false;
    syncMenuDom(immediate);
    if (restoreFocus) {
      toggle?.focus({ preventScroll: true });
    }
  }

  function syncPresetDom(preset: NotePromptPreset): void {
    const { mainBtn, mainLabel, items } = getParts();
    const fullLabel = `生成视频笔记 · ${getNotePromptPresetLabel(preset)}`;
    if (mainBtn) {
      mainBtn.title = fullLabel;
      mainBtn.setAttribute("aria-label", fullLabel);
    }
    if (mainLabel) {
      mainLabel.textContent = fullLabel;
    }
    for (const item of items) {
      const active = item.dataset.notePreset === preset;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-checked", active ? "true" : "false");
    }
  }

  function applyPresetSelection(nextPreset: NotePromptPreset, restoreFocus: boolean): void {
    state.patchSettings({ notePromptPreset: nextPreset });
    void sendRuntimeMessage({ type: "save-settings", settings: { notePromptPreset: nextPreset } }).catch(() => null);
    deps.onPresetChange?.(nextPreset);
    syncPresetDom(nextPreset);
    closeMenu({ restoreFocus });
  }

  function ensureRendered(): void {
    if (!deps.host) {
      return;
    }
    if (rendered && deps.host.querySelector(".chat-tools-note-accordion")) {
      return;
    }
    presetsCollapsible?.destroy();
    presetsCollapsible = null;
    const preset = currentNotePreset();
    const wrapped = setInnerHtmlPreservingOpenerRealm(deps.host, buildAccordionNoteHtml(preset, panelId));
    pinOpenerRealmWrappers(wrapped);
    rendered = true;

    const { accordion, mainBtn, toggle, presetsPanel, items } = getParts();
    if (accordion && toggle && presetsPanel) {
      presetsCollapsible = createCollapsibleController({
        container: accordion,
        trigger: toggle,
        body: presetsPanel,
        initialExpanded: menuOpen
      });
      presetsPanel.hidden = !menuOpen;
    }
    mainBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      closeMenu();
      deps.onPickVideoNote();
    });
    toggle?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (menuOpen) {
        closeMenu();
        return;
      }
      openMenu(event.detail === 0 ? "first" : "none");
    });
    toggle?.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openMenu(event.key === "ArrowUp" ? "last" : "first");
      }
    });
    presetsPanel?.addEventListener("keydown", (event) => {
      if (!menuOpen) {
        return;
      }
      if (event.key === "Tab") {
        closeMenu();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        return;
      }
      const enabled = items.filter((item) => !item.disabled);
      if (!enabled.length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const doc = resolveNodeDocument(presetsPanel);
      const current = enabled.indexOf(doc.activeElement as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? enabled.length - 1
            : current < 0
              ? event.key === "ArrowUp"
                ? enabled.length - 1
                : 0
              : (current + (event.key === "ArrowUp" ? -1 : 1) + enabled.length) % enabled.length;
      enabled[next]?.focus({ preventScroll: true });
    });
    for (const item of items) {
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        const nextPreset = normalizeNotePromptPreset(item.dataset.notePreset);
        applyPresetSelection(nextPreset, event.detail === 0);
      });
    }
  }

  function handleOutsideClick(event: Event): void {
    if (!menuOpen) {
      return;
    }
    const { accordion } = getParts();
    if (!accordion) {
      closeMenu();
      return;
    }
    if (isElementNode(event.target) && accordion.contains(event.target)) {
      return;
    }
    closeMenu();
  }

  function handleEscapeKey(event: KeyboardEvent): boolean {
    if (!menuOpen || event.key !== "Escape") {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    closeMenu({ restoreFocus: true });
    return true;
  }

  function refresh(): void {
    if (!deps.host) {
      return;
    }
    if (!shouldShow()) {
      closeMenu({ immediate: true });
      deps.host.hidden = true;
      return;
    }
    ensureRendered();
    syncPresetDom(currentNotePreset());
    deps.host.hidden = false;
  }

  if (deps.surfaceStack) {
    deps.surfaceStack.register({
      id: "note-bar",
      kind: "inline-menu",
      parentId: deps.parentSurfaceId ?? "tools",
      escPriority: 35,
      isOpen: () => menuOpen,
      containsTarget: (target) => Boolean(getParts().accordion?.contains(target)),
      onClose: ({ restoreFocus = false, animate }) => {
        closeMenu({ restoreFocus, immediate: animate === false });
        return true;
      },
      onEscape: (event) => handleEscapeKey(event)
    });
  }

  return {
    refresh,
    closeMenu,
    isMenuOpen: () => menuOpen,
    handleOutsideClick,
    handleEscapeKey
  };
}
