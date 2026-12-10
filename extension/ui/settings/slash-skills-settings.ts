import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  MAX_SLASH_COMMAND_LENGTH,
  MAX_SLASH_TEMPLATE_LENGTH,
  deleteCustomSlashSkill,
  isBuiltinSlashCommand,
  loadCustomSlashSkills,
  normalizeCustomSlashSkills,
  normalizeSlashCommand,
  upsertCustomSlashSkill,
  type CustomSlashSkill
} from "../../chat/slash-skills.js";
import { resolveNodeDocument } from "../../shared/cross-doc.js";
import type { StorageArea } from "../../shared/storage-area.js";
import {
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  shakeFormTargets,
  type FormErrorSlotController
} from "../form-error-feedback.js";
import { renderUiIcon } from "../icon-registry.js";
import type { SettingsElements } from "./elements.js";

export interface SlashSkillsSettingsDeps {
  storage?: StorageArea;
  onStatus: (message: string, isError?: boolean) => void;
  onChange?: () => void;
}

export interface SlashSkillsSettingsController {
  load: () => Promise<void>;
  applyStorageChanges: (changes: Record<string, chrome.storage.StorageChange>) => void;
  getSkills: () => CustomSlashSkill[];
  dispose: () => void;
}

interface EditorState {
  mode: "create" | "edit";
  editingId?: string;
  command: string;
  name: string;
  description: string;
  template: string;
}

export function bindSlashSkillsSettings(
  elements: Pick<SettingsElements, "slashSkillsList" | "slashSkillsEmpty" | "addSlashSkillBtn">,
  deps: SlashSkillsSettingsDeps
): SlashSkillsSettingsController {
  const { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn } = elements;
  let skills: CustomSlashSkill[] = [];
  let editor: EditorState | null = null;
  let busy = false;
  let disposed = false;
  let editorErrorSlot: FormErrorSlotController | null = null;
  let mountedEditorKey: string | null = null;

  const EDITOR_ERROR_ID = "biliscript-slash-skill-editor-error";

  function clearEditorErrorSlot(): void {
    editorErrorSlot?.destroy();
    editorErrorSlot = null;
    mountedEditorKey = null;
  }

  function computeEditorKey(state: EditorState | null): string | null {
    if (!state) return null;
    return `${state.mode}:${state.editingId ?? ""}`;
  }

  function syncEditorBusyState(): void {
    const editorEl = slashSkillsList.querySelector<HTMLElement>(".biliscript-slash-skill-editor");
    if (!editorEl) return;
    editorEl
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input, textarea, button")
      .forEach((control) => {
        control.disabled = busy;
      });
    slashSkillsList
      .querySelectorAll<HTMLButtonElement>(".biliscript-slash-skill-action-btn")
      .forEach((btn) => {
        btn.disabled = busy;
      });
    addSlashSkillBtn.disabled = busy || editor !== null;
  }

  function clearFieldError(control: HTMLElement): void {
    setControlInvalidState(control, false, { describedById: EDITOR_ERROR_ID });
    if (editorErrorSlot?.isOpen()) {
      editorErrorSlot.clear();
    }
  }

  function render(): void {
    const nextEditorKey = computeEditorKey(editor);
    if (
      editor &&
      nextEditorKey === mountedEditorKey &&
      slashSkillsList.querySelector(".biliscript-slash-skill-editor")
    ) {
      syncEditorBusyState();
      return;
    }

    clearEditorErrorSlot();
    const doc = resolveNodeDocument(slashSkillsList);
    slashSkillsList.innerHTML = "";

    const showEmpty = skills.length === 0 && !editor;
    slashSkillsEmpty.hidden = !showEmpty;
    slashSkillsList.hidden = showEmpty;

    for (const skill of skills) {
      if (editor?.mode === "edit" && editor.editingId === skill.id) {
        slashSkillsList.appendChild(buildEditorForm(doc, editor));
        mountedEditorKey = nextEditorKey;
        continue;
      }
      slashSkillsList.appendChild(buildSkillRow(doc, skill));
    }

    if (editor?.mode === "create") {
      slashSkillsList.appendChild(buildEditorForm(doc, editor));
      mountedEditorKey = nextEditorKey;
    }

    addSlashSkillBtn.disabled = busy || editor !== null;
  }

  function buildSkillRow(doc: Document, skill: CustomSlashSkill): HTMLElement {
    const row = doc.createElement("div");
    row.className = "biliscript-set-row biliscript-slash-skill-row";
    row.dataset.slashSkillId = skill.id;

    const info = doc.createElement("div");
    info.className = "biliscript-slash-skill-info";

    const head = doc.createElement("div");
    head.className = "biliscript-slash-skill-head";

    const cmd = doc.createElement("span");
    cmd.className = "biliscript-slash-skill-cmd";
    cmd.textContent = `/${skill.command}`;

    const name = doc.createElement("span");
    name.className = "biliscript-slash-skill-name";
    name.textContent = skill.name;

    head.append(cmd, name);
    info.appendChild(head);

    if (skill.description) {
      const desc = doc.createElement("div");
      desc.className = "biliscript-slash-skill-desc";
      desc.textContent = skill.description;
      info.appendChild(desc);
    }

    const actions = doc.createElement("div");
    actions.className = "biliscript-slash-skill-actions";

    const editBtn = doc.createElement("button");
    editBtn.type = "button";
    editBtn.className = "biliscript-slash-skill-action-btn";
    editBtn.dataset.slashSkillAction = "edit";
    editBtn.setAttribute("aria-label", `编辑 /${skill.command}`);
    editBtn.setAttribute("title", "编辑");
    editBtn.innerHTML = renderUiIcon("pencil", { size: 15 });
    editBtn.disabled = busy;
    editBtn.addEventListener("click", () => {
      if (busy) return;
      editor = {
        mode: "edit",
        editingId: skill.id,
        command: skill.command,
        name: skill.name,
        description: skill.description,
        template: skill.template
      };
      render();
      focusEditorCommandInput();
    });

    const deleteBtn = doc.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "biliscript-slash-skill-action-btn is-danger";
    deleteBtn.dataset.slashSkillAction = "delete";
    deleteBtn.setAttribute("aria-label", `删除 /${skill.command}`);
    deleteBtn.setAttribute("title", "删除");
    deleteBtn.innerHTML = renderUiIcon("trash", { size: 15 });
    deleteBtn.disabled = busy;
    deleteBtn.addEventListener("click", () => {
      if (busy) return;
      void handleDelete(skill);
    });

    actions.append(editBtn, deleteBtn);
    row.append(info, actions);
    return row;
  }

  function buildEditorForm(doc: Document, state: EditorState): HTMLElement {
    const box = doc.createElement("div");
    box.className = "biliscript-slash-skill-editor";
    box.dataset.slashSkillEditor = state.mode;

    const topGrid = doc.createElement("div");
    topGrid.className = "biliscript-slash-skill-editor-grid";

    const cmdWrap = doc.createElement("label");
    cmdWrap.className = "biliscript-slash-skill-field";
    const cmdLabel = doc.createElement("span");
    cmdLabel.className = "biliscript-slash-skill-field-label";
    cmdLabel.textContent = "触发指令";
    const cmdInput = doc.createElement("input");
    cmdInput.type = "text";
    cmdInput.className = "biliscript-set-input biliscript-slash-skill-cmd-input";
    cmdInput.placeholder = "例如：/paper-read";
    cmdInput.autocomplete = "off";
    cmdInput.spellcheck = false;
    cmdInput.value = state.command;
    cmdInput.disabled = busy;
    cmdInput.addEventListener("input", () => {
      state.command = cmdInput.value;
      clearFieldError(cmdInput);
    });
    cmdWrap.append(cmdLabel, cmdInput);

    const nameWrap = doc.createElement("label");
    nameWrap.className = "biliscript-slash-skill-field";
    const nameLabel = doc.createElement("span");
    nameLabel.className = "biliscript-slash-skill-field-label";
    nameLabel.textContent = "显示名称";
    const nameInput = doc.createElement("input");
    nameInput.type = "text";
    nameInput.className = "biliscript-set-input biliscript-slash-skill-name-input";
    nameInput.placeholder = "例如：论文精读";
    nameInput.autocomplete = "off";
    nameInput.value = state.name;
    nameInput.disabled = busy;
    nameInput.addEventListener("input", () => {
      state.name = nameInput.value;
    });
    nameWrap.append(nameLabel, nameInput);

    topGrid.append(cmdWrap, nameWrap);
    box.appendChild(topGrid);

    const descWrap = doc.createElement("label");
    descWrap.className = "biliscript-slash-skill-field";
    const descLabel = doc.createElement("span");
    descLabel.className = "biliscript-slash-skill-field-label";
    descLabel.textContent = "说明";
    const descInput = doc.createElement("input");
    descInput.type = "text";
    descInput.className = "biliscript-set-input biliscript-slash-skill-desc-input";
    descInput.placeholder = "例如：提取视频提到的论文方法与实验结论";
    descInput.autocomplete = "off";
    descInput.value = state.description;
    descInput.disabled = busy;
    descInput.addEventListener("input", () => {
      state.description = descInput.value;
    });
    descWrap.append(descLabel, descInput);
    box.appendChild(descWrap);

    const tplWrap = doc.createElement("label");
    tplWrap.className = "biliscript-slash-skill-field";
    const tplLabel = doc.createElement("span");
    tplLabel.className = "biliscript-slash-skill-field-label";
    tplLabel.textContent = "提示词模板";
    const tplInput = doc.createElement("textarea");
    tplInput.className = "biliscript-set-textarea biliscript-slash-skill-tpl-input";
    tplInput.rows = 4;
    tplInput.placeholder = "输入触发该指令时发送给 AI 的提示词…";
    tplInput.value = state.template;
    tplInput.disabled = busy;
    tplInput.addEventListener("input", () => {
      state.template = tplInput.value;
      clearFieldError(tplInput);
    });
    tplWrap.append(tplLabel, tplInput);
    box.appendChild(tplWrap);

    const errorSlot = createFormErrorSlot(doc, {
      id: EDITOR_ERROR_ID,
      className: "biliscript-slash-skill-editor-error",
      role: "alert",
      ariaLive: "assertive"
    });
    editorErrorSlot = errorSlot;
    box.appendChild(errorSlot.slot);

    const footer = doc.createElement("div");
    footer.className = "biliscript-slash-skill-editor-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "biliscript-reading-mini-btn biliscript-slash-skill-cancel-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.disabled = busy;
    cancelBtn.addEventListener("click", () => {
      if (busy) return;
      editor = null;
      render();
      addSlashSkillBtn.focus({ preventScroll: true });
    });

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "biliscript-reading-mini-btn is-primary biliscript-slash-skill-save-btn";
    saveBtn.textContent = "保存";
    saveBtn.disabled = busy;
    saveBtn.addEventListener("click", () => {
      if (busy) return;
      void handleSave(state);
    });

    footer.append(cancelBtn, saveBtn);
    box.appendChild(footer);

    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          editor = null;
          render();
          addSlashSkillBtn.focus({ preventScroll: true });
        }
      }
    });

    return box;
  }

  function focusEditorCommandInput(): void {
    slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")?.focus({
      preventScroll: true
    });
  }

  function validateEditorDraftLocally(
    state: EditorState
  ): Array<{ control: HTMLElement | null; message: string }> {
    const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input");
    const tplInput = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input");
    const issues: Array<{ control: HTMLElement | null; message: string }> = [];

    const rawCommand = String(state.command ?? "").trim().replace(/^\/+/, "");
    if (!rawCommand) {
      issues.push({ control: cmdInput, message: "请填写指令名" });
    } else if (rawCommand.length > MAX_SLASH_COMMAND_LENGTH) {
      issues.push({ control: cmdInput, message: `指令名不能超过 ${MAX_SLASH_COMMAND_LENGTH} 个字符` });
    } else {
      const normalized = normalizeSlashCommand(rawCommand);
      if (!normalized) {
        issues.push({ control: cmdInput, message: "指令名仅支持字母、数字、中文、连字符或下划线" });
      } else if (isBuiltinSlashCommand(normalized)) {
        issues.push({ control: cmdInput, message: `/${normalized} 为内置视频技能，请使用其他指令名` });
      } else if (skills.some((item) => item.command === normalized && item.id !== state.editingId)) {
        issues.push({ control: cmdInput, message: `/${normalized} 已存在，请更换指令名` });
      }
    }

    const template = String(state.template ?? "").replace(/\r\n?/g, "\n").trim();
    if (!template) {
      issues.push({ control: tplInput, message: "请填写提示词模板" });
    } else if (template.length > MAX_SLASH_TEMPLATE_LENGTH) {
      issues.push({ control: tplInput, message: `提示词模板不能超过 ${MAX_SLASH_TEMPLATE_LENGTH} 个字符` });
    }

    return issues;
  }

  async function handleSave(state: EditorState): Promise<void> {
    const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input");
    const tplInput = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input");
    setControlInvalidState(cmdInput, false, { describedById: EDITOR_ERROR_ID });
    setControlInvalidState(tplInput, false, { describedById: EDITOR_ERROR_ID });

    const localIssues = validateEditorDraftLocally(state);
    const firstIssue = localIssues[0];
    if (firstIssue) {
      for (const issue of localIssues) {
        setControlInvalidState(issue.control, true, { describedById: EDITOR_ERROR_ID });
      }
      editorErrorSlot?.show(firstIssue.message, { isError: true });
      deps.onStatus(firstIssue.message, true);
      shakeFormTargets(localIssues.map((issue) => issue.control));
      firstIssue.control?.focus();
      return;
    }

    editorErrorSlot?.clear();
    let saveError: string | null = null;
    busy = true;
    render();
    try {
      const result = await upsertCustomSlashSkill(
        {
          ...(state.editingId ? { id: state.editingId } : {}),
          command: state.command,
          name: state.name,
          description: state.description,
          template: state.template
        },
        deps.storage
      );
      if (disposed) {
        return;
      }
      if (!result.ok) {
        saveError = result.error;
        deps.onStatus(result.error, true);
        return;
      }
      skills = result.skills;
      editor = null;
      deps.onStatus(`已保存 /${result.saved.command}`);
      deps.onChange?.();
    } catch {
      if (!disposed) {
        saveError = "保存快捷指令失败";
        deps.onStatus(saveError, true);
      }
    } finally {
      busy = false;
      if (!disposed) {
        render();
        if (saveError && editor) {
          const activeCmd = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input");
          const activeTpl = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input");
          const saveBtn = slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn");
          editorErrorSlot?.show(saveError, { isError: true });
          if (saveError.includes("指令名") || saveError.includes("内置视频技能") || saveError.includes("已存在")) {
            setControlInvalidState(activeCmd, true, { describedById: EDITOR_ERROR_ID });
            shakeFormTarget(activeCmd);
            activeCmd?.focus();
          } else if (saveError.includes("提示词模板")) {
            setControlInvalidState(activeTpl, true, { describedById: EDITOR_ERROR_ID });
            shakeFormTarget(activeTpl);
            activeTpl?.focus();
          } else {
            shakeFormTarget(saveBtn);
          }
        }
      }
    }
  }

  async function handleDelete(skill: CustomSlashSkill): Promise<void> {
    busy = true;
    render();
    try {
      const next = await deleteCustomSlashSkill(skill.id, deps.storage);
      if (disposed) {
        return;
      }
      skills = next;
      if (editor?.editingId === skill.id) {
        editor = null;
      }
      deps.onStatus(`已删除 /${skill.command}`);
      deps.onChange?.();
    } catch {
      if (!disposed) {
        deps.onStatus("删除快捷指令失败", true);
      }
    } finally {
      busy = false;
      if (!disposed) {
        render();
      }
    }
  }

  const onAddClick = (): void => {
    if (busy || editor) {
      return;
    }
    editor = {
      mode: "create",
      command: "",
      name: "",
      description: "",
      template: ""
    };
    render();
    focusEditorCommandInput();
  };

  addSlashSkillBtn.addEventListener("click", onAddClick);
  render();

  return {
    async load(): Promise<void> {
      const loaded = await loadCustomSlashSkills(deps.storage);
      if (disposed) {
        return;
      }
      skills = loaded;
      render();
      deps.onChange?.();
    },
    applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void {
      if (!(CUSTOM_SLASH_SKILLS_STORAGE_KEY in changes)) {
        return;
      }
      skills = normalizeCustomSlashSkills(changes[CUSTOM_SLASH_SKILLS_STORAGE_KEY]?.newValue);
      if (editor?.mode === "edit" && editor.editingId && !skills.some((item) => item.id === editor?.editingId)) {
        editor = null;
      }
      if (!editor) {
        render();
      }
      deps.onChange?.();
    },
    getSkills: () => skills.map((item) => ({ ...item })),
    dispose(): void {
      disposed = true;
      slashSkillsList
        .querySelectorAll<HTMLElement>('[data-biliscript-form-shaking="1"]')
        .forEach((el) => cancelFormShake(el));
      clearEditorErrorSlot();
      addSlashSkillBtn.removeEventListener("click", onAddClick);
    }
  };
}
