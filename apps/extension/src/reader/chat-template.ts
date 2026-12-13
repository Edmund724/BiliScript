import { ids } from "@biliscript/reader/reader/state";
import { state } from "@biliscript/reader/core/state";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import { getSiteCapabilities, type SiteId } from "@biliscript/reader/shared/site";

export function buildChatTabBodyHtml(site: SiteId = state.clip.site): string {
  const liveEnabled = supportsLiveCompanion() && getSiteCapabilities(site).supportsLiveCompanion;
  return `
      <div id="${ids.readingChatRoot}" class="biliscript-reading-chat">
        <section id="${ids.readingChatHistoryPopover}" class="chat-history-popover" hidden>
          <div class="chat-history-popover-head">
            <button id="${ids.readingChatHistoryBackBtn}" type="button" class="chat-icon-btn" title="返回对话" aria-label="返回对话">
              ${renderUiIcon("chevronLeft")}
            </button>
            <span class="chat-history-popover-title">历史记录</span>
            <button id="${ids.readingChatHistoryClearBtn}" type="button" class="chat-history-clear-btn">清空全部</button>
          </div>
          <div id="${ids.readingChatHistoryList}" class="chat-history-list"></div>
        </section>

        <section id="${ids.readingChatNoteDraftDrawer}" class="chat-note-draft-drawer" role="region" aria-label="笔记草稿" hidden>
          <div class="chat-note-draft-head">
            <button id="${ids.readingChatNoteDraftBackBtn}" type="button" class="chat-icon-btn" title="返回对话" aria-label="返回对话">
              ${renderUiIcon("chevronLeft")}
            </button>
            <span class="chat-note-draft-title">笔记草稿</span>
            <span id="${ids.readingChatNoteDraftCount}" class="chat-note-draft-count"></span>
            <div class="chat-note-draft-mode-group" role="tablist" aria-label="草稿视图" data-mode="preview" data-segment-count="2" data-active-index="0">
              <button id="${ids.readingChatNoteDraftModePreviewBtn}" type="button" class="chat-note-draft-mode-btn is-active" role="tab" aria-selected="true" tabindex="0">预览</button>
              <button id="${ids.readingChatNoteDraftModeEditBtn}" type="button" class="chat-note-draft-mode-btn" role="tab" aria-selected="false" tabindex="-1">编辑</button>
            </div>
          </div>
          <div class="chat-note-draft-body">
            <div id="${ids.readingChatNoteDraftPreview}" class="chat-note-draft-preview markdown-body"></div>
            <textarea id="${ids.readingChatNoteDraftEditor}" class="chat-note-draft-editor" placeholder="输入或微调当前视频笔记草稿…" autocomplete="off" hidden></textarea>
          </div>
          <div class="chat-note-draft-footer">
            <button id="${ids.readingChatNoteDraftClearBtn}" type="button" class="chat-note-draft-btn chat-note-draft-btn-danger" disabled>清空</button>
            <div class="chat-note-draft-footer-right">
              <button id="${ids.readingChatNoteDraftCopyBtn}" type="button" class="chat-note-draft-btn" disabled>复制</button>
              <button id="${ids.readingChatNoteDraftExportBtn}" type="button" class="chat-note-draft-btn chat-note-draft-btn-primary" disabled>导出 .md</button>
            </div>
          </div>
        </section>

        <div id="${ids.readingChatIntent}" class="biliscript-reading-chat-intent" hidden>
          <div class="biliscript-reading-chat-intent-head">
            <span class="biliscript-reading-chat-intent-title">待解释的字幕句</span>
            <span class="biliscript-reading-chat-intent-time biliscript-reading-time">00:00</span>
            <button type="button" class="biliscript-reading-mini-btn biliscript-reading-chat-intent-send" data-chat-intent-action="send" hidden>发送</button>
            <button type="button" class="biliscript-reading-chat-intent-cancel" data-chat-intent-action="cancel" title="取消解释" aria-label="取消解释">×</button>
          </div>
          <blockquote class="biliscript-reading-chat-intent-quote"></blockquote>
        </div>

        <div id="${ids.readingChatNativeVideoBar}" class="chat-native-video-bar" hidden>
          <div class="chat-native-video-bar-inner">
            <button id="${ids.readingChatNativeVideoToggle}" type="button" class="chat-native-video-toggle" aria-pressed="false">
              <span class="chat-native-video-toggle-icon" aria-hidden="true">${renderUiIcon("play", { size: 14 })}</span>
              <span class="chat-native-video-toggle-label">原生看片</span>
            </button>
            <span id="${ids.readingChatNativeVideoReason}" class="chat-native-video-reason" hidden></span>
            <span id="${ids.readingChatNativeVideoNotice}" class="chat-native-video-notice" role="note" hidden>已开启原生看片：Token 消耗较高，仅公开视频可用</span>
          </div>
        </div>

        <div id="${ids.readingChatAsrNotice}" class="chat-asr-notice" hidden>当前视频无字幕，正在进行语音转写…</div>
        <section id="${ids.readingChatLiveStatus}" class="chat-live-status" aria-label="实时伴看状态" data-state="idle" hidden>
          <span class="chat-live-status-text" role="status" aria-atomic="true"></span>
          <div class="chat-live-status-actions">
            <button type="button" data-live-status-action="cancel" hidden>取消</button>
            <button type="button" data-live-status-action="restore" hidden>显示浮窗</button>
            <button type="button" data-live-status-action="retry" hidden>重试</button>
            <button type="button" data-live-status-action="settings" hidden>伴看设置</button>
            <button type="button" data-live-status-action="stop" hidden>结束</button>
          </div>
          <div class="chat-live-tool-records" hidden></div>
        </section>
        <main class="chat-messages" id="${ids.readingChatMessages}">
          <div class="chat-suggestions" id="${ids.readingChatSuggestions}"></div>
        </main>
        <div id="${ids.readingChatSelectionPop}" class="chat-selection-quote-pop" role="toolbar" aria-label="引用追问" hidden>
          <button type="button" class="chat-selection-quote-btn" data-chat-quote-action="quote">
            ${renderUiIcon("cornerDownRight", { className: "chat-selection-quote-icon", size: 14 })}
            <span>引用追问</span>
          </button>
        </div>
        <footer class="chat-footer">
          <button id="${ids.readingChatScrollBottomBtn}" type="button" class="chat-scroll-bottom" title="回到底部" aria-label="回到底部" hidden>
            ${READING_CHEVRON_DOWN_ICON}
          </button>
          <div class="chat-input-card">
            <div id="${ids.readingChatSlashMenu}" class="chat-slash-menu" role="listbox" aria-label="视频技能菜单" hidden></div>
            <div id="${ids.readingChatMentionMenu}" class="chat-slash-menu chat-mention-menu" role="listbox" aria-label="跨视频与批注引用菜单" hidden></div>
            <div class="chat-composer-strip" data-composer-strip="subtitle-wait" data-expanded="false" data-collapsible-state="collapsed" inert aria-hidden="true">
              <div class="chat-composer-strip-inner">
                <div class="chat-subtitle-wait" role="status" aria-live="polite" hidden>
                  <span class="chat-notice-spinner" aria-hidden="true"></span>
                  <span class="chat-subtitle-wait-text">正在等待字幕，完成后自动发送</span>
                  <button type="button" class="chat-subtitle-wait-cancel">取消</button>
                </div>
              </div>
            </div>
            <div class="chat-composer-strip" data-composer-strip="quote" data-expanded="false" data-collapsible-state="collapsed" inert aria-hidden="true">
              <div class="chat-composer-strip-inner">
                <div id="${ids.readingChatQuoteBar}" class="chat-quote-bar" hidden></div>
              </div>
            </div>
            <div class="chat-composer-strip" data-composer-strip="mentions" data-expanded="false" data-collapsible-state="collapsed" inert aria-hidden="true">
              <div class="chat-composer-strip-inner">
                <div id="${ids.readingChatMentionBar}" class="chat-skill-bar chat-mention-bar" hidden></div>
              </div>
            </div>
            <div class="chat-composer-strip" data-composer-strip="images" data-expanded="false" data-collapsible-state="collapsed" inert aria-hidden="true">
              <div class="chat-composer-strip-inner">
                <div id="${ids.readingChatImageStrip}" class="chat-image-strip" hidden></div>
              </div>
            </div>
            <div class="chat-composer-strip" data-composer-strip="files" data-expanded="false" data-collapsible-state="collapsed" inert aria-hidden="true">
              <div class="chat-composer-strip-inner">
                <div id="${ids.readingChatFileStrip}" class="chat-file-strip" hidden></div>
              </div>
            </div>
            <div class="chat-input-editor">
              <div class="chat-input-backdrop" aria-hidden="true"></div>
              <textarea
                id="${ids.readingChatInput}"
                rows="1"
                placeholder="聊聊这个视频，@ 引用，/ 调用技能"
                autocomplete="off"
              ></textarea>
            </div>
            <div id="${ids.readingChatInputBar}" class="chat-input-bar">
              <div class="chat-tools-anchor">
                <button id="${ids.readingChatToolsBtn}" type="button" class="chat-tools-btn" title="添加文件、技能、笔记与联网" aria-label="添加文件、技能、笔记与联网" aria-haspopup="true" aria-controls="${ids.readingChatToolsMenu}" aria-expanded="false">
                  ${renderUiIcon("plus")}
                </button>
                <div id="${ids.readingChatToolsMenu}" class="chat-tools-menu" hidden>
                  <button id="${ids.readingChatAttachBtn}" type="button" class="chat-attach-btn" title="添加文本或图片文件" aria-label="添加文件">
                    ${renderUiIcon("paperclip")}
                    <span class="chat-tools-item-label">添加文件</span>
                  </button>
                  <button id="${ids.readingChatScreenshotBtn}" type="button" class="chat-screenshot-btn" title="截取页面画面并提问" aria-label="截图提问">
                    ${renderUiIcon("crop")}
                    <span class="chat-tools-item-label">截图提问</span>
                  </button>
                  <button id="${ids.readingChatSlashSkillBtn}" type="button" class="chat-tools-skill-btn" title="调用视频技能" aria-label="调用技能">
                    ${renderUiIcon("sparkle")}
                    <span class="chat-tools-item-label">调用技能</span>
                  </button>
                  <div id="${ids.readingChatNoteBar}" class="chat-tools-note-section" hidden></div>
                  <div class="chat-tools-divider" role="separator"></div>
                  <button id="${ids.readingChatWebSearchPill}" type="button" class="chat-web-search-pill" title="联网搜索" aria-label="联网搜索" aria-pressed="false">
                    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                      <path class="chat-web-search-meridian chat-web-search-meridian-a" d="M12 22C14.209 22 16 17.523 16 12C16 6.477 14.209 2 12 2"></path>
                      <path class="chat-web-search-meridian chat-web-search-meridian-b" d="M12 22C9.791 22 8 17.523 8 12C8 6.477 9.791 2 12 2"></path>
                      <path class="chat-web-search-meridian chat-web-search-meridian-c" d="M12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2"></path>
                      <circle cx="12" cy="12" r="10"></circle>
                      <path d="M2 12h20"></path>
                    </svg>
                    <span class="chat-tools-item-label">联网搜索</span>
                  </button>
                  <div id="${ids.readingChatMcpSection}" class="chat-mcp-section" hidden></div>
                </div>
              </div>
              <input id="${ids.readingChatFileInput}" type="file" class="chat-file-input" multiple hidden>
              <div class="chat-model-anchor">
                <button id="${ids.readingChatModelChip}" type="button" class="chat-model-chip" aria-label="选择模型与思考档位" aria-haspopup="true" aria-controls="${ids.readingChatModelPanel}" aria-expanded="false">
                  <span class="chat-model-chip-model">未配置平台</span>
                  <span class="chat-model-chip-level">Off</span>
                  ${READING_CHEVRON_DOWN_ICON}
                </button>
                <div id="${ids.readingChatModelPanel}" class="chat-model-panel" hidden>
                  <div id="${ids.readingChatModelList}" class="chat-model-list"></div>
                  <div class="chat-model-panel-foot">
                    <div id="${ids.readingChatThinkingRow}" class="chat-thinking-row" hidden>
                      <div class="chat-thinking-head">
                        <span class="chat-thinking-row-label">思考强度</span>
                        <span id="${ids.readingChatThinkingRowValue}" class="chat-thinking-row-value"></span>
                      </div>
                      <div id="${ids.readingChatThinkingToggle}" class="chat-thinking-list" role="group" aria-label="思考档位"></div>
                    </div>
                    <div id="${ids.readingChatThinkingHint}" class="chat-thinking-hint" role="note" hidden></div>
                  </div>
                </div>
              </div>
              <button id="${ids.readingChatSendBtn}" type="button" class="${liveEnabled ? "chat-send-btn is-live" : "chat-send-btn"}" aria-label="${liveEnabled ? "开启实时伴看" : "发送"}"${liveEnabled ? ' title="开启实时伴看"' : " disabled"}>
                ${renderUiIcon("arrowUp", { className: "chat-send-icon" })}
                ${renderUiIcon("stop", { className: "chat-stop-icon", fill: "currentColor" })}
                ${renderUiIcon("mic", { className: "chat-live-icon" })}
                <svg class="chat-spinner-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="40 16" stroke-linecap="round"></circle>
                </svg>
              </button>
            </div>
          </div>
        </footer>
      </div>
  `;
}
