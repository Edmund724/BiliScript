import { FIRST_RESPONSE_SECONDS } from "@biliscript/core/shared/fallback-policy";
import { READING_RESET_ICON } from "../../reading-icons.js";
import { renderUiIcon } from "../../icon-registry.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { ASR_AUTO_FALLBACK_LABELS, ASR_AUTO_FALLBACK_MODES } from "@biliscript/core/settings/defaults";
import {
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  VAD_TIMESTAMP_HINT_LABEL
} from "@biliscript/core/settings/presets";
import { renderSettingsSegmented } from "./segmented.js";

export function buildProvidersPagesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `    <div id="${ids.subpageAiProviders}" class="biliscript-settings-view" hidden>
      ${buildAiPreferencesHtml()}
    </div>

    <div id="${ids.subpageSubtitleRecognition}" class="biliscript-settings-view" hidden>
      <section id="${ids.subtitleRecognitionStrategy}" class="biliscript-set-group" data-settings-section="recognition-strategy">
        <div class="biliscript-set-h">识别策略</div>
        <div class="biliscript-set-card">
          ${renderSettingsSegmented({
            id: ids.asrAutoFallback,
            label: "无字幕语音转写",
            ariaLabel: "无字幕语音转写策略",
            settingKey: "asr.autoFallback",
            item: "asr-auto-fallback",
            items: ASR_AUTO_FALLBACK_MODES.map((value) => ({ value, label: ASR_AUTO_FALLBACK_LABELS[value] }))
          })}
          ${renderSettingsSegmented({
            id: ids.ocrEnabled,
            label: "画面字幕优先级",
            ariaDescribedby: ids.ocrHint,
            settingKey: "ocr.enabled",
            item: "ocr-priority",
            items: [
              { value: "true", label: "优先识别画面字幕" },
              { value: "false", label: "优先语音转写" }
            ]
          })}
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

      <section class="biliscript-set-group" data-settings-section="llm-fallback">
        <div class="biliscript-set-h">备用模型</div>
        <div class="biliscript-set-card" data-setting-key="ai.rateLimitFallback">
          <div class="biliscript-set-check biliscript-toggle-row">
            <span class="biliscript-toggle-text">自动切换备用模型</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.aiRateLimitFallback}" type="checkbox" class="biliscript-toggle-input" aria-label="自动切换备用模型" aria-describedby="${ids.aiRateLimitFallback}Hint" disabled />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
          <div class="biliscript-set-row biliscript-set-row-stack">
            <p class="biliscript-set-hint" id="${ids.aiRateLimitFallback}Hint"><span class="biliscript-fallback-legacy" hidden>当前仅在限流时切换。启用新规则后，</span>超时或断连后等 1 秒、3 秒重试，第三次失败切换。${FIRST_RESPONSE_SECONDS} 秒无响应（含重试）或限流（429）立即切换。请求会发给勾选的备用模型，跳过冷却中的模型，可能产生费用。</p>
            <button type="button" class="add-property-btn biliscript-fallback-upgrade" aria-describedby="${ids.aiRateLimitFallback}Hint" hidden>启用新规则</button>
            <template class="biliscript-fallback-grip">${renderUiIcon("gripVertical")}</template>
            <div class="biliscript-fallback-models" role="group" aria-label="备用模型顺序" hidden>
              <div class="biliscript-fallback-selected"></div>
              <div class="biliscript-fallback-available"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="llm-preferences">
        <div class="biliscript-set-h">用量护栏</div>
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
