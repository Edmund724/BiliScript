import type { KnownSettingKey, KnownSettings } from "@biliscript/core/settings/defaults";
import { syncToggleSwitch } from "../toggle-switch.js";

export function buildSingleSettingPatch<K extends KnownSettingKey>(
  key: K,
  value: KnownSettings[K]
): Partial<KnownSettings> {
  const patch: Partial<KnownSettings> = {};
  patch[key] = value;
  return patch;
}

export interface OverviewControls {
  autoGenerateOverview: HTMLInputElement;
  overviewAiSummary: HTMLInputElement;
  overviewAiChapters: HTMLInputElement;
  overviewAiQuotes: HTMLInputElement;
}

export function syncOverviewAutoGenerateAvailability(elements: OverviewControls): void {
  const hasAnySection =
    elements.overviewAiSummary.checked ||
    elements.overviewAiChapters.checked ||
    elements.overviewAiQuotes.checked;
  const disabled = !hasAnySection;
  const autoRow = elements.autoGenerateOverview.closest<HTMLElement>(".biliscript-toggle-row");
  elements.autoGenerateOverview.disabled = disabled;
  syncToggleSwitch(elements.autoGenerateOverview);
  autoRow?.classList.toggle("is-disabled", disabled);
  if (autoRow) {
    autoRow.title = disabled ? "至少开启一项 AI 概览内容后生效" : "";
  }
}
