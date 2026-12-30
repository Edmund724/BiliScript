import {
  applyPersonalMemoryMutation,
  MAX_PERSONAL_MEMORY_ITEM_CHARS,
  normalizePersonalMemories,
  type PersonalMemoryItem
} from "@biliscript/core/settings/personal-memory";
import { resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { getSettings } from "../../core/runtime.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import type { SettingsElements } from "./elements.js";

export interface PersonalMemorySettingsController {
  load(initial?: readonly PersonalMemoryItem[]): Promise<void>;
  applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void;
  dispose(): void;
}

export function bindPersonalMemorySettings(
  elements: Pick<
    SettingsElements,
    "personalMemoriesList" | "personalMemoriesEmpty" | "addPersonalMemoryBtn" | "clearPersonalMemoriesBtn"
  >,
  callbacks: { onStatus: (message: string, isError?: boolean) => void }
): PersonalMemorySettingsController {
  const { personalMemoriesList, personalMemoriesEmpty, addPersonalMemoryBtn, clearPersonalMemoriesBtn } = elements;
  let items: PersonalMemoryItem[] = [];
  let editingId: string | "new" | null = null;
  let draftText = "";
  let busy = false;
  let disposed = false;

  async function persist(next: PersonalMemoryItem[], successMsg: string): Promise<boolean> {
    busy = true;
    render();
    try {
      const res = await sendRuntimeMessage({ type: "save-settings", settings: { personalMemories: next } });
      if (!res?.ok) throw new Error("save failed");
      if (disposed) return false;
      items = next;
      editingId = null;
      draftText = "";
      callbacks.onStatus(successMsg);
      return true;
    } catch {
      if (!disposed) callbacks.onStatus("保存个人记忆失败，请重试", true);
      return false;
    } finally {
      if (!disposed) {
        busy = false;
        render();
      }
    }
  }

  function buildEditorRow(doc: Document, mode: "new" | PersonalMemoryItem): HTMLElement {
    const row = doc.createElement("div");
    row.className = "biliscript-set-row";
    row.style.flexDirection = "column";
    row.style.alignItems = "stretch";
    row.style.gap = "8px";

    const textarea = doc.createElement("textarea");
    textarea.className = "biliscript-set-textarea";
    textarea.rows = 2;
    textarea.maxLength = MAX_PERSONAL_MEMORY_ITEM_CHARS;
    textarea.placeholder = "例如：我主要用 TypeScript 与 Kotlin，回答尽量简洁直接。";
    textarea.value = draftText;
    textarea.disabled = busy;
    textarea.addEventListener("input", () => {
      draftText = textarea.value;
    });

    const actions = doc.createElement("div");
    actions.style.display = "flex";
    actions.style.justifyContent = "flex-end";
    actions.style.gap = "8px";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "add-property-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.disabled = busy;
    cancelBtn.addEventListener("click", () => {
      editingId = null;
      draftText = "";
      render();
    });

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "add-property-btn";
    saveBtn.textContent = "保存";
    saveBtn.disabled = busy;
    saveBtn.addEventListener("click", () => {
      const mutation =
        mode === "new"
          ? applyPersonalMemoryMutation(items, {
              action: "add",
              text: draftText,
              createId: () => `mem_${crypto.randomUUID().slice(0, 8)}`
            })
          : applyPersonalMemoryMutation(items, {
              action: "update",
              id: mode.id,
              text: draftText
            });
      if (!mutation.ok) {
        callbacks.onStatus(mutation.message, true);
        return;
      }
      void persist(mutation.items, mutation.message);
    });

    actions.append(cancelBtn, saveBtn);
    row.append(textarea, actions);
    return row;
  }

  function render(): void {
    if (disposed) return;
    const doc = resolveNodeDocument(personalMemoriesList);
    personalMemoriesList.replaceChildren();
    const isEmpty = items.length === 0 && editingId !== "new";
    personalMemoriesEmpty.hidden = !isEmpty;
    personalMemoriesList.hidden = isEmpty;
    addPersonalMemoryBtn.disabled = busy || editingId !== null;
    clearPersonalMemoriesBtn.hidden = items.length === 0;
    clearPersonalMemoriesBtn.disabled = busy;

    if (editingId === "new") {
      personalMemoriesList.appendChild(buildEditorRow(doc, "new"));
    }

    for (const item of items) {
      if (editingId === item.id) {
        personalMemoriesList.appendChild(buildEditorRow(doc, item));
        continue;
      }
      const row = doc.createElement("div");
      row.className = "biliscript-set-row";
      row.style.gap = "10px";

      const textEl = doc.createElement("span");
      textEl.className = "biliscript-set-label";
      textEl.style.flex = "1";
      textEl.style.wordBreak = "break-word";
      textEl.textContent = item.text;

      const ops = doc.createElement("div");
      ops.style.display = "flex";
      ops.style.gap = "6px";
      ops.style.flexShrink = "0";

      const editBtn = doc.createElement("button");
      editBtn.type = "button";
      editBtn.className = "add-property-btn";
      editBtn.textContent = "编辑";
      editBtn.disabled = busy;
      editBtn.addEventListener("click", () => {
        editingId = item.id;
        draftText = item.text;
        render();
      });

      const delBtn = doc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "add-property-btn";
      delBtn.textContent = "删除";
      delBtn.disabled = busy;
      delBtn.addEventListener("click", () => {
        const res = applyPersonalMemoryMutation(items, { action: "remove", id: item.id });
        if (res.ok) void persist(res.items, res.message);
      });

      ops.append(editBtn, delBtn);
      row.append(textEl, ops);
      personalMemoriesList.appendChild(row);
    }
  }

  const onAdd = () => {
    if (busy || editingId !== null) return;
    editingId = "new";
    draftText = "";
    render();
    personalMemoriesList.querySelector("textarea")?.focus({ preventScroll: true });
  };

  const onClear = () => {
    if (busy || items.length === 0) return;
    void persist([], "已清空个人记忆");
  };

  addPersonalMemoryBtn.addEventListener("click", onAdd);
  clearPersonalMemoriesBtn.addEventListener("click", onClear);

  return {
    async load(initial) {
      if (initial !== undefined) {
        items = normalizePersonalMemories(initial);
        render();
        return;
      }
      const settings = await getSettings();
      if (disposed) return;
      items = normalizePersonalMemories(settings.personalMemories);
      render();
    },
    applyStorageChanges(changes) {
      if (!changes.personalMemories) return;
      items = normalizePersonalMemories(changes.personalMemories.newValue);
      if (editingId && editingId !== "new" && !items.some((item) => item.id === editingId)) {
        editingId = null;
        draftText = "";
      }
      render();
    },
    dispose() {
      disposed = true;
      addPersonalMemoryBtn.removeEventListener("click", onAdd);
      clearPersonalMemoriesBtn.removeEventListener("click", onClear);
    }
  };
}
