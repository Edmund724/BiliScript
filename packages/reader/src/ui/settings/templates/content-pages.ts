import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_LABEL,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_NAME,
  isChromeBuiltInTranslatorSupported
} from "@biliscript/core/ai/subtitle-translate-config";
import { SEARCH_KEYLESS_SHARED_NOTE, SILICONFLOW_API_KEY_URL } from "@biliscript/core/settings/presets";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { NOTE_PROMPT_PRESET_OPTIONS } from "@biliscript/core/notes/note-prompts";
import { NOTE_TEMPLATE_VARIABLES_HELP } from "@biliscript/core/notes/template-defaults";
import { DOWNLOAD_FORMAT_VALUES, SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS } from "@biliscript/core/settings/defaults";
import { BILINGUAL_DISPLAY_ORDER_OPTIONS } from "@biliscript/core/settings/interpret-subtitle-preferences";
import { READING_RESET_ICON } from "../../reading-icons.js";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { CHEVRON_DOWN_SVG } from "./shell-and-root.js";
import { renderSettingsSegmented } from "./segmented.js";

export function buildContentPagesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const chromeTranslatorOptionHtml = isChromeBuiltInTranslatorSupported()
    ? `\n              <option value="${CHROME_TRANSLATOR_PROVIDER_ID}" data-provider-logo="${CHROME_TRANSLATOR_PROVIDER_ID}">Chrome 内置翻译（本地免 Key）</option>`
    : "";
  return `    <div id="${ids.subpageAiPrompt}" class="biliscript-settings-view" hidden>
      ${buildOverviewPreferencesHtml()}

      <section class="biliscript-set-group" data-settings-section="system-prompt">
        <div class="biliscript-set-card biliscript-set-collapsible" data-settings-collapsible="system-prompt" data-expanded="false">
          <button
            id="${ids.aiSystemPromptToggle}"
            type="button"
            class="biliscript-set-row biliscript-collapsible-trigger"
            data-search-ignore="true"
            aria-expanded="false"
            aria-controls="${ids.aiSystemPromptBody}"
          >
            <span class="biliscript-set-label">自定义系统提示词</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.aiSystemPromptStatus}" class="biliscript-entry-summary-text biliscript-collapsible-status" data-modified="false">默认</span>
              ${CHEVRON_DOWN_SVG}
            </span>
          </button>
          <div
            id="${ids.aiSystemPromptBody}"
            class="biliscript-collapsible-body biliscript-collapsible-shell"
            role="region"
            aria-labelledby="${ids.aiSystemPromptToggle}"
            aria-hidden="true"
            data-expanded="false"
            data-collapsible-state="collapsed"
            inert
          >
            <div class="biliscript-collapsible-inner">
              <div class="biliscript-collapsible-content">
                <textarea
                  id="${ids.aiSystemPrompt}"
                  class="biliscript-set-textarea"
                  data-setting-key="ai.customSystemPrompt"
                  aria-label="自定义系统提示词"
                  placeholder="例如：回答尽量简洁；优先总结视频观点；必要时引用字幕原话。"
                ></textarea>
                <div class="biliscript-collapsible-footer">
                  <button id="${ids.aiSystemPromptResetBtn}" data-setting-key="ai.customSystemPromptReset" class="add-property-btn" type="button">恢复默认</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="slash-skills">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">对话快捷指令</div>
          <button id="${ids.addSlashSkillBtn}" data-setting-key="ai.slashSkillAdd" class="add-property-btn" type="button">+ 添加</button>
        </div>
        <div class="biliscript-set-card">
          <div id="${ids.slashSkillsEmpty}" class="biliscript-set-empty" hidden>暂无快捷指令</div>
          <div id="${ids.slashSkillsList}" class="biliscript-slash-skills-list" data-search-ignore="true" hidden></div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="personal-memory">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">个人长期记忆（通用对话）</div>
          <div>
            <button id="${ids.addPersonalMemoryBtn}" data-setting-key="ai.personalMemoryAdd" class="add-property-btn" type="button">+ 添加</button>
            <button id="${ids.clearPersonalMemoriesBtn}" data-setting-key="ai.personalMemoryClear" class="add-property-btn" type="button" hidden>清空</button>
          </div>
        </div>
        <div class="biliscript-set-card">
          <div id="${ids.personalMemoriesEmpty}" class="biliscript-set-empty" hidden>暂无个人记忆。可在通用对话中要求“记住……”，或手动添加。</div>
          <div id="${ids.personalMemoriesList}" class="biliscript-slash-skills-list" data-search-ignore="true" hidden></div>
        </div>
      </section>

      ${buildSearchPreferencesHtml(true)}
    </div>

    <div id="${ids.subpageSubtitle}" class="biliscript-settings-view" hidden>
      ${buildSegmentationHtml()}

      <section class="biliscript-set-group" data-settings-section="subtitle">
        <div class="biliscript-set-header-row">
          <div class="biliscript-set-h">字幕翻译</div>
        </div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="subtitle.translateSource">
            <label class="biliscript-set-label" for="${ids.subtitleTranslateSource}">翻译来源</label>
            <select id="${ids.subtitleTranslateSource}" class="biliscript-set-select">
              <option value="${INDEX_TRANSLATE_PROVIDER_ID}" data-provider-logo="${INDEX_TRANSLATE_PROVIDER_ID}">${INDEX_TRANSLATE_LABEL}</option>${chromeTranslatorOptionHtml}
              <option value="${SILICONFLOW_TRANSLATE_PROVIDER_ID}" data-provider-logo="${SILICONFLOW_TRANSLATE_PROVIDER_ID}">${SILICONFLOW_TRANSLATE_PROVIDER_NAME}</option>
              <option value="custom" data-provider-logo="custom">自定义 AI 平台</option>
            </select>
          </div>
          <div id="${ids.subtitleTranslateModelRow}" class="biliscript-set-row" data-setting-key="subtitle.translateModel">
            <label class="biliscript-set-label" for="${ids.subtitleTranslateModel}">翻译模型</label>
            <select id="${ids.subtitleTranslateModel}" class="biliscript-set-select">
              <option value="${INDEX_TRANSLATE_DEFAULT_MODEL}" data-provider-logo="${INDEX_TRANSLATE_PROVIDER_ID}">${INDEX_TRANSLATE_DEFAULT_MODEL}</option>
            </select>
          </div>
          <div id="${ids.subtitleTranslateSiliconFlowKeyRow}" class="biliscript-set-row biliscript-set-row-stack" data-setting-key="subtitle.siliconflowKey" hidden>
            <label class="biliscript-set-label" for="${ids.subtitleTranslateSiliconFlowKey}">硅基流动 Key</label>
            <div class="biliscript-set-inline-input">
              <input
                id="${ids.subtitleTranslateSiliconFlowKey}"
                class="biliscript-set-input"
                type="password"
                autocomplete="off"
                spellcheck="false"
                placeholder="填写硅基流动 API Key"
              />
              <button id="${ids.subtitleTranslateSiliconFlowKeySaveBtn}" class="biliscript-reading-mini-btn" type="button">保存</button>
              <a class="biliscript-reading-mini-btn biliscript-set-inline-link" href="${SILICONFLOW_API_KEY_URL}" target="_blank" rel="noopener noreferrer">获取 Key ↗</a>
            </div>
          </div>
          ${renderSettingsSegmented({
            id: ids.bilingualDisplayOrder,
            label: "双语上下顺序",
            settingKey: "subtitle.bilingualOrder",
            items: BILINGUAL_DISPLAY_ORDER_OPTIONS
          })}
        </div>
        <div class="biliscript-set-card biliscript-set-collapsible" data-settings-collapsible="subtitle-glossary" data-expanded="false">
          <button
            id="${ids.subtitleTranslateGlossaryToggle}"
            type="button"
            class="biliscript-set-row biliscript-collapsible-trigger"
            data-search-ignore="true"
            aria-expanded="false"
            aria-controls="${ids.subtitleTranslateGlossaryBody}"
          >
            <span class="biliscript-set-label">翻译术语表</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.subtitleTranslateGlossaryStatus}" class="biliscript-entry-summary-text biliscript-collapsible-status" data-modified="false">未设置</span>
              ${CHEVRON_DOWN_SVG}
            </span>
          </button>
          <div
            id="${ids.subtitleTranslateGlossaryBody}"
            class="biliscript-collapsible-body biliscript-collapsible-shell"
            role="region"
            aria-labelledby="${ids.subtitleTranslateGlossaryToggle}"
            aria-hidden="true"
            data-expanded="false"
            data-collapsible-state="collapsed"
            inert
          >
            <div class="biliscript-collapsible-inner">
              <div class="biliscript-collapsible-content">
                <textarea
                  id="${ids.subtitleTranslateGlossary}"
                  class="biliscript-set-textarea"
                  data-setting-key="subtitle.glossary"
                  aria-label="翻译术语表"
                  rows="4"
                  spellcheck="false"
                  placeholder="每行一条：原文 = 译文（译文留空则强制保留原词）&#10;CUDA = CUDA&#10;Warp Scheduler = 线程束调度器&#10;Tensor Core ="
                ></textarea>
              </div>
            </div>
          </div>
        </div>
      </section>

      ${buildSubtitleExportHtml()}
    </div>

    <div id="${ids.subpageNotes}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="note-generation">
        <div class="biliscript-set-h">笔记生成</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="notes.promptPreset">
            <label class="biliscript-set-label" for="${ids.notePromptPreset}">视频笔记预设</label>
            <select id="${ids.notePromptPreset}" class="biliscript-set-select">
              ${NOTE_PROMPT_PRESET_OPTIONS.map(
                (option) => `<option value="${option.value}">${option.label}</option>`
              ).join("")}
            </select>
          </div>

          <div class="biliscript-set-row biliscript-set-row-stack" data-setting-key="notes.customPrompt" hidden>
            <label class="biliscript-set-label" for="${ids.noteCustomPrompt}">自定义笔记提示词</label>
            <textarea
              id="${ids.noteCustomPrompt}"
              class="biliscript-set-textarea biliscript-note-custom-prompt-textarea"
              rows="4"
              placeholder="输入自定义视频笔记生成要求…"
            ></textarea>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="notes.autoExport">
            <span class="biliscript-toggle-text">生成完成后自动导出笔记</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.playerAiAutoExportNote}" type="checkbox" class="biliscript-toggle-input" aria-label="生成完成后自动导出笔记" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="notes.includeKeyframes">
            <span class="biliscript-toggle-text">导出笔记内嵌关键画面截图</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.noteIncludeKeyframes}" type="checkbox" class="biliscript-toggle-input" aria-label="导出笔记内嵌关键画面截图" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="note-export">
        <div class="biliscript-set-h">模板与导出</div>
        <div class="biliscript-set-card">
          ${renderSettingsSegmented({
            id: ids.noteExportTarget,
            label: "笔记导出目标",
            settingKey: "notes.exportTarget",
            items: [
              { value: "download", label: "下载本地 .md" },
              { value: "obsidian", label: "写入 Obsidian" }
            ]
          })}

          <div class="biliscript-set-row" data-setting-key="notes.downloadSubdir">
            <label class="biliscript-set-label" for="${ids.noteDownloadSubdir}">下载子目录</label>
            <input
              id="${ids.noteDownloadSubdir}"
              class="biliscript-set-input biliscript-note-obsidian-input"
              type="text"
              spellcheck="false"
              placeholder="例如：BiliScript-Notes"
            />
          </div>

          <div class="biliscript-set-row" data-setting-key="notes.obsidianVault" hidden>
            <label class="biliscript-set-label" for="${ids.obsidianVaultName}">Obsidian Vault</label>
            <input
              id="${ids.obsidianVaultName}"
              class="biliscript-set-input biliscript-note-obsidian-input"
              type="text"
              spellcheck="false"
              placeholder="留空写入默认库"
            />
          </div>

          <div class="biliscript-set-row" data-setting-key="notes.obsidianFolder" hidden>
            <label class="biliscript-set-label" for="${ids.obsidianFolder}">Obsidian 文件夹</label>
            <input
              id="${ids.obsidianFolder}"
              class="biliscript-set-input biliscript-note-obsidian-input"
              type="text"
              spellcheck="false"
              placeholder="例如：Clippings/Bilibili"
            />
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="notes.includeDateInFilename">
            <span class="biliscript-toggle-text">导出文件名包含日期</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.noteIncludeDateInFilename}" type="checkbox" class="biliscript-toggle-input" aria-label="导出文件名包含日期" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
        <div class="biliscript-set-card biliscript-set-collapsible" data-settings-collapsible="note-export-template" data-expanded="false">
          <button
            id="${ids.noteExportTemplateToggle}"
            type="button"
            class="biliscript-set-row biliscript-collapsible-trigger"
            data-search-ignore="true"
            aria-expanded="false"
            aria-controls="${ids.noteExportTemplateBody}"
          >
            <span class="biliscript-set-label">自定义导出模板</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.noteExportTemplateStatus}" class="biliscript-entry-summary-text biliscript-collapsible-status" data-modified="false">默认</span>
              ${CHEVRON_DOWN_SVG}
            </span>
          </button>
          <div
            id="${ids.noteExportTemplateBody}"
            class="biliscript-collapsible-body biliscript-collapsible-shell"
            role="region"
            aria-labelledby="${ids.noteExportTemplateToggle}"
            aria-hidden="true"
            data-expanded="false"
            data-collapsible-state="collapsed"
            inert
          >
            <div class="biliscript-collapsible-inner">
              <div class="biliscript-collapsible-content">
                <textarea
                  id="${ids.noteExportTemplate}"
                  class="biliscript-set-textarea biliscript-note-template-textarea"
                  data-setting-key="notes.exportTemplate"
                  aria-label="自定义导出模板"
                  rows="8"
                  spellcheck="false"
                  placeholder="${NOTE_TEMPLATE_VARIABLES_HELP}"
                ></textarea>
                <div class="biliscript-note-template-vars" aria-label="可用模板变量">
                  ${NOTE_TEMPLATE_VARIABLES_HELP.split(" ")
                    .map((token) => `<code>${token}</code>`)
                    .join(" ")}
                </div>
                <div class="biliscript-collapsible-footer">
                  <button id="${ids.noteExportResetTemplateBtn}" data-setting-key="notes.resetTemplate" class="add-property-btn" type="button">恢复默认模板</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>`;
}

function buildSearchPreferencesHtml(reorder: boolean): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="search">
          <div class="biliscript-set-header-row">
            <div class="biliscript-set-h">搜索平台</div>
            <button id="${ids.addSearchProviderBtn}" data-setting-key="search.addProvider" class="add-property-btn" type="button">+ 添加平台</button>
          </div>
          <div class="biliscript-set-card biliscript-provider-group">
            <p class="biliscript-set-hint search-chain-mode-note" hidden>已单选：仅用当前平台，失败不回退。</p>
            <p id="${ids.searchProvidersDanglingHint}" class="biliscript-set-hint" hidden>原选用的平台已不可用，当前按默认顺序搜索</p>
            <div id="${ids.searchProvidersList}" class="ai-providers-list" data-search-ignore="true"></div>
            <p id="${ids.searchProvidersEmpty}" class="ai-providers-empty">暂无已配置平台</p>
            ${reorder ? `<div class="search-chain-footer-bar">
              <p class="biliscript-set-hint search-chain-keyless-note">${SEARCH_KEYLESS_SHARED_NOTE}</p>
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

function renderToggle(id: string, key: string, label: string, title?: string, hint?: string): string {
  const text = escapeHtml(label);
  const tooltip = title ? ` title="${escapeHtml(title)}"` : "";
  const description = hint ? ` aria-describedby="${id}Hint"` : "";
  return `<div class="biliscript-set-check biliscript-toggle-row" data-setting-key="${key}"${tooltip}>
    <span class="biliscript-toggle-text">${text}</span>
    <label class="biliscript-toggle-switch">
      <input id="${id}" type="checkbox" class="biliscript-toggle-input" aria-label="${text}"${description} />
      <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
    </label>
  </div>${hint ? `<p id="${id}Hint" class="biliscript-set-hint">${escapeHtml(hint)}</p>` : ""}`;
}

export function buildOverviewPreferencesHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="overview">
        <div class="biliscript-set-h">视频概览</div>
        <div class="biliscript-set-card">
          ${renderToggle(ids.autoGenerateOverview, "overview.autoGenerate", "进入视频自动生成概览")}
          ${renderSettingsSegmented({
            id: ids.overviewSummaryMode,
            label: "总结默认",
            settingKey: "overview.summaryMode",
            items: [
              { value: "fast", label: "快速" },
              { value: "deep", label: "深入" }
            ]
          })}
          <p class="biliscript-set-hint">深入的档位跟随对话</p>
          ${renderToggle(ids.overviewAiSummary, "overview.aiSummary", "AI 生成全片简介")}
          ${renderToggle(ids.overviewAiChapters, "overview.aiChapters", "AI 生成章节与小结")}
          ${renderToggle(ids.overviewDanmakuHotspots, "overview.danmakuHotspots", "显示章节弹幕热点", "打开 B 站视频概览时读取弹幕。悬停预览，点击跳转。")}
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="chat">
        <div class="biliscript-set-h">AI 对话</div>
        <div class="biliscript-set-card">
          ${renderToggle(ids.autoGenerateQuestions, "chat.autoGenerateQuestions", "自动生成推荐问题", "随视频概览和每轮回答生成推荐问题。关闭后，仅在新对话中显示固定提问。")}
          ${renderToggle(ids.showChatTimeline, "chat.showTimeline", "显示时间线")}
          ${renderSettingsSegmented({
            id: ids.chatTimelineCompact,
            label: "时间线样式",
            settingKey: "chat.timelineCompact",
            items: [
              { value: "false", label: "节点" },
              { value: "true", label: "紧凑索引" }
            ]
          })}
          ${renderSettingsSegmented({
            id: ids.chatTimelineRight,
            label: "时间线位置",
            settingKey: "chat.timelineRight",
            items: [
              { value: "false", label: "左侧" },
              { value: "true", label: "右侧" }
            ]
          })}
          ${renderToggle(ids.summaryIncludeComments, "overview.includeComments", "开始对话时附带评论", "关闭后，AI 仍可按需查询评论")}
          ${renderToggle(ids.summaryIncludeDanmaku, "overview.includeDanmaku", "开始对话时附带弹幕", "仅附带 UP 主与精选弹幕。关闭后，AI 仍可按需查询弹幕", "仅 B 站生效")}
          ${renderSettingsSegmented({
            id: ids.chatFollowUpMode,
            label: "排队消息",
            hint: "回答时按 Ctrl / ⌘ + Shift + Enter 用另一种方式发送。",
            settingKey: "chat.followUpMode",
            items: [
              { value: "queue", label: "排队", title: "等当前回答结束后依次发送" },
              { value: "steer", label: "立即发送", title: "补充到当前回答，无法补充时作为下一问优先发送" }
            ]
          })}
          ${renderSettingsSegmented({
            id: ids.chatSendOnEnter,
            label: "发送消息",
            hint: "选择在对话输入框中用于发送消息的按键。",
            settingKey: "chat.sendOnEnter",
            items: [
              { value: "true", label: "Enter" },
              { value: "false", label: "Ctrl+Enter" }
            ]
          })}
        </div>
      </section>`;
}

export function buildSegmentationHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const optionsHtml = SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS
    .map((option) => `<option value="${option.value}">${option.label}</option>`)
    .join("\n              ");
  return `<section class="biliscript-set-group" data-settings-section="segmentation">
        <div class="biliscript-set-h">字幕断句</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="subtitle.segmentation">
            <label class="biliscript-set-label" for="${ids.subtitleSegmentationStrategy}">断句方式</label>
            <select id="${ids.subtitleSegmentationStrategy}" class="biliscript-set-select">
              ${optionsHtml}
            </select>
          </div>
        </div>
      </section>`;
}

export function buildSubtitleExportHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  return `<section class="biliscript-set-group" data-settings-section="export">
        <div class="biliscript-set-h">字幕导出</div>
        <div class="biliscript-set-card">
          <div class="biliscript-set-row" data-setting-key="subtitle.exportFormat">
            <label class="biliscript-set-label" for="${ids.downloadFormat}">下载格式</label>
            <select id="${ids.downloadFormat}" class="biliscript-set-select">
              ${DOWNLOAD_FORMAT_VALUES.map(format => {
                const [extension, mode] = format.split("-");
                const tracks = mode === "bilingual" ? "双语" : mode === "secondary" ? "仅副轨" : "仅主轨";
                return `<option value="${format}">${extension?.toUpperCase()}（${tracks}）</option>`;
              }).join("")}
            </select>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="subtitle.exportIncludeDate">
            <span class="biliscript-toggle-text">导出文件名包含日期</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.includeDateInFilename}" type="checkbox" class="biliscript-toggle-input" aria-label="导出文件名包含日期" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>

          <div class="biliscript-set-check biliscript-toggle-row" data-setting-key="subtitle.includeTimestamp" title="仅影响导出纯文本字幕与复制字幕，不影响视频笔记与 AI 对话">
            <span class="biliscript-toggle-text">导出与复制纯文本字幕保留时间戳</span>
            <label class="biliscript-toggle-switch">
              <input id="${ids.includeTimestampInBody}" type="checkbox" class="biliscript-toggle-input" aria-label="导出与复制纯文本字幕保留时间戳" />
              <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
            </label>
          </div>
        </div>
      </section>`;
}
