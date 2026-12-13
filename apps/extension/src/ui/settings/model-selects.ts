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
import { state } from "@biliscript/reader/core/state";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import {
  buildModelOptionValue,
  formatProviderModelLabel,
  normalizeProviderModels,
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
import type { ProviderRowItem } from "../provider-row.js";
import type { SettingsElements } from "./elements.js";
import {
  buildSingleSettingPatch,
  createOptimisticSettingChannel,
  type KnownSettingsPatch,
  type OptimisticSettingChannel,
  type SaveSettingPatchFn
} from "./scalar-engine.js";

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

function syncModelSelectCommitted(
  el: HTMLElement | null,
  providerId: unknown,
  model: unknown
): void {
  if (!el) return;
  getModelSelectChannel(el).hydrate({
    providerId: String(providerId || "").trim(),
    model: String(model || "").trim()
  });
}

interface ProviderModelSelectGroup {
  provider: ProviderRowItem;
  providerId: string;
  label: string;
  models: string[];
}

export interface ModelSelectBindDeps {
  savePatch: SaveSettingPatchFn;
  loadAiProviders: () => Promise<ProviderRowItem[]>;
  syncSummaries: (elements: SettingsElements) => void;
  setStatus?: (elements: SettingsElements, text: string, isError?: boolean) => void;
}

function buildEnabledModelSelectGroups(aiProviders: ProviderRowItem[]): ProviderModelSelectGroup[] {
  return (aiProviders || [])
    .filter((p) => p && p.enabled !== false && String(p.id || "").trim() !== "")
    .map((provider) => ({
      provider,
      providerId: String(provider.id || ""),
      label: String(provider.name || provider.model || "自定义").trim() || "自定义",
      models: normalizeProviderModels(provider)
    }))
    .filter((g) => g.models.length > 0);
}

function renderGroupedModelOptionsHtml(
  groups: ProviderModelSelectGroup[],
  leadingEmptyOptionLabel: string
): string {
  const leading = leadingEmptyOptionLabel ? `<option value="">${escapeHtml(leadingEmptyOptionLabel)}</option>` : "";
  return (
    leading +
    groups
      .map((group) => {
        const optionsHtml = group.models
          .map((model) => {
            const val = buildModelOptionValue(group.providerId, model);
            const optionLabel = formatProviderModelLabel(group.label, model);
            return `<option value="${escapeHtml(val)}">${escapeHtml(optionLabel)}</option>`;
          })
          .join("");
        return `<optgroup label="${escapeHtml(group.label)}">${optionsHtml}</optgroup>`;
      })
      .join("")
  );
}

function renderProviderModelSelect(
  selectEl: HTMLSelectElement | null,
  aiProviders: ProviderRowItem[],
  currentProviderId?: unknown,
  currentModel?: unknown
): void {
  if (!selectEl) return;
  const groups = buildEnabledModelSelectGroups(aiProviders);
  if (!groups.length) {
    selectEl.innerHTML = '<option value="">暂无可用模型</option>';
    selectEl.value = "";
    selectEl.disabled = true;
    rebuildCustomSelectOptions(selectEl);
    setCustomSelectValue(selectEl, "");
    initCustomSelect(selectEl, "custom-select-wrapper");
    setCustomSelectState(selectEl, { disabled: true });
    return;
  }

  selectEl.disabled = false;
  selectEl.innerHTML = renderGroupedModelOptionsHtml(groups, "");

  const preferredProviderId = String(currentProviderId || "").trim();
  const preferredModel = String(currentModel || "").trim();
  const matchedGroup =
    (preferredProviderId ? groups.find((g) => g.providerId === preferredProviderId) : undefined) ?? groups[0];
  if (!matchedGroup) {
    return;
  }
  const resolvedModel = resolveCatalogModel(
    matchedGroup.provider,
    matchedGroup.providerId === preferredProviderId ? preferredModel : ""
  );
  const selectedValue = buildModelOptionValue(matchedGroup.providerId, resolvedModel);
  selectEl.value = selectedValue;
  rebuildCustomSelectOptions(selectEl);
  setCustomSelectValue(selectEl, selectedValue);
  initCustomSelect(selectEl, "custom-select-wrapper");
  setCustomSelectState(selectEl, { disabled: false });
}

function renderIndexTranslateModelSelect(selectEl: HTMLSelectElement | null, currentModel?: unknown): void {
  if (!selectEl) return;
  selectEl.disabled = false;
  selectEl.innerHTML = INDEX_TRANSLATE_MODEL_OPTIONS.map((option) => {
    const val = buildModelOptionValue(INDEX_TRANSLATE_PROVIDER_ID, option.id);
    return `<option value="${escapeHtml(val)}">${escapeHtml(option.id)}</option>`;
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
    return `<option value="${escapeHtml(val)}">${escapeHtml(option.label)}</option>`;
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
  selectEl.innerHTML = `<option value="${escapeHtml(selectedValue)}">${escapeHtml(CHROME_TRANSLATOR_PROVIDER_NAME)}</option>`;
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
  syncModelSelectCommitted(elements.aiDefaultModel, settings.defaultModel, settings.defaultAiModel);
  syncModelSelectCommitted(
    elements.subtitleTranslateModel,
    settings.subtitleTranslateProviderId,
    settings.subtitleTranslateModel
  );
  renderProviderModelSelect(elements.aiDefaultModel, providers, settings.defaultModel, settings.defaultAiModel);
  renderSubtitleTranslateSelects(elements, providers, settings);
  syncSummaries?.(elements);
}

function readModelSelectionBaseline(
  providerKey: "defaultModel" | "subtitleTranslateProviderId",
  modelKey: "defaultAiModel" | "subtitleTranslateModel"
): ModelSelection {
  return {
    providerId: String(state.settings?.[providerKey] || "").trim(),
    model: String(state.settings?.[modelKey] || "").trim()
  };
}

function buildModelSelectionPatch(
  providerKey: "defaultModel" | "subtitleTranslateProviderId",
  modelKey: "defaultAiModel" | "subtitleTranslateModel",
  selection: ModelSelection
): KnownSettingsPatch {
  return {
    ...buildSingleSettingPatch(providerKey, selection.providerId),
    ...buildSingleSettingPatch(modelKey, selection.model)
  };
}

function bindProviderModelSelect(
  selectEl: HTMLSelectElement | null,
  providerKey: "defaultModel" | "subtitleTranslateProviderId",
  modelKey: "defaultAiModel" | "subtitleTranslateModel",
  elements: SettingsElements,
  deps: ModelSelectBindDeps,
  onRollback?: (providers: ProviderRowItem[], prevProviderId: string, prevModel: string) => void
): void {
  if (!selectEl) return;
  const channel = getModelSelectChannel(selectEl);
  const readBaseline = (): ModelSelection => readModelSelectionBaseline(providerKey, modelKey);
  selectEl.addEventListener("change", () => {
    const { providerId, model } = parseModelOptionValue(selectEl.value || "");
    if (!providerId || !model) return;
    const next: ModelSelection = { providerId, model };
    const patch = buildModelSelectionPatch(providerKey, modelKey, next);
    void channel.commit({
      elements,
      readBaseline,
      next,
      patch,
      savePatch: deps.savePatch,
      applyOptimistic: () => {
        state.patchSettings(patch);
        deps.syncSummaries(elements);
      },
      applyRollback: (baseline, isCurrent) => {
        state.patchSettings(buildModelSelectionPatch(providerKey, modelKey, baseline));
        void deps.loadAiProviders().then((providers) => {
          if (!isCurrent()) return;
          if (onRollback) {
            onRollback(providers, baseline.providerId, baseline.model);
          } else {
            renderProviderModelSelect(selectEl, providers, baseline.providerId, baseline.model);
          }
          deps.syncSummaries(elements);
        });
      }
    });
  });
}

function bindSubtitleTranslateSourceSelect(
  elements: SettingsElements,
  deps: ModelSelectBindDeps
): void {
  const channel = getModelSelectChannel(elements.subtitleTranslateModel);
  const readBaseline = (): ModelSelection =>
    readModelSelectionBaseline("subtitleTranslateProviderId", "subtitleTranslateModel");
  const commitSubtitleTranslateSelection = (
    next: ModelSelection,
    applyUi: () => void,
    cachedProviders?: ProviderRowItem[]
  ): void => {
    const patch = buildModelSelectionPatch("subtitleTranslateProviderId", "subtitleTranslateModel", next);
    void channel.commit({
      elements,
      readBaseline,
      next,
      patch,
      savePatch: deps.savePatch,
      applyOptimistic: () => {
        applyUi();
        state.patchSettings(patch);
        deps.syncSummaries(elements);
      },
      applyRollback: (baseline, isCurrent) => {
        const prevPatch = buildModelSelectionPatch(
          "subtitleTranslateProviderId",
          "subtitleTranslateModel",
          baseline
        );
        state.patchSettings(prevPatch);
        if (cachedProviders) {
          if (!isCurrent()) return;
          renderSubtitleTranslateSelects(elements, cachedProviders, prevPatch);
          deps.syncSummaries(elements);
          return;
        }
        void deps.loadAiProviders().then((providers) => {
          if (!isCurrent()) return;
          renderSubtitleTranslateSelects(elements, providers, prevPatch);
          deps.syncSummaries(elements);
        });
      }
    });
  };

  elements.subtitleTranslateSource.addEventListener("change", () => {
    const source = elements.subtitleTranslateSource.value;

    if (source === INDEX_TRANSLATE_PROVIDER_ID) {
      commitSubtitleTranslateSelection(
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
      commitSubtitleTranslateSelection(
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
      commitSubtitleTranslateSelection(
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
          deps.setStatus?.(elements, perm.error, true);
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
      commitSubtitleTranslateSelection(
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
): void {
  const inputEl = elements.subtitleTranslateSiliconFlowKey;
  const saveBtn = elements.subtitleTranslateSiliconFlowKeySaveBtn;
  if (!inputEl || !saveBtn) return;

  const handleSave = async (): Promise<void> => {
    const trimmed = String(inputEl.value || "").trim();
    saveBtn.disabled = true;
    saveBtn.setAttribute("aria-busy", "true");
    try {
      if (trimmed) {
        const perm = await requestProviderOriginsViaBackground([SILICONFLOW_TRANSLATE_BASE_URL]).catch(
          () => ({ ok: false, error: "申请硅基流动域名权限失败" })
        );
        if (!perm.ok) {
          deps.setStatus?.(elements, perm.error || "未授权 api.siliconflow.cn 域名权限", true);
          return;
        }
      }
      const resp = await sendRuntimeMessage({
        type: "subtitle-translate-siliconflow-key-save",
        apiKey: trimmed
      });
      if (!resp?.ok) {
        deps.setStatus?.(elements, resp?.error || "保存硅基流动 Key 失败", true);
        return;
      }
      inputEl.value = "";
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
    } finally {
      saveBtn.disabled = false;
      saveBtn.removeAttribute("aria-busy");
    }
  };

  saveBtn.addEventListener("click", () => {
    void handleSave();
  });
  inputEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void handleSave();
  });
}

export function bindModelSelectEvents(
  elements: SettingsElements,
  deps: ModelSelectBindDeps
): void {
  bindProviderModelSelect(elements.aiDefaultModel, "defaultModel", "defaultAiModel", elements, deps);
  bindSubtitleTranslateSourceSelect(elements, deps);
  bindSiliconFlowTranslateKeySave(elements, deps);
  bindProviderModelSelect(
    elements.subtitleTranslateModel,
    "subtitleTranslateProviderId",
    "subtitleTranslateModel",
    elements,
    deps,
    (providers, prevProviderId, prevModel) => {
      renderSubtitleTranslateSelects(elements, providers, {
        subtitleTranslateProviderId: prevProviderId,
        subtitleTranslateModel: prevModel
      });
    }
  );
}
