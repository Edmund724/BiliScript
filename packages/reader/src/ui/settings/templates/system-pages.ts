import { READING_RESET_ICON } from "../../reading-icons.js";
import { renderUiIcon } from "../../icon-registry.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { CHEVRON_RIGHT_SVG } from "./shell-and-root.js";

export function buildSystemPagesHtml(shortcuts: string, buildSettingsChatDisplayRowHtml: (
  key: "chatLineHeight" | "chatParagraphSpacing" | "speechVoiceVolume",
  dom: { inputId: string; valueId: string; resetBtnId: string }
) => string): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.subpageAppearance}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="appearance">
        <div class="biliscript-set-h">外观与排版</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row">
            <label class="biliscript-set-label" for="${ids.readerTheme}">外观主题</label>
            <select id="${ids.readerTheme}" class="biliscript-set-select">
              <option value="bilibili">跟随当前站点</option>
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>

          <div class="biliscript-set-row">
            <label class="biliscript-set-label" for="${ids.readerPalette}">外观色板</label>
            <select id="${ids.readerPalette}" class="biliscript-set-select">
              <option value="flyme">蓝雾玻璃</option>
              <option value="editorial">数字刊物</option>
            </select>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">AI 对话输入框光晕</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.chatInputGlow}" type="checkbox" class="biliscript-toggle-input" aria-label="AI 对话输入框光晕" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">减弱透明效果</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.reduceTransparency}" type="checkbox" class="biliscript-toggle-input" aria-label="减弱透明效果" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="browser-side-panel">
            <span class="biliscript-toggle-text">浏览器侧边栏模式（独立容器，不遮挡网页）</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.readerSplitLayout}" type="checkbox" class="biliscript-toggle-input" aria-label="浏览器侧边栏模式（独立容器，不遮挡网页）" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">右上角显示主题切换按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.showReaderThemeButton}" type="checkbox" class="biliscript-toggle-input" aria-label="右上角显示主题切换按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">右上角显示弹出独立窗口按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.showReaderDetachButton}" type="checkbox" class="biliscript-toggle-input" aria-label="右上角显示弹出独立窗口按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div id="${ids.readerFontSizeScaleContainer}" class="biliscript-set-row biliscript-slider-row">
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

          <div class="biliscript-set-row">
            <label class="biliscript-set-label" for="${ids.detachedWindowMode}">独立窗口模式</label>
            <select id="${ids.detachedWindowMode}" class="biliscript-set-select">
              <option value="pip">置顶画中画</option>
              <option value="popup">普通窗口</option>
            </select>
          </div>
        </div>
        <p id="${ids.sidePanelOverlayOnlyHint}" class="biliscript-set-hint" data-settings-item="side-panel-overlay-only-hint" hidden>开启浏览器侧边栏模式后，独立窗口按钮与独立窗口模式仅在页内覆盖模式生效</p>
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

      <section class="biliscript-set-group" data-settings-section="player-behavior">
        <div class="biliscript-set-h">播放器交互</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">进入视频页自动展开文摘面板</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.autoOpenReader}" type="checkbox" class="biliscript-toggle-input" aria-label="进入视频页自动展开文摘面板" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <p id="${ids.autoOpenReaderSidePanelHint}" class="biliscript-set-hint" data-settings-item="auto-open-reader-side-panel-hint" hidden>侧边栏模式下新开视频标签页需首次点击或快捷键唤起，同标签页换片与刷新自动保持</p>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="video-page-reader-button">
            <span class="biliscript-toggle-text">在视频页显示文摘按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.showVideoPageReaderButton}" type="checkbox" class="biliscript-toggle-input" aria-label="在视频页显示文摘按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">点击时间轴跳转后自动播放</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.timestampSeekAutoPlay}" type="checkbox" class="biliscript-toggle-input" aria-label="点击时间轴跳转后自动播放" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="extra-playback-rates">
            <span class="biliscript-toggle-text">增强播放器倍速面板</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableExtraPlaybackRates}" type="checkbox" class="biliscript-toggle-input" aria-label="增强播放器倍速面板" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="watchlater-remove-button">
            <span class="biliscript-toggle-text">在稍后再看播放器显示移除按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableWatchLaterRemoveButton}" type="checkbox" class="biliscript-toggle-input" aria-label="在稍后再看播放器显示移除按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="enhanced-player-subtitles">
            <span class="biliscript-toggle-text">增强播放器字幕与实时翻译入口</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableEnhancedPlayerSubtitles}" type="checkbox" class="biliscript-toggle-input" aria-label="增强播放器字幕与实时翻译入口" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="player-ai-quick-action">
            <span class="biliscript-toggle-text">在视频播放器显示 AI 按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enablePlayerAiQuickAction}" type="checkbox" class="biliscript-toggle-input" aria-label="在视频播放器显示 AI 按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-row" data-settings-item="player-ai-action-mode">
            <label class="biliscript-set-label" for="${ids.playerAiActionMode}">点击动作</label>
            <select id="${ids.playerAiActionMode}" class="biliscript-set-select">
              <option value="summary">当场总结</option>
              <option value="note">生成视频笔记</option>
              <option value="overview">生成视频概览</option>
            </select>
          </div>

          <textarea
            id="${ids.playerAiQuickPrompt}"
            class="biliscript-set-textarea"
            data-settings-item="player-ai-quick-prompt"
            placeholder="例如：整理这期视频的内容，输出结构化总结。"
          ></textarea>

          <div class="biliscript-set-check biliscript-toggle-row" data-settings-item="player-live-quick-action">
            <span class="biliscript-toggle-text">在视频播放器显示伴看按钮</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enablePlayerLiveQuickAction}" type="checkbox" class="biliscript-toggle-input" aria-label="在视频播放器显示伴看按钮" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
        <p id="${ids.enablePlayerLiveQuickActionHint}" class="biliscript-set-hint" data-settings-item="player-live-quick-action-hint" hidden>配妥并启用实时伴看平台后生效</p>
      </section>
    </div>

${shortcuts}

    <div id="${ids.subpageAgent}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="agent">
        <div class="biliscript-set-card biliscript-agent-bridge-card">
          <div class="biliscript-set-check biliscript-toggle-row">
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
            <button id="${ids.agentBridgeConnectBtn}" type="button" class="biliscript-agent-bridge-connect">去连接</button>
          </div>
          <button id="${ids.agentBridgeAddressBtn}" type="button" class="biliscript-set-row biliscript-entry-row">
            <span class="biliscript-set-label">连接地址</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.agentBridgeAddressSummary}" class="biliscript-entry-summary-text"></span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section id="${ids.agentMcpSection}" class="biliscript-set-group" data-settings-section="agent-mcp">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">外部 MCP 服务</div>
          <div class="biliscript-agent-mcp-head-actions">
            <button id="${ids.agentMcpRefreshBtn}" type="button" class="add-property-btn">刷新</button>
            <button id="${ids.agentMcpImportJsonBtn}" type="button" class="add-property-btn">JSON 导入</button>
            <button id="${ids.agentMcpAddBtn}" type="button" class="add-property-btn">添加服务</button>
          </div>
        </div>
        <div class="biliscript-set-card">
          <div id="${ids.agentMcpOfflineHint}" class="biliscript-set-row biliscript-agent-mcp-empty" role="status">请先连接本地 Agent 后管理外部 MCP 服务</div>
          <div id="${ids.agentMcpEmpty}" class="biliscript-set-row biliscript-agent-mcp-empty" hidden>暂无外部 MCP 服务</div>
          <div id="${ids.agentMcpList}" class="biliscript-agent-mcp-list"></div>
          <div id="${ids.agentMcpEditorHost}" class="biliscript-agent-mcp-editor-host" hidden></div>
        </div>
      </section>
    </div>

    <div id="${ids.subpageSystemHub}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="system-entries">
        <div class="biliscript-set-card">
          <button id="${ids.openShortcutsBtn}" type="button" class="biliscript-set-row biliscript-entry-row">
            <span class="biliscript-set-label">快捷键</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.shortcutsSettingsSummary}" class="biliscript-entry-summary-text"></span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
          <button id="${ids.openAgentSettingsBtn}" type="button" class="biliscript-set-row biliscript-entry-row">
            <span class="biliscript-set-label">外部 Agent 与 MCP 连接</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.agentSettingsSummary}" class="biliscript-entry-summary-text">未启用</span>
              ${CHEVRON_RIGHT_SVG}
            </span>
          </button>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="data-storage">
        <div class="biliscript-set-h">存储缓存与配置备份</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row">
            <label class="biliscript-set-label" for="${ids.chatHistoryMaxCount}">保留聊天记录</label>
            <select id="${ids.chatHistoryMaxCount}" class="biliscript-set-select">
              <option value="0">无限制</option>
              <option value="20">最近 20 条</option>
              <option value="50">最近 50 条</option>
              <option value="100">最近 100 条</option>
              <option value="200">最近 200 条</option>
            </select>
          </div>

          <div class="biliscript-set-row">
            <label class="biliscript-set-label" for="${ids.videoCacheMaxMb}">视频字幕与概览缓存</label>
            <select id="${ids.videoCacheMaxMb}" class="biliscript-set-select">
              <option value="50">50 MB</option>
              <option value="150">150 MB</option>
              <option value="300">300 MB</option>
              <option value="500">500 MB</option>
              <option value="1024">1 GB</option>
            </select>
          </div>

          <div class="biliscript-set-row">
            <span class="biliscript-set-label">当前缓存占用</span>
            <span id="${ids.videoCacheUsage}" class="biliscript-entry-summary-text">计算中…</span>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="debug">
        <div class="biliscript-set-h">调试日志</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">启用调试日志</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableDebugLogs}" type="checkbox" class="biliscript-toggle-input" aria-label="启用调试日志" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="config-backup">
        <div class="biliscript-set-h">配置备份与迁移</div>
        <div class="biliscript-set-card biliscript-config-backup-card">
          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">包含 API Key 密钥（仅限本人设备迁移，请勿公开分享）</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.configBackupIncludeSecrets}" type="checkbox" class="biliscript-toggle-input" aria-label="包含 API Key 密钥（仅限本人设备迁移，请勿公开分享）" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <p id="${ids.configBackupSecretsWarning}" class="biliscript-config-backup-warning" role="alert" hidden>导出文件将包含明文 API Key，请妥善保管，切勿公开分享或上传到公共仓库。</p>
          <div class="biliscript-set-row biliscript-config-backup-actions">
            <button id="${ids.configBackupExportBtn}" type="button" class="biliscript-agent-bridge-secondary biliscript-config-backup-btn">导出配置（.json）</button>
            <button id="${ids.configBackupImportBtn}" type="button" class="biliscript-agent-bridge-secondary biliscript-config-backup-btn">导入配置（.json）</button>
            <input id="${ids.configBackupFileInput}" type="file" accept=".json,application/json" hidden />
          </div>
          <div class="biliscript-config-backup-status-row" hidden>
            <p id="${ids.configBackupStatus}" class="biliscript-config-backup-status" role="status" aria-live="polite" hidden></p>
            <button id="${ids.configBackupGrantOriginsBtn}" type="button" class="biliscript-agent-bridge-primary biliscript-config-backup-grant-btn" hidden></button>
          </div>
        </div>
      </section>
    </div>

    <section id="${ids.agentBridgeAddressView}" class="biliscript-agent-bridge-address-view biliscript-settings-view" hidden>
      <div class="biliscript-set-card">
        <input id="${ids.agentBridgeUrl}" class="biliscript-set-input biliscript-agent-bridge-url" type="text" inputmode="url" spellcheck="false" aria-label="本地 Agent 连接地址" />
      </div>
      <p id="${ids.agentBridgeAddressStatus}" class="biliscript-set-status" role="status"></p>
      <div class="biliscript-agent-bridge-address-actions">
        <button id="${ids.agentBridgeResetUrlBtn}" type="button" class="biliscript-agent-bridge-secondary">恢复默认</button>
        <button id="${ids.agentBridgeTestBtn}" type="button" class="biliscript-agent-bridge-secondary">测试</button>
        <button id="${ids.agentBridgeSaveBtn}" type="button" class="biliscript-agent-bridge-primary">保存</button>
      </div>
    </section>`;
}
