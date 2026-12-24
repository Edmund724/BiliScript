import type { Settings } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTION_IDS,
  countCustomizedShortcuts,
  eventToShortcutCombo,
  findShortcutConflict,
  formatShortcutLabel,
  formatShortcutTokens,
  normalizeShortcuts,
  setShortcutRecordingActive,
  toShortcutOverrides,
  type ShortcutActionId,
  type ShortcutBindings
} from "../../shared/shortcuts.js";
import { isElementNode, isNode, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_RESET_ICON } from "@biliscript/reader/ui/reading-icons";
import { SETTINGS_PANEL_DOM_IDS } from "@biliscript/reader/ui/settings/dom-ids";
import { setStatus, type SettingsElements } from "./elements.js";
import type { KnownSettingsPatch } from "./scalar-engine.js";

export interface ShortcutGroupSpec {
  readonly id: string;
  readonly title: string;
  readonly showResetAll?: boolean;
  readonly items: ReadonlyArray<{ readonly id: ShortcutActionId; readonly label: string }>;
}

const ACTION_LABEL_MAP = Object.freeze({
  toggleReader: "展开或收起文摘侧边栏",
  generateOverview: "展开并生成视频概览",
  commandPalette: "打开或关闭命令面板",
  subtitleSearch: "聚焦字幕搜索框",
  toggleSubtitleLoop: "复读当前句 / 退出复读",
  openSettings: "打开或关闭设置",
  toggleTheme: "切换浅色/深色主题",
  toggleDetachedWindow: "切换独立窗口/停靠",
  generateVideoNote: "生成视频笔记",
  copyNote: "复制模板笔记（Markdown）",
  downloadNote: "下载 Markdown 笔记",
  exportObsidian: "写入 Obsidian 笔记"
} as const satisfies Record<ShortcutActionId, string>);

function shortcutItem(id: ShortcutActionId): { readonly id: ShortcutActionId; readonly label: string } {
  return { id, label: ACTION_LABEL_MAP[id] };
}

function isShortcutActionId(value: string | undefined): value is ShortcutActionId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ACTION_LABEL_MAP, value);
}

export const SHORTCUT_GROUPS: readonly ShortcutGroupSpec[] = Object.freeze([
  {
    id: "shortcuts-global",
    title: "全局入口",
    showResetAll: true,
    items: [
      shortcutItem("toggleReader"),
      shortcutItem("generateOverview")
    ]
  },
  {
    id: "shortcuts-reader",
    title: "阅读器导航",
    items: [
      shortcutItem("commandPalette"),
      shortcutItem("subtitleSearch"),
      shortcutItem("toggleSubtitleLoop"),
      shortcutItem("openSettings"),
      shortcutItem("toggleTheme"),
      shortcutItem("toggleDetachedWindow")
    ]
  },
  {
    id: "shortcuts-notes",
    title: "笔记与摘要",
    items: [
      shortcutItem("generateVideoNote"),
      shortcutItem("copyNote"),
      shortcutItem("downloadNote"),
      shortcutItem("exportObsidian")
    ]
  }
]);

const CLEAR_ICON_SVG = renderUiIcon("close", { size: 14 });

export function buildShortcutsSubpageHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const groupsHtml = SHORTCUT_GROUPS.map((group) => {
    const headerHtml = group.showResetAll
      ? `        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">${escapeHtml(group.title)}</div>
          <button id="${ids.shortcutsResetAllBtn}" class="add-property-btn" type="button" data-search-ignore="true" hidden>全部恢复默认</button>
        </div>`
      : `        <div class="biliscript-set-h">${escapeHtml(group.title)}</div>`;
    const rowsHtml = group.items
      .map(
        (item) => `          <div class="biliscript-set-row biliscript-shortcut-row" data-shortcut-action="${item.id}" data-setting-key="shortcuts.${item.id}">
            <span class="biliscript-set-label">${escapeHtml(item.label)}</span>
            <div class="biliscript-shortcut-controls">
              <button
                type="button"
                class="biliscript-shortcut-action-btn biliscript-shortcut-reset-btn"
                data-shortcut-reset="${item.id}"
                title="恢复默认"
                aria-label="恢复${escapeHtml(item.label)}默认快捷键"
                hidden
              >${READING_RESET_ICON}</button>
              <div class="biliscript-shortcut-field">
                <button
                  type="button"
                  class="biliscript-shortcut-key-btn"
                  data-shortcut-record="${item.id}"
                  aria-pressed="false"
                  aria-label="${escapeHtml(item.label)}快捷键：未设置"
                ></button>
                <button
                  type="button"
                  class="biliscript-shortcut-clear-btn"
                  data-shortcut-clear="${item.id}"
                  title="清空快捷键"
                  aria-label="清空${escapeHtml(item.label)}快捷键"
                  hidden
                >${CLEAR_ICON_SVG}</button>
              </div>
            </div>
          </div>`
      )
      .join("\n");
    return `      <section class="biliscript-set-group" data-settings-section="${group.id}">
${headerHtml}
        <div class="biliscript-set-card">
${rowsHtml}
        </div>
      </section>`;
  }).join("\n\n");

  return `    <div id="${ids.subpageShortcuts}" class="biliscript-settings-view" hidden>
${groupsHtml}
    </div>`;
}

export interface ShortcutsSettingsController {
  sync(settings: Settings): void;
  applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void;
  getBindings(): ShortcutBindings;
  cancelRecording(options?: { restoreFocus?: boolean }): void;
  dispose(): void;
}

export interface ShortcutsSettingsDeps {
  savePatch: (elements: SettingsElements, patch: KnownSettingsPatch) => Promise<boolean>;
  syncSummaries: () => void;
}

function renderKeyButtonContent(
  button: HTMLButtonElement,
  actionId: ShortcutActionId,
  combo: string,
  recording: boolean
): void {
  const label = ACTION_LABEL_MAP[actionId];
  button.setAttribute("aria-pressed", recording ? "true" : "false");
  if (recording) {
    button.dataset.recording = "1";
    button.dataset.empty = "0";
    button.dataset.hasClear = "0";
    button.textContent = "按下快捷键…";
    button.setAttribute("aria-label", `正在录制${label}快捷键，按 Esc 取消，按 Backspace 清空`);
    return;
  }
  delete button.dataset.recording;
  const tokens = formatShortcutTokens(combo);
  if (tokens.length === 0) {
    button.dataset.empty = "1";
    button.dataset.hasClear = "0";
    button.textContent = "未设置";
    button.setAttribute("aria-label", `${label}快捷键：未设置`);
    return;
  }
  button.dataset.empty = "0";
  button.dataset.hasClear = "1";
  button.innerHTML = tokens
    .map((token) => `<kbd class="biliscript-shortcut-kbd">${escapeHtml(token)}</kbd>`)
    .join('<span class="biliscript-shortcut-plus" aria-hidden="true">+</span>');
  button.setAttribute("aria-label", `${label}快捷键：${formatShortcutLabel(combo)}`);
}

export function bindShortcutsSettings(
  host: HTMLElement,
  elements: SettingsElements,
  deps: ShortcutsSettingsDeps
): ShortcutsSettingsController {
  let bindings: ShortcutBindings = { ...DEFAULT_SHORTCUTS };
  let recordingAction: ShortcutActionId | null = null;
  let boundDoc: Document | null = null;
  let boundWin: Window | null = null;

  const keyButtons = new Map<ShortcutActionId, HTMLButtonElement>();
  const clearButtons = new Map<ShortcutActionId, HTMLButtonElement>();
  const resetButtons = new Map<ShortcutActionId, HTMLButtonElement>();
  const rowErrorSlots = new Map<ShortcutActionId, FormErrorSlotController>();
  const doc = resolveNodeDocument(elements.subpageShortcuts);

  for (const id of SHORTCUT_ACTION_IDS) {
    const row = elements.subpageShortcuts.querySelector<HTMLElement>(`[data-shortcut-action="${id}"]`);
    const keyBtn = elements.subpageShortcuts.querySelector<HTMLButtonElement>(`[data-shortcut-record="${id}"]`);
    const clearBtn = elements.subpageShortcuts.querySelector<HTMLButtonElement>(`[data-shortcut-clear="${id}"]`);
    const resetBtn = elements.subpageShortcuts.querySelector<HTMLButtonElement>(`[data-shortcut-reset="${id}"]`);
    if (keyBtn) keyButtons.set(id, keyBtn);
    if (clearBtn) clearButtons.set(id, clearBtn);
    if (resetBtn) resetButtons.set(id, resetBtn);
    if (row) {
      const slot = createFormErrorSlot(doc, {
        className: "biliscript-shortcut-row-error",
        role: "alert",
        ariaLive: "assertive"
      });
      slot.slot.dataset.shortcutError = id;
      row.insertAdjacentElement("afterend", slot.slot);
      rowErrorSlots.set(id, slot);
    }
  }

  function clearRowErrors(targetActionId?: ShortcutActionId): void {
    if (targetActionId) {
      setControlInvalidState(keyButtons.get(targetActionId), false);
      rowErrorSlots.get(targetActionId)?.clear();
      return;
    }
    for (const id of SHORTCUT_ACTION_IDS) {
      setControlInvalidState(keyButtons.get(id), false);
      rowErrorSlots.get(id)?.clear();
    }
  }

  function showRowError(actionId: ShortcutActionId, message: string): void {
    clearRowErrors();
    const keyBtn = keyButtons.get(actionId);
    setControlInvalidState(keyBtn, true);
    rowErrorSlots.get(actionId)?.show(message, { isError: true });
    shakeFormTarget(keyBtn);
  }

  function renderAllRows(): void {
    for (const id of SHORTCUT_ACTION_IDS) {
      const combo = bindings[id];
      const keyBtn = keyButtons.get(id);
      if (keyBtn) {
        renderKeyButtonContent(keyBtn, id, combo, recordingAction === id);
      }
      const clearBtn = clearButtons.get(id);
      if (clearBtn) {
        clearBtn.hidden = !combo || recordingAction === id;
      }
      const resetBtn = resetButtons.get(id);
      if (resetBtn) {
        resetBtn.hidden = combo === DEFAULT_SHORTCUTS[id];
      }
    }
    elements.shortcutsResetAllBtn.hidden = countCustomizedShortcuts(bindings) === 0;
  }

  function detachRecordingListeners(): void {
    if (boundDoc) {
      try {
        boundDoc.removeEventListener("keydown", onRecordingKeyDown, true);
        boundDoc.removeEventListener("pointerdown", onRecordingPointerDown, true);
      } catch {}
    }
    if (boundWin) {
      try {
        boundWin.removeEventListener("blur", onRecordingBlur);
      } catch {}
    }
    boundDoc = null;
    boundWin = null;
  }

  function stopRecording(options: { restoreFocus?: boolean } = {}): void {
    const prevAction = recordingAction;
    if (!prevAction) {
      return;
    }
    recordingAction = null;
    setShortcutRecordingActive(false);
    detachRecordingListeners();
    clearRowErrors(prevAction);
    renderAllRows();
    if (options.restoreFocus) {
      keyButtons.get(prevAction)?.focus({ preventScroll: true });
    }
  }

  async function commitBindings(
    next: ShortcutBindings,
    targetActionId?: ShortcutActionId
  ): Promise<boolean> {
    clearRowErrors();
    const normalized = normalizeShortcuts(next);
    const overrides = toShortcutOverrides(normalized);
    const prev = bindings;
    bindings = normalized;
    state.patchSettings({ shortcuts: { ...overrides } });
    renderAllRows();
    deps.syncSummaries();
    const ok = await deps.savePatch(elements, { shortcuts: { ...overrides } });
    if (!ok) {
      const errorText = elements.status.textContent?.trim() || "保存快捷键失败";
      setStatus(elements, "");
      bindings = prev;
      state.patchSettings({ shortcuts: { ...toShortcutOverrides(prev) } });
      renderAllRows();
      deps.syncSummaries();
      const errorTarget = targetActionId ?? SHORTCUT_ACTION_IDS[0];
      if (errorTarget) {
        showRowError(errorTarget, errorText);
      }
    }
    return ok;
  }

  function onRecordingKeyDown(event: KeyboardEvent): void {
    const actionId = recordingAction;
    if (!actionId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const captured = eventToShortcutCombo(event);
    if (captured.status === "ignore") {
      return;
    }
    if (captured.status === "cancel") {
      stopRecording({ restoreFocus: true });
      return;
    }
    if (captured.status === "clear") {
      stopRecording({ restoreFocus: true });
      if (bindings[actionId] !== "") {
        void commitBindings({ ...bindings, [actionId]: "" }, actionId);
      }
      return;
    }
    if (captured.status === "invalid") {
      showRowError(actionId, captured.reason);
      return;
    }
    const conflictId = findShortcutConflict(bindings, actionId, captured.combo);
    if (conflictId) {
      showRowError(actionId, `与「${ACTION_LABEL_MAP[conflictId]}」冲突，请更换按键`);
      return;
    }
    stopRecording({ restoreFocus: true });
    if (bindings[actionId] !== captured.combo) {
      void commitBindings({ ...bindings, [actionId]: captured.combo }, actionId);
    }
  }

  function onRecordingPointerDown(event: PointerEvent): void {
    const actionId = recordingAction;
    if (!actionId) {
      return;
    }
    const keyBtn = keyButtons.get(actionId);
    if (keyBtn && isNode(event.target) && keyBtn.contains(event.target)) {
      return;
    }
    stopRecording({ restoreFocus: false });
  }

  function onRecordingBlur(): void {
    stopRecording({ restoreFocus: false });
  }

  function startRecording(actionId: ShortcutActionId): void {
    if (recordingAction === actionId) {
      stopRecording({ restoreFocus: true });
      return;
    }
    stopRecording({ restoreFocus: false });
    clearRowErrors();
    recordingAction = actionId;
    setShortcutRecordingActive(true);
    boundDoc = host.ownerDocument;
    boundWin = boundDoc.defaultView;
    boundDoc.addEventListener("keydown", onRecordingKeyDown, true);
    boundDoc.addEventListener("pointerdown", onRecordingPointerDown, true);
    boundWin?.addEventListener("blur", onRecordingBlur);
    renderAllRows();
    keyButtons.get(actionId)?.focus({ preventScroll: true });
  }

  const onSubpageClick = (event: MouseEvent): void => {
    if (!isElementNode(event.target)) {
      return;
    }
    const target = event.target;
    const recordBtn = target.closest<HTMLButtonElement>("[data-shortcut-record]");
    if (recordBtn) {
      const actionId = recordBtn.dataset.shortcutRecord;
      if (isShortcutActionId(actionId)) {
        startRecording(actionId);
      }
      return;
    }
    const clearBtn = target.closest<HTMLButtonElement>("[data-shortcut-clear]");
    if (clearBtn) {
      const actionId = clearBtn.dataset.shortcutClear;
      if (isShortcutActionId(actionId)) {
        stopRecording({ restoreFocus: false });
        clearRowErrors();
        if (bindings[actionId] !== "") {
          void commitBindings({ ...bindings, [actionId]: "" }, actionId);
        }
        keyButtons.get(actionId)?.focus({ preventScroll: true });
      }
      return;
    }
    const resetBtn = target.closest<HTMLButtonElement>("[data-shortcut-reset]");
    if (resetBtn) {
      const actionId = resetBtn.dataset.shortcutReset;
      if (isShortcutActionId(actionId)) {
        stopRecording({ restoreFocus: false });
        const defaultCombo = DEFAULT_SHORTCUTS[actionId];
        const conflictId = findShortcutConflict(bindings, actionId, defaultCombo);
        if (conflictId) {
          showRowError(actionId, `默认按键与「${ACTION_LABEL_MAP[conflictId]}」冲突，请先修改该项`);
          return;
        }
        clearRowErrors();
        if (bindings[actionId] !== defaultCombo) {
          void commitBindings({ ...bindings, [actionId]: defaultCombo }, actionId);
        }
        keyButtons.get(actionId)?.focus({ preventScroll: true });
      }
    }
  };

  const onResetAllClick = (): void => {
    stopRecording({ restoreFocus: false });
    clearRowErrors();
    if (countCustomizedShortcuts(bindings) === 0) {
      return;
    }
    void commitBindings({ ...DEFAULT_SHORTCUTS }, SHORTCUT_ACTION_IDS[0]);
    const firstActionId = SHORTCUT_ACTION_IDS[0];
    if (firstActionId) {
      keyButtons.get(firstActionId)?.focus({ preventScroll: true });
    }
  };

  elements.subpageShortcuts.addEventListener("click", onSubpageClick);
  elements.shortcutsResetAllBtn.addEventListener("click", onResetAllClick);
  renderAllRows();

  return {
    sync(settings: Settings): void {
      bindings = normalizeShortcuts(settings.shortcuts);
      renderAllRows();
    },
    applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void {
      if (!changes.shortcuts) {
        return;
      }
      bindings = normalizeShortcuts(changes.shortcuts.newValue);
      renderAllRows();
    },
    getBindings(): ShortcutBindings {
      return { ...bindings };
    },
    cancelRecording(options?: { restoreFocus?: boolean }): void {
      stopRecording(options);
      clearRowErrors();
    },
    dispose(): void {
      stopRecording({ restoreFocus: false });
      for (const btn of keyButtons.values()) {
        cancelFormShake(btn);
      }
      for (const slot of rowErrorSlots.values()) {
        slot.destroy();
        slot.slot.remove();
      }
      rowErrorSlots.clear();
      elements.subpageShortcuts.removeEventListener("click", onSubpageClick);
      elements.shortcutsResetAllBtn.removeEventListener("click", onResetAllClick);
    }
  };
}
