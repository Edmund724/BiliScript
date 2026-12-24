import {
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  CHROME_TRANSLATOR_PROVIDER_NAME,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_BASE_URL,
  SILICONFLOW_TRANSLATE_DEFAULT_MODEL,
  SILICONFLOW_TRANSLATE_MODEL_OPTIONS,
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  isChromeBuiltInTranslatorSupported,
  normalizeIndexTranslateModel,
  normalizeSiliconFlowTranslateModel
} from "../../ai/subtitle-translate-config.js";
import {
  hasHostPermissionViaBackground,
  requestProviderOriginsViaBackground
} from "../../core/host-permissions.js";
import { state } from "@biliscript/reader/state/page-state";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import {
  buildModelOptionValue,
  displayModelName,
  parseModelOptionValue,
  resolveCatalogModel
} from "@biliscript/core/shared/selected-provider";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  initCustomSelect,
  rebuildCustomSelectOptions,
  setCustomSelectState,
  setCustomSelectValue
} from "@biliscript/reader/ui/custom-select";
import { resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import {
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import type { SettingsElements } from "./elements.js";
import {
  buildSingleSettingPatch,
  createOptimisticSettingChannel,
  type KnownSettingsPatch,
  type OptimisticSettingChannel,
  type SaveSettingPatchFn
} from "./scalar-engine.js";

import { buildEnabledModelSelectGroups, renderModelOptionHtml, renderProviderModelSelect } from "@biliscript/reader/ui/settings/model-selects";

const MODEL_SELECTION_KEYS = {
  subtitleTranslateModel: ["subtitleTranslateProviderId", "subtitleTranslateModel"]
} as const;

type ModelSelect = keyof typeof MODEL_SELECTION_KEYS;

interface ModelSelection {
  readonly providerId: string;
  readonly model: string;
}

const modelSelectChannelByEl = new WeakMap<HTMLElement, OptimisticSettingChannel<ModelSelection>>();

function getModelSelectChannel(el: HTMLElement): OptimisticSettingChannel<ModelSelection> {
  let channel = modelSelectChannelByEl.get(el);
  if (!channel) {
    channel = createOptimisticSettingChannel<ModelSelection>();
    modelSelectChannelByEl.set(el, channel);
  }
  return channel;
}

function readModelSelection(target: ModelSelect, settings: KnownSettingsPatch): ModelSelection {
  const [providerKey, modelKey] = MODEL_SELECTION_KEYS[target];
  return {
    providerId: String(settings[providerKey] || "").trim(),
    model: String(settings[modelKey] || "").trim()
  };
}

function syncModelSelectCommitted(target: ModelSelect, elements: SettingsElements, settings: KnownSettingsPatch): void {
  const select = elements[target];
  if (select) getModelSelectChannel(select).hydrate(readModelSelection(target, settings));
}

export interface ModelSelectBindDeps {
  savePatch: SaveSettingPatchFn;
  loadAiProviders: () => Promise<ProviderRowItem[]>;
  syncSummaries: (elements: SettingsElements) => void;
  setStatus?: (elements: SettingsElements, text: string, isError?: boolean) => void;
}

export interface ModelSelectsController {
  hasUnsavedChanges(): boolean;
  discardUnsavedChanges(): void;
  dispose(): void;
}

function renderIndexTranslateModelSelect(selectEl: HTMLSelectElement | null, currentModel?: unknown): void {
  if (!selectEl) return;
  selectEl.disabled = false;
  selectEl.innerHTML = INDEX_TRANSLATE_MODEL_OPTIONS.map((option) => {
    const val = buildModelOptionValue(INDEX_TRANSLATE_PROVIDER_ID, option.id);
    return renderModelOptionHtml(val, option.id, option.id, INDEX_TRANSLATE_PROVIDER_ID);
  }).join("");
  const resolvedModel = normalizeIndexTranslateModel(currentModel);
  const selectedValue = buildModelOptionValue(INDEX_TRANSLATE_PROVIDER_ID, resolvedModel);
  selectEl.value = selectedValue;
  rebuildCustomSelectOptions(selectEl);
  setCustomSelectValue(selectEl, selectedValue);
  initCustomSelect(selectEl, "custom-select-wrapper");
  setCustomSelectState(selectEl, { disabled: false });
}

function renderSiliconFlowTranslateModelSelect(selectEl: HTMLSelectElement | null, currentModel?: unknown): void {
  if (!selectEl) return;
  selectEl.disabled = false;
  selectEl.innerHTML = SILICONFLOW_TRANSLATE_MODEL_OPTIONS.map((option) => {
    const val = buildModelOptionValue(SILICONFLOW_TRANSLATE_PROVIDER_ID, option.id);
    const label = displayModelName(option.label);
    return renderModelOptionHtml(val, label, label, SILICONFLOW_TRANSLATE_PROVIDER_ID);
  }).join("");
  const resolvedModel = normalizeSiliconFlowTranslateModel(currentModel);
  const selectedValue = buildModelOptionValue(SILICONFLOW_TRANSLATE_PROVIDER_ID, resolvedModel);
  selectEl.value = selectedValue;
  rebuildCustomSelectOptions(selectEl);
  setCustomSelectValue(selectEl, selectedValue);
  initCustomSelect(selectEl, "custom-select-wrapper");
  setCustomSelectState(selectEl, { disabled: false });
}

function renderChromeTranslatorModelSelect(selectEl: HTMLSelectElement | null): void {
  if (!selectEl) return;
  const selectedValue = buildModelOptionValue(CHROME_TRANSLATOR_PROVIDER_ID, CHROME_TRANSLATOR_DEFAULT_MODEL);
  selectEl.innerHTML = `<option value="${escapeHtml(selectedValue)}" data-provider-logo="${CHROME_TRANSLATOR_PROVIDER_ID}">${escapeHtml(CHROME_TRANSLATOR_PROVIDER_NAME)}</option>`;
  selectEl.value = selectedValue;
  selectEl.disabled = true;
  rebuildCustomSelectOptions(selectEl);
  setCustomSelectValue(selectEl, selectedValue);
  initCustomSelect(selectEl, "custom-select-wrapper");
  setCustomSelectState(selectEl, { disabled: true });
}

function applySiliconFlowKeyPlaceholder(
  inputEl: HTMLInputElement | null,
  status: { hasOwnKey: boolean; hasAsrKey: boolean }
): void {
  if (!inputEl) return;
  if (status.hasOwnKey) {
    inputEl.placeholder = "已保存独立 Key（留空保存可清除）";
    return;
  }
  if (status.hasAsrKey) {
    inputEl.placeholder = "已复用语音转写 Key（可留空，或填写覆盖）";
    return;
  }
  inputEl.placeholder = "填写硅基流动 API Key";
}

export async function refreshSiliconFlowTranslateKeyStatus(
  elements: SettingsElements,
  fallbackHasAsrKey = false
): Promise<{ hasOwnKey: boolean; hasAsrKey: boolean }> {
  const fallback = { hasOwnKey: false, hasAsrKey: fallbackHasAsrKey };
  try {
    const resp = await sendRuntimeMessage({ type: "subtitle-translate-siliconflow-key-status" });
    if (resp?.ok) {
      const next = {
        hasOwnKey: resp.hasOwnKey === true,
        hasAsrKey: resp.hasAsrKey === true
      };
      applySiliconFlowKeyPlaceholder(elements.subtitleTranslateSiliconFlowKey, next);
      return next;
    }
  } catch {
  }
  applySiliconFlowKeyPlaceholder(elements.subtitleTranslateSiliconFlowKey, fallback);
  return fallback;
}

function setSiliconFlowKeyRowVisible(elements: SettingsElements, visible: boolean): void {
  if (!elements.subtitleTranslateSiliconFlowKeyRow) return;
  elements.subtitleTranslateSiliconFlowKeyRow.hidden = !visible;
}

function setSubtitleTranslateModelRowVisible(elements: SettingsElements, visible: boolean): void {
  if (!elements.subtitleTranslateModelRow) return;
  elements.subtitleTranslateModelRow.hidden = !visible;
}

function syncSubtitleTranslateSourceOptions(
  selectEl: HTMLSelectElement | null,
  chromeTranslatorSupported: boolean
): void {
  if (!selectEl) return;
  const existing = selectEl.querySelector<HTMLOptionElement>(
    `option[value="${CHROME_TRANSLATOR_PROVIDER_ID}"]`
  );
  if (chromeTranslatorSupported) {
    if (!existing) {
      const option = selectEl.ownerDocument.createElement("option");
      option.value = CHROME_TRANSLATOR_PROVIDER_ID;
      option.dataset.providerLogo = CHROME_TRANSLATOR_PROVIDER_ID;
      option.textContent = "Chrome 内置翻译（本地免 Key）";
      const indexOption = selectEl.querySelector<HTMLOptionElement>(
        `option[value="${INDEX_TRANSLATE_PROVIDER_ID}"]`
      );
      if (indexOption && indexOption.nextSibling) {
        selectEl.insertBefore(option, indexOption.nextSibling);
      } else {
        selectEl.appendChild(option);
      }
      rebuildCustomSelectOptions(selectEl);
    }
    return;
  }
  if (existing) {
    existing.remove();
    rebuildCustomSelectOptions(selectEl);
  }
}

type SubtitleTranslateSourceValue =
  | typeof INDEX_TRANSLATE_PROVIDER_ID
  | typeof CHROME_TRANSLATOR_PROVIDER_ID
  | typeof SILICONFLOW_TRANSLATE_PROVIDER_ID
  | "custom";

function setSubtitleTranslateSourceValue(
  selectEl: HTMLSelectElement | null,
  value: SubtitleTranslateSourceValue
): void {
  if (!selectEl) return;
  selectEl.value = value;
  setCustomSelectValue(selectEl, value);
  initCustomSelect(selectEl, "custom-select-wrapper");
}

function renderSubtitleTranslateSelects(
  elements: SettingsElements,
  aiProviders: ProviderRowItem[],
  s: KnownSettingsPatch
): void {
  const chromeTranslatorSupported = isChromeBuiltInTranslatorSupported();
  syncSubtitleTranslateSourceOptions(elements.subtitleTranslateSource, chromeTranslatorSupported);

  const groups = buildEnabledModelSelectGroups(aiProviders);
  const preferredProviderId = String(s.subtitleTranslateProviderId || "").trim();
  const preferredModel = String(s.subtitleTranslateModel || "").trim();

  if (preferredProviderId === CHROME_TRANSLATOR_PROVIDER_ID && chromeTranslatorSupported) {
    setSubtitleTranslateSourceValue(elements.subtitleTranslateSource, CHROME_TRANSLATOR_PROVIDER_ID);
    setSiliconFlowKeyRowVisible(elements, false);
    setSubtitleTranslateModelRowVisible(elements, false);
    renderChromeTranslatorModelSelect(elements.subtitleTranslateModel);
    return;
  }

  setSubtitleTranslateModelRowVisible(elements, true);

  if (preferredProviderId === SILICONFLOW_TRANSLATE_PROVIDER_ID) {
    setSubtitleTranslateSourceValue(elements.subtitleTranslateSource, SILICONFLOW_TRANSLATE_PROVIDER_ID);
    renderSiliconFlowTranslateModelSelect(elements.subtitleTranslateModel, preferredModel);
    setSiliconFlowKeyRowVisible(elements, true);
    void refreshSiliconFlowTranslateKeyStatus(elements);
    return;
  }

  setSiliconFlowKeyRowVisible(elements, false);

  const isCustomProvider = Boolean(
    preferredProviderId &&
      preferredProviderId !== INDEX_TRANSLATE_PROVIDER_ID &&
      preferredProviderId !== CHROME_TRANSLATOR_PROVIDER_ID &&
      groups.some((group) => group.providerId === preferredProviderId)
  );

  if (!isCustomProvider) {
    setSubtitleTranslateSourceValue(elements.subtitleTranslateSource, INDEX_TRANSLATE_PROVIDER_ID);
    renderIndexTranslateModelSelect(
      elements.subtitleTranslateModel,
      preferredProviderId === INDEX_TRANSLATE_PROVIDER_ID ? preferredModel : ""
    );
    return;
  }

  setSubtitleTranslateSourceValue(elements.subtitleTranslateSource, "custom");
  renderProviderModelSelect(elements.subtitleTranslateModel, aiProviders, preferredProviderId, preferredModel);
}

export interface RenderAiModelSelectsParams {
  elements: SettingsElements;
  providers: ProviderRowItem[];
  settings: KnownSettingsPatch;
  syncSummaries?: (elements: SettingsElements) => void;
}

export function renderAiModelSelects({
  elements,
  providers,
  settings,
  syncSummaries
}: RenderAiModelSelectsParams): void {
  syncModelSelectCommitted("subtitleTranslateModel", elements, settings);
  renderSubtitleTranslateSelects(elements, providers, settings);
  syncSummaries?.(elements);
}

interface SiliconFlowKeyFeedback {
  showError(message: string): void;
  clearError(): void;
}

function bindProviderModelSelect(
  target: ModelSelect,
  elements: SettingsElements,
  deps: ModelSelectBindDeps,
  siliconFlowFeedback?: SiliconFlowKeyFeedback
): void {
  const selectEl = elements[target];
  if (!selectEl) return;
  const channel = getModelSelectChannel(selectEl);
  const [providerKey, modelKey] = MODEL_SELECTION_KEYS[target];
  const readBaseline = () => readModelSelection(target, state.settings);
  const patchFor = ({ providerId, model }: ModelSelection): KnownSettingsPatch => ({
    ...buildSingleSettingPatch(providerKey, providerId),
    ...buildSingleSettingPatch(modelKey, model)
  });

  function commitSelection(next: ModelSelection, applyUi?: () => void, cachedProviders?: ProviderRowItem[]): void {
    const patch = patchFor(next);
    void channel.commit({
      elements,
      readBaseline,
      next,
      patch,
      savePatch: deps.savePatch,
      applyOptimistic: () => {
        applyUi?.();
        state.patchSettings(patch);
        deps.syncSummaries(elements);
      },
      applyRollback: (baseline, isCurrent) => {
        const previous = patchFor(baseline);
        state.patchSettings(previous);
        const restore = (providers: ProviderRowItem[]) => {
          if (!isCurrent()) return;
          renderSubtitleTranslateSelects(elements, providers, previous);
          deps.syncSummaries(elements);
        };
        if (cachedProviders) restore(cachedProviders);
        else void deps.loadAiProviders().then(restore);
      }
    });
  }

  selectEl.addEventListener("change", () => {
    const next = parseModelOptionValue(selectEl.value);
    if (next.providerId && next.model) commitSelection(next);
  });

  if (target !== "subtitleTranslateModel") return;
  elements.subtitleTranslateSource.addEventListener("change", () => {
    const source = elements.subtitleTranslateSource.value;
    siliconFlowFeedback?.clearError();

    if (source === INDEX_TRANSLATE_PROVIDER_ID) {
      commitSelection(
        { providerId: INDEX_TRANSLATE_PROVIDER_ID, model: INDEX_TRANSLATE_DEFAULT_MODEL },
        () => {
          setSiliconFlowKeyRowVisible(elements, false);
          setSubtitleTranslateModelRowVisible(elements, true);
          renderIndexTranslateModelSelect(elements.subtitleTranslateModel, INDEX_TRANSLATE_DEFAULT_MODEL);
        }
      );
      return;
    }

    if (source === CHROME_TRANSLATOR_PROVIDER_ID) {
      commitSelection(
        { providerId: CHROME_TRANSLATOR_PROVIDER_ID, model: CHROME_TRANSLATOR_DEFAULT_MODEL },
        () => {
          setSiliconFlowKeyRowVisible(elements, false);
          setSubtitleTranslateModelRowVisible(elements, false);
          renderChromeTranslatorModelSelect(elements.subtitleTranslateModel);
        }
      );
      return;
    }

    if (source === SILICONFLOW_TRANSLATE_PROVIDER_ID) {
      commitSelection(
        { providerId: SILICONFLOW_TRANSLATE_PROVIDER_ID, model: SILICONFLOW_TRANSLATE_DEFAULT_MODEL },
        () => {
          setSubtitleTranslateModelRowVisible(elements, true);
          renderSiliconFlowTranslateModelSelect(
            elements.subtitleTranslateModel,
            SILICONFLOW_TRANSLATE_DEFAULT_MODEL
          );
          setSiliconFlowKeyRowVisible(elements, true);
        }
      );
      void refreshSiliconFlowTranslateKeyStatus(elements).then(async (keyStatus) => {
        if (!keyStatus.hasOwnKey && !keyStatus.hasAsrKey) return;
        const granted = await hasHostPermissionViaBackground(SILICONFLOW_TRANSLATE_BASE_URL).catch(() => true);
        if (granted) return;
        const perm = await requestProviderOriginsViaBackground([SILICONFLOW_TRANSLATE_BASE_URL]).catch(
          () => ({ ok: false, error: "申请硅基流动域名权限失败" })
        );
        if (!perm.ok && perm.error) {
          if (siliconFlowFeedback) {
            siliconFlowFeedback.showError(perm.error);
          } else {
            deps.setStatus?.(elements, perm.error, true);
          }
        }
      });
      return;
    }

    const isStillCurrent = channel.invalidateInFlight(readBaseline);
    setSiliconFlowKeyRowVisible(elements, false);
    setSubtitleTranslateModelRowVisible(elements, true);

    void deps.loadAiProviders().then((providers) => {
      if (!isStillCurrent()) return;
      const groups = buildEnabledModelSelectGroups(providers);
      const chosenGroup = groups[0];
      if (!chosenGroup) {
        renderProviderModelSelect(elements.subtitleTranslateModel, providers);
        deps.syncSummaries(elements);
        return;
      }
      const chosenModel = resolveCatalogModel(chosenGroup.provider);
      commitSelection(
        { providerId: chosenGroup.providerId, model: chosenModel },
        () => {
          renderProviderModelSelect(
            elements.subtitleTranslateModel,
            providers,
            chosenGroup.providerId,
            chosenModel
          );
        },
        providers
      );
    });
  });
}

function bindSiliconFlowTranslateKeySave(
  elements: SettingsElements,
  deps: ModelSelectBindDeps
): ModelSelectsController & SiliconFlowKeyFeedback {
  const inputEl = elements.subtitleTranslateSiliconFlowKey;
  const saveBtn = elements.subtitleTranslateSiliconFlowKeySaveBtn;
  const rowEl = elements.subtitleTranslateSiliconFlowKeyRow;

  const doc = resolveNodeDocument(rowEl ?? inputEl);
  let errorSlot: FormErrorSlotController | null = null;
  if (rowEl) {
    errorSlot = createFormErrorSlot(doc, {
      className: "biliscript-siliconflow-key-error",
      role: "alert",
      ariaLive: "assertive"
    });
    errorSlot.slot.dataset.siliconflowKeyError = "1";
    rowEl.appendChild(errorSlot.slot);
  }

  function clearError(): void {
    setControlInvalidState(inputEl, false);
    errorSlot?.clear();
  }

  function showError(message: string): void {
    setControlInvalidState(inputEl, true);
    errorSlot?.show(message, { isError: true });
    shakeFormTarget(inputEl);
  }

  if (!inputEl || !saveBtn) {
    return {
      showError,
      clearError,
      hasUnsavedChanges: () => false,
      discardUnsavedChanges: () => {
        clearError();
      },
      dispose: () => {
        errorSlot?.destroy();
        errorSlot?.slot.remove();
        errorSlot = null;
      }
    };
  }

  const handleSave = async (): Promise<void> => {
    const trimmed = String(inputEl.value || "").trim();
    clearError();
    saveBtn.disabled = true;
    saveBtn.setAttribute("aria-busy", "true");
    try {
      if (trimmed) {
        const perm = await requestProviderOriginsViaBackground([SILICONFLOW_TRANSLATE_BASE_URL]).catch(
          () => ({ ok: false, error: "申请硅基流动域名权限失败" })
        );
        if (!perm.ok) {
          showError(perm.error || "未授权 api.siliconflow.cn 域名权限");
          return;
        }
      }
      const resp = await sendRuntimeMessage({
        type: "subtitle-translate-siliconflow-key-save",
        apiKey: trimmed
      });
      if (!resp?.ok) {
        showError(resp?.error || "保存硅基流动 Key 失败");
        return;
      }
      inputEl.value = "";
      clearError();
      const nextStatus = {
        hasOwnKey: resp.hasOwnKey === true,
        hasAsrKey: resp.hasAsrKey === true
      };
      applySiliconFlowKeyPlaceholder(inputEl, nextStatus);
      if (trimmed) {
        deps.setStatus?.(elements, "已保存硅基流动翻译 Key");
      } else if (nextStatus.hasAsrKey) {
        deps.setStatus?.(elements, "已清除独立 Key，将复用语音转写 Key");
      } else {
        deps.setStatus?.(elements, "已清除硅基流动翻译 Key");
      }
    } catch {
      showError("保存硅基流动 Key 失败");
    } finally {
      saveBtn.disabled = false;
      saveBtn.removeAttribute("aria-busy");
    }
  };

  const onSaveClick = (): void => {
    void handleSave();
  };
  const onInput = (): void => {
    clearError();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void handleSave();
  };

  saveBtn.addEventListener("click", onSaveClick);
  inputEl.addEventListener("input", onInput);
  inputEl.addEventListener("keydown", onKeyDown);

  return {
    showError,
    clearError,
    hasUnsavedChanges(): boolean {
      if (rowEl?.hidden) return false;
      return String(inputEl.value || "").trim().length > 0;
    },
    discardUnsavedChanges(): void {
      inputEl.value = "";
      clearError();
    },
    dispose(): void {
      cancelFormShake(inputEl);
      saveBtn.removeEventListener("click", onSaveClick);
      inputEl.removeEventListener("input", onInput);
      inputEl.removeEventListener("keydown", onKeyDown);
      errorSlot?.destroy();
      errorSlot?.slot.remove();
      errorSlot = null;
    }
  };
}

export function bindModelSelectEvents(
  elements: SettingsElements,
  deps: ModelSelectBindDeps
): ModelSelectsController {
  const siliconFlowKey = bindSiliconFlowTranslateKeySave(elements, deps);
  bindProviderModelSelect("subtitleTranslateModel", elements, deps, siliconFlowKey);
  return {
    hasUnsavedChanges: () => siliconFlowKey.hasUnsavedChanges(),
    discardUnsavedChanges: () => siliconFlowKey.discardUnsavedChanges(),
    dispose: () => siliconFlowKey.dispose()
  };
}
