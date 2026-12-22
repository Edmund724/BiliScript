import { READING_RESET_ICON } from "../../reading-icons.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";

export function buildProvidersPagesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.subpageAiProviders}" class="biliscript-settings-view" hidden>
      ${buildAiPreferencesHtml()}
    </div>

    <div id="${ids.subpageVoiceSearchLive}" class="biliscript-settings-view" hidden>
      <div id="${ids.voiceSearchLiveTabs}" class="biliscript-settings-segmented" role="tablist" aria-label="语音、搜索与伴看" data-segment-count="5" data-active-index="0">
        <button
          id="${ids.voiceSearchLiveTabAsr}" data-search-ignore="true"
          type="button"
          class="biliscript-settings-segment-btn is-active"
          role="tab"
          aria-selected="true"
          aria-controls="${ids.voiceSearchLivePanelAsr}"
          tabindex="0"
          data-service-segment="asr"
        >语音转写</button>
        <button
          id="${ids.voiceSearchLiveTabOcr}" data-search-ignore="true"
          type="button"
          class="biliscript-settings-segment-btn"
          role="tab"
          aria-selected="false"
          aria-controls="${ids.voiceSearchLivePanelOcr}"
          tabindex="-1"
          data-service-segment="ocr"
        >画面字幕</button>
        <button
          id="${ids.voiceSearchLiveTabTts}" data-search-ignore="true"
          type="button"
          class="biliscript-settings-segment-btn"
          role="tab"
          aria-selected="false"
          aria-controls="${ids.voiceSearchLivePanelTts}"
          tabindex="-1"
          data-service-segment="tts"
        >语音合成</button>
        <button
          id="${ids.voiceSearchLiveTabSearch}" data-search-ignore="true"
          type="button"
          class="biliscript-settings-segment-btn"
          role="tab"
          aria-selected="false"
          aria-controls="${ids.voiceSearchLivePanelSearch}"
          tabindex="-1"
          data-service-segment="search"
        >联网搜索</button>
        <button
          id="${ids.voiceSearchLiveTabLive}" data-search-ignore="true"
          type="button"
          class="biliscript-settings-segment-btn"
          role="tab"
          aria-selected="false"
          aria-controls="${ids.voiceSearchLivePanelLive}"
          tabindex="-1"
          data-service-segment="live"
        >实时伴看</button>
      </div>

      <div
        id="${ids.voiceSearchLivePanelAsr}"
        class="biliscript-settings-segment-panel"
        role="tabpanel"
        aria-labelledby="${ids.voiceSearchLiveTabAsr}"
        data-service-panel="asr"
      >
        <aside id="${ids.asrBillingWarningBanner}" class="biliscript-asr-billing-warning biliscript-settings-asr-billing-warning" role="note" data-billing-warning="siliconflow-xingchen" data-search-ignore="true" hidden>
          <div class="biliscript-asr-billing-warning-body">
            <div id="${ids.asrBillingWarningText}" class="biliscript-asr-billing-warning-text"></div>
            <div class="biliscript-asr-billing-warning-actions">
              <button id="${ids.asrBillingWarningSwitchBtn}" type="button" class="biliscript-asr-billing-warning-action">切换免费平台</button>
            </div>
          </div>
          <button id="${ids.asrBillingWarningDismissBtn}" type="button" class="biliscript-asr-billing-warning-close" aria-label="关闭提醒" title="12/14 前不再提示">×</button>
        </aside>

        ${buildAsrPreferencesHtml()}
      </div>

      <div
        id="${ids.voiceSearchLivePanelOcr}"
        class="biliscript-settings-segment-panel"
        role="tabpanel"
        aria-labelledby="${ids.voiceSearchLiveTabOcr}"
        data-service-panel="ocr"
        hidden
      >
        <section id="${ids.ocrPreferences}" class="biliscript-set-group" data-settings-section="ocr">
          <div class="biliscript-set-h">画面字幕（OCR）</div>
          <div id="${ids.ocrModelHost}" class="biliscript-set-card"></div>
        </section>
      </div>

      <div
        id="${ids.voiceSearchLivePanelTts}"
        class="biliscript-settings-segment-panel"
        role="tabpanel"
        aria-labelledby="${ids.voiceSearchLiveTabTts}"
        data-service-panel="tts"
        hidden
      ></div>

      <div
        id="${ids.voiceSearchLivePanelSearch}"
        class="biliscript-settings-segment-panel"
        role="tabpanel"
        aria-labelledby="${ids.voiceSearchLiveTabSearch}"
        data-service-panel="search"
        hidden
      >
        ${buildSearchPreferencesHtml(true)}
      </div>

      <div
        id="${ids.voiceSearchLivePanelLive}"
        class="biliscript-settings-segment-panel"
        role="tabpanel"
        aria-labelledby="${ids.voiceSearchLiveTabLive}"
        data-service-panel="live"
        hidden
      >
        <section class="biliscript-set-group" data-settings-section="live">
          <div id="${ids.liveSettingsHeader}" class="biliscript-set-header-row">
            <div class="biliscript-set-h">实时伴看平台</div>
            <button id="${ids.addLiveProviderBtn}" data-setting-key="live.addProvider" class="add-property-btn" type="button">+ 添加平台</button>
          </div>
          <div class="biliscript-set-card biliscript-provider-group">
            <div id="${ids.liveProvidersList}" class="ai-providers-list" data-search-ignore="true"></div>
            <p id="${ids.liveProvidersEmpty}" class="ai-providers-empty">暂无已配置平台</p>
          </div>
        </section>

        <section class="biliscript-set-group" data-settings-section="live-audio">
          <div class="biliscript-set-h">伴看语音与画面</div>
          <div class="biliscript-set-card">
            <div class="biliscript-set-row biliscript-slider-row" data-setting-key="live.voiceVolume">
              <label class="biliscript-set-label" for="${ids.liveVoiceVolume}">伴看音量</label>
              <div class="biliscript-slider-control">
                <input id="${ids.liveVoiceVolume}" type="range" class="biliscript-range-input" min="0" max="200" step="1" value="100" style="--range-progress: 50%;" />
                <span id="${ids.liveVoiceVolumeValue}" class="biliscript-slider-badge">100%</span>
                <button id="${ids.liveVoiceVolumeResetBtn}" type="button" class="biliscript-slider-reset-btn" title="恢复默认伴看音量 (100%)" aria-label="恢复默认伴看音量">${READING_RESET_ICON}</button>
              </div>
            </div>
            <div class="biliscript-set-row biliscript-slider-row" data-setting-key="live.voiceSpeed">
              <label class="biliscript-set-label" for="${ids.liveVoiceSpeed}">伴看语速</label>
              <div class="biliscript-slider-control">
                <input id="${ids.liveVoiceSpeed}" type="range" class="biliscript-range-input" min="0.5" max="1.5" step="0.25" value="1" style="--range-progress: 50%;" />
                <span id="${ids.liveVoiceSpeedValue}" class="biliscript-slider-badge">1×</span>
                <button id="${ids.liveVoiceSpeedResetBtn}" type="button" class="biliscript-slider-reset-btn" title="恢复默认伴看语速 (1×)" aria-label="恢复默认伴看语速">${READING_RESET_ICON}</button>
              </div>
            </div>
            <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="live.shareVideoAudio" title="让 AI 同时听到视频原声与你的麦克风声音">
              <span class="biliscript-toggle-text">分享视频声音</span>
              <label class="biliscript-toggle-switch">
                <input id="${ids.liveShareVideoAudio}" type="checkbox" class="biliscript-toggle-input" aria-label="分享视频声音" aria-description="让 AI 同时听到视频原声与你的麦克风声音" />
                <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
              </label>
            </div>
            <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="live.voicePriority" title="你说话或 AI 播报时降低视频音量，结束后恢复">
              <span class="biliscript-toggle-text">语音优先</span>
              <label class="biliscript-toggle-switch">
                <input id="${ids.liveVoicePriority}" type="checkbox" class="biliscript-toggle-input" aria-label="语音优先" aria-description="你说话或 AI 播报时降低视频音量，结束后恢复" />
                <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
              </label>
            </div>
            <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="live.lowBandwidth">
              <span class="biliscript-toggle-text">低带宽画面采集</span>
              <label class="biliscript-toggle-switch">
                <input id="${ids.liveLowBandwidth}" type="checkbox" class="biliscript-toggle-input" aria-label="低带宽画面采集" />
                <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
              </label>
            </div>
          </div>
          <p id="${ids.liveVoiceFallbackHint}" class="biliscript-set-hint" hidden></p>
        </section>
      </div>
    </div>`;
}

export function buildAiPreferencesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="llm">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">已配置平台</div>
          <button id="${ids.addAiProviderBtn}" data-setting-key="ai.addProvider" class="add-property-btn" type="button">+ 添加平台</button>
        </div>
        <div class="biliscript-set-card biliscript-provider-group">
          <div id="${ids.aiProvidersList}" class="ai-providers-list" data-search-ignore="true"></div>
          <p id="${ids.aiProvidersEmpty}" class="ai-providers-empty">暂无已配置平台</p>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="llm-preferences">
        <div class="biliscript-set-h">默认模型与用量</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="ai.defaultModel">
            <label class="biliscript-set-label" for="${ids.aiDefaultModel}">概览与解释模型</label>
            <select id="${ids.aiDefaultModel}" class="biliscript-set-select">
              <option value="">暂无可用模型</option>
            </select>
          </div>
          <div class="biliscript-set-row" data-setting-key="ai.thinkingLevel">
            <label class="biliscript-set-label" for="${ids.aiThinkingLevel}">全局思考强度</label>
            <select id="${ids.aiThinkingLevel}" class="biliscript-set-select" aria-describedby="${ids.aiThinkingHint}" disabled></select>
          </div>
          <p id="${ids.aiThinkingHint}" class="biliscript-set-hint" hidden></p>
          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="ai.costGuard" title="生成概览或对话分析预计消耗较多 Token 时，请我确认后再继续">
            <span class="biliscript-toggle-text">分析长视频用量较大时先确认</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.enableCostGuard}" type="checkbox" class="biliscript-toggle-input" aria-label="分析长视频用量较大时先确认" aria-description="生成概览或对话分析预计消耗较多 Token 时，请我确认后再继续" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
      </section>`;
}

export function buildAsrPreferencesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="asr">
          <div class="biliscript-set-header-row">
            <div class="biliscript-set-h">语音转写平台</div>
            <button id="${ids.addAsrProviderBtn}" data-setting-key="asr.addProvider" class="add-property-btn" type="button">+ 添加平台</button>
          </div>
          <div class="biliscript-set-card biliscript-provider-group">
            <div id="${ids.asrProvidersList}" class="ai-providers-list" data-search-ignore="true"></div>
            <p id="${ids.asrProvidersEmpty}" class="ai-providers-empty">暂无已配置平台</p>
          </div>
        </section>

        <section class="biliscript-set-group" data-settings-section="asr-preferences">
          <div class="biliscript-set-h">转写策略</div>
          <div class="biliscript-set-card">
            <div class="biliscript-set-row" data-settings-item="asr-auto-fallback" data-setting-key="asr.autoFallback">
              <label class="biliscript-set-label" for="${ids.asrAutoFallback}">无字幕语音转写</label>
              <select id="${ids.asrAutoFallback}" class="biliscript-set-select" aria-label="无字幕语音转写策略">
                <option value="always">全部自动</option>
                <option value="on-demand">按需自动</option>
                <option value="manual">从不自动</option>
              </select>
            </div>
            <div class="biliscript-set-row" data-settings-item="ocr-priority" data-setting-key="ocr.enabled">
              <label class="biliscript-set-label" for="${ids.ocrEnabled}">画面字幕优先级</label>
              <select id="${ids.ocrEnabled}" class="biliscript-set-select" aria-label="画面字幕优先级" aria-describedby="${ids.ocrHint}">
                <option value="true">优先识别画面字幕</option>
                <option value="false">语音转写优先</option>
              </select>
            </div>
            <p id="${ids.ocrHint}" class="biliscript-set-hint">仅限 B 站普通投稿。每台设备需下载约 6.3 MB 模型，识别时可能额外加载整片（最高 720p）。画面仅在本机处理，识别文字按现有 AI 设置使用。</p>
          </div>
        </section>

        <section class="biliscript-set-group" data-settings-section="live-caption">
          <div class="biliscript-set-h">直播字幕</div>
          <div class="biliscript-set-card">
            <div class="biliscript-set-row" data-setting-key="liveCaption.platform">
              <label class="biliscript-set-label" for="${ids.liveCaptionPlatform}">识别平台</label>
              <select id="${ids.liveCaptionPlatform}" class="biliscript-set-select" aria-describedby="${ids.liveCaptionPlatformHint}">
                <option value="local-sensevoice">本地 SenseVoice</option>
              </select>
            </div>
            <p id="${ids.liveCaptionPlatformHint}" class="biliscript-set-hint">音频仅在本机离线识别，不上传；首次使用需下载模型。</p>
          </div>
        </section>

        <section id="${ids.liveRoomPreferences}" class="biliscript-set-group" data-settings-section="live-room">
          <div class="biliscript-set-h">B 站直播间</div>
          <div class="biliscript-set-card">
            <div class="biliscript-set-row" data-setting-key="live.roomPermission">
              <span class="biliscript-set-label">直播字幕与伴看</span>
              <span id="${ids.liveRoomPermissionStatus}" class="biliscript-entry-summary-text">未授权</span>
              <button id="${ids.liveRoomPermissionBtn}" type="button" class="add-property-btn">授权直播间</button>
            </div>
          </div>
        </section>`;
}

export function buildSearchPreferencesHtml(reorder: boolean): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="search">
          <div class="biliscript-set-header-row">
            <div class="biliscript-set-h">搜索平台</div>
            <button id="${ids.addSearchProviderBtn}" data-setting-key="search.addProvider" class="add-property-btn" type="button">+ 添加平台</button>
          </div>
          <div class="biliscript-set-card biliscript-provider-group">
            <p class="biliscript-set-hint search-chain-mode-note" hidden>已单选平台：只使用选中的平台搜索，失败不会切换到其他平台。</p>
            <p id="${ids.searchProvidersDanglingHint}" class="biliscript-set-hint" hidden>原选用的平台已不可用，当前按默认顺序搜索</p>
            <div id="${ids.searchProvidersList}" class="ai-providers-list" data-search-ignore="true"></div>
            <p id="${ids.searchProvidersEmpty}" class="ai-providers-empty">暂无已配置平台</p>
            ${reorder ? `<div class="search-chain-footer-bar">
              <button id="${ids.resetSearchProviderOrderBtn}" data-setting-key="search.resetOrder" class="add-property-btn" type="button">恢复默认顺序</button>
            </div>` : ""}
          </div>
        </section>

        <section class="biliscript-set-group" data-settings-section="search-preferences">
          <div class="biliscript-set-h">搜索策略</div>
          <div class="biliscript-set-card">
            <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="search.allowPaid">
              <span class="biliscript-toggle-text">允许智能搜索使用付费平台</span>
              <label class="biliscript-toggle-switch">
                <input id="${ids.allowPaidSearchProviders}" type="checkbox" class="biliscript-toggle-input" aria-label="允许智能搜索使用付费平台" />
                <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
              </label>
            </div>

            <div id="${ids.webSearchMaxToolCallsContainer}" class="biliscript-set-row biliscript-slider-row" data-setting-key="search.maxToolCalls">
              <label class="biliscript-set-label" for="${ids.webSearchMaxToolCalls}">单轮搜索次数上限</label>
              <div class="biliscript-slider-control">
                <input
                  id="${ids.webSearchMaxToolCalls}"
                  type="range"
                  class="biliscript-range-input"
                  min="1"
                  max="20"
                  step="1"
                  value="5"
                  style="--range-progress: 21.05%;"
                />
                <span id="${ids.webSearchMaxToolCallsValue}" class="biliscript-slider-badge">5</span>
                <button id="${ids.webSearchMaxToolCallsResetBtn}" type="button" class="biliscript-slider-reset-btn" title="恢复默认搜索次数 (5)" aria-label="恢复默认搜索次数">${READING_RESET_ICON}</button>
              </div>
            </div>
          </div>
        </section>`;
}
