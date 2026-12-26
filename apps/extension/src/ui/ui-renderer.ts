import { installDesktopReaderControls } from "./desktop-controls.js";
import { bindReaderScrollbars } from "@biliscript/reader/views/scroll-areas";
import type { DetachedWindowMode } from "@biliscript/core/settings/defaults";
import { isReaderViewOpen, state, uiState } from "@biliscript/reader/state/page-state";
import {
  activeById,
  getActiveReaderDocument,
  getOpenerDocument,
  isReaderDetached,
  onActiveHostChange
} from "@biliscript/reader/shared/active-host";
import { isElementNode, isNode } from "@biliscript/reader/shared/cross-doc";
import { getRuntimeCapabilities, isFirefoxRuntime, isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { detectActiveSite, getSiteCapabilities } from "@biliscript/reader/shared/site";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  isDefaultChromeCommandCombo,
  isEditableKeyboardTarget,
  isFunctionShortcutKey,
  isShortcutRecordingActive,
  matchShortcutEvent,
  parseShortcutCombo,
  resolveShortcuts,
  SHORTCUT_ACTION_IDS,
  type ShortcutActionId
} from "../shared/shortcuts.js";
import { READING_HEADER_ICONS } from "@biliscript/reader/ui/reading-header-icons";
import { READING_RESET_ICON } from "@biliscript/reader/ui/reading-icons";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { advanceThemeMode, themeButtonView } from "@biliscript/reader/ui/theme-button";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  isChatDisplaySliderAvailable,
  type ChatDisplaySettingKey
} from "../reader/chat/display-settings.js";
import { dispatchChatTabOutsideClick } from "../reader/event-bus.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { getReaderActiveScriptTab } from "@biliscript/reader/state/tab-state";
import type { ReaderScriptTab } from "@biliscript/reader/state/tab-state";
import { openNoteDraftOverlay } from "../reader/script-tab-activation.js";
import { CHAT_MORE_LABEL_EMPTY_DRAFT } from "../reader/chat/note-draft-header-ui.js";
import { closeReaderSettingsMode, hasReaderSettingsOverlayOpen, openReaderSettingsMode, stepBackReaderSettings } from "../reader/settings-mode.js";
import { beginReaderAsrSetupFlow } from "../reader/setup-resume.js";
import { isReaderScriptTab } from "../reader/script-tab-persistence.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { hasDetachedHostState, teardownDetachedViewHost } from "../reader/window/detached.js";
import { detachReaderShell, exitReaderShell, redockReaderShell } from "../reader/shell.js";
import { ensureReaderChatStyles, ensureReaderSettingsStyles } from "../shared/style-injector.js";
import { withReader } from "./reader-gate.js";
import { reportTabIntent, subscribeUiCommand, type UiSettingsTarget } from "../reader/event-bus.js";
import { buildChatTabBodyHtml } from "../reader/chat/template.js";
import {
  buildChatBatchMenuItemHtml,
  buildChatBatchPopoverHtml
} from "@biliscript/reader/views/chat-batch-ui";
import { buildReaderTabsHtml } from "@biliscript/reader/views/tabs";
import { buildSubtitleTabBodyHtml, bindSubtitleTabEvents } from "../reader/subtitle/tab-ui.js";
import { buildExplainPopHtml, buildExplainCardHostHtml, bindReadingExplainEvents } from "../reader/explain-pop-ui.js";
import { buildOverviewExportButtonHtml, buildOverviewTabBodyHtml, bindReadingOverviewEvents } from "../reader/overview/ui.js";
import { attachSegmentedControl, type SegmentedControlHandle } from "@biliscript/reader/ui/segmented-control";
import {
  cancelAllPanelOverlapTransitions,
  cancelPanelOverlapTransition,
  cleanupClosingPanel,
  runPanelOverlapTransition
} from "@biliscript/reader/ui/panel-switch-motion";

installDesktopReaderControls();

export const DETACH_BTN_ID = ids.readingDetachBtn;
export const DETACHED_NOTICE_ID = "biliscript-reading-detached-notice";

function buildChatMoreSliderRowHtml(
  key: ChatDisplaySettingKey,
  dom: { rowId?: string; inputId: string; valueId: string; resetBtnId: string }
): string {
  const spec = CHAT_DISPLAY_SLIDER_SPECS[key];
  const hiddenAttr = isChatDisplaySliderAvailable(key) ? "" : " hidden";
  const rowIdAttr = dom.rowId ? ` id="${dom.rowId}"` : "";
  const labelsHtml = spec.rangeLabels
    ? `
                      <div class="biliscript-slider-labels">
                        <span>${spec.rangeLabels[0]}</span>
                        <span>${spec.rangeLabels[1]}</span>
                      </div>`
    : "";
  return `
                    <div${rowIdAttr} class="biliscript-slider-row"${hiddenAttr}>
                      <div class="biliscript-slider-header">
                        <label class="biliscript-set-label" for="${dom.inputId}">${spec.label}</label>
                        <div class="biliscript-slider-header-actions">
                          <span id="${dom.valueId}" class="biliscript-slider-badge">${spec.format(spec.defaultValue)}</span>
                          <button id="${dom.resetBtnId}" type="button" class="biliscript-slider-reset-btn" title="${spec.resetTitle}" aria-label="${spec.resetAriaLabel}">${READING_RESET_ICON}</button>
                        </div>
                      </div>
                      <input id="${dom.inputId}" type="range" class="biliscript-range-input" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${spec.defaultValue}" style="--range-progress: ${spec.defaultProgressPct}%;" />${labelsHtml}
                    </div>`;
}

export function buildUiHtml(): string {
  const capabilities = getRuntimeCapabilities();
  const general = !capabilities.hasEmbeddedPlayer;
  const activeSite =
    state.clip.site === "youtube" || detectActiveSite() === "youtube" ? "youtube" : "bilibili";
  const siteCaps = getSiteCapabilities(activeSite);
  const themeView = themeButtonView(state.reader.readingTheme, state.reader.readingThemeMode);
  const supportsBatchSummary = Boolean(capabilities.supportsBatchSummary && siteCaps.supportsBatchSummary);
  const detachHiddenAttr = state.settings?.showReaderDetachButton === false ? " hidden" : "";
  const themeHiddenAttr = state.settings?.showReaderThemeButton === false ? " hidden" : "";
  return `
    <section id="${ids.readingView}" hidden aria-hidden="true" data-biliscript-reader-ready="0" aria-busy="true">
      <aside id="${ids.readingScriptPanel}" class="biliscript-reading-script-panel" data-active-tab="subtitle" aria-label="${general ? "通用对话" : "文摘面板"}">
            <header class="biliscript-reading-header">
              <div class="biliscript-reading-header-copy">
                ${general ? '<strong class="general-chat-title">通用对话</strong>' : ""}
                <div id="${ids.readingMeta}" class="biliscript-reading-meta" hidden></div>
              </div>
              <div class="biliscript-reading-actions">
                ${general ? `<button type="button" class="biliscript-reading-icon-btn" id="${ids.readingChatNewBtn}" title="新建对话" aria-label="新建对话">${renderUiIcon("newChat")}</button>
                <button type="button" class="biliscript-reading-icon-btn" id="${ids.readingChatHistoryBtn}" title="历史对话" aria-label="历史对话">${renderUiIcon("history")}</button>` : ""}
                <button id="${ids.readingChatNoteDraftBtn}" type="button" class="biliscript-reading-icon-btn chat-note-draft-trigger" title="笔记草稿" aria-label="笔记草稿" aria-haspopup="dialog" aria-controls="${ids.readingChatNoteDraftDrawer}" aria-expanded="false" hidden>
                  ${renderUiIcon("notebookPen")}
                  <span id="${ids.readingChatNoteDraftBadge}" class="chat-note-draft-badge" aria-hidden="true" hidden></span>
                </button>
                ${capabilities.supportsDetachedWindow ? `<button id="${DETACH_BTN_ID}" type="button" class="biliscript-reading-icon-btn" title="弹出独立窗口" aria-label="弹出独立窗口" aria-pressed="false"${detachHiddenAttr}>
                  ${READING_HEADER_ICONS.detach}
                </button>` : ""}
                <button id="${ids.readingThemeSelect}" type="button" class="biliscript-reading-icon-btn" title="${themeView.ariaLabel}" aria-label="${themeView.ariaLabel}" data-theme-mode="${escapeHtml(state.reader.readingThemeMode || "bilibili")}" data-next-theme-mode="${themeView.nextMode}"${themeHiddenAttr}>
                  ${themeView.icon}
                </button>
                <button id="${ids.readingSettingsBtn}" type="button" class="biliscript-reading-icon-btn" title="设置" aria-label="设置" aria-pressed="false">
                  ${READING_HEADER_ICONS.settings}
                </button>
                ${capabilities.supportsPanelClose !== false ? `<button id="${ids.readingCloseBtn}" type="button" class="biliscript-reading-icon-btn" title="退出" aria-label="退出阅读视图">
                  ${READING_HEADER_ICONS.close}
                </button>` : ""}
              </div>
            </header>
            <p id="${DETACHED_NOTICE_ID}" class="biliscript-reading-detached-notice" role="status" aria-live="polite" hidden></p>

            <section id="${ids.readingSettingsPanel}" class="biliscript-reading-panel biliscript-reading-settings-panel" hidden>
              <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
                <div id="${ids.readingSettingsHost}" class="biliscript-reading-settings-host">
                  <div class="biliscript-settings-nav-bar">
                    <button id="${ids.readingSettingsBackBtn}" type="button" class="biliscript-reading-icon-btn biliscript-reading-settings-back-btn" title="返回" aria-label="返回">
                      ${READING_HEADER_ICONS.back}
                    </button>
                    <span class="biliscript-settings-nav-title">设置</span>
                  </div>
                </div>
              </section>
            </section>

            <div class="biliscript-reading-tabs-row">
              ${buildReaderTabsHtml()}
              <div class="biliscript-reading-tabs-tools">
                ${buildOverviewExportButtonHtml()}
                <button id="${ids.readingChatMoreBtn}" type="button" class="biliscript-reading-icon-btn" title="${CHAT_MORE_LABEL_EMPTY_DRAFT}" aria-label="${CHAT_MORE_LABEL_EMPTY_DRAFT}" aria-haspopup="true" aria-controls="${ids.readingChatMoreMenu}" aria-expanded="false">
                  ${renderUiIcon("moreVertical")}
                </button>
                <div id="${ids.readingChatMoreMenu}" class="biliscript-reading-chat-more-menu" hidden>
                  ${general ? "" : `<div class="biliscript-reading-chat-more-actions">
                    <button id="${ids.chatGeneralBtn}" type="button" class="biliscript-reading-chat-more-item">
                      ${renderUiIcon("sparkle")}<span>打开通用对话</span>
                    </button>
                    <button id="${ids.readingChatNewBtn}" type="button" class="biliscript-reading-chat-more-item">
                      ${renderUiIcon("newChat")}
                      <span>开启新会话</span>
                    </button>
                    <button id="${ids.readingChatHistoryBtn}" type="button" class="biliscript-reading-chat-more-item">
                      ${renderUiIcon("history")}
                      <span>历史对话</span>
                    </button>
                    <button id="${ids.readingChatMoreNoteDraftBtn}" type="button" class="biliscript-reading-chat-more-item">
                      ${renderUiIcon("notebookPen")}
                      <span>笔记草稿</span>
                    </button>${supportsBatchSummary ? buildChatBatchMenuItemHtml() : ""}
                  </div>`}
                  <div class="biliscript-reading-chat-more-typography">${buildChatMoreSliderRowHtml("chatLineHeight", {
                    inputId: ids.readingChatLineHeight,
                    valueId: ids.readingChatLineHeightValue,
                    resetBtnId: ids.readingChatLineHeightResetBtn
                  })}${buildChatMoreSliderRowHtml("chatParagraphSpacing", {
                    inputId: ids.readingChatParagraphSpacing,
                    valueId: ids.readingChatParagraphSpacingValue,
                    resetBtnId: ids.readingChatParagraphSpacingResetBtn
                  })}${buildChatMoreSliderRowHtml("speechVoiceVolume", {
                    rowId: ids.readingChatSpeechVolume,
                    inputId: ids.readingChatSpeechVolumeInput,
                    valueId: ids.readingChatSpeechVolumeValue,
                    resetBtnId: ids.readingChatSpeechVolumeResetBtn
                  })}
                  </div>
                  <button id="${ids.readingChatDisplaySettingsBtn}" type="button" class="biliscript-reading-chat-more-item biliscript-reading-chat-more-link"><span>更多显示设置</span>${renderUiIcon("chevronRight", { size: 15 })}</button>
                </div>
                ${supportsBatchSummary ? buildChatBatchPopoverHtml() : ""}
              </div>
            </div>

            <div id="${ids.readingTabBodySubtitle}" class="biliscript-reading-tab-body is-active" role="tabpanel" aria-label="字幕">
              ${buildSubtitleTabBodyHtml()}
            </div>

            <div id="${ids.readingTabBodyOverview}" class="biliscript-reading-tab-body" role="tabpanel" aria-label="概览" hidden>
              ${buildOverviewTabBodyHtml()}
            </div>

            <div id="${ids.readingTabBodyChat}" class="biliscript-reading-tab-body" role="tabpanel" aria-label="AI 对话" hidden>
              ${buildChatTabBodyHtml(activeSite, general)}
            </div>

            ${capabilities.supportsHoverExplain ? buildExplainPopHtml() + buildExplainCardHostHtml() : ""}
      </aside>
      ${capabilities.supportsPanelResize ? `<div id="${ids.readingResizeHandle}" class="biliscript-reading-resize-handle" aria-hidden="true"></div>` : ""}
    </section>
  `;
}

export type { ReaderScriptTab } from "@biliscript/reader/state/tab-state";

const SCRIPT_TAB_DEFS: Array<{
  name: ReaderScriptTab;
  buttonId: string;
  bodyId: string;
  scrollId: string;
}> = [
  {
    name: "subtitle",
    buttonId: ids.readingTabSubtitle,
    bodyId: ids.readingTabBodySubtitle,
    scrollId: ids.readingSubtitleList
  },
  {
    name: "overview",
    buttonId: ids.readingTabOverview,
    bodyId: ids.readingTabBodyOverview,
    scrollId: ids.readingOverviewBody
  },
  {
    name: "chat",
    buttonId: ids.readingTabChat,
    bodyId: ids.readingTabBodyChat,
    scrollId: ids.readingChatMessages
  }
];

interface SavedScrollPosition {
  top: number;
  left: number;
}

const tabScrollPositions = new WeakMap<HTMLElement, SavedScrollPosition>();

function saveTabScrollPosition(el: HTMLElement | null): void {
  if (!el) return;
  tabScrollPositions.set(el, { top: el.scrollTop, left: el.scrollLeft });
}

function restoreTabScrollPosition(el: HTMLElement | null): void {
  if (!el) return;
  const saved = tabScrollPositions.get(el);
  if (!saved) return;
  tabScrollPositions.delete(el);
  if (Math.abs(el.scrollTop - saved.top) >= 1) {
    el.scrollTop = saved.top;
  }
  if (Math.abs(el.scrollLeft - saved.left) >= 1) {
    el.scrollLeft = saved.left;
  }
}

function blurActiveInside(el: HTMLElement): void {
  const active = el.ownerDocument?.activeElement;
  if (!active || !el.contains(active)) return;
  if ("blur" in active && typeof active.blur === "function") {
    try {
      active.blur();
    } catch {}
  }
}

function syncSubtitleTabIsolation(
  subtitleBody: HTMLElement | null = activeById(ids.readingTabBodySubtitle)
): void {
  if (!subtitleBody) return;
  const inactive = subtitleBody.hidden || !subtitleBody.classList.contains("is-active");
  if (inactive) {
    blurActiveInside(subtitleBody);
    subtitleBody.inert = true;
    subtitleBody.setAttribute("aria-hidden", "true");
    return;
  }
  subtitleBody.inert = false;
  if (subtitleBody.getAttribute("aria-hidden") === "true") {
    subtitleBody.removeAttribute("aria-hidden");
  }
}

function cancelReadingTabTransition(): void {
  const scriptPanel = activeById(ids.readingScriptPanel);
  if (scriptPanel) {
    cancelPanelOverlapTransition(scriptPanel);
  } else {
    cancelAllPanelOverlapTransitions();
  }
  for (const def of SCRIPT_TAB_DEFS) {
    cleanupClosingPanel(activeById(def.bodyId));
  }
  syncSubtitleTabIsolation();
}

export function refreshDetachButton(
  detached = isReaderDetached(),
  detachedMode: DetachedWindowMode | null = detached ? state.reader.readingDetachedMode : null
): void {
  const button = activeById(DETACH_BTN_ID, "button");
  const closeBtn = activeById(ids.readingCloseBtn, "button");
  if (button) {
    const label = detached ? "归位回页面" : "弹出独立窗口";
    button.innerHTML = detached ? READING_HEADER_ICONS.redock : READING_HEADER_ICONS.detach;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", detached ? "true" : "false");
    const showInHeader = state.settings?.showReaderDetachButton !== false;
    button.hidden = detached ? detachedMode === "pip" : !showInHeader;
  }
  if (closeBtn) {
    closeBtn.hidden = detached || getRuntimeCapabilities().supportsPanelClose === false;
  }
}

let readingTabsControl: SegmentedControlHandle | null = null;

function mountReadingTabsControl(): void {
  readingTabsControl?.destroy();
  readingTabsControl = null;
  const readingView = activeById(ids.readingView);
  const tablist = readingView?.querySelector<HTMLElement>(".biliscript-reading-tabs") ?? null;
  if (!tablist) return;
  readingTabsControl = attachSegmentedControl({
    tablist,
    enableKeyboard: getRuntimeCapabilities().supportsShortcuts,
    getTabs: () =>
      SCRIPT_TAB_DEFS
        .map((def) => activeById(def.buttonId, "button"))
        .filter((btn): btn is HTMLButtonElement => Boolean(btn)),
    getActiveIndex: () => {
      for (const [i, def] of SCRIPT_TAB_DEFS.entries()) {
        const button = activeById(def.buttonId);
        if (button?.classList.contains("is-active") || button?.getAttribute("aria-selected") === "true") {
          return i;
        }
      }
      return 0;
    },
    onSelect: (index, { moveFocus }) => {
      const def = SCRIPT_TAB_DEFS[index];
      if (!def) return;
      reportTabIntent(def.name);
      if (moveFocus) {
        activeById(def.buttonId, "button")?.focus({ preventScroll: true });
      }
    }
  });
}

export function setReaderScriptTab(tab: ReaderScriptTab): void {
  if (tab === "chat") {
    ensureReaderChatStyles();
  }
  let prevTab: ReaderScriptTab | null = null;
  for (const def of SCRIPT_TAB_DEFS) {
    const button = activeById(def.buttonId);
    if (button?.classList.contains("is-active")) {
      prevTab = def.name;
      break;
    }
  }
  const prevIndex = prevTab ? SCRIPT_TAB_DEFS.findIndex((def) => def.name === prevTab) : -1;
  const nextIndex = SCRIPT_TAB_DEFS.findIndex((def) => def.name === tab);
  const dir =
    prevIndex >= 0 && nextIndex >= 0 && prevIndex !== nextIndex
      ? nextIndex > prevIndex
        ? "forward"
        : "backward"
      : null;

  const prevDef = prevIndex >= 0 ? SCRIPT_TAB_DEFS[prevIndex] ?? null : null;
  const nextDef = nextIndex >= 0 ? SCRIPT_TAB_DEFS[nextIndex] ?? null : null;
  const outgoingBody = prevDef ? activeById(prevDef.bodyId) : null;
  const incomingBody = nextDef ? activeById(nextDef.bodyId) : null;

  if (dir && prevDef && outgoingBody && !outgoingBody.hidden) {
    saveTabScrollPosition(outgoingBody);
    saveTabScrollPosition(activeById(prevDef.scrollId));
  }

  const scriptPanel = activeById(ids.readingScriptPanel) ?? incomingBody?.parentElement ?? null;
  scriptPanel?.setAttribute("data-active-tab", tab);

  for (const def of SCRIPT_TAB_DEFS) {
    const button = activeById(def.buttonId);
    const body = activeById(def.bodyId);
    if (!button || !body) {
      continue;
    }
    const container = button.parentElement;
    if (container && container.classList.contains("biliscript-reading-tabs")) {
      container.setAttribute("data-active-tab", tab);
      container.setAttribute("data-segment-count", String(SCRIPT_TAB_DEFS.length));
      container.setAttribute("data-active-index", String(Math.max(0, nextIndex)));
    }
    const active = def.name === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
    button.tabIndex = active ? 0 : -1;
  }
  readingTabsControl?.sync({ animate: prevIndex >= 0 && prevIndex !== nextIndex });
  for (const def of SCRIPT_TAB_DEFS) {
    const button = activeById(def.buttonId);
    const body = activeById(def.bodyId);
    if (!button || !body) {
      continue;
    }
    const active = def.name === tab;
    body.classList.toggle("is-active", active);
    if (active) {
      if (dir) {
        body.setAttribute("data-tab-dir", dir);
      } else {
        body.removeAttribute("data-tab-dir");
      }
      body.removeAttribute("hidden");
    } else {
      body.removeAttribute("data-tab-dir");
      body.setAttribute("hidden", "");
    }
    if (def.name === "subtitle") {
      syncSubtitleTabIsolation(body);
    }
  }

  if (dir && nextDef && incomingBody) {
    restoreTabScrollPosition(incomingBody);
    restoreTabScrollPosition(activeById(nextDef.scrollId));
  }

  const readingView = activeById(ids.readingView);
  const viewHidden = Boolean(readingView && readingView.hidden);
  if (dir && scriptPanel && outgoingBody && incomingBody && outgoingBody !== incomingBody && !viewHidden) {
    runPanelOverlapTransition({
      scope: scriptPanel,
      outgoing: outgoingBody,
      incoming: incomingBody,
      direction: dir,
      onExitDone: () => {
        if (outgoingBody.id === ids.readingTabBodySubtitle) {
          syncSubtitleTabIsolation(outgoingBody);
        }
      }
    });
  } else {
    cancelReadingTabTransition();
  }
}

let settingsAssetsPrewarmed = false;

function prewarmReaderSettingsAssets(): void {
  ensureReaderSettingsStyles();
  if (settingsAssetsPrewarmed) return;
  settingsAssetsPrewarmed = true;
  void import("./settings-panel.js").catch(() => {
    settingsAssetsPrewarmed = false;
  });
}

export function openReaderSettingsPanel(): void {
  cancelReadingTabTransition();
  ensureReaderSettingsStyles();
  openReaderSettingsMode();
  withReader("reader panels render", (reader) => reader.renderReaderPanels());
}

function resolveSettingsTargetAction(
  target: UiSettingsTarget | undefined
): ((mod: typeof import("./settings-panel.js")) => Promise<void>) | null {
  switch (target) {
    case "live":
    case "gemini-key":
      return (mod) => mod.openLiveSettings(target);
    case "appearance":
      return (mod) => mod.openAppearanceSettings();
    case "tts":
      return (mod) => mod.openTtsSettings();
    case "note-export":
      return (mod) => mod.openNoteExportSettings();
    case "shortcuts":
      return (mod) => mod.openShortcutsSettings();
    case "agent":
      return (mod) => mod.openAgentSettings();
    case "agent-address":
      return (mod) => mod.openAgentAddressSettings();
    case "about":
      return (mod) => mod.openAboutSettings();
    case "asr-settings":
      return (mod) => mod.openAsrSettings();
    case "asr":
    case undefined:
      return null;
    case "ocr":
    case "search":
      return (mod) => mod.openSettingsSection(target);
    default: {
      const _exhaustive: never = target;
      void _exhaustive;
      return null;
    }
  }
}

function dispatchSettingsPanelTarget(target: UiSettingsTarget | undefined): void {
  const openTarget = resolveSettingsTargetAction(target);
  if (!openTarget) return;
  void import("./settings-panel.js")
    .then((mod) => openTarget(mod))
    .catch((error) => logWarn("[BILISCRIPT] open settings target failed", { target, error }));
}

subscribeUiCommand((...args) => {
  switch (args[0]) {
    case "project-tab": {
      const tab = args[1]?.tab;
      if (!isReaderScriptTab(tab)) {
        return;
      }
      setReaderScriptTab(tab);
      return;
    }
    case "open-settings": {
      const target = args[1]?.target;
      const site =
        state.clip.site === "youtube" || detectActiveSite() === "youtube"
          ? "youtube"
          : state.clip.site;
      const siteCaps = getSiteCapabilities(site);
      const capabilities = getRuntimeCapabilities();
      if (target === "shortcuts" && !capabilities.supportsShortcuts) return;
      if (
        (target === "live" || target === "gemini-key") &&
        (!capabilities.supportsLiveCompanion || !siteCaps.supportsLiveCompanion)
      ) {
        return;
      }
      if (target === "asr") {
        if (!siteCaps.supportsAsr) {
          return;
        }
        void beginReaderAsrSetupFlow();
        return;
      }
      if (target === "tts" && !capabilities.supportsTts) {
        return;
      }
      if (
        (target === "agent" || target === "agent-address") &&
        (!capabilities.supportsAgentBridge || !siteCaps.supportsAgentBridge)
      ) {
        return;
      }
      openReaderSettingsPanel();
      dispatchSettingsPanelTarget(target);
      return;
    }
    default: {
      const _exhaustive: never = args;
      void _exhaustive;
    }
  }
});

const ACTIVE_HOST_DOC_CLEANUP_KEY = Symbol.for("biliscript.uiActiveHostDocCleanup");
type ActiveHostDocCleanupHost = typeof globalThis & Record<symbol, (() => void) | undefined>;

const SETTINGS_CLOSE_GUARD_KEY = Symbol.for("biliscript.settingsCloseGuard");
interface SettingsCloseGuard {
  hasDirty(): boolean;
  confirmDiscard(): Promise<boolean>;
}
const settingsCloseGuardHost: typeof globalThis & {
  [SETTINGS_CLOSE_GUARD_KEY]?: SettingsCloseGuard | undefined;
} = globalThis;

function withSettingsCloseGuard(close: () => void): void {
  const guard = settingsCloseGuardHost[SETTINGS_CLOSE_GUARD_KEY];
  if (!state.reader.readingSettingsExpanded || !guard?.hasDirty()) {
    close();
    return;
  }
  void guard.confirmDiscard().then((confirmed) => {
    if (confirmed && state.reader.readingSettingsExpanded && guard === settingsCloseGuardHost[SETTINGS_CLOSE_GUARD_KEY]) {
      close();
    }
  });
}

function requestCloseReaderSettings(options?: { restoreFocus?: boolean }): void {
  withSettingsCloseGuard(() => closeReaderSettingsMode(options));
}

function requestExitReader(): void {
  withSettingsCloseGuard(() => {
    exitReaderShell({ reason: "manual" }).catch((error) =>
      logWarn("[BILISCRIPT] close reading view failed", error)
    );
  });
}

let activeHostUnsubscribe: (() => void) | null = null;
let disposeScrollbars: (() => void) | undefined;

function refreshReaderScrollbars(): void {
  disposeScrollbars?.();
  const view = activeById(ids.readingView);
  disposeScrollbars = view ? bindReaderScrollbars(view) : undefined;
}

function clearActiveHostDocListeners(): void {
  const host = globalThis as ActiveHostDocCleanupHost;
  const cleanup = host[ACTIVE_HOST_DOC_CLEANUP_KEY];
  host[ACTIVE_HOST_DOC_CLEANUP_KEY] = undefined;
  cleanup?.();
}

async function runGenerateOverviewShortcut(): Promise<void> {
  try {
    if (state.reader.readingSettingsExpanded) {
      closeReaderSettingsMode({ restoreFocus: false });
    }
    const { activateScriptTab } = await import("../reader/script-tab-activation.js");
    await activateScriptTab("overview", { consumeIntent: false });
    withReader("generate overview shortcut", (reader) => {
      void reader.triggerReaderOverviewGeneration({ forceRefresh: false, manual: true });
    });
  } catch (error) {
    logWarn("[BILISCRIPT] generate overview shortcut failed", error);
  }
}

async function runGenerateVideoNoteShortcut(): Promise<void> {
  try {
    if (state.reader.readingSettingsExpanded) {
      closeReaderSettingsMode({ restoreFocus: false });
    }
    const [{ activateScriptTab }, { ensureReaderChatTab }] = await Promise.all([
      import("../reader/script-tab-activation.js"),
      import("../reader/chat/lazy-tab.js")
    ]);
    await activateScriptTab("chat", { consumeIntent: false });
    const chat = await ensureReaderChatTab();
    await chat.runVideoNotePrompt();
  } catch (error) {
    logWarn("[BILISCRIPT] generate video note shortcut failed", error);
  }
}

async function runCopyNoteShortcut(): Promise<void> {
  try {
    const { copyCurrentVideoNote } = await import("../notes/export-actions.js");
    await copyCurrentVideoNote();
  } catch (error) {
    logWarn("[BILISCRIPT] copy note shortcut failed", error);
  }
}

async function runNoteExportShortcut(target: "download" | "obsidian"): Promise<void> {
  try {
    const { dispatchNoteExport } = await import("../notes/export-actions.js");
    await dispatchNoteExport({ target });
  } catch (error) {
    logWarn("[BILISCRIPT] note export shortcut failed", { target, error });
  }
}

function compileReaderShortcuts(source: typeof state.settings.shortcuts) {
  const bindings = resolveShortcuts({ shortcuts: source });
  const combos = new Map(SHORTCUT_ACTION_IDS.map(id => [id, parseShortcutCombo(bindings[id])] as const));
  return {
    source,
    bindings,
    matches: (event: KeyboardEvent, id: ShortcutActionId) => matchShortcutEvent(event, combos.get(id) ?? null)
  };
}

function rebindActiveHostDocumentListeners(doc: Document): void {
  clearActiveHostDocListeners();
  const onDocClick = (event: MouseEvent) => {
    dispatchChatTabOutsideClick(event);
    if (!state.reader.readingSettingsExpanded || hasReaderSettingsOverlayOpen()) return;
    const scriptPanel = doc.getElementById(ids.readingScriptPanel);
    if (!scriptPanel) return;
    const readingHeader = scriptPanel.querySelector<HTMLElement>(".biliscript-reading-header");
    const targetNode = isNode(event.target) ? event.target : null;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const hitHeader = Boolean(
      readingHeader && (path.includes(readingHeader) || readingHeader.contains(targetNode))
    );
    if (hitHeader) return;
    const resizeHandle = doc.getElementById(ids.readingResizeHandle);
    const hitResizeHandle = Boolean(
      resizeHandle && (path.includes(resizeHandle) || resizeHandle.contains(targetNode))
    );
    if (hitResizeHandle) return;
    const hitPanel = path.includes(scriptPanel) || scriptPanel.contains(targetNode);
    if (!hitPanel) {
      requestCloseReaderSettings({ restoreFocus: false });
    }
  };
  let shortcuts: ReturnType<typeof compileReaderShortcuts> | undefined;
  const onDocKeydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isShortcutRecordingActive()) {
      return;
    }
    if (event.key === "Escape" && state.reader.readingSettingsExpanded) {
      if (hasReaderSettingsOverlayOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      stepBackReaderSettings();
      return;
    }
    if (!isReaderViewOpen() || event.isComposing || event.keyCode === 229 || event.key === "Process") return;
    if (!event.altKey && !event.ctrlKey && !event.metaKey &&
        !isFunctionShortcutKey(event.code) && !isFunctionShortcutKey(event.key.toUpperCase())) return;
    const source = state.settings.shortcuts;
    if (!shortcuts || shortcuts.source !== source) shortcuts = compileReaderShortcuts(source);
    if (shortcuts.matches(event, "commandPalette")) {
      event.preventDefault();
      event.stopPropagation();
      withReader("toggle command palette", (reader) => reader.toggleCommandPalette());
      return;
    }
    if (isEditableKeyboardTarget(event.target) || hasReaderSettingsOverlayOpen()) {
      return;
    }
    const browserCommands = isNativeSidePanelHost() || (isFirefoxRuntime() && state.settings.readerSplitLayout && !isReaderDetached());
    if (shortcuts.matches(event, "toggleReader")) {
      if (browserCommands && isDefaultChromeCommandCombo("toggleReader", shortcuts.bindings.toggleReader)) return;
      event.preventDefault();
      event.stopPropagation();
      if (isNativeSidePanelHost()) {
        withSettingsCloseGuard(() => window.close());
      } else {
        requestExitReader();
      }
      return;
    }
    if (shortcuts.matches(event, "generateOverview")) {
      if (
        browserCommands &&
        isDefaultChromeCommandCombo("generateOverview", shortcuts.bindings.generateOverview)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void runGenerateOverviewShortcut();
      return;
    }
    if (shortcuts.matches(event, "toggleSubtitleLoop")) {
      event.preventDefault();
      event.stopPropagation();
      withReader("toggle subtitle loop shortcut", (reader) => reader.toggleCurrentSubtitleLoop());
      return;
    }
    if (shortcuts.matches(event, "openSettings")) {
      event.preventDefault();
      event.stopPropagation();
      if (state.reader.readingSettingsExpanded) {
        requestCloseReaderSettings();
      } else {
        openReaderSettingsPanel();
      }
      return;
    }
    if (shortcuts.matches(event, "toggleTheme")) {
      event.preventDefault();
      event.stopPropagation();
      const next = advanceThemeMode(state.reader.readingTheme, state.reader.readingThemeMode);
      withReader("reader theme shortcut", (reader) => {
        reader.updateReaderPreferences({ readerTheme: next }, { persist: true });
      });
      return;
    }
    if (
      getRuntimeCapabilities().supportsDetachedWindow &&
      shortcuts.matches(event, "toggleDetachedWindow")
    ) {
      event.preventDefault();
      event.stopPropagation();
      const run = isReaderDetached() ? redockReaderShell() : detachReaderShell();
      void run.catch((error) => logWarn("[BILISCRIPT] detach/redock shortcut failed", error));
      return;
    }
    if (shortcuts.matches(event, "generateVideoNote")) {
      event.preventDefault();
      event.stopPropagation();
      void runGenerateVideoNoteShortcut();
      return;
    }
    if (shortcuts.matches(event, "copyNote")) {
      event.preventDefault();
      event.stopPropagation();
      void runCopyNoteShortcut();
      return;
    }
    if (shortcuts.matches(event, "downloadNote")) {
      event.preventDefault();
      event.stopPropagation();
      void runNoteExportShortcut("download");
      return;
    }
    if (shortcuts.matches(event, "exportObsidian")) {
      event.preventDefault();
      event.stopPropagation();
      void runNoteExportShortcut("obsidian");
    }
  };
  doc.addEventListener("click", onDocClick);
  if (getRuntimeCapabilities().supportsShortcuts) doc.addEventListener("keydown", onDocKeydown);
  (globalThis as ActiveHostDocCleanupHost)[ACTIVE_HOST_DOC_CLEANUP_KEY] = () => {
    try {
      doc.removeEventListener("click", onDocClick);
      doc.removeEventListener("keydown", onDocKeydown);
    } catch {}
  };
}

export function bindUiEvents(): void {
  const readingView = activeById(ids.readingView);
  const readingDetachBtn = activeById(DETACH_BTN_ID, "button");
  const readingCloseBtn = activeById(ids.readingCloseBtn);
  const readingThemeSelect = activeById(ids.readingThemeSelect);
  const readingSettingsToggleBtn = activeById(ids.readingSettingsBtn);
  const readingHeader = readingView?.querySelector<HTMLElement>(".biliscript-reading-header") ?? null;

  bindSubtitleTabEvents();
  if (getRuntimeCapabilities().supportsHoverExplain) bindReadingExplainEvents();
  bindReadingOverviewEvents();

  for (const def of SCRIPT_TAB_DEFS) {
    activeById(def.buttonId)?.addEventListener("click", () => {
      reportTabIntent(def.name);
    });
  }
  mountReadingTabsControl();

  const consumeOverlayClick = (event: Event): boolean => {
    if (!state.reader.readingSettingsExpanded || !hasReaderSettingsOverlayOpen()) return false;
    event.stopPropagation();
    return true;
  };
  activeById(ids.readingChatNoteDraftBtn)?.addEventListener("click", (event) => {
    if (consumeOverlayClick(event)) {
      event.stopImmediatePropagation();
      return;
    }
    if (getReaderActiveScriptTab() === "chat") return;
    event.stopImmediatePropagation();
    void openNoteDraftOverlay();
  });
  readingDetachBtn?.addEventListener("click", (event) => {
    if (consumeOverlayClick(event)) return;
    const run = isReaderDetached() ? redockReaderShell() : detachReaderShell();
    void run.catch((error) => logWarn("[BILISCRIPT] detach/redock failed", error));
  });
  readingCloseBtn?.addEventListener("click", (event) => {
    if (consumeOverlayClick(event)) return;
    requestExitReader();
  });
  if (readingThemeSelect) {
    readingThemeSelect.addEventListener("click", (event) => {
      if (consumeOverlayClick(event)) return;
      const next = advanceThemeMode(state.reader.readingTheme, state.reader.readingThemeMode);
      withReader("reader theme switch", (reader) => {
        reader.updateReaderPreferences({ readerTheme: next }, { persist: true });
        readingThemeSelect.classList.add("is-active");
        setTimeout(() => readingThemeSelect.classList.remove("is-active"), 300);
      });
    });
  }
  readingView?.addEventListener("click", (event) => {
    const target = isElementNode(event.target) ? event.target : null;
    const backBtn = target?.closest(`#${ids.readingSettingsBackBtn}`) ?? null;
    if (backBtn) {
      if (consumeOverlayClick(event)) return;
      stepBackReaderSettings();
    }
  });
  readingSettingsToggleBtn?.addEventListener("pointerenter", prewarmReaderSettingsAssets, { once: true });
  readingSettingsToggleBtn?.addEventListener("focus", prewarmReaderSettingsAssets, { once: true });
  readingSettingsToggleBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (consumeOverlayClick(event)) return;
    if (state.reader.readingSettingsExpanded) {
      requestCloseReaderSettings();
    } else {
      openReaderSettingsPanel();
    }
  });
  readingHeader?.addEventListener("click", (event) => {
    if (!state.reader.readingSettingsExpanded) return;
    if (consumeOverlayClick(event)) return;
    const target = isElementNode(event.target) ? event.target : null;
    if (target?.closest("button")) return;
    event.stopPropagation();
    requestCloseReaderSettings();
  });

  activeHostUnsubscribe?.();
  refreshReaderScrollbars();
  activeHostUnsubscribe = onActiveHostChange(({ doc, detached }) => {
    refreshReaderScrollbars();
    cancelReadingTabTransition();
    rebindActiveHostDocumentListeners(doc);
    refreshDetachButton(detached);
    mountReadingTabsControl();
  });
  rebindActiveHostDocumentListeners(getActiveReaderDocument());
  refreshDetachButton(isReaderDetached());
  state.reader.readingDocumentClickBound = true;

  readingView?.addEventListener("transitionend", () => {
    if (!isReaderViewOpen()) {
      cancelReadingTabTransition();
      withReader(null, (reader) => reader.stopReadingViewSync());
    }
  });
}

export function ensureUiReady({ forceRecreate = false }: { forceRecreate?: boolean } = {}): void {
  const openerDoc = getOpenerDocument();
  if (!forceRecreate && isReaderDetached() && activeById(ids.readingView)) {
    let root = openerDoc.getElementById(ids.root);
    if (!root) {
      root = openerDoc.createElement("div");
      root.id = ids.root;
      openerDoc.body.appendChild(root);
    }
    if (!state.ui.uiEventsBound) {
      bindUiEvents();
      uiState.setEventsBound(true);
    }
    return;
  }

  if (hasDetachedHostState(state.reader.readingDetached)) {
    teardownDetachedViewHost({
      readingView: null,
      rootId: ids.root,
      closeWindow: true,
      onDetachedModeChange: (mode) => state.reader.setDetachedMode(mode)
    });
  }

  const existingRoot = openerDoc.getElementById(ids.root);
  const hasOpenerReadingView = Boolean(openerDoc.getElementById(ids.readingView));
  if (existingRoot && (forceRecreate || !hasOpenerReadingView)) {
    cancelReadingTabTransition();
    readingTabsControl?.destroy();
    readingTabsControl = null;
    clearActiveHostDocListeners();
    activeHostUnsubscribe?.();
    activeHostUnsubscribe = null;
    disposeScrollbars?.();
    disposeScrollbars = undefined;
    existingRoot.remove();
    uiState.setEventsBound(false);
  }

  let root = openerDoc.getElementById(ids.root);
  if (!root) {
    root = openerDoc.createElement("div");
    root.id = ids.root;
    root.innerHTML = buildUiHtml();
    const mountContainer = openerDoc.getElementById("biliscriptSidePanelRoot") ?? openerDoc.body;
    mountContainer.appendChild(root);
    uiState.setEventsBound(false);
  }

  if (!state.ui.uiEventsBound) {
    bindUiEvents();
    uiState.setEventsBound(true);
  }
}

