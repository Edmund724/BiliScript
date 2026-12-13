import {
  detectLeadingSlashQuery,
  filterSlashSkills,
  listAllSlashSkills,
  loadCustomSlashSkills,
  matchLeadingSlashSkill,
  normalizeCustomSlashSkills,
  resolveSlashSkillDefinition,
  stripLeadingSlashToken,
  type CustomSlashSkill,
  type MatchedLeadingSlashSkill,
  type SlashSkillDefinition,
  type SlashSkillMeta
} from "../chat/slash-skills.js";
import { isElementNode, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import {
  createSuggestionMenuMotion,
  type SuggestionNavSource
} from "@biliscript/reader/ui/suggestion-menu-motion";
import type { ChatSurfaceStack } from "@biliscript/reader/reader/chat-popovers";

export interface CreateChatSlashSkillsUiDeps {
  input: HTMLTextAreaElement;
  menu: HTMLElement | null;
  backdrop?: HTMLElement | null;
  storage?: StorageArea;
  isVideoContextAvailable?: () => boolean;
  onAttachedChange?: () => void;
  onInputMutated?: () => void;
  onMenuOpen?: () => void;
  surfaceStack?: ChatSurfaceStack;
}

export interface ChatSlashSkillsUi {
  bind: () => () => void;
  reloadCustomSkills: () => Promise<void>;
  setCustomSkills: (skills: unknown) => void;
  getCustomSkills: () => CustomSlashSkill[];
  getAllSkills: () => SlashSkillDefinition[];
  getAttachedSkill: () => SlashSkillDefinition | null;
  hasAttachedSkill: () => boolean;
  extractSupplement: (rawText?: string) => string;
  syncFromInput: () => void;
  attachSkill: (skill: SlashSkillDefinition | SlashSkillMeta, opts?: { focusInput?: boolean }) => void;
  invokeSkillPicker: () => void;
  consumeAttachedSkill: (expectedSkillId: string) => boolean;
  clearAttachedSkill: (opts?: { focusInput?: boolean }) => void;
  closeMenu: (options?: { immediate?: boolean }) => void;
  isMenuOpen: () => boolean;
  handleInputKeyDown: (event: KeyboardEvent) => boolean;
  handleOutsideClick: (event: Event) => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

export function createChatSlashSkillsUi(deps: CreateChatSlashSkillsUiDeps): ChatSlashSkillsUi {
  const { input, menu } = deps;
  const backdrop =
    deps.backdrop ?? input.parentElement?.querySelector<HTMLElement>(".chat-input-backdrop") ?? null;
  const editorContainer = input.closest<HTMLElement>(".chat-input-editor");
  const menuMotion = menu
    ? createSuggestionMenuMotion({
        menu,
        trigger: input,
        fallbackOrigin: "bottom center",
        activeItemSelector: ".chat-slash-item"
      })
    : null;

  let customSkills: CustomSlashSkill[] = [];
  let attachedSkill: SlashSkillDefinition | null = null;
  let menuOpen = false;
  let filteredSkills: SlashSkillDefinition[] = [];
  let activeIndex = 0;
  let activeTriggerEnd = 0;
  let dismissedValue: string | null = null;

  function getAllSkills(): SlashSkillDefinition[] {
    return listAllSlashSkills(customSkills);
  }

  function isVideoContextAvailable(): boolean {
    return deps.isVideoContextAvailable ? deps.isVideoContextAvailable() : true;
  }

  function optionIdFor(index: number): string {
    const base = menu?.id || "biliscript-reading-chat-slash-menu";
    return `${base}-opt-${index}`;
  }

  function syncInputAria(): void {
    if (!menu) {
      return;
    }
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", menu.id);
    input.setAttribute("aria-expanded", menuOpen ? "true" : "false");
    if (menuOpen && filteredSkills.length > 0 && activeIndex >= 0 && activeIndex < filteredSkills.length) {
      input.setAttribute("aria-activedescendant", optionIdFor(activeIndex));
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function syncBackdropScroll(): void {
    if (!backdrop) {
      return;
    }
    backdrop.scrollTop = input.scrollTop;
    backdrop.scrollLeft = input.scrollLeft;
  }

  function renderBackdrop(matched: MatchedLeadingSlashSkill | null): void {
    const shouldHighlight = Boolean(matched && !menuOpen);
    if (!backdrop) {
      editorContainer?.classList.toggle("has-slash-highlight", false);
      return;
    }
    if (!shouldHighlight || !matched) {
      backdrop.innerHTML = "";
      editorContainer?.classList.remove("has-slash-highlight");
      return;
    }
    const doc = resolveNodeDocument(backdrop);
    backdrop.innerHTML = "";

    const tokenText = input.value.slice(0, matched.tokenEnd);
    const restText = input.value.slice(matched.tokenEnd);

    const mark = doc.createElement("mark");
    mark.className = "chat-input-slash-token";
    mark.dataset.slashSkillId = matched.skill.id;
    mark.dataset.slashCommand = matched.skill.command;
    mark.textContent = tokenText;

    backdrop.appendChild(mark);
    if (restText) {
      backdrop.appendChild(doc.createTextNode(restText.endsWith("\n") ? `${restText}\u200b` : restText));
    }
    editorContainer?.classList.add("has-slash-highlight");
    syncBackdropScroll();
  }

  function syncAttachedFromInput(options: { notify?: boolean } = {}): MatchedLeadingSlashSkill | null {
    const prevId = attachedSkill?.id ?? null;
    const matched = matchLeadingSlashSkill(input.value, getAllSkills());
    attachedSkill = matched ? matched.skill : null;
    renderBackdrop(matched);
    const nextId = attachedSkill?.id ?? null;
    if (options.notify !== false && prevId !== nextId) {
      deps.onAttachedChange?.();
    }
    return matched;
  }

  function closeMenu(options: { immediate?: boolean } = {}): void {
    const immediate = Boolean(options.immediate);
    if (!menuOpen && (!menu || (menu.hidden && !menu.hasAttribute("data-biliscript-closing")))) {
      syncInputAria();
      return;
    }
    menuOpen = false;
    filteredSkills = [];
    activeIndex = 0;
    activeTriggerEnd = 0;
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
    renderBackdrop(matchLeadingSlashSkill(input.value, getAllSkills()));
  }

  function populateMenuDom(): void {
    if (!menu) {
      return;
    }
    const doc = resolveNodeDocument(menu);
    menu.innerHTML = "";
    if (!filteredSkills.length) {
      const empty = doc.createElement("div");
      empty.className = "chat-slash-empty";
      empty.setAttribute("role", "status");
      empty.textContent = "未找到匹配的视频技能";
      menu.appendChild(empty);
      return;
    }

    filteredSkills.forEach((skill, index) => {
      const isSelected = index === activeIndex;
      const item = doc.createElement("button");
      item.type = "button";
      item.id = optionIdFor(index);
      item.className = isSelected ? "chat-slash-item is-active" : "chat-slash-item";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", isSelected ? "true" : "false");
      item.dataset.slashSkillId = skill.id;
      item.dataset.slashCommand = skill.command;

      const main = doc.createElement("span");
      main.className = "chat-slash-item-main";

      const cmd = doc.createElement("span");
      cmd.className = "chat-slash-item-cmd";
      cmd.textContent = `/${skill.command}`;

      const name = doc.createElement("span");
      name.className = "chat-slash-item-name";
      name.textContent = skill.name;

      main.append(cmd, name);
      item.appendChild(main);

      if (skill.description) {
        const desc = doc.createElement("span");
        desc.className = "chat-slash-item-desc";
        desc.textContent = skill.description;
        item.appendChild(desc);
      }

      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      item.addEventListener("mousemove", () => {
        if (activeIndex !== index) {
          setActiveIndex(index, "pointer");
        }
      });
      item.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectSkillFromMenu(skill);
      });

      menu.appendChild(item);
    });
  }

  function renderMenu(isOpening: boolean): void {
    if (!menu) {
      return;
    }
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
    if (!filteredSkills.length || !menu) {
      return;
    }
    const clamped = ((nextIndex % filteredSkills.length) + filteredSkills.length) % filteredSkills.length;
    activeIndex = clamped;
    const items = menu.querySelectorAll<HTMLButtonElement>(".chat-slash-item");
    items.forEach((item, idx) => {
      const active = idx === activeIndex;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-selected", active ? "true" : "false");
      if (active && typeof item.scrollIntoView === "function") {
        item.scrollIntoView({ block: "nearest" });
      }
    });
    menuMotion?.syncActiveIndicator(source);
    syncInputAria();
  }

  function attachSkill(
    skillOrMeta: SlashSkillDefinition | SlashSkillMeta,
    { focusInput = false }: { focusInput?: boolean } = {}
  ): void {
    const resolved = resolveSlashSkillDefinition(skillOrMeta, customSkills);
    const existing = matchLeadingSlashSkill(input.value, getAllSkills());
    const rest = existing ? existing.supplement : input.value.replace(/^[ \t]+/, "");
    const prefix = `/${resolved.command} `;
    dismissedValue = null;
    closeMenu();
    input.value = rest ? `${prefix}${rest}` : prefix;
    attachedSkill = resolved;
    renderBackdrop({
      skill: resolved,
      tokenEnd: prefix.length - 1,
      prefixEnd: prefix.length,
      supplement: rest
    });
    deps.onAttachedChange?.();
    deps.onInputMutated?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(prefix.length, prefix.length);
    }
  }

  function invokeSkillPicker(): void {
    if (!isVideoContextAvailable()) {
      return;
    }
    dismissedValue = null;
    const raw = input.value;
    if (!raw.trim()) {
      input.value = "/";
    } else {
      const matched = matchLeadingSlashSkill(raw, getAllSkills());
      if (matched) {
        input.value = matched.supplement ? `/ ${matched.supplement}` : "/";
      } else {
        const leadingToken = raw.match(/^\/([^\s/]*)(?:[ \t]+)?([\s\S]*)$/);
        if (leadingToken) {
          const rest = (leadingToken[2] ?? "").replace(/^[ \t]+/, "");
          input.value = rest ? `/ ${rest}` : "/";
        } else {
          const rest = raw.replace(/^[ \t]+/, "");
          input.value = rest ? `/ ${rest}` : "/";
        }
      }
    }
    input.focus({ preventScroll: true });
    input.setSelectionRange(1, 1);
    syncMenuFromInput();
    deps.onInputMutated?.();
  }

  function consumeAttachedSkill(expectedSkillId: string): boolean {
    const current = getAttachedSkill();
    if (!current || current.id !== expectedSkillId) {
      return false;
    }
    const matched = matchLeadingSlashSkill(input.value, getAllSkills());
    if (matched && matched.skill.id === expectedSkillId) {
      input.value = input.value.slice(matched.prefixEnd);
    }
    attachedSkill = null;
    renderBackdrop(null);
    deps.onAttachedChange?.();
    return true;
  }

  function clearAttachedSkill({ focusInput = false }: { focusInput?: boolean } = {}): void {
    const matched = matchLeadingSlashSkill(input.value, getAllSkills());
    if (!attachedSkill && !matched) {
      return;
    }
    if (matched) {
      input.value = input.value.slice(matched.prefixEnd);
    }
    attachedSkill = null;
    renderBackdrop(null);
    deps.onAttachedChange?.();
    deps.onInputMutated?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(0, 0);
    }
  }

  function selectSkillFromMenu(skill: SlashSkillDefinition): void {
    const remaining = stripLeadingSlashToken(input.value, activeTriggerEnd);
    const prefix = `/${skill.command} `;
    dismissedValue = null;
    closeMenu();
    input.value = remaining ? `${prefix}${remaining}` : prefix;
    syncAttachedFromInput();
    deps.onInputMutated?.();
    input.focus({ preventScroll: true });
    input.setSelectionRange(prefix.length, prefix.length);
  }

  function syncMenuFromInput(): void {
    if (!menu || !isVideoContextAvailable()) {
      closeMenu();
      syncAttachedFromInput();
      return;
    }
    if (dismissedValue !== null && input.value === dismissedValue) {
      closeMenu();
      syncAttachedFromInput();
      return;
    }
    if (dismissedValue !== null && input.value !== dismissedValue) {
      dismissedValue = null;
    }
    const selectionStart = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
    const match = detectLeadingSlashQuery(input.value, selectionStart);
    if (!match) {
      closeMenu();
      syncAttachedFromInput();
      return;
    }
    const wasOpen = menuOpen;
    filteredSkills = filterSlashSkills(getAllSkills(), match.query);
    activeTriggerEnd = match.triggerEnd;
    activeIndex = 0;
    menuOpen = true;
    if (!wasOpen) {
      deps.surfaceStack?.open("slash-menu", { focus: false });
      deps.onMenuOpen?.();
    }
    renderMenu(!wasOpen);
    syncAttachedFromInput();
  }

  function handleInputKeyDown(event: KeyboardEvent): boolean {
    if (event.isComposing) {
      return false;
    }
    if (menuOpen) {
      if (event.key === "ArrowDown") {
        if (filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex + 1);
          return true;
        }
        return false;
      }
      if (event.key === "ArrowUp") {
        if (filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex - 1);
          return true;
        }
        return false;
      }
      if (event.key === "Home") {
        if (filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(0);
          return true;
        }
        return false;
      }
      if (event.key === "End") {
        if (filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(filteredSkills.length - 1);
          return true;
        }
        return false;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        const chosen = filteredSkills[activeIndex];
        if (chosen) {
          event.preventDefault();
          event.stopPropagation();
          selectSkillFromMenu(chosen);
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
      !menuOpen &&
      event.key === "Backspace" &&
      input.selectionStart === input.selectionEnd
    ) {
      const caret = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
      const matched = matchLeadingSlashSkill(input.value, getAllSkills());
      if (matched && (caret === matched.prefixEnd || caret === matched.tokenEnd)) {
        event.preventDefault();
        input.value = input.value.slice(matched.prefixEnd);
        input.setSelectionRange(0, 0);
        syncAttachedFromInput();
        deps.onInputMutated?.();
        return true;
      }
    }

    return false;
  }

  function handleOutsideClick(event: Event): void {
    if (!menuOpen || !menu) {
      return;
    }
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

  function setCustomSkills(raw: unknown): void {
    const prevAttached = attachedSkill;
    customSkills = normalizeCustomSlashSkills(raw);
    if (prevAttached?.source === "custom") {
      const updated = customSkills.find((item) => item.id === prevAttached.id);
      if (updated && updated.command !== prevAttached.command) {
        const prevPrefix = `/${prevAttached.command}`;
        if (input.value.startsWith(prevPrefix)) {
          input.value = `/${updated.command}${input.value.slice(prevPrefix.length)}`;
        }
      }
    }
    syncAttachedFromInput();
    if (menuOpen) {
      syncMenuFromInput();
    }
  }

  async function reloadCustomSkills(): Promise<void> {
    const loaded = await loadCustomSlashSkills(deps.storage);
    setCustomSkills(loaded);
  }

  function getAttachedSkill(): SlashSkillDefinition | null {
    const matched = matchLeadingSlashSkill(input.value, getAllSkills());
    if (matched) {
      return { ...matched.skill };
    }
    return attachedSkill ? { ...attachedSkill } : null;
  }

  function extractSupplement(rawText: string = input.value): string {
    const matched = matchLeadingSlashSkill(rawText, getAllSkills());
    return matched ? matched.supplement : rawText;
  }

  function syncFromInput(): void {
    syncAttachedFromInput({ notify: true });
  }

  function bind(): () => void {
    const onInput = (): void => {
      syncMenuFromInput();
    };
    const onClick = (): void => {
      if (input.value.startsWith("/")) {
        syncMenuFromInput();
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (input.value.startsWith("/") || menuOpen) {
          syncMenuFromInput();
        }
      }
    };
    const onScroll = (): void => {
      syncBackdropScroll();
    };
    input.addEventListener("input", onInput);
    input.addEventListener("click", onClick);
    input.addEventListener("keyup", onKeyUp);
    input.addEventListener("scroll", onScroll);
    syncInputAria();
    syncAttachedFromInput({ notify: false });
    return () => {
      input.removeEventListener("input", onInput);
      input.removeEventListener("click", onClick);
      input.removeEventListener("keyup", onKeyUp);
      input.removeEventListener("scroll", onScroll);
      closeMenu({ immediate: true });
    };
  }

  if (deps.surfaceStack) {
    deps.surfaceStack.register({
      id: "slash-menu",
      kind: "inline-menu",
      escPriority: 45,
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
    reloadCustomSkills,
    setCustomSkills,
    getCustomSkills: () => customSkills.map((item) => ({ ...item })),
    getAllSkills,
    getAttachedSkill,
    hasAttachedSkill: () => getAttachedSkill() !== null,
    extractSupplement,
    syncFromInput,
    attachSkill,
    invokeSkillPicker,
    consumeAttachedSkill,
    clearAttachedSkill,
    closeMenu,
    isMenuOpen: () => menuOpen,
    handleInputKeyDown,
    handleOutsideClick,
    handleEscapeKey
  };
}
