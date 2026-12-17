import {
  buildModelOptionValue,
  displayModelName,
  formatProviderModelLabel,
  normalizeProviderModels,
  resolveCatalogModel
} from "@biliscript/core/shared/selected-provider";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { initCustomSelect, rebuildCustomSelectOptions, setCustomSelectState, setCustomSelectValue } from "../custom-select.js";
import type { ProviderRowItem } from "../provider-row.js";

interface ProviderModelSelectGroup {
  provider: ProviderRowItem;
  providerId: string;
  label: string;
  models: string[];
}

export function buildEnabledModelSelectGroups(aiProviders: ProviderRowItem[]): ProviderModelSelectGroup[] {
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

export function renderModelOptionHtml(value: string, label: string, suffix: string): string {
  return `<option value="${escapeHtml(value)}" data-label-suffix="${escapeHtml(suffix)}">${escapeHtml(label)}</option>`;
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
            return renderModelOptionHtml(val, optionLabel, displayModelName(model));
          })
          .join("");
        return `<optgroup label="${escapeHtml(group.label)}">${optionsHtml}</optgroup>`;
      })
      .join("")
  );
}

export function renderProviderModelSelect(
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
