import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  MAX_SLASH_COMMAND_LENGTH,
  MAX_SLASH_TEMPLATE_LENGTH,
  deleteCustomSlashSkill,
  isBuiltinSlashCommand,
  loadCustomSlashSkills,
  normalizeCustomSlashSkills,
  normalizeSlashCommand,
  restoreCustomSlashSkillAtIndex,
  upsertCustomSlashSkill,
  type CustomSlashSkill,
  type CustomSlashSkillErrorField
} from "../../chat/slash-skills.js";
import { activeById, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { ids } from "@biliscript/reader/shared/dom-ids";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { confirmDialog, isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot
} from "@biliscript/reader/ui/flip-motion";
import {
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  shakeFormTargets,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  invalidatePanelUndoAction,
  pushPanelUndoAction
} from "@biliscript/reader/ui/undo-capsule";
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
  hasUnsavedChanges: () => boolean;
  discardUnsavedChanges: () => void;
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
  let editorBaseline: EditorState | null = null;
  let confirmingDiscard = false;
  let busy = false;
  let busyTarget: { action: "save" } | { action: "delete"; skillId: string } | null = null;
  let disposed = false;
  let editorErrorSlot: FormErrorSlotController | null = null;
  let mountedEditorKey: string | null = null;
  let hasRenderedRows = false;
  let writeSeq = 0;
  let pendingOwnWrite: CustomSlashSkill[] | null = null;

  const EDITOR_ERROR_ID = "biliscript-slash-skill-editor-error";

  function areSlashSkillListsEqual(
    left: readonly CustomSlashSkill[],
    right: readonly CustomSlashSkill[]
  ): boolean {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      const a = left[i];
      const b = right[i];
      if (
        !a ||
        !b ||
        a.id !== b.id ||
        a.command !== b.command ||
        a.name !== b.name ||
        a.description !== b.description ||
        a.template !== b.template
      ) {
        return false;
      }
    }
    return true;
  }

  function cancelListMotion(): void {
    cancelFlipExitGhosts(slashSkillsList);
    cancelFlipAnimations(slashSkillsList.querySelectorAll(".biliscript-slash-skill-row"));
  }

  const stopHostWatch = onActiveHostChange(() => {
    cancelListMotion();
  });

  function clearEditorErrorSlot(): void {
    editorErrorSlot?.destroy();
    editorErrorSlot = null;
    mountedEditorKey = null;
  }

  function hasUnsavedChanges(): boolean {
    if (disposed || !editor || !editorBaseline) return false;
    return (
      editor.command !== editorBaseline.command ||
      editor.name !== editorBaseline.name ||
      editor.description !== editorBaseline.description ||
      editor.template !== editorBaseline.template
    );
  }

  function closeEditorImmediate(options?: { focusAddButton?: boolean }): void {
    editor = null;
    editorBaseline = null;
    render();
    if (options?.focusAddButton) {
      addSlashSkillBtn.focus({ preventScroll: true });
    }
  }

  async function requestCloseEditor(): Promise<void> {
    if (disposed || busy || confirmingDiscard || isConfirmDialogOpen()) return;
    if (!hasUnsavedChanges()) {
      closeEditorImmediate({ focusAddButton: true });
      return;
    }
    confirmingDiscard = true;
    let confirmed = false;
    try {
      const doc = resolveNodeDocument(slashSkillsList);
      const mountHost =
        activeById(ids.readingView) ?? doc.getElementById(ids.readingView) ?? doc.body ?? undefined;
      confirmed = await confirmDialog({
        title: "放弃未保存修改",
        message: "当前表单有未保存的修改，离开后将丢失。确定放弃吗？",
        confirmText: "放弃修改",
        cancelText: "继续编辑",
        danger: true,
        ...(mountHost ? { mountHost } : {})
      });
    } finally {
      confirmingDiscard = false;
    }
    if (confirmed && !disposed && !busy) {
      closeEditorImmediate({ focusAddButton: true });
    }
  }

  function computeEditorKey(state: EditorState | null): string | null {
    if (!state) return null;
    return `${state.mode}:${state.editingId ?? ""}`;
  }

  function syncButtonBusyAttr(button: HTMLButtonElement | null | undefined, active: boolean): void {
    if (!button) return;
    if (active) {
      button.setAttribute("aria-busy", "true");
    } else {
      button.removeAttribute("aria-busy");
    }
  }

  function syncEditorBusyState(): void {
    const editorEl = slashSkillsList.querySelector<HTMLElement>(".biliscript-slash-skill-editor");
    if (!editorEl) return;
    editorEl
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input, textarea, button")
      .forEach((control) => {
        control.disabled = busy;
      });
    syncButtonBusyAttr(
      editorEl.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn"),
      busy && busyTarget?.action === "save"
    );
    slashSkillsList
      .querySelectorAll<HTMLButtonElement>(".biliscript-slash-skill-action-btn")
      .forEach((btn) => {
        btn.disabled = busy;
        const rowId = btn.closest<HTMLElement>(".biliscript-slash-skill-row")?.dataset.slashSkillId;
        syncButtonBusyAttr(
          btn,
          busy && busyTarget?.action === "delete" && btn.dataset.slashSkillAction === "delete" && rowId === busyTarget.skillId
        );
      });
    addSlashSkillBtn.disabled = busy || editor !== null;
  }

  function clearFieldError(control: HTMLElement): void {
    setControlInvalidState(control, false, { describedById: EDITOR_ERROR_ID });
    if (editorErrorSlot?.isOpen()) {
      editorErrorSlot.clear();
    }
  }

  function render(options?: { animate?: boolean }): void {
    const nextEditorKey = computeEditorKey(editor);
    if (
      editor &&
      nextEditorKey === mountedEditorKey &&
      slashSkillsList.querySelector(".biliscript-slash-skill-editor")
    ) {
      syncEditorBusyState();
      return;
    }

    const canAnimate = Boolean(options?.animate && !editor && slashSkillsList.isConnected && !slashSkillsList.hidden);
    const existingRows = Array.from(slashSkillsList.querySelectorAll<HTMLElement>(".biliscript-slash-skill-row"));
    const existingEntries: Array<readonly [string, HTMLElement]> = [];
    const existingIds = new Set<string>();
    if (canAnimate) {
      for (const row of existingRows) {
        const id = row.dataset.slashSkillId || "";
        if (!id) continue;
        existingEntries.push([id, row]);
        existingIds.add(id);
      }
    } else if (existingRows.length > 0) {
      cancelFlipAnimations(existingRows);
    }
    const snapshot = canAnimate && existingEntries.length > 0 ? captureKeyedFlipSnapshot(existingEntries) : null;
    if (snapshot) {
      const nextIds = new Set<string>(skills.map((item) => item.id));
      const removed = existingEntries.filter(([oldId]) => !nextIds.has(oldId));
      if (removed.length > 0 && removed.length <= 4) {
        for (const [oldId, oldEl] of removed) {
          animateFlipExit(oldEl, {
            host: slashSkillsList.parentElement,
            scope: slashSkillsList,
            guardTarget: slashSkillsList,
            rect: snapshot.getRect(oldId)
          });
        }
      }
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

    if (canAnimate && !showEmpty) {
      const nextRows = Array.from(slashSkillsList.querySelectorAll<HTMLElement>(".biliscript-slash-skill-row"));
      if (snapshot) {
        const nextEntries = nextRows.map((el): readonly [string, HTMLElement] => [el.dataset.slashSkillId || "", el]);
        snapshot.play(nextEntries, { spring: "crisp", axis: "y" });
      }
      if (hasRenderedRows || existingEntries.length > 0) {
        const added = nextRows.filter((el) => {
          const id = el.dataset.slashSkillId || "";
          return Boolean(id) && !existingIds.has(id);
        });
        if (added.length > 0 && added.length <= 4) {
          for (const el of added) {
            animateFlipEnter(el, { spring: "crisp", offsetY: -6, scaleFrom: 0.98 });
          }
        }
      }
    } else if (snapshot) {
      snapshot.cancel();
    }
    hasRenderedRows = !showEmpty && !editor;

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
      editorBaseline = { ...editor };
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
    syncButtonBusyAttr(deleteBtn, busy && busyTarget?.action === "delete" && busyTarget.skillId === skill.id);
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
      closeEditorImmediate({ focusAddButton: true });
    });

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "biliscript-reading-mini-btn is-primary biliscript-slash-skill-save-btn";
    saveBtn.textContent = "保存";
    saveBtn.disabled = busy;
    syncButtonBusyAttr(saveBtn, busy && busyTarget?.action === "save");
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
          void requestCloseEditor();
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
    let saveError: { message: string; field: CustomSlashSkillErrorField } | null = null;
    busy = true;
    busyTarget = { action: "save" };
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
        saveError = { message: result.error, field: result.field };
        deps.onStatus(result.error, true);
        return;
      }
      skills = result.skills;
      editor = null;
      editorBaseline = null;
      writeSeq += 1;
      invalidatePanelUndoAction(
        (action) =>
          action.kind === "slash-skill" &&
          (action.scopeKey === result.saved.command || action.targetKey === result.saved.id)
      );
      deps.onStatus(`已保存 /${result.saved.command}`);
      deps.onChange?.();
    } catch {
      if (!disposed) {
        saveError = { message: "保存快捷指令失败", field: "form" };
        deps.onStatus(saveError.message, true);
      }
    } finally {
      busy = false;
      busyTarget = null;
      if (!disposed) {
        render();
        if (saveError && editor) {
          const activeCmd = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input");
          const activeTpl = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input");
          const saveBtn = slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn");
          editorErrorSlot?.show(saveError.message, { isError: true });
          if (saveError.field === "command") {
            setControlInvalidState(activeCmd, true, { describedById: EDITOR_ERROR_ID });
            shakeFormTarget(activeCmd);
            activeCmd?.focus();
          } else if (saveError.field === "prompt") {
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
    const originalIndex = skills.findIndex((item) => item.id === skill.id);
    if (originalIndex < 0) {
      return;
    }
    const snapshotSkill: CustomSlashSkill = { ...skill };
    const expectedNext = skills.filter((item) => item.id !== snapshotSkill.id);
    const seqAtStart = ++writeSeq;
    pendingOwnWrite = expectedNext;
    busy = true;
    busyTarget = { action: "delete", skillId: snapshotSkill.id };
    render();
    let deleted = false;
    try {
      const next = await deleteCustomSlashSkill(snapshotSkill.id, deps.storage);
      if (disposed) {
        return;
      }
      skills = next;
      deleted = true;
      if (editor?.editingId === snapshotSkill.id) {
        editor = null;
        editorBaseline = null;
      }
      deps.onStatus(`已删除 /${snapshotSkill.command}`);
      deps.onChange?.();
      if (
        writeSeq === seqAtStart &&
        !next.some((item) => item.id === snapshotSkill.id || item.command === snapshotSkill.command)
      ) {
        pushPanelUndoAction({
          label: `已删除 /${snapshotSkill.command}`,
          kind: "slash-skill",
          scopeKey: snapshotSkill.command,
          targetKey: snapshotSkill.id,
          onUndo: async () => {
            const expectedRestored = skills.slice();
            expectedRestored.splice(Math.min(originalIndex, expectedRestored.length), 0, snapshotSkill);
            pendingOwnWrite = expectedRestored;
            try {
              const restored = await restoreCustomSlashSkillAtIndex(
                snapshotSkill,
                originalIndex,
                deps.storage
              );
              if (!restored.ok) {
                if (!disposed) {
                  deps.onStatus(restored.error, true);
                }
                return;
              }
              if (disposed) {
                return;
              }
              skills = restored.skills;
              render({ animate: true });
              deps.onStatus(`已恢复 /${snapshotSkill.command}`);
              deps.onChange?.();
            } finally {
              pendingOwnWrite = null;
            }
          }
        });
      }
    } catch {
      if (!disposed) {
        deps.onStatus("删除快捷指令失败", true);
      }
    } finally {
      pendingOwnWrite = null;
      busy = false;
      busyTarget = null;
      if (!disposed) {
        render({ animate: deleted });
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
    editorBaseline = { ...editor };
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
      const nextSkills = normalizeCustomSlashSkills(changes[CUSTOM_SLASH_SKILLS_STORAGE_KEY]?.newValue);
      if (pendingOwnWrite && areSlashSkillListsEqual(pendingOwnWrite, nextSkills)) {
        return;
      }
      if (areSlashSkillListsEqual(skills, nextSkills)) {
        return;
      }
      writeSeq += 1;
      invalidatePanelUndoAction({ kind: "slash-skill" });
      skills = nextSkills;
      if (editor?.mode === "edit" && editor.editingId && !skills.some((item) => item.id === editor?.editingId)) {
        editor = null;
        editorBaseline = null;
      }
      if (!editor) {
        render();
      }
      deps.onChange?.();
    },
    getSkills: () => skills.map((item) => ({ ...item })),
    hasUnsavedChanges,
    discardUnsavedChanges(): void {
      if (disposed || !editor) return;
      closeEditorImmediate();
    },
    dispose(): void {
      disposed = true;
      stopHostWatch();
      cancelListMotion();
      slashSkillsList
        .querySelectorAll<HTMLElement>('[data-biliscript-form-shaking="1"]')
        .forEach((el) => cancelFormShake(el));
      clearEditorErrorSlot();
      addSlashSkillBtn.removeEventListener("click", onAddClick);
    }
  };
}
