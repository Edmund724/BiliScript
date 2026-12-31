import {
  detectActiveAtMentionQuery,
  filterAtMentionItems,
  MAX_ATTACHED_AT_MENTIONS,
  stripAtMentionToken,
  type ActiveAtMentionQuery,
  type AtMentionItem
} from "../../chat/at-mentions.js";
import { isElementNode, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { activateListboxOption } from "../listbox-selection.js";
import {
  createComposerStripMotion,
  type ComposerStripMotion
} from "@biliscript/reader/ui/composer-strip-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  createSuggestionMenuMotion,
  type SuggestionNavSource
} from "@biliscript/reader/ui/suggestion-menu-motion";
import type { ChatSurfaceStack } from "@biliscript/reader/views/chat-popovers";

const CANDIDATES_TTL_MS = 5000;

export interface CreateChatAtMentionsUiDeps {
  pickCollection?: (source: "folders" | "watchlater", query: ActiveAtMentionQuery) => void;
  input: HTMLTextAreaElement;
  menu: HTMLElement | null;
  mentionBar: HTMLElement | null;
  loadCandidates: () => Promise<AtMentionItem[]>;
  isVideoContextAvailable?: () => boolean;
  onAttachedChange?: () => void;
  onInputMutated?: () => void;
  onMenuOpen?: () => void;
  onNotice?: (message: string, autoHideMs?: number) => void;
  surfaceStack?: ChatSurfaceStack;
}

export interface ChatAtMentionsUi {
  bind: () => () => void;
  getAttachedMentions: () => AtMentionItem[];
  hasAttachedMentions: () => boolean;
  attachMention: (item: AtMentionItem, opts?: { focusInput?: boolean }) => boolean;
  restoreAttachedMentions: (items: readonly AtMentionItem[]) => void;
  consumeAttachedMentions: (expectedIds?: readonly string[]) => boolean;
  clearAttachedMentions: (opts?: { focusInput?: boolean }) => void;
  invalidateCache: () => void;
  closeMenu: (options?: { immediate?: boolean }) => void;
  isMenuOpen: () => boolean;
  handleInputKeyDown: (event: KeyboardEvent) => boolean;
  handleOutsideClick: (event: Event) => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

export function createChatAtMentionsUi(deps: CreateChatAtMentionsUiDeps): ChatAtMentionsUi {
  const { input, menu, mentionBar } = deps;
  const mentionStripMotion: ComposerStripMotion | null = mentionBar ? createComposerStripMotion(mentionBar) : null;

  let attached: AtMentionItem[] = [];
  let cachedCandidates: AtMentionItem[] = [];
  let candidatesLoadedAt = 0;
  let loadingCandidates = false;
  let loadGeneration = 0;

  let menuOpen = false;
  type MenuItem = AtMentionItem | {
    source: "folders" | "watchlater"; category: "collections"; categoryLabel: string;
    id: string; label: string; subtitle?: string;
  };
  let filteredItems: MenuItem[] = [];
  let activeIndex = 0;
  const buttons: HTMLButtonElement[] = [];
  let activeTriggerStart = 0;
  let activeTriggerEnd = 0;
  let activeQuery = "";
  let dismissedValue: string | null = null;

  function isVideoContextAvailable(): boolean {
    return deps.isVideoContextAvailable ? deps.isVideoContextAvailable() : true;
  }

  function optionIdFor(index: number): string {
    const base = menu?.id || "biliscript-reading-chat-mention-menu";
    return `${base}-opt-${index}`;
  }

  function syncInputAria(): void {
    if (!menu) return;
    if (menuOpen) {
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-controls", menu.id);
      input.setAttribute("aria-expanded", "true");
      if (filteredItems.length > 0 && activeIndex >= 0 && activeIndex < filteredItems.length) {
        input.setAttribute("aria-activedescendant", optionIdFor(activeIndex));
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    } else if (input.getAttribute("aria-controls") === menu.id) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
  }

  function closeMenu(options: { immediate?: boolean } = {}): void {
    closeMentionMenu(options);
  }

  function renderMentionBar(): void {
    if (!mentionBar) return;
    const renderDom = () => {
      mentionBar.innerHTML = "";
      if (!attached.length) {
        mentionBar.hidden = true;
        return;
      }
      const doc = resolveNodeDocument(mentionBar);
      for (const item of attached) {
        const pill = doc.createElement("span");
        pill.className = "chat-mention-pill";
        pill.dataset.mentionId = item.id;
        pill.dataset.mentionCategory = item.category;

        const badge = doc.createElement("span");
        badge.className = "chat-mention-pill-badge";
        badge.textContent = `@${item.categoryLabel}`;

        const name = doc.createElement("span");
        name.className = "chat-mention-pill-name";
        name.textContent = item.label;
        name.title = item.label;

        const removeBtn = doc.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "chat-mention-pill-remove";
        removeBtn.setAttribute("aria-label", `移除引用 ${item.label}`);
        removeBtn.setAttribute("title", "移除引用");
        removeBtn.innerHTML = renderUiIcon("close", { size: 12 });
        removeBtn.addEventListener("click", () => {
          removeMentionById(item.id, { focusInput: true });
        });

        pill.append(badge, name, removeBtn);
        mentionBar.appendChild(pill);
      }
      mentionBar.hidden = false;
    };
    if (!mentionStripMotion) {
      renderDom();
      return;
    }
    mentionStripMotion.renderKeyedChips({
      itemSelector: ".chat-mention-pill",
      getKey: (el) => el.dataset.mentionId || "",
      nextVisible: attached.length > 0,
      enterOffsetY: 4,
      enterScaleFrom: 0.94,
      renderDom
    });
  }

  function removeMentionById(id: string, { focusInput = false }: { focusInput?: boolean } = {}): void {
    const next = attached.filter((item) => item.id !== id);
    if (next.length === attached.length) return;
    attached = next;
    renderMentionBar();
    deps.onAttachedChange?.();
    if (menuOpen) {
      recomputeAndRender();
    }
    if (focusInput) {
      input.focus({ preventScroll: true });
    }
  }

  const menuMotion = menu
    ? createSuggestionMenuMotion({
        menu,
        trigger: input,
        fallbackOrigin: "bottom center",
        activeItemSelector: ".chat-mention-item"
      })
    : null;

  function closeMentionMenu(options: { immediate?: boolean } = {}): void {
    const immediate = Boolean(options.immediate);
    if (!menuOpen && (!menu || (menu.hidden && !menu.hasAttribute("data-biliscript-closing")))) {
      syncInputAria();
      return;
    }
    menuOpen = false;
    filteredItems = [];
    buttons.length = 0;
    activeIndex = 0;
    activeTriggerStart = 0;
    activeTriggerEnd = 0;
    activeQuery = "";
    if (menu && menuMotion) {
      menuMotion.close({
        immediate,
        onSettled: () => {
          if (!menuOpen) {
            menu.innerHTML = "";
          }
        }
      });
    } else if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
    }
    syncInputAria();
  }

  function populateMenuDom(): void {
    if (!menu) return;
    const doc = resolveNodeDocument(menu);
    buttons.length = 0;
    menu.innerHTML = "";

    if (loadingCandidates && !cachedCandidates.length && !filteredItems.length) {
      const loading = doc.createElement("div");
      loading.className = "chat-slash-empty";
      loading.setAttribute("role", "status");
      loading.textContent = "正在检索历史视频、批注与已开标签页…";
      menu.appendChild(loading);
      return;
    }

    if (!filteredItems.length) {
      const empty = doc.createElement("div");
      empty.className = "chat-slash-empty";
      empty.setAttribute("role", "status");
      empty.textContent = "未找到可引用的视频、批注或分P";
      menu.appendChild(empty);
      return;
    }

    let lastCategory = "";
    filteredItems.forEach((item, index) => {
      if (item.category !== lastCategory) {
        lastCategory = item.category;
        const group = doc.createElement("div");
        group.className = "chat-mention-group";
        group.textContent = item.categoryLabel;
        menu.appendChild(group);
      }
      const isSelected = index === activeIndex;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.id = optionIdFor(index);
      btn.className = isSelected ? "chat-slash-item chat-mention-item is-active" : "chat-slash-item chat-mention-item";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.dataset.mentionId = item.id;
      btn.dataset.mentionCategory = item.category;

      const main = doc.createElement("span");
      main.className = "chat-slash-item-main";

      const badge = doc.createElement("span");
      badge.className = "chat-mention-item-tag";
      badge.textContent = `@${item.categoryLabel}`;

      const name = doc.createElement("span");
      name.className = "chat-slash-item-name";
      name.textContent = item.label;

      main.append(badge, name);
      btn.appendChild(main);

      if (item.subtitle) {
        const desc = doc.createElement("span");
        desc.className = "chat-slash-item-desc";
        desc.textContent = item.subtitle;
        btn.appendChild(desc);
      }

      btn.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      btn.addEventListener("mousemove", () => {
        if (activeIndex !== index) {
          setActiveIndex(index, "pointer");
        }
      });
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectItemFromMenu(item);
      });

      buttons.push(btn);
      menu.appendChild(btn);
    });
  }

  function renderMenu(isOpening: boolean): void {
    if (!menu) return;
    if (menuMotion) {
      if (isOpening) {
        menuMotion.open(populateMenuDom);
      } else {
        menuMotion.updateContent(populateMenuDom);
      }
    } else {
      populateMenuDom();
      menu.hidden = false;
    }
    syncInputAria();
  }

  function setActiveIndex(nextIndex: number, source: SuggestionNavSource = "keyboard"): void {
    if (!filteredItems.length || !menu) return;
    const clamped = ((nextIndex % filteredItems.length) + filteredItems.length) % filteredItems.length;
    const button = activateListboxOption(buttons, activeIndex, clamped, source);
    if (!button) return;
    activeIndex = clamped;
    menuMotion?.syncActiveIndicator(source, button);
    syncInputAria();
  }

  function recomputeAndRender(isOpening = false): void {
    const attachedIds = new Set(attached.map((item) => item.id));
    filteredItems = filterAtMentionItems(cachedCandidates, activeQuery, attachedIds);
    if (deps.pickCollection) {
      const sources: MenuItem[] = [];
      for (const source of ["folders", "watchlater"] as const) {
        const label = source === "folders" ? "B 站收藏夹" : "稍后再看";
        if (label.includes(activeQuery.trim())) {
          sources.push({ source, category: "collections", categoryLabel: "片单", label, id: source });
        }
      }
      const next = filteredItems.findIndex(item => item.category !== "open-tab");
      filteredItems.splice(next < 0 ? filteredItems.length : next, 0, ...sources);
    }
    activeIndex = filteredItems.length ? Math.min(activeIndex, filteredItems.length - 1) : 0;
    renderMenu(isOpening);
  }

  function ensureCandidatesFresh(): void {
    const now = Date.now();
    if (cachedCandidates.length > 0 && now - candidatesLoadedAt < CANDIDATES_TTL_MS) {
      return;
    }
    const gen = ++loadGeneration;
    loadingCandidates = true;
    void deps
      .loadCandidates()
      .then((items) => {
        if (gen !== loadGeneration) return;
        cachedCandidates = Array.isArray(items) ? items : [];
        candidatesLoadedAt = Date.now();
        loadingCandidates = false;
        if (menuOpen) {
          recomputeAndRender();
        }
      })
      .catch(() => {
        if (gen !== loadGeneration) return;
        loadingCandidates = false;
        if (menuOpen) {
          recomputeAndRender();
        }
      });
  }

  function attachMention(
    item: AtMentionItem,
    { focusInput = false }: { focusInput?: boolean } = {}
  ): boolean {
    if (attached.some((existing) => existing.id === item.id)) {
      return false;
    }
    if (attached.length >= MAX_ATTACHED_AT_MENTIONS) {
      return false;
    }
    attached = [...attached, { ...item }];
    renderMentionBar();
    deps.onAttachedChange?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
    }
    return true;
  }

  function restoreAttachedMentions(items: readonly AtMentionItem[]): void {
    if (!items.length) return;
    const seen = new Set(attached.map((m) => m.id));
    const additions = items.filter((item) => item?.id && !seen.has(item.id));
    if (!additions.length) return;
    attached = [...attached, ...additions].slice(0, MAX_ATTACHED_AT_MENTIONS);
    renderMentionBar();
    deps.onAttachedChange?.();
  }

  function consumeAttachedMentions(expectedIds?: readonly string[]): boolean {
    if (!attached.length) {
      return !expectedIds || expectedIds.length === 0;
    }
    if (expectedIds && expectedIds.length > 0) {
      const currentIds = attached.map((item) => item.id);
      if (
        currentIds.length !== expectedIds.length ||
        currentIds.some((id, idx) => id !== expectedIds[idx])
      ) {
        return false;
      }
    }
    attached = [];
    renderMentionBar();
    deps.onAttachedChange?.();
    return true;
  }

  function clearAttachedMentions({ focusInput = false }: { focusInput?: boolean } = {}): void {
    if (!attached.length) return;
    attached = [];
    renderMentionBar();
    deps.onAttachedChange?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
    }
  }

  function selectItemFromMenu(item: MenuItem): void {
    if ("source" in item) {
      const token = { triggerStart: activeTriggerStart, triggerEnd: activeTriggerEnd, query: activeQuery };
      closeMenu({ immediate: true });
      deps.pickCollection?.(item.source, token);
      return;
    }
    const isDuplicate = attached.some((existing) => existing.id === item.id);
    if (!isDuplicate && attached.length >= MAX_ATTACHED_AT_MENTIONS) {
      dismissedValue = input.value;
      closeMenu();
      deps.onNotice?.(`最多同时引用 ${MAX_ATTACHED_AT_MENTIONS} 项`, 3000);
      input.focus({ preventScroll: true });
      return;
    }
    const stripped = stripAtMentionToken(input.value, activeTriggerStart, activeTriggerEnd);
    dismissedValue = null;
    closeMenu();
    input.value = stripped.value;
    deps.onInputMutated?.();
    attachMention(item, { focusInput: true });
    input.setSelectionRange(stripped.caret, stripped.caret);
  }

  function syncMenuFromInput(): void {
    if (!menu || !isVideoContextAvailable()) {
      closeMenu();
      return;
    }
    if (dismissedValue !== null && input.value === dismissedValue) {
      closeMenu();
      return;
    }
    if (dismissedValue !== null && input.value !== dismissedValue) {
      dismissedValue = null;
    }
    const selectionStart = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
    const match = detectActiveAtMentionQuery(input.value, selectionStart);
    if (!match) {
      closeMenu();
      return;
    }
    const wasOpen = menuOpen;
    activeTriggerStart = match.triggerStart;
    activeTriggerEnd = match.triggerEnd;
    activeQuery = match.query;
    activeIndex = 0;
    menuOpen = true;
    if (!wasOpen) {
      deps.surfaceStack?.open("mention-menu", { focus: false });
      deps.onMenuOpen?.();
      ensureCandidatesFresh();
    }
    recomputeAndRender(!wasOpen);
  }

  function handleInputKeyDown(event: KeyboardEvent): boolean {
    if (event.isComposing) {
      return false;
    }
    if (menuOpen) {
      if (event.key === "ArrowDown") {
        if (filteredItems.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex + 1);
          return true;
        }
        return false;
      }
      if (event.key === "ArrowUp") {
        if (filteredItems.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex - 1);
          return true;
        }
        return false;
      }
      if (event.key === "Home") {
        if (filteredItems.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(0);
          return true;
        }
        return false;
      }
      if (event.key === "End") {
        if (filteredItems.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(filteredItems.length - 1);
          return true;
        }
        return false;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        const chosen = filteredItems[activeIndex];
        if (chosen) {
          event.preventDefault();
          event.stopPropagation();
          selectItemFromMenu(chosen);
          return true;
        }
        closeMenu();
        return false;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismissedValue = input.value;
        closeMenu();
        return true;
      }
    }

    if (
      event.key === "Backspace" &&
      attached.length > 0 &&
      input.value === "" &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      const last = attached[attached.length - 1];
      if (last) {
        event.preventDefault();
        removeMentionById(last.id, { focusInput: true });
        return true;
      }
    }

    return false;
  }

  function handleOutsideClick(event: Event): void {
    if (!menuOpen || !menu) return;
    if (isElementNode(event.target) && (menu.contains(event.target) || input.contains(event.target))) {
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
    dismissedValue = input.value;
    closeMenu();
    input.focus({ preventScroll: true });
    return true;
  }

  function invalidateCache(): void {
    cachedCandidates = [];
    candidatesLoadedAt = 0;
  }

  function bind(): () => void {
    const onInput = (): void => {
      syncMenuFromInput();
    };
    const onClick = (): void => {
      if (input.value.includes("@") || menuOpen) {
        syncMenuFromInput();
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (input.value.includes("@") || menuOpen) {
          syncMenuFromInput();
        }
      }
    };
    input.addEventListener("input", onInput);
    input.addEventListener("click", onClick);
    input.addEventListener("keyup", onKeyUp);
    return () => {
      input.removeEventListener("input", onInput);
      input.removeEventListener("click", onClick);
      input.removeEventListener("keyup", onKeyUp);
      closeMenu({ immediate: true });
    };
  }

  if (deps.surfaceStack) {
    deps.surfaceStack.register({
      id: "mention-menu",
      kind: "inline-menu",
      escPriority: 50,
      isOpen: () => menuOpen,
      containsTarget: (target) => Boolean((menu && menu.contains(target)) || input.contains(target)),
      onClose: ({ animate }) => {
        closeMenu({ immediate: animate === false });
        return true;
      },
      onEscape: (event) => handleEscapeKey(event)
    });
  }

  return {
    bind,
    getAttachedMentions: () => attached.map((item) => ({ ...item })),
    hasAttachedMentions: () => attached.length > 0,
    attachMention,
    restoreAttachedMentions,
    consumeAttachedMentions,
    clearAttachedMentions,
    invalidateCache,
    closeMenu,
    isMenuOpen: () => menuOpen,
    handleInputKeyDown,
    handleOutsideClick,
    handleEscapeKey
  };
}
