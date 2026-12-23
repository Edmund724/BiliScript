import { READING_RESET_ICON } from "../../reading-icons.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import {
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  VAD_TIMESTAMP_HINT_LABEL
} from "@biliscript/core/settings/presets";

export function buildProvidersPagesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.subpageAiProviders}" class="biliscript-settings-view" hidden>
      ${buildAiPreferencesHtml()}
    </div>

    <div id="${ids.subpageSubtitleRecognition}" class="biliscript-settings-view" hidden>
      <section id="${ids.subtitleRecognitionStrategy}" class="biliscript-set-group" data-settings-section="recognition-strategy">
        <div class="biliscript-set-h">识别策略</div>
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

      <div id="${ids.subtitleRecognitionAsrSection}" class="biliscript-settings-stack">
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

      <section id="${ids.ocrPreferences}" class="biliscript-set-group" data-settings-section="ocr">
        <div class="biliscript-set-h">画面字幕（本机）</div>
        <div id="${ids.ocrModelHost}"></div>
      </section>

      ${buildLiveCaptionPreferencesHtml()}
    </div>

    <div id="${ids.subpageLive}" class="biliscript-settings-view" hidden>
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
          <p class="biliscript-set-hint">硅基流动的 ${SILICONFLOW_SENSEVOICE_MODEL_ID} 模型免费（${VAD_TIMESTAMP_HINT_LABEL}）。</p>
        </section>`;
}

export function buildLiveCaptionPreferencesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section id="${ids.liveCaptionPreferences}" class="biliscript-set-group" data-settings-section="live-caption">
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
