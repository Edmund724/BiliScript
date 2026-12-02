import {
  detectLeadingSlashQuery,
  filterSlashSkills,
  listAllSlashSkills,
  loadCustomSlashSkills,
  normalizeCustomSlashSkills,
  resolveSlashSkillDefinition,
  stripLeadingSlashToken,
  type CustomSlashSkill,
  type SlashSkillDefinition,
  type SlashSkillMeta
} from "../chat/slash-skills.js";
import { isElementNode, resolveNodeDocument } from "../shared/cross-doc.js";
import type { StorageArea } from "../shared/storage-area.js";
import { renderUiIcon } from "../ui/icon-registry.js";

const DEFAULT_INPUT_PLACEHOLDER = "回车发送，Shift+Enter 换行";
const SKILL_ATTACHED_PLACEHOLDER = "补充限定说明（可留空直接回车发送）";

export interface CreateChatSlashSkillsUiDeps {
  input: HTMLTextAreaElement;
  menu: HTMLElement | null;
  skillBar: HTMLElement | null;
  storage?: StorageArea;
  isVideoContextAvailable?: () => boolean;
  onAttachedChange?: () => void;
  onInputMutated?: () => void;
  onMenuOpen?: () => void;
}

export interface ChatSlashSkillsUi {
  bind: () => () => void;
  reloadCustomSkills: () => Promise<void>;
  setCustomSkills: (skills: unknown) => void;
  getCustomSkills: () => CustomSlashSkill[];
  getAllSkills: () => SlashSkillDefinition[];
  getAttachedSkill: () => SlashSkillDefinition | null;
  hasAttachedSkill: () => boolean;
  attachSkill: (skill: SlashSkillDefinition | SlashSkillMeta, opts?: { focusInput?: boolean }) => void;
  consumeAttachedSkill: (expectedSkillId: string) => boolean;
  clearAttachedSkill: (opts?: { focusInput?: boolean }) => void;
  closeMenu: () => void;
  isMenuOpen: () => boolean;
  handleInputKeyDown: (event: KeyboardEvent) => boolean;
  handleOutsideClick: (event: Event) => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

export function createChatSlashSkillsUi(deps: CreateChatSlashSkillsUiDeps): ChatSlashSkillsUi {
  const { input, menu, skillBar } = deps;
  const originalPlaceholder = input.getAttribute("placeholder") || DEFAULT_INPUT_PLACEHOLDER;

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

  function closeMenu(): void {
    if (!menuOpen && (!menu || menu.hidden)) {
      syncInputAria();
      return;
    }
    menuOpen = false;
    filteredSkills = [];
    activeIndex = 0;
    activeTriggerEnd = 0;
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
    }
    syncInputAria();
  }

  function renderSkillBar(): void {
    if (!skillBar) {
      return;
    }
    skillBar.innerHTML = "";
    if (!attachedSkill) {
      skillBar.hidden = true;
      input.setAttribute("placeholder", originalPlaceholder);
      return;
    }
    const doc = resolveNodeDocument(skillBar);
    const pill = doc.createElement("span");
    pill.className = "chat-skill-pill";
    pill.dataset.slashSkillId = attachedSkill.id;
    pill.dataset.slashCommand = attachedSkill.command;

    const cmd = doc.createElement("span");
    cmd.className = "chat-skill-pill-cmd";
    cmd.textContent = `/${attachedSkill.command}`;

    const name = doc.createElement("span");
    name.className = "chat-skill-pill-name";
    name.textContent = attachedSkill.name;

    const removeBtn = doc.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chat-skill-pill-remove";
    removeBtn.setAttribute("aria-label", `移除技能 /${attachedSkill.command}`);
    removeBtn.setAttribute("title", "移除技能");
    removeBtn.innerHTML = renderUiIcon("close", { size: 12 });
    removeBtn.addEventListener("click", () => {
      clearAttachedSkill({ focusInput: true });
    });

    pill.append(cmd, name, removeBtn);
    skillBar.appendChild(pill);
    skillBar.hidden = false;
    input.setAttribute("placeholder", SKILL_ATTACHED_PLACEHOLDER);
  }

  function renderMenu(): void {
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
      menu.hidden = false;
      syncInputAria();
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
          setActiveIndex(index);
        }
      });
      item.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectSkillFromMenu(skill);
      });

      menu.appendChild(item);
    });

    menu.hidden = false;
    syncInputAria();
  }

  function setActiveIndex(nextIndex: number): void {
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
    syncInputAria();
  }

  function attachSkill(
    skillOrMeta: SlashSkillDefinition | SlashSkillMeta,
    { focusInput = false }: { focusInput?: boolean } = {}
  ): void {
    attachedSkill = resolveSlashSkillDefinition(skillOrMeta, customSkills);
    renderSkillBar();
    deps.onAttachedChange?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
    }
  }

  function consumeAttachedSkill(expectedSkillId: string): boolean {
    if (!attachedSkill || attachedSkill.id !== expectedSkillId) {
      return false;
    }
    clearAttachedSkill();
    return true;
  }

  function clearAttachedSkill({ focusInput = false }: { focusInput?: boolean } = {}): void {
    if (!attachedSkill) {
      return;
    }
    attachedSkill = null;
    renderSkillBar();
    deps.onAttachedChange?.();
    if (focusInput) {
      input.focus({ preventScroll: true });
    }
  }

  function selectSkillFromMenu(skill: SlashSkillDefinition): void {
    const remaining = stripLeadingSlashToken(input.value, activeTriggerEnd);
    dismissedValue = null;
    closeMenu();
    input.value = remaining;
    deps.onInputMutated?.();
    attachSkill(skill, { focusInput: true });
    input.setSelectionRange(input.value.length, input.value.length);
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
    const match = detectLeadingSlashQuery(input.value, selectionStart);
    if (!match) {
      closeMenu();
      return;
    }
    const wasOpen = menuOpen;
    filteredSkills = filterSlashSkills(getAllSkills(), match.query);
    activeTriggerEnd = match.triggerEnd;
    activeIndex = 0;
    menuOpen = true;
    if (!wasOpen) {
      deps.onMenuOpen?.();
    }
    renderMenu();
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
      event.key === "Backspace" &&
      attachedSkill &&
      input.value === "" &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      event.preventDefault();
      clearAttachedSkill({ focusInput: true });
      return true;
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
    customSkills = normalizeCustomSlashSkills(raw);
    if (attachedSkill?.source === "custom") {
      const updated = customSkills.find((item) => item.id === attachedSkill?.id);
      if (updated) {
        attachedSkill = {
          id: updated.id,
          command: updated.command,
          name: updated.name,
          description: updated.description,
          source: "custom",
          template: updated.template
        };
        renderSkillBar();
      } else {
        clearAttachedSkill();
      }
    }
    if (menuOpen) {
      syncMenuFromInput();
    }
  }

  async function reloadCustomSkills(): Promise<void> {
    const loaded = await loadCustomSlashSkills(deps.storage);
    setCustomSkills(loaded);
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
    input.addEventListener("input", onInput);
    input.addEventListener("click", onClick);
    input.addEventListener("keyup", onKeyUp);
    syncInputAria();
    return () => {
      input.removeEventListener("input", onInput);
      input.removeEventListener("click", onClick);
      input.removeEventListener("keyup", onKeyUp);
    };
  }

  return {
    bind,
    reloadCustomSkills,
    setCustomSkills,
    getCustomSkills: () => customSkills.map((item) => ({ ...item })),
    getAllSkills,
    getAttachedSkill: () => (attachedSkill ? { ...attachedSkill } : null),
    hasAttachedSkill: () => attachedSkill !== null,
    attachSkill,
    consumeAttachedSkill,
    clearAttachedSkill,
    closeMenu,
    isMenuOpen: () => menuOpen,
    handleInputKeyDown,
    handleOutsideClick,
    handleEscapeKey
  };
}
