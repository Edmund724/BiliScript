import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { READING_HEADER_ICONS } from "../../reading-header-icons.js";
import { renderUiIcon } from "../../icon-registry.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { SETTINGS_VIEW_TITLES } from "../sections.js";

export const CHEVRON_RIGHT_SVG = renderUiIcon("chevronRight", { className: "biliscript-entry-chevron", size: 16 });
export const CHEVRON_DOWN_SVG = renderUiIcon("chevronDown", { className: "biliscript-collapsible-chevron", size: 16 });
export const EXTERNAL_LINK_SVG = renderUiIcon("externalLink", { className: "biliscript-entry-chevron", size: 16 });

export function buildSettingsNavBarHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div class="biliscript-settings-nav-bar biliscript-subpage-nav-bar">
      <button id="${ids.readingSettingsBackBtn}" type="button" class="biliscript-reading-icon-btn biliscript-reading-settings-back-btn biliscript-subpage-nav-btn biliscript-subpage-nav-leading" title="返回" aria-label="返回">
        ${READING_HEADER_ICONS.back}
      </button>
      <span id="${ids.settingsTitle}" class="biliscript-settings-nav-title biliscript-subpage-nav-title">${SETTINGS_VIEW_TITLES.root}</span>
      <button id="${ids.settingsSearchBtn}" type="button" class="biliscript-reading-icon-btn biliscript-settings-search-btn biliscript-subpage-nav-btn biliscript-subpage-nav-trailing" title="搜索设置" aria-label="搜索设置" data-search-ignore="true">
        ${renderUiIcon("search", { size: 18 })}
      </button>
    </div>`;
}

export function buildSettingsSearchHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.settingsSearchView}" class="biliscript-settings-view biliscript-settings-search-view" hidden>
      <div class="biliscript-settings-search-bar">
        <span class="biliscript-settings-search-icon" aria-hidden="true">${renderUiIcon("search", { size: 18 })}</span>
        <input id="${ids.settingsSearchInput}" type="search" class="biliscript-settings-search-input" placeholder="搜索设置" aria-label="搜索设置" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${ids.settingsSearchResults}" autocomplete="off" spellcheck="false" enterkeyhint="search" />
        <button id="${ids.settingsSearchCancelBtn}" type="button" class="biliscript-settings-search-cancel" data-search-ignore="true">取消</button>
      </div>
      <div id="${ids.settingsSearchResults}" class="biliscript-settings-search-results" role="listbox" aria-label="搜索结果" hidden></div>
      <p id="${ids.settingsSearchEmpty}" class="biliscript-settings-search-empty" role="status" hidden></p>
    </div>`;
}

export function buildSettingsRootViewHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const rootIcon = (name: Parameters<typeof renderUiIcon>[0]): string =>
    `<span class="biliscript-entry-icon" aria-hidden="true">${renderUiIcon(name, { size: 20 })}</span>`;
  return `    <div id="${ids.settingsRootView}" class="biliscript-settings-view">
      <section class="biliscript-set-group" data-settings-root-card="services">
        <div class="biliscript-set-h">AI 服务</div>
        <div class="biliscript-set-card">
          <button id="${ids.openAiProvidersBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("sparkle")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES["ai-providers"]}</span>
              <span class="biliscript-entry-subtitle">添加平台 · 用量提醒</span>
            </span>
            <span class="biliscript-entry-summary">
              <span id="${ids.aiProvidersSummary}" class="biliscript-entry-summary-text">未配置</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openSubtitleRecognitionBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("subtitleRecognition")}
            <span class="biliscript-entry-copy">
              <span id="${ids.subtitleRecognitionLabel}" class="biliscript-set-label">${SETTINGS_VIEW_TITLES["subtitle-recognition"]}</span>
              <span id="${ids.subtitleRecognitionSubtitle}" class="biliscript-entry-subtitle">语音转写 · 画面字幕</span>
            </span>
            <span class="biliscript-entry-summary">
              <span id="${ids.subtitleRecognitionSummary}" class="biliscript-entry-summary-text">未开启</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openLiveSettingsBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("audioLines")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.live}</span>
              <span class="biliscript-entry-subtitle">语音与画面</span>
            </span>
            <span class="biliscript-entry-summary">
              <span id="${ids.liveSettingsSummary}" class="biliscript-entry-summary-text">未开启</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-root-card="content">
        <div class="biliscript-set-h">功能</div>
        <div class="biliscript-set-card">
          <button id="${ids.openAppearanceBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("palette")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.appearance}</span>
              <span class="biliscript-entry-subtitle">主题 · 朗读 · 播放器</span>
            </span>
            <span class="biliscript-entry-summary">
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openAiPromptBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("messageSquare")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES["ai-prompt"]}</span>
              <span class="biliscript-entry-subtitle">提示词 · 快捷指令 · 搜索</span>
            </span>
            <span class="biliscript-entry-summary">
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openSubtitleSettingsBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("captions")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.subtitle}</span>
              <span class="biliscript-entry-subtitle">断句 · 术语表 · 导出</span>
            </span>
            <span class="biliscript-entry-summary">
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openNotesSettingsBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("notebookPen")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.notes}</span>
              <span class="biliscript-entry-subtitle">预设 · 模板 · Obsidian</span>
            </span>
            <span class="biliscript-entry-summary">
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-root-card="system">
        <div class="biliscript-set-h">通用</div>
        <div class="biliscript-set-card">
          <button id="${ids.openSystemHubBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("slidersHorizontal")}
            <span class="biliscript-entry-copy">
              <span id="${ids.systemHubLabel}" class="biliscript-set-label">${SETTINGS_VIEW_TITLES.system}</span>
              <span id="${ids.systemHubSubtitle}" class="biliscript-entry-subtitle">缓存 · 备份 · 外部连接</span>
            </span>
            <span class="biliscript-entry-summary">
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openCredentialTransferBtn}" data-setting-key="system.credentialTransfer" type="button" class="biliscript-set-row biliscript-action-entry-row biliscript-root-entry-row">
            ${rootIcon("lock")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">发送密钥到手机</span>
              <span class="biliscript-entry-subtitle">Android 扫码导入</span>
            </span>
            <span class="biliscript-entry-summary">
              ${EXTERNAL_LINK_SVG}
            </span>
          </button>
          <button id="${ids.openOnboardingBtn}" data-setting-key="system.onboarding" type="button" class="biliscript-set-row biliscript-action-entry-row biliscript-root-entry-row">
            ${rootIcon("compass")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">新手引导</span>
              <span class="biliscript-entry-subtitle">快速配置 AI 和转写</span>
            </span>
            <span class="biliscript-entry-summary">
              ${EXTERNAL_LINK_SVG}
            </span>
          </button>
          <button id="${ids.openFeedbackBtn}" data-setting-key="feedback.open" type="button" class="biliscript-set-row biliscript-action-entry-row biliscript-root-entry-row">
            ${rootIcon("generalChat")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">帮助与反馈</span>
              <span class="biliscript-entry-subtitle">问题反馈 · 诊断日志</span>
            </span>
            <span class="biliscript-entry-summary">
              ${EXTERNAL_LINK_SVG}
            </span>
          </button>
          <button id="${ids.openAboutSettingsBtn}" data-search-ignore="true" type="button" class="biliscript-set-row biliscript-entry-row biliscript-root-entry-row">
            ${rootIcon("info")}
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.about}</span>
              <span class="biliscript-entry-subtitle">检查更新 · 许可与声明</span>
            </span>
            <span class="biliscript-entry-summary">
              <span id="${ids.aboutVersionSummary}" class="biliscript-entry-summary-text biliscript-about-version-num">v${BILISCRIPT_VERSION}</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>
    </div>`;
}

export function buildSettingsActionsHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div class="biliscript-set-actions">
      <p id="${ids.status}" class="biliscript-set-status biliscript-set-status-floating" data-floating="1" role="status" aria-live="polite" hidden></p>
      <button id="${ids.resetBtn}" type="button" class="biliscript-set-reset-btn">恢复默认偏好</button>
    </div>`;
}
