import { CHAT_HISTORY_MAX_COUNT_OPTIONS, VIDEO_CACHE_MAX_MB_OPTIONS } from "@biliscript/core/settings/defaults";
import { READING_FONT } from "@biliscript/core/shared/reading-font";
import { READING_RESET_ICON } from "../../reading-icons.js";
import { renderUiIcon } from "../../icon-registry.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { SETTINGS_VIEW_TITLES } from "../sections.js";
import { CHEVRON_RIGHT_SVG } from "./shell-and-root.js";
import { renderSettingsSegmented } from "./segmented.js";

function settingChip(id: string, text: string, item?: string, key?: string): string {
  return `<label class="biliscript-toggle-row biliscript-setting-chip"${item ? ` data-settings-item="${item}"` : ""}${key ? ` data-setting-key="${key}"` : ""}>
    <input id="${id}" type="checkbox" class="biliscript-toggle-input" />
    ${renderUiIcon("check", { size: 14 })}
    <span>${text}</span>
  </label>`;
}

export function buildSystemPagesHtml(shortcuts: string, buildSettingsChatDisplayRowHtml: (
  key: "chatLineHeight" | "chatParagraphSpacing" | "speechVoiceVolume",
  dom: { inputId: string; valueId: string; resetBtnId: string }
) => string): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.subpageAppearance}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="appearance">
        <div class="biliscript-set-h">外观与排版</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="appearance.theme">
            <label class="biliscript-set-label" for="${ids.readerTheme}">外观主题</label>
            <select id="${ids.readerTheme}" class="biliscript-set-select">
              <option value="bilibili">跟随当前站点</option>
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>

          ${renderSettingsSegmented({
            id: ids.readerPalette,
            label: "外观色板",
            settingKey: "appearance.palette",
            items: [
              { value: "flyme", label: "蓝雾玻璃" },
              { value: "editorial", label: "数字刊物" }
            ]
          })}

          ${renderSettingsSegmented({
            id: ids.readerContentWidth,
            label: "内容宽度",
            settingKey: "appearance.contentWidth",
            items: [
              { value: "standard", label: "标准" },
              { value: "fill", label: "铺满" }
            ]
          })}

          ${renderSettingsSegmented({
            id: ids.readerTableDisplay,
            label: "表格显示",
            settingKey: "appearance.tableDisplay",
            items: [
              {
                value: "auto",
                label: "自动",
                title: "自动：优先整表不横向滚动，多列短词或数值矩阵保留横向滚动"
              },
              {
                value: "wrap",
                label: "换行",
                title: "换行：整表不横向滚动，自动在单元格换行与字段卡片间选择"
              },
              {
                value: "scroll",
                label: "横滚",
                title: "横滚：保持平铺表格，超出宽度时在表格内横向滚动"
              }
            ]
          })}

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="appearance.chatInputGlow">
            <span class="biliscript-toggle-text">AI 对话输入框光晕</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.chatInputGlow}" type="checkbox" class="biliscript-toggle-input" aria-label="AI 对话输入框光晕" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="appearance.reduceTransparency">
            <span class="biliscript-toggle-text">减弱透明效果</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.reduceTransparency}" type="checkbox" class="biliscript-toggle-input" aria-label="减弱透明效果" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="browser-side-panel" data-setting-key="appearance.sidePanel">
            <span class="biliscript-toggle-text">浏览器侧边栏模式</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.readerSplitLayout}" type="checkbox" class="biliscript-toggle-input" aria-label="浏览器侧边栏模式" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="appearance.biliSidePanelReduceMargins">
            <span class="biliscript-toggle-text">B 站减少两侧留白</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.biliSidePanelReduceMargins}" type="checkbox" class="biliscript-toggle-input" aria-label="B 站减少两侧留白" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          ${renderSettingsSegmented({
            id: ids.generalChatMode,
            label: "通用对话",
            hint: "「仅当前标签页」与 ChatGPT 侧栏同时使用可能导致 Edge 崩溃，建议改用「跨标签页」。",
            settingKey: "appearance.generalChat",
            items: [
              { value: "tab", label: "仅当前标签页" },
              { value: "window", label: "跨标签页" },
              { value: "off", label: "关闭" }
            ]
          })}

          <div class="biliscript-set-row biliscript-set-row-wrap" role="group" aria-label="右上角按钮">
            <span class="biliscript-set-label">右上角按钮</span>
            <div class="biliscript-setting-chips">
              ${settingChip(ids.showReaderThemeButton, "主题切换", undefined, "appearance.headerThemeBtn")}
              ${settingChip(ids.showReaderDetachButton, "独立窗口", undefined, "appearance.headerDetachBtn")}
            </div>
          </div>

          ${renderSettingsSegmented({
            id: ids.readerFontFamily,
            label: "阅读字体",
            settingKey: "appearance.readingFont",
            items: [
              { value: "system", label: "系统默认" },
              { value: "misans", label: "MiSans" }
            ]
          })}
          <div id="${ids.readerFontDetails}" class="biliscript-set-row biliscript-reading-font-details" data-search-ignore="true" hidden>
            <div id="${ids.readerFontPreview}" class="biliscript-reading-font-preview">
              <div class="biliscript-reading-font-heading">
                <strong>MiSans 试读</strong>
                <div role="group" aria-label="MiSans 试读字号">
                  <button type="button" data-size="15" aria-pressed="true">15 px</button>
                  <button type="button" data-size="20" aria-pressed="false">20 px</button>
                </div>
              </div>
              <div id="${ids.readerFontSample}" class="biliscript-reading-font-sample" role="img" aria-label="${READING_FONT.sample}"></div>
            </div>
            <div class="biliscript-reading-font-actions">
              <span class="biliscript-set-hint">小米官方 · <span data-download-size>${(READING_FONT.compressedBytes / 1e6).toFixed(1)} MB · </span><button id="${ids.readerFontLicense}" type="button" data-font-license aria-label="MiSans 许可协议">许可协议</button></span>
              <button type="button" id="${ids.readerFontDownload}" class="biliscript-agent-bridge-primary">下载并使用</button>
              <button type="button" id="${ids.readerFontDelete}" class="biliscript-agent-bridge-secondary" hidden>删除字体（${(READING_FONT.bytes / 1e6).toFixed(1)} MB）</button>
            </div>
            <span id="${ids.readerFontStatus}" class="biliscript-set-hint" role="status" hidden></span>
          </div>

          <div id="${ids.readerFontSizeScaleContainer}" class="biliscript-set-row biliscript-set-row-wrap biliscript-slider-row" data-setting-key="appearance.fontSizeScale">
            <label class="biliscript-set-label" for="${ids.readerFontSizeScale}">文摘面板字体大小</label>
            <div class="biliscript-slider-control">
              <input
                id="${ids.readerFontSizeScale}"
                type="range"
                class="biliscript-range-input"
                min="70"
                max="130"
                step="5"
                value="100"
                style="--range-progress: 50%;"
              />
              <span id="${ids.readerFontSizeScaleValue}" class="biliscript-slider-badge">100%</span>
              <button id="${ids.readerFontSizeScaleResetBtn}" type="button" class="biliscript-slider-reset-btn" title="恢复默认字体大小 (100%)" aria-label="恢复默认字体大小">${READING_RESET_ICON}</button>
            </div>
          </div>

          ${renderSettingsSegmented({
            id: ids.detachedWindowMode,
            label: "独立窗口模式",
            settingKey: "appearance.detachedWindowMode",
            items: [
              { value: "pip", label: "置顶画中画" },
              { value: "popup", label: "普通窗口" }
            ]
          })}
        </div>
        <p id="${ids.sidePanelOverlayOnlyHint}" class="biliscript-set-hint" data-settings-item="side-panel-overlay-only-hint" hidden>侧边栏模式下，独立窗口设置仅在页内覆盖生效</p>
      </section>

      <section class="biliscript-set-group" data-settings-section="chat-reading" data-settings-subgroup="chat" aria-labelledby="${ids.chatPreferencesHeading}">
        <div class="biliscript-set-header-row">
          <div id="${ids.chatPreferencesHeading}" class="biliscript-set-h">阅读与朗读</div>
        </div>
        <div class="biliscript-set-card">${buildSettingsChatDisplayRowHtml("chatLineHeight", {
          inputId: ids.chatLineHeight,
          valueId: ids.chatLineHeightValue,
          resetBtnId: ids.chatLineHeightResetBtn
        })}${buildSettingsChatDisplayRowHtml("chatParagraphSpacing", {
          inputId: ids.chatParagraphSpacing,
          valueId: ids.chatParagraphSpacingValue,
          resetBtnId: ids.chatParagraphSpacingResetBtn
        })}${buildSettingsChatDisplayRowHtml("speechVoiceVolume", {
          inputId: ids.speechVoiceVolume,
          valueId: ids.speechVoiceVolumeValue,
          resetBtnId: ids.speechVoiceVolumeResetBtn
        })}
        </div>
      </section>

      <div id="${ids.ttsSettingsHost}" class="biliscript-settings-stack" data-settings-section="tts"></div>

      <section class="biliscript-set-group" data-settings-section="player-behavior">
        <div class="biliscript-set-h">播放器交互</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="player.autoOpenReader">
            <span class="biliscript-toggle-text">进入视频页自动展开文摘面板</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.autoOpenReader}" type="checkbox" class="biliscript-toggle-input" aria-label="进入视频页自动展开文摘面板" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <p id="${ids.autoOpenReaderSidePanelHint}" class="biliscript-set-hint" data-settings-item="auto-open-reader-side-panel-hint" hidden>侧边栏模式下，新标签页需点击或快捷键唤起；同页换片自动保持</p>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="player.timestampSeekAutoPlay">
            <span class="biliscript-toggle-text">点击时间轴跳转后自动播放</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.timestampSeekAutoPlay}" type="checkbox" class="biliscript-toggle-input" aria-label="点击时间轴跳转后自动播放" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-row biliscript-set-row-wrap" role="group" aria-label="显示按钮">
            <span class="biliscript-set-label">显示按钮</span>
            <div class="biliscript-setting-chips">
              ${settingChip(ids.showVideoPageReaderButton, "文摘", "video-page-reader-button", "player.showReaderButton")}
              ${settingChip(ids.enablePlayerAiQuickAction, "AI", "player-ai-quick-action", "player.aiQuickAction")}
              ${settingChip(ids.enablePlayerLiveQuickAction, "伴看", "player-live-quick-action", "player.liveQuickAction")}
              ${settingChip(ids.enableWatchLaterRemoveButton, "稍后再看移除", "watchlater-remove-button", "player.watchLaterRemove")}
            </div>
          </div>

          ${renderSettingsSegmented({
            id: ids.playerAiActionMode,
            label: "AI 按钮点击动作",
            settingKey: "player.aiActionMode",
            item: "player-ai-action-mode",
            items: [
              { value: "summary", label: "当场总结" },
              { value: "note", label: "生成视频笔记" },
              { value: "overview", label: "生成视频概览" }
            ]
          })}

          <div class="biliscript-set-row biliscript-set-row-stack" data-settings-item="player-ai-quick-prompt" data-setting-key="player.aiQuickPrompt">
            <label class="biliscript-set-label" for="${ids.playerAiQuickPrompt}">AI 快捷提示词</label>
            <textarea
              id="${ids.playerAiQuickPrompt}"
              class="biliscript-set-textarea"
              placeholder="例如：整理这期视频的内容，输出结构化总结。"
            ></textarea>
          </div>

          <div class="biliscript-set-row biliscript-set-row-wrap" role="group" aria-label="播放器增强">
            <span class="biliscript-set-label">播放器增强</span>
            <div class="biliscript-setting-chips">
              ${settingChip(ids.enableExtraPlaybackRates, "倍速面板", "extra-playback-rates", "player.extraPlaybackRates")}
              ${settingChip(ids.enableEnhancedPlayerSubtitles, "播放器字幕", "enhanced-player-subtitles", "player.enhancedSubtitles")}
            </div>
          </div>
        </div>
        <p id="${ids.enablePlayerLiveQuickActionHint}" class="biliscript-set-hint" data-settings-item="player-live-quick-action-hint" hidden>配妥并启用实时伴看平台后生效</p>
      </section>
    </div>

${shortcuts}

    <div id="${ids.subpageAgent}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="agent">
        <div class="biliscript-set-card biliscript-agent-bridge-card">
          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="agent.enable">
            <span class="biliscript-toggle-text">启用本地 Agent 连接</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableAgentBridge}" type="checkbox" class="biliscript-toggle-input" aria-label="启用本地 Agent 连接" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <div class="biliscript-set-row biliscript-agent-bridge-connection">
            <span class="biliscript-agent-bridge-icon" aria-hidden="true">
              ${renderUiIcon("bridge", { size: 20 })}
            </span>
            <span class="biliscript-set-label biliscript-agent-bridge-connection-copy">连接状态</span>
            <button id="${ids.agentBridgeConnectBtn}" data-setting-key="agent.connectBtn" type="button" class="biliscript-agent-bridge-connect">去连接</button>
          </div>
          <button id="${ids.agentBridgeAddressBtn}" type="button" class="biliscript-set-row biliscript-entry-row" data-setting-key="agent.addressBtn">
            <span class="biliscript-set-label">连接地址</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.agentBridgeAddressSummary}" class="biliscript-entry-summary-text"></span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section id="${ids.agentBridgeDiagSection}" class="biliscript-set-group" data-settings-section="agent-diagnostics">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">诊断状态</div>
          <div class="biliscript-agent-diag-head-actions">
            <span id="${ids.agentBridgeDiagSummary}" class="biliscript-agent-diag-summary" role="status"></span>
            <button id="${ids.agentBridgeDiagRefreshBtn}" data-setting-key="agent.diagnosticsRefresh" type="button" class="add-property-btn">重新诊断</button>
          </div>
        </div>
        <div class="biliscript-set-card biliscript-agent-diag-card">
          <div id="${ids.agentBridgeDiagList}" class="biliscript-agent-diag-list" data-search-ignore="true"></div>
        </div>
      </section>

      <section id="${ids.agentMcpSection}" class="biliscript-set-group" data-settings-section="agent-mcp">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">外部 MCP 服务</div>
          <div class="biliscript-agent-mcp-head-actions">
            <button id="${ids.agentMcpRefreshBtn}" data-setting-key="agent.mcpRefresh" type="button" class="add-property-btn">刷新</button>
            <button id="${ids.agentMcpImportJsonBtn}" data-setting-key="agent.mcpImport" type="button" class="add-property-btn">JSON 导入</button>
            <button id="${ids.agentMcpAddBtn}" data-setting-key="agent.mcpAdd" type="button" class="add-property-btn">添加服务</button>
          </div>
        </div>
        <div class="biliscript-set-card">
          <div id="${ids.agentMcpOfflineHint}" class="biliscript-set-row biliscript-agent-mcp-empty" role="status">请先连接本地 Agent 后管理外部 MCP 服务</div>
          <div id="${ids.agentMcpEmpty}" class="biliscript-set-row biliscript-agent-mcp-empty" hidden>暂无外部 MCP 服务</div>
          <div id="${ids.agentMcpList}" class="biliscript-agent-mcp-list" data-search-ignore="true"></div>
          <div id="${ids.agentMcpEditorHost}" class="biliscript-agent-mcp-editor-host" data-search-ignore="true" hidden></div>
        </div>
      </section>
    </div>

    <div id="${ids.subpageSystemHub}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="system-entries">
        <div class="biliscript-set-card">
          <button id="${ids.openShortcutsBtn}" type="button" class="biliscript-set-row biliscript-entry-row" data-search-ignore="true">
            <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.shortcuts}</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.shortcutsSettingsSummary}" class="biliscript-entry-summary-text"></span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openAgentSettingsBtn}" type="button" class="biliscript-set-row biliscript-entry-row" data-search-ignore="true">
            <span class="biliscript-set-label">${SETTINGS_VIEW_TITLES.agent}</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.agentSettingsSummary}" class="biliscript-entry-summary-text">未启用</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="data-storage">
        <div class="biliscript-set-h">聊天记录与视频缓存</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="storage.chatHistoryMax">
            <label class="biliscript-set-label" for="${ids.chatHistoryMaxCount}">保留聊天记录</label>
            <select id="${ids.chatHistoryMaxCount}" class="biliscript-set-select">
              ${CHAT_HISTORY_MAX_COUNT_OPTIONS.map(count =>
                `<option value="${count}">${count ? `最近 ${count} 条` : "无限制"}</option>`
              ).join("")}
            </select>
          </div>

          <div class="biliscript-set-row" data-setting-key="storage.conversationUsage">
            <span class="biliscript-set-label">会话历史</span>
            <span id="${ids.conversationUsage}" class="biliscript-entry-summary-text">计算中…</span>
          </div>
          <div class="biliscript-set-row" data-setting-key="storage.chatAttachmentsUsage">
            <span class="biliscript-set-label">会话附件</span>
            <span id="${ids.chatAttachmentsUsage}" class="biliscript-entry-summary-text">计算中…</span>
          </div>
        </div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="storage.cacheMax">
            <label class="biliscript-set-label" for="${ids.videoCacheMaxMb}">视频缓存上限</label>
            <select id="${ids.videoCacheMaxMb}" class="biliscript-set-select">
              ${VIDEO_CACHE_MAX_MB_OPTIONS.map(mb =>
                `<option value="${mb}">${mb === 1024 ? "1 GB" : `${mb} MB`}</option>`
              ).join("")}
            </select>
          </div>

          <div class="biliscript-set-row">
            <span class="biliscript-set-label">已用视频缓存</span>
            <span id="${ids.videoCacheUsage}" class="biliscript-entry-summary-text">计算中…</span>
          </div>
          <button id="${ids.clearVideoCacheBtn}" type="button" class="biliscript-set-row biliscript-action-entry-row" data-setting-key="storage.clearCache">
            <span class="biliscript-set-label">清空视频缓存</span>
            <span class="biliscript-entry-summary">${renderUiIcon("trash", { size: 16 })}</span>
          </button>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="debug">
        <details class="biliscript-set-card biliscript-advanced-settings">
          <summary class="biliscript-set-row biliscript-collapsible-trigger" data-search-ignore="true">
            <span class="biliscript-set-label">高级设置</span>
            <span class="biliscript-entry-summary">
              <span class="biliscript-entry-summary-text">调试日志<span class="biliscript-debug-enabled">已开启</span></span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </summary>
          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="system.debugLogs">
            <span class="biliscript-toggle-text">启用调试日志</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableDebugLogs}" type="checkbox" class="biliscript-toggle-input" aria-label="启用调试日志" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </details>
      </section>

      <section class="biliscript-set-group" data-settings-section="config-backup">
        <div class="biliscript-set-h">配置备份与迁移</div>
        <div class="biliscript-set-card biliscript-config-backup-card">
          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="backup.includeSecrets">
            <span class="biliscript-toggle-text">包含 API Key</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.configBackupIncludeSecrets}" type="checkbox" class="biliscript-toggle-input" aria-label="包含 API Key" aria-describedby="${ids.configBackupSecretsWarning}" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <p id="${ids.configBackupSecretsWarning}" class="biliscript-config-backup-warning">开启后，导出文件包含明文 API Key。仅限本人设备迁移，请勿公开分享。</p>
          <div class="biliscript-set-row biliscript-config-backup-actions">
            <button id="${ids.configBackupExportBtn}" data-setting-key="backup.export" type="button" class="biliscript-agent-bridge-secondary biliscript-config-backup-btn">导出配置</button>
            <button id="${ids.configBackupImportBtn}" data-setting-key="backup.import" type="button" class="biliscript-agent-bridge-secondary biliscript-config-backup-btn">导入配置</button>
            <input id="${ids.configBackupFileInput}" type="file" accept=".json,application/json" data-search-ignore="true" hidden />
          </div>
          <div class="biliscript-config-backup-status-row" hidden>
            <p id="${ids.configBackupStatus}" class="biliscript-config-backup-status" role="status" aria-live="polite" hidden></p>
            <button id="${ids.configBackupGrantOriginsBtn}" type="button" class="biliscript-agent-bridge-primary biliscript-config-backup-grant-btn" data-search-ignore="true" hidden></button>
          </div>
        </div>
      </section>
    </div>

    <section id="${ids.agentBridgeAddressView}" class="biliscript-agent-bridge-address-view biliscript-settings-view" hidden>
      <div class="biliscript-set-card">
        <input id="${ids.agentBridgeUrl}" class="biliscript-set-input biliscript-agent-bridge-url" type="text" inputmode="url" spellcheck="false" aria-label="本地 Agent 连接地址" data-search-ignore="true" />
      </div>
      <p id="${ids.agentBridgeAddressStatus}" class="biliscript-set-status" role="status"></p>
      <div class="biliscript-agent-bridge-address-actions">
        <button id="${ids.agentBridgeResetUrlBtn}" data-search-ignore="true" type="button" class="biliscript-agent-bridge-secondary">恢复默认</button>
        <button id="${ids.agentBridgeTestBtn}" data-search-ignore="true" type="button" class="biliscript-agent-bridge-secondary">测试</button>
        <button id="${ids.agentBridgeSaveBtn}" data-search-ignore="true" type="button" class="biliscript-agent-bridge-primary">保存</button>
      </div>
    </section>`;
}
