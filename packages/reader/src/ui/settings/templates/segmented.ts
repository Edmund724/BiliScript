import { escapeHtml } from "@biliscript/core/shared/string-utils";

export interface SettingsSegmentedItem {
  readonly value: string;
  readonly label: string;
  readonly title?: string;
}

export function renderSettingsSegmented(options: {
  readonly id: string;
  readonly label: string;
  readonly settingKey: string;
  readonly hint?: string;
  readonly items: readonly SettingsSegmentedItem[];
  readonly ariaLabel?: string;
  readonly ariaDescribedby?: string;
  readonly item?: string;
}): string {
  const ariaLabel = options.ariaLabel ?? options.label;
  const label = `<span class="biliscript-set-label">${escapeHtml(options.label)}</span>`;
  const hintId = options.ariaDescribedby ?? `${options.id}Hint`;
  const copy = options.hint
    ? `<span class="biliscript-entry-copy">${label}<span id="${escapeHtml(hintId)}" class="biliscript-set-hint">${escapeHtml(options.hint)}</span></span>`
    : label;
  const tabs = options.items.map((item, index) => {
    const active = index === 0;
    const title = item.title ? ` title="${escapeHtml(item.title)}"` : "";
    return `<button type="button" class="biliscript-settings-segmented-tab${active ? " is-active" : ""}" role="tab" aria-selected="${active}" tabindex="${active ? "0" : "-1"}" data-value="${escapeHtml(item.value)}"${title}>${escapeHtml(item.label)}</button>`;
  }).join("");
  return `<div class="biliscript-set-row ${options.hint ? "biliscript-set-row-wrap" : "biliscript-set-row-stack"}" role="group" aria-label="${escapeHtml(options.label)}" data-setting-key="${escapeHtml(options.settingKey)}"${options.item ? ` data-settings-item="${escapeHtml(options.item)}"` : ""}>
              ${copy}
              <div id="${escapeHtml(options.id)}" class="biliscript-settings-segmented" role="tablist" aria-label="${escapeHtml(ariaLabel)}"${options.hint || options.ariaDescribedby ? ` aria-describedby="${escapeHtml(hintId)}"` : ""} data-segment-count="${options.items.length}" data-active-index="0">${tabs}</div>
            </div>`;
}
