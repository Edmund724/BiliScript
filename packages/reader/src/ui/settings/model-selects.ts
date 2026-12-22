import {
  buildModelChoices,
  buildModelOptionValue,
  displayModelName,
  formatProviderModelLabel,
  resolveModelChoice,
  type ModelChoiceGroup
} from "@biliscript/core/shared/selected-provider";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { initCustomSelect, rebuildCustomSelectOptions, setCustomSelectState, setCustomSelectValue } from "../custom-select.js";
import type { ProviderRowItem } from "../provider-row.js";

type ProviderModelSelectGroup = ModelChoiceGroup<ProviderRowItem>;

export function buildEnabledModelSelectGroups(aiProviders: ProviderRowItem[]): ProviderModelSelectGroup[] {
  return buildModelChoices(aiProviders, "settings");
}

export function renderModelOptionHtml(
  value: string,
  label: string,
  suffix: string,
  providerLogo?: string
): string {
  const logoAttr = providerLogo ? ` data-provider-logo="${escapeHtml(providerLogo)}"` : "";
  return `<option value="${escapeHtml(value)}"${logoAttr} data-label-suffix="${escapeHtml(suffix)}">${escapeHtml(label)}</option>`;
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
            return renderModelOptionHtml(
              val,
              optionLabel,
              displayModelName(model),
              String(group.provider.presetId || group.providerId || "")
            );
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
  const selected = resolveModelChoice(groups, { providerId: currentProviderId, model: currentModel });
  if (!selected) {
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

  const selectedValue = buildModelOptionValue(selected.providerId, selected.model);
  selectEl.value = selectedValue;
  rebuildCustomSelectOptions(selectEl);
  setCustomSelectValue(selectEl, selectedValue);
  initCustomSelect(selectEl, "custom-select-wrapper");
  setCustomSelectState(selectEl, { disabled: false });
}
