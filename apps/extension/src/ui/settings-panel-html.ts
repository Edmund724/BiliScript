import { buildSettingsHtml as buildPanel } from "@biliscript/reader/ui/settings-panel-html";
import { READING_RESET_ICON } from "@biliscript/reader/ui/reading-icons";
import { buildShortcutsSubpageHtml } from "./settings/shortcuts-settings.js";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  type ChatDisplaySettingKey
} from "../reader/chat/display-settings.js";

export { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId } from "@biliscript/reader/ui/settings-panel-html";

const CHAT_DISPLAY_SEARCH_KEYS: Record<ChatDisplaySettingKey, string> = {
  chatLineHeight: "appearance.chatLineHeight",
  chatParagraphSpacing: "appearance.chatParagraphSpacing",
  speechVoiceVolume: "appearance.speechVolume"
};

function buildSettingsChatDisplayRowHtml(
  key: ChatDisplaySettingKey,
  dom: { inputId: string; valueId: string; resetBtnId: string }
): string {
  const spec = CHAT_DISPLAY_SLIDER_SPECS[key];
  return `
          <div class="biliscript-set-row biliscript-slider-row" data-setting-key="${CHAT_DISPLAY_SEARCH_KEYS[key]}">
            <label class="biliscript-set-label" for="${dom.inputId}">${spec.label}</label>
            <div class="biliscript-slider-control">
              <input id="${dom.inputId}" type="range" class="biliscript-range-input" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${spec.defaultValue}" style="--range-progress: ${spec.defaultProgressPct}%;" />
              <span id="${dom.valueId}" class="biliscript-slider-badge">${spec.format(spec.defaultValue)}</span>
              <button id="${dom.resetBtnId}" type="button" class="biliscript-slider-reset-btn" title="${spec.resetTitle}" aria-label="${spec.resetAriaLabel}">${READING_RESET_ICON}</button>
            </div>
          </div>`;
}

export function buildSettingsHtml(): string {
  return buildPanel(buildShortcutsSubpageHtml(), buildSettingsChatDisplayRowHtml);
}
