import { DEFAULT_AI_SYSTEM_PROMPT } from "../../core/default-prompts.js";
import type { Settings } from "../../core/defaults.js";
import { resetDetachedWindowBounds } from "../../core/detached-bounds-store.js";
import { buildDefaultPreferencePatch, normalizeSettingField } from "../../core/settings-store.js";
import { state } from "../../core/state.js";
import { applyLiveAudioSettings } from "../../live/live-audio-settings.js";
import { DEFAULT_NOTE_TEMPLATE } from "../../notes/template-defaults.js";
import {
  CHAT_DISPLAY_SETTING_KEYS,
  applyChatDisplaySettings,
  type ChatDisplaySettingsPatch
} from "../../reader/chat-display-settings.js";
import { applyReadingViewTypography } from "../../reader/presentation.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { confirmDialog } from "../confirm-dialog.js";
import { initCustomSelect, setCustomSelectValue } from "../custom-select.js";
import { bindResettableRangeSlider, setResettableRangeValue } from "../range-slider.js";
import { initToggleSwitch, syncToggleSwitch } from "../toggle-switch.js";
import {
  clearStatusClearTimer,
  debounce,
  getStatusVersion,
  scheduleStatusAutoClear,
  setBusy,
  setStatus,
  type SettingsElements
} from "./elements.js";
import {
  SCALAR_FIELD_BINDINGS,
  buildSingleSettingPatch,
  normalizeScalarBindingValue,
  syncScalarSideEffects,
  type DebouncedTextFieldBinding,
  type KnownSettingsPatch,
  type ScalarBindingRuntimeHooks,
  type ScalarFieldBinding,
  type ScalarFieldPersist
} from "./scalar-bindings.js";

export { clearStatusClearTimer, type ScalarBindingRuntimeHooks };

export interface ScalarSettingsBindDeps {
  syncSummaries: () => void;
  reloadSettings: () => Promise<void>;
  hooks?: ScalarBindingRuntimeHooks;
}

const WATCHED_SCALAR_BINDINGS = SCALAR_FIELD_BINDINGS.filter((binding) => binding.watchSync);

export const WATCHED_SCALAR_SYNC_KEYS: readonly string[] = WATCHED_SCALAR_BINDINGS.map(
  (binding) => binding.key
);

interface FieldRuntimeState {
  seq: number;
  committedValue: unknown;
  committedExtras?: KnownSettingsPatch;
  hasCommitted: boolean;
}

const fieldStateByElement = new WeakMap<HTMLElement, FieldRuntimeState>();
const pendingDebounceCancels = new Set<() => void>();
const debouncedTextResetters = new WeakMap<HTMLElement, (nextValue: string) => void>();
let suppressingChatDisplaySync = false;

function withSuppressedChatDisplaySync<T>(fn: () => T): T {
  const prev = suppressingChatDisplaySync;
  suppressingChatDisplaySync = true;
  try {
    return fn();
  } finally {
    suppressingChatDisplaySync = prev;
  }
}

function getFieldRuntimeState(el: HTMLElement): FieldRuntimeState {
  let entry = fieldStateByElement.get(el);
  if (!entry) {
    entry = { seq: 0, committedValue: undefined, hasCommitted: false };
    fieldStateByElement.set(el, entry);
  }
  return entry;
}

function snapshotExtrasFromSettings(
  extras: KnownSettingsPatch,
  source: Partial<Settings>
): KnownSettingsPatch {
  const snapshot: Record<string, unknown> = {};
  for (const key of Object.keys(extras)) {
    snapshot[key] = source[key as keyof Settings];
  }
  return snapshot as KnownSettingsPatch;
}

export function disposeScalarBindings(): void {
  clearStatusClearTimer();
  for (const cancel of pendingDebounceCancels) {
    cancel();
  }
  pendingDebounceCancels.clear();
}

function hydrateScalarField(
  binding: ScalarFieldBinding,
  elements: SettingsElements,
  rawValue: unknown,
  settingsSource?: Partial<Settings>
): void {
  switch (binding.kind) {
    case "select": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      fieldState.seq += 1;
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      fieldState.committedValue = normalized;
      fieldState.hasCommitted = true;
      if (binding.commitExtras) {
        fieldState.committedExtras = snapshotExtrasFromSettings(
          binding.commitExtras(),
          settingsSource ?? state.settings
        );
      }
      setCustomSelectValue(el, normalized);
      initCustomSelect(el, "custom-select-wrapper");
      break;
    }
    case "toggle": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      fieldState.seq += 1;
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      fieldState.committedValue = normalized;
      fieldState.hasCommitted = true;
      el.checked = normalized;
      syncToggleSwitch(el);
      break;
    }
    case "slider": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      fieldState.seq += 1;
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      fieldState.committedValue = normalized;
      fieldState.hasCommitted = true;
      setResettableRangeValue(el, normalized);
      break;
    }
    case "debounced-text": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      fieldState.seq += 1;
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      fieldState.committedValue = normalized;
      fieldState.hasCommitted = true;
      el.value = normalized;
      break;
    }
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
  syncScalarSideEffects(binding.key, elements);
}

export function hydrateScalarSettings(elements: SettingsElements, settings: Settings): void {
  for (const binding of SCALAR_FIELD_BINDINGS) {
    const rawValue =
      binding.kind === "select" && binding.readFromSettings
        ? binding.readFromSettings(settings)
        : settings[binding.key];
    hydrateScalarField(binding, elements, rawValue, settings);
  }
}

export function applyScalarStorageChanges(
  elements: SettingsElements,
  changes: Record<string, chrome.storage.StorageChange>
): void {
  for (const binding of WATCHED_SCALAR_BINDINGS) {
    const change = changes[binding.key];
    if (change) {
      hydrateScalarField(binding, elements, change.newValue);
    }
  }
}

export function applyChatDisplayPatch(
  elements: SettingsElements,
  patch: ChatDisplaySettingsPatch
): void {
  for (const key of CHAT_DISPLAY_SETTING_KEYS) {
    if (key in patch) {
      const el = elements[key];
      if (!suppressingChatDisplaySync) {
        const fieldState = getFieldRuntimeState(el);
        fieldState.seq += 1;
        fieldState.committedValue = normalizeSettingField(key, patch[key]);
        fieldState.hasCommitted = true;
      }
      setResettableRangeValue(el, patch[key]);
    }
  }
}

async function resetPreferences(
  elements: SettingsElements,
  deps: { reloadSettings: () => Promise<void> }
): Promise<void> {
  if (!(await confirmDialog({
    message: "确定要把偏好设置恢复默认值吗？AI 平台、密钥与语音转写配置不受影响。",
    confirmText: "恢复默认",
    danger: true
  }))) {
    return;
  }
  setBusy(elements, true);
  try {
    const payload = buildDefaultPreferencePatch();
    const resp = await sendRuntimeMessage({ type: "save-settings", settings: payload });
    if (!resp?.ok) {
      setStatus(elements, resp?.error || "重置失败", true);
      return;
    }
    await resetDetachedWindowBounds();
    state.patchSettings(payload);
    applyReadingViewTypography();
    applyChatDisplaySettings({
      chatLineHeight: payload.chatLineHeight,
      chatParagraphSpacing: payload.chatParagraphSpacing,
      speechVoiceVolume: payload.speechVoiceVolume
    });
    applyLiveAudioSettings({
      liveVoiceVolume: payload.liveVoiceVolume,
      liveVoiceSpeed: payload.liveVoiceSpeed,
      liveShareVideoAudio: payload.liveShareVideoAudio,
      liveVoicePriority: payload.liveVoicePriority
    });
    await deps.reloadSettings();
    setStatus(elements, "已恢复默认设置");
  } catch (error) {
    setStatus(elements, getErrorMessage(error, "重置失败"), true);
  } finally {
    setBusy(elements, false);
  }
}

export async function saveSettingField(
  elements: SettingsElements,
  patch: KnownSettingsPatch,
  persist?: ScalarFieldPersist,
  options?: { isCurrent?: () => boolean }
): Promise<boolean> {
  const statusVerAtStart = getStatusVersion();
  const isCurrent = options?.isCurrent ?? (() => true);
  try {
    const resp = persist
      ? await withSuppressedChatDisplaySync(() => persist(patch))
      : await sendRuntimeMessage({ type: "save-settings", settings: patch });
    if (!isCurrent()) {
      return false;
    }
    if (!resp?.ok) {
      setStatus(elements, resp?.error || "保存失败", true);
      return false;
    }
    if (getStatusVersion() === statusVerAtStart) {
      setStatus(elements, "已保存");
      scheduleStatusAutoClear(elements, "已保存", 1500);
    }
    return true;
  } catch (error) {
    if (!isCurrent()) {
      return false;
    }
    setStatus(elements, getErrorMessage(error, "保存失败"), true);
    return false;
  }
}

function bindScalarFieldEvents(
  binding: ScalarFieldBinding,
  elements: SettingsElements,
  deps: Pick<ScalarSettingsBindDeps, "syncSummaries" | "hooks">
): void {
  switch (binding.kind) {
    case "select": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      el.addEventListener("change", () => {
        if (!fieldState.hasCommitted) {
          const rawPrev = binding.readFromSettings
            ? binding.readFromSettings(state.settings)
            : state.settings[binding.key];
          fieldState.committedValue = normalizeScalarBindingValue(binding, rawPrev);
          if (binding.commitExtras) {
            fieldState.committedExtras = snapshotExtrasFromSettings(
              binding.commitExtras(),
              state.settings
            );
          }
          fieldState.hasCommitted = true;
        }
        const prevValue = String(fieldState.committedValue ?? "");
        const prevExtras = fieldState.committedExtras;
        const reqId = ++fieldState.seq;
        const change = binding.prepareChange(el.value);
        if (binding.patchState !== false) {
          state.patchSettings(change.patch);
        }
        change.apply();
        try {
          change.notifyChange(deps.hooks ?? {}, elements);
        } catch {
        }
        syncScalarSideEffects(binding.key, elements);
        deps.syncSummaries();
        void saveSettingField(elements, change.patch, undefined, {
          isCurrent: () => fieldState.seq === reqId
        }).then((ok) => {
          if (fieldState.seq !== reqId) return;
          if (ok) {
            fieldState.committedValue = change.value;
            fieldState.hasCommitted = true;
            if (binding.commitExtras) {
              fieldState.committedExtras = binding.commitExtras();
            }
            change.notifySaved(deps.hooks ?? {}, elements);
            return;
          }
          const rollbackChange = binding.prepareChange(prevValue);
          const rollbackPatch: KnownSettingsPatch = {
            ...buildSingleSettingPatch(binding.key, prevValue),
            ...(prevExtras ?? {})
          };
          state.patchSettings(rollbackPatch);
          setCustomSelectValue(el, prevValue);
          rollbackChange.apply();
          syncScalarSideEffects(binding.key, elements);
          deps.syncSummaries();
        });
      });
      break;
    }
    case "toggle": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      initToggleSwitch(el);
      el.addEventListener("change", () => {
        if (!fieldState.hasCommitted) {
          fieldState.committedValue = normalizeScalarBindingValue(binding, state.settings[binding.key]);
          fieldState.hasCommitted = true;
        }
        const prevVal = Boolean(fieldState.committedValue);
        const reqId = ++fieldState.seq;
        const val = el.checked;
        const patch = buildSingleSettingPatch(binding.key, val);
        try {
          binding.onChange?.(val, deps.hooks ?? {}, elements);
        } catch {
        }
        if (binding.patchState !== false) {
          state.patchSettings(patch);
        }
        binding.onApply?.(val);
        syncScalarSideEffects(binding.key, elements);
        deps.syncSummaries();
        void saveSettingField(elements, patch, binding.persist, {
          isCurrent: () => fieldState.seq === reqId
        }).then((ok) => {
          if (fieldState.seq !== reqId) return;
          if (ok) {
            fieldState.committedValue = val;
            fieldState.hasCommitted = true;
            binding.onSaved?.(val, deps.hooks ?? {}, elements);
            return;
          }
          state.patchSettings(buildSingleSettingPatch(binding.key, prevVal));
          el.checked = prevVal;
          syncToggleSwitch(el);
          binding.onApply?.(prevVal);
          syncScalarSideEffects(binding.key, elements);
          deps.syncSummaries();
        });
      });
      break;
    }
    case "slider": {
      const inputEl = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(inputEl);
      const resetExtras = binding.resetExtras;
      const ensureCommitted = (): number => {
        if (!fieldState.hasCommitted) {
          fieldState.committedValue = normalizeScalarBindingValue(binding, state.settings[binding.key]);
          if (binding.commitExtras) {
            fieldState.committedExtras = snapshotExtrasFromSettings(
              binding.commitExtras(),
              state.settings
            );
          }
          fieldState.hasCommitted = true;
        }
        return Number(fieldState.committedValue);
      };
      const commitSlider = (val: number, extras?: KnownSettingsPatch): void => {
        const prevVal = ensureCommitted();
        const prevExtras = fieldState.committedExtras;
        const reqId = ++fieldState.seq;
        const patch: KnownSettingsPatch = {
          ...buildSingleSettingPatch(binding.key, val),
          ...(extras ?? {})
        };
        deps.syncSummaries();
        void saveSettingField(elements, patch, binding.persist, {
          isCurrent: () => fieldState.seq === reqId
        }).then((ok) => {
          if (fieldState.seq !== reqId) return;
          if (ok) {
            fieldState.committedValue = val;
            fieldState.hasCommitted = true;
            if (extras) {
              fieldState.committedExtras = extras;
            }
            return;
          }
          const rollbackPatch: KnownSettingsPatch = {
            ...buildSingleSettingPatch(binding.key, prevVal),
            ...(prevExtras ?? {})
          };
          state.patchSettings(rollbackPatch);
          setResettableRangeValue(inputEl, prevVal);
          withSuppressedChatDisplaySync(() => {
            binding.onPreview?.(prevVal);
          });
          syncScalarSideEffects(binding.key, elements);
          deps.syncSummaries();
        });
      };
      bindResettableRangeSlider({
        input: inputEl,
        badge: binding.getBadge(elements),
        resetBtn: binding.getResetBtn(elements),
        defaultValue: binding.defaultValue,
        normalize: (value) => normalizeScalarBindingValue(binding, value),
        ...(binding.format !== undefined ? { format: binding.format } : {}),
        onPreview: (val) => {
          ensureCommitted();
          fieldState.seq += 1;
          if (binding.patchState !== false) {
            state.patchSettings({
              ...buildSingleSettingPatch(binding.key, val),
              ...(binding.commitExtras?.() ?? {})
            });
          }
          withSuppressedChatDisplaySync(() => {
            binding.onPreview?.(val);
          });
          deps.syncSummaries();
        },
        onCommit: (val) => {
          commitSlider(val, binding.commitExtras?.());
        },
        ...(resetExtras
          ? {
              onReset: (val: number) => {
                ensureCommitted();
                const extras = resetExtras();
                if (binding.patchState !== false) {
                  state.patchSettings({
                    ...buildSingleSettingPatch(binding.key, val),
                    ...extras
                  });
                }
                withSuppressedChatDisplaySync(() => {
                  binding.onPreview?.(val);
                });
                commitSlider(val, extras);
              }
            }
          : {})
      });
      break;
    }
    case "debounced-text": {
      const el = binding.getElement(elements);
      const fieldState = getFieldRuntimeState(el);
      const ensureCommitted = (): string => {
        if (!fieldState.hasCommitted) {
          fieldState.committedValue = normalizeScalarBindingValue(binding, state.settings[binding.key]);
          fieldState.hasCommitted = true;
        }
        return String(fieldState.committedValue ?? "");
      };
      const save = (normalizedVal?: string) => {
        const prevVal = ensureCommitted();
        const reqId = ++fieldState.seq;
        const val = normalizedVal ?? normalizeScalarBindingValue(binding, el.value);
        const patch = buildSingleSettingPatch(binding.key, val);
        if (binding.patchState !== false) {
          state.patchSettings(patch);
        }
        void saveSettingField(elements, patch, undefined, {
          isCurrent: () => fieldState.seq === reqId
        }).then((ok) => {
          if (fieldState.seq !== reqId) return;
          if (ok) {
            fieldState.committedValue = val;
            fieldState.hasCommitted = true;
            binding.onSaved?.(val, deps.hooks ?? {}, elements);
            return;
          }
          state.patchSettings(buildSingleSettingPatch(binding.key, prevVal));
          el.value = prevVal;
          syncScalarSideEffects(binding.key, elements);
          deps.syncSummaries();
        });
      };
      const debouncedSave = debounce(() => save(), 400);
      pendingDebounceCancels.add(debouncedSave.cancel);
      debouncedTextResetters.set(el, (nextValue: string) => {
        debouncedSave.cancel();
        ensureCommitted();
        el.value = nextValue;
        deps.syncSummaries();
        save(normalizeScalarBindingValue(binding as DebouncedTextFieldBinding, nextValue));
      });
      el.addEventListener("input", () => {
        ensureCommitted();
        fieldState.seq += 1;
        debouncedSave();
        deps.syncSummaries();
      });
      el.addEventListener("change", () => {
        debouncedSave.cancel();
        const val = normalizeScalarBindingValue(binding, el.value);
        try {
          binding.onChange?.(val, deps.hooks ?? {}, elements);
        } catch {
        }
        save(val);
      });
      el.addEventListener("blur", () => debouncedSave.flush());
      break;
    }
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
}

function bindScalarSectionActions(
  elements: SettingsElements,
  deps: Pick<ScalarSettingsBindDeps, "syncSummaries" | "reloadSettings">
): void {
  elements.resetBtn.addEventListener("click", () => {
    void resetPreferences(elements, { reloadSettings: deps.reloadSettings });
  });
  elements.aiSystemPromptResetBtn.addEventListener("click", () => {
    const reset = debouncedTextResetters.get(elements.aiSystemPrompt);
    if (reset) {
      reset(DEFAULT_AI_SYSTEM_PROMPT);
      return;
    }
    elements.aiSystemPrompt.value = DEFAULT_AI_SYSTEM_PROMPT;
    state.patchSettings({ aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT });
    deps.syncSummaries();
    void saveSettingField(elements, { aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT });
  });
  elements.noteExportResetTemplateBtn.addEventListener("click", () => {
    const reset = debouncedTextResetters.get(elements.noteExportTemplate);
    if (reset) {
      reset(DEFAULT_NOTE_TEMPLATE);
      return;
    }
    elements.noteExportTemplate.value = DEFAULT_NOTE_TEMPLATE;
    state.patchSettings({ noteExportTemplate: DEFAULT_NOTE_TEMPLATE });
    deps.syncSummaries();
    void saveSettingField(elements, { noteExportTemplate: DEFAULT_NOTE_TEMPLATE });
  });
  elements.openOnboardingBtn.addEventListener("click", () => {
    void sendRuntimeMessage({ type: "open-onboarding" }).then((resp) => {
      if (resp && !resp.ok) {
        setStatus(elements, resp.error || "打开引导页失败", true);
      }
    }).catch(() => {
      setStatus(elements, "打开引导页失败", true);
    });
  });
}

export function bindScalarSettings(
  elements: SettingsElements,
  deps: ScalarSettingsBindDeps
): void {
  for (const binding of SCALAR_FIELD_BINDINGS) {
    bindScalarFieldEvents(binding, elements, deps);
  }
  bindScalarSectionActions(elements, deps);
}
