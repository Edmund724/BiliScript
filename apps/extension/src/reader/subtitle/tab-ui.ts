import { SCROLLBAR_START } from "@biliscript/reader/ui/overlay-scrollbar";
import { getRuntimeCapabilities } from "../../shared/runtime-capabilities.js";
import { resolveActiveVideoUrl } from "../../shared/side-panel-runtime-hooks.js";
import { buildSubtitleSearchHtml } from "@biliscript/reader/views/subtitle-tab-ui";
import { activeById, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isEditableTarget,
  isElementNode,
  isHtmlButton,
  isHtmlElement,
  requireActiveById,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
} from "@biliscript/reader/shared/cross-doc";
import { logWarn } from "@biliscript/core/shared/logging";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  DEFAULT_SHORTCUTS,
  getShortcutBinding,
  isEditableKeyboardTarget,
  isShortcutRecordingActive,
  matchShortcutEvent
} from "../../shared/shortcuts.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isYoutubeShortsPage } from "../../youtube/broadcast-phase.js";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { ensureBilingualSubtitleStyles } from "../../shared/style-injector.js";
import { ensureSummarizeChain } from "../../subtitle/lazy.js";
import { LIVE_INTERPRET_TARGET_LANG_OPTIONS } from "@biliscript/core/settings/interpret-subtitle-preferences";
import { getLangFamily } from "@biliscript/core/subtitle/lang-family";
import {
  ASR_SUBTITLE_TRIGGER_LABEL,
  formatSubtitleTrackOptionLabel,
  resolveSubtitleTrackLabel,
  shouldMarkAiSubtitleTracks
} from "@biliscript/core/subtitle/labels";
import {
  ASR_SUBTITLE_TRACK_ID,
  buildYoutubeSingleLangTlangTracks,
  isLoadableNativeTrack,
  resolveSubtitleTrackOrigin,
  resolveTrackTarget,
  resolveYoutubeTlangSourceTrack,
  type SubtitleTrackOrigin
} from "@biliscript/core/subtitle/selection";
import {
  getYoutubeTranslationLanguages,
  isYoutubeAutoTranslateTrackId
} from "@biliscript/core/subtitle/youtube-tlang";
import type { SubtitleTrack } from "../../bilibili/gateway.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { isReadingSubtitleBodyVisible } from "@biliscript/reader/state/tab-state";
import {
  FOLLOW_BUTTON_LABEL,
  isElementScrollable,
  isPointerOnVerticalScrollbar,
  projectReaderFollowUi,
  subtitleScrollFollow
} from "./scroll-follow.js";
import { READER_SETTINGS_WATCH_KEYS } from "../presentation-fields.js";
import { isReaderViewOpen, state } from "@biliscript/reader/state/page-state";
import { withReader } from "../../ui/reader-gate.js";
import { initCustomSelect, rebuildCustomSelectOptions, setCustomSelectSlots, setCustomSelectState, setCustomSelectValue } from "@biliscript/reader/ui/custom-select";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_DOWNLOAD_ICON, READING_RESET_ICON } from "@biliscript/reader/ui/reading-icons";
import { flashCopyFailure, flashCopySuccess } from "@biliscript/reader/ui/copy-feedback";
import {
  canUseTransientBlur,
  syncScrollTopRecedeState,
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion
} from "@biliscript/reader/ui/spring-motion";
import { registerDetachedDocumentCleanup } from "../window/detached.js";
import {
  handleMainSubtitleSwitched,
  regenerateSecondaryTranslation,
  resolveBilingualPickerView,
  selectSecondaryOption,
  syncBilingualSettingsFromStorage,
  toggleBilingualSubtitles,
  triggerAiRefineAction,
  triggerSecondaryAction,
  type BilingualPickerView,
  type SecondaryEnsureOutcome
} from "./secondary-track.js";
import { beginReaderAsrSetupFlow } from "../setup-resume.js";
import { requestReaderManualAsr } from "../../asr/asr-trigger.js";
import { renderLocalTrackControls, renderOcrTask, reviewLocalLine } from "../../ocr/controls.js";
import { cancelOcr, clearOcrNotice, ocrState } from "../../ocr/task.js";
import { isLocalSubtitleOrigin } from "@biliscript/core/subtitle/source-key";
import { loadLocalTrack, rememberSelectedTrack } from "../../ocr/tracks.js";
import { playTrackSwitchAnimation } from "./track-switch-animation.js";
import {
  READING_ASR_BILLING_WARNING_ID,
  TRANSCRIBE_BANNER_COPY,
  isReaderTranscribing
} from "./transcribe-banner.js";
import { subscribeSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { removeSubtitleItemHighlight } from "./highlights-ui.js";
import { showSubtitleNotice } from "./notice.js";
import { bindPartSearch } from "./part-search.js";
import { ASR_RECOVERY_ID, bindAsrRecoveries } from "./asr-recovery.js";

ensureBilingualSubtitleStyles();

const ASR_PARTIAL_ID = "biliscript-reading-asr-partial";
const OCR_TASK_ID = "biliscript-reading-ocr-task";

export function buildSubtitleTabBodyHtml(): string {
  return `
            <div class="biliscript-reading-sub-toolbar">
              ${buildSubtitleSearchHtml(getRuntimeCapabilities().supportsShortcuts)}
              <div class="biliscript-reading-sub-actions">
                <button id="biliscript-reading-search-parts" type="button" class="biliscript-reading-mini-btn"
                  aria-controls="biliscript-part-search" aria-expanded="false" hidden></button>
                <select
                  id="${ids.readingSubtitleSelect}"
                  class="biliscript-reading-track-select"
                  aria-label="${SUBTITLE_TRACK_FIELD_LABEL}"
                ></select>
                <button
                  id="${ids.readingRegenerateSubtitleBtn}"
                  type="button"
                  class="biliscript-reading-icon-btn"
                  title="重新生成译文"
                  aria-label="重新生成译文"
                  hidden
                >${READING_RESET_ICON}</button>
                <button id="${ids.readingCopySubtitleBtn}" type="button" class="biliscript-reading-icon-btn" title="复制字幕" aria-label="复制字幕">${renderUiIcon("copy")}</button>
                <button id="${ids.readingExportSubtitleBtn}" type="button" class="biliscript-reading-icon-btn" title="导出字幕" aria-label="导出字幕">${READING_DOWNLOAD_ICON}</button>
              </div>
            </div>

            <section id="biliscript-part-search" aria-label="全集字幕检索" hidden>
              <div>
                <button type="button" class="biliscript-reading-mini-btn" data-scope="video">全 P</button>
                <button type="button" class="biliscript-reading-mini-btn" data-scope="season">合集</button>
                <span role="status"></span>
                <button type="button" class="biliscript-reading-mini-btn" data-close>收起</button>
              </div>
              <div class="biliscript-part-hits"></div>
            </section>

            <p id="${ids.readingSubtitleNotice}" class="biliscript-reading-subtitle-notice" role="alert" hidden><span class="biliscript-reading-subtitle-notice-text"></span></p>

            <aside id="${ASR_PARTIAL_ID}" class="biliscript-reading-subtitle-notice" role="status" hidden>
              <div class="biliscript-reading-asr-partial">
                <span></span>
                <button type="button" class="biliscript-reading-mini-btn" data-subtitle-action="retry-asr" hidden></button>
                <button type="button" class="biliscript-reading-mini-btn" data-discard-asr hidden>删除转写进度</button>
              </div>
            </aside>

            <aside id="${ASR_RECOVERY_ID}" aria-label="未完成转写" hidden></aside>

            <aside id="${READING_ASR_BILLING_WARNING_ID}" class="biliscript-asr-billing-warning biliscript-reading-asr-billing-warning" role="note" hidden></aside>

            <aside id="${ids.readingTranscribeBanner}" class="biliscript-reading-asr-banner" role="status" aria-live="polite" hidden>
              <div class="biliscript-reading-asr-banner-inner">
                <div id="${ids.readingTranscribeBannerTitle}" class="biliscript-reading-asr-title">${TRANSCRIBE_BANNER_COPY["asr-transcribing"].title}</div>
                <div class="biliscript-reading-asr-track" aria-hidden="true"><div class="biliscript-reading-asr-fill"></div></div>
                <div id="${ids.readingTranscribeProgress}" class="biliscript-reading-asr-foot">正在准备转写…</div>
              </div>
            </aside>

            <aside id="${OCR_TASK_ID}" class="biliscript-reading-asr-banner" hidden></aside>
            <section class="biliscript-reading-main">
              <div id="${ids.readingSubtitleList}" class="biliscript-reading-subtitle"></div>
            </section>

            <button id="${ids.readingFollowBtn}" type="button" class="biliscript-reading-follow-btn"><span class="biliscript-reading-follow-label">${FOLLOW_BUTTON_LABEL}</span><span class="biliscript-reading-follow-meta" hidden><span class="biliscript-reading-follow-sep" aria-hidden="true"> · </span><span class="biliscript-reading-follow-time"></span></span></button>
  `;
}

const SUBTITLE_TRACK_SENTINEL_VALUE = "";
const SUBTITLE_TRACK_EMPTY_TEXT = "暂无字幕";
const SUBTITLE_TRACK_TRANSCRIBING_TEXT = "转写中…";
const SUBTITLE_TRACK_LOADING_TEXT = "抓取中…";

const SUBTITLE_TRACK_FIELD_LABEL = "字幕轨";
const YOUTUBE_AUTO_TRANSLATE_GROUP_LABEL = "自动翻译";

function findTrackValueById(trackId: string): string {
  const select = activeById(ids.readingSubtitleSelect, "select");
  if (!select) {
    return "";
  }
  const option = [...select.options].find((item) => item.dataset.id === trackId);
  return option?.value || "";
}

function buildSubtitleTrackOptionHtml(
  track: SubtitleTrack,
  marked: boolean,
  groupLabel = ""
): string {
  const bareLabel = resolveSubtitleTrackLabel(track);
  const text = formatSubtitleTrackOptionLabel(track, marked);
  const origin = resolveSubtitleTrackOrigin(track);
  const value = isLocalSubtitleOrigin(origin) ? track.id : track.subtitleUrl || "";
  const compactTriggerLabel = origin === "asr" ? ASR_SUBTITLE_TRIGGER_LABEL : bareLabel;
  const triggerAttr = text !== compactTriggerLabel ? ` data-trigger-label="${escapeHtml(compactTriggerLabel)}"` : "";
  const groupAttr = groupLabel ? ` data-group="${escapeHtml(groupLabel)}"` : "";
  return `<option value="${escapeHtml(value)}" data-lang="${escapeHtml(
    track.lan || ""
  )}" data-label="${escapeHtml(bareLabel)}" data-id="${escapeHtml(track.id || "")}" data-origin="${escapeHtml(origin)}"${triggerAttr}${groupAttr} dir="auto">${escapeHtml(text)}</option>`;
}

export interface SubtitleToolbarFacts {
  tracks: SubtitleTrack[];
  transcribing: boolean;
  loading: boolean;
  marked: boolean;
  selectedTrackId: string;
  selectedTrackUrl?: string;
  singleLangTlangTracks?: SubtitleTrack[];
  switchInFlight: string | null;
  bilingualPicker: BilingualPickerView;
}

export function selectSubtitleToolbarFacts(switchInFlight: string | null = null): SubtitleToolbarFacts {
  const tracks = state.clip.subtitles || [];
  const translationLanguages = getYoutubeTranslationLanguages(state.clip.bvid);
  const singleLangTlangTracks =
    state.clip.site === "youtube"
      ? buildYoutubeSingleLangTlangTracks({
          tracks,
          selectedId: state.clip.selectedSubtitleId,
          selectedUrl: state.clip.selectedSubtitleUrl,
          ...(translationLanguages !== undefined ? { translationLanguages } : {})
        })
      : [];
  return {
    tracks,
    transcribing: isReaderTranscribing(),
    loading: state.clip.subtitleFetchState === "loading",
    marked: shouldMarkAiSubtitleTracks(tracks),
    selectedTrackId: state.clip.selectedSubtitleId,
    selectedTrackUrl: state.clip.selectedSubtitleUrl,
    singleLangTlangTracks,
    switchInFlight,
    bilingualPicker: resolveBilingualPickerView()
  };
}

export interface SubtitleToolbarContext {
  onTrackChange?: (select: HTMLSelectElement) => void;
  onNotice?: SubtitleTrackNotice;
  rerender?: () => void;
}

const trackChangeHandlers = new WeakMap<HTMLSelectElement, (select: HTMLSelectElement) => void>();
const renderedTrackOptions = new WeakMap<HTMLSelectElement, string>();

function writeTrackOptions(select: HTMLSelectElement, html: string): void {
  if (renderedTrackOptions.get(select) === html) return;
  select.innerHTML = html;
  renderedTrackOptions.set(select, html);
  rebuildCustomSelectOptions(select);
}

export function renderReadingSubtitleTrackPicker(
  selectFacts: () => SubtitleToolbarFacts = selectSubtitleToolbarFacts,
  context?: SubtitleToolbarContext
): void {
  const select = activeById(ids.readingSubtitleSelect, "select");
  if (!select) {
    return;
  }
  const facts = selectFacts();
  partSearch?.refresh();
  const task = activeById(OCR_TASK_ID);
  if (task) renderOcrTask(task);
  const notice = activeById(ASR_PARTIAL_ID);
  if (notice) {
    const partial = facts.selectedTrackId === ASR_SUBTITLE_TRACK_ID || state.clip.subtitleFetchState === "empty"
      ? state.clip.asrPartial : null;
    notice.hidden = !partial;
    const message = notice.querySelector("span");
    if (message) message.textContent = partial?.message ?? "";
    const button = notice.querySelector<HTMLButtonElement>('[data-subtitle-action="retry-asr"]');
    if (button) {
      const busy = button.getAttribute("aria-busy") === "true";
      button.hidden = !partial?.retryId;
      button.disabled = busy || facts.loading || facts.switchInFlight !== null || facts.transcribing;
      button.textContent = busy ? "正在重试…" : `重试失败的 ${partial?.failedChunks ?? 0} 片`;
    }
  }
  asrRecoveries?.render(facts.switchInFlight !== null);
  const tracks = facts.tracks;
  const segmented = tracks.length > 0;
  const transcribing = facts.transcribing;
  const loading = facts.loading;
  const disabled = !segmented || transcribing;
  const marked = facts.marked;
  const dual = facts.bilingualPicker.bilingual && !facts.bilingualPicker.switchDisabled;
  const singleLangTlangTracks = !dual ? (facts.singleLangTlangTracks || []) : [];

  if (!segmented) {
    const sentinel = transcribing
      ? SUBTITLE_TRACK_TRANSCRIBING_TEXT
      : loading
        ? SUBTITLE_TRACK_LOADING_TEXT
        : SUBTITLE_TRACK_EMPTY_TEXT;
    writeTrackOptions(select, `<option value="${SUBTITLE_TRACK_SENTINEL_VALUE}">${escapeHtml(sentinel)}</option>`);
  } else {
    const nativeOptionsHtml = tracks.map((track) => buildSubtitleTrackOptionHtml(track, marked));
    const tlangOptionsHtml = singleLangTlangTracks.map((track) =>
      buildSubtitleTrackOptionHtml(track, false, YOUTUBE_AUTO_TRANSLATE_GROUP_LABEL)
    );
    writeTrackOptions(select, [...nativeOptionsHtml, ...tlangOptionsHtml].join(""));
  }

  if (context?.onTrackChange) {
    trackChangeHandlers.set(select, context.onTrackChange);
  }
  if (!select.parentElement?.classList.contains("custom-select-wrapper")) {
    initCustomSelect(select, "custom-select-wrapper biliscript-reading-track-picker", {
      onChange: (sel) => {
        trackChangeHandlers.get(sel)?.(sel);
      }
    });
  }

  projectBilingualPicker(facts, context);

  const effectiveSelectedTrackId =
    dual && isYoutubeAutoTranslateTrackId(facts.selectedTrackId)
      ? (resolveYoutubeTlangSourceTrack(tracks, facts.selectedTrackId, facts.selectedTrackUrl)?.id ??
          facts.selectedTrackId)
      : facts.selectedTrackId;
  setCustomSelectValue(select, facts.switchInFlight ?? findTrackValueById(effectiveSelectedTrackId));

  setCustomSelectState(select, {
    disabled: facts.switchInFlight !== null ? false : disabled,
    busy: facts.switchInFlight !== null
  });

  const regenerateBtn = activeById(ids.readingRegenerateSubtitleBtn, "button");
  if (regenerateBtn) {
    const canRegenerate = dual && facts.bilingualPicker.canRegenerate === true;
    const busy = facts.bilingualPicker.busy;
    regenerateBtn.hidden = !canRegenerate;
    regenerateBtn.disabled = !canRegenerate || transcribing || busy || facts.switchInFlight !== null;
    regenerateBtn.classList.toggle("is-loading", canRegenerate && busy);
    regenerateBtn.setAttribute("aria-busy", canRegenerate && busy ? "true" : "false");
    const label = busy ? "正在生成译文…" : "重新生成译文";
    regenerateBtn.title = label;
    regenerateBtn.setAttribute("aria-label", label);
  }
  const copyBtn = activeById(ids.readingCopySubtitleBtn, "button");
  if (copyBtn) {
    copyBtn.disabled = transcribing || loading || state.clip.subtitleBody.length === 0;
  }
  const exportBtn = activeById(ids.readingExportSubtitleBtn, "button");
  if (exportBtn) {
    exportBtn.disabled = transcribing || loading || state.clip.subtitleBody.length === 0;
  }
}

export type SubtitleTrackNotice = (text: string) => void;

export interface SubtitleToolbarDeps {
  onNotice?: SubtitleTrackNotice;
}

export interface SubtitleToolbar {
  render: (selectFacts?: () => SubtitleToolbarFacts) => void;
  bindEvents: () => void;
}

const TRACK_PICKER_PHASES = new Set(["asr-transcribing", "asr-done", "asr-failed"]);

let activeSubtitleToolbar: SubtitleToolbar | null = null;

export function createSubtitleToolbar(deps: SubtitleToolbarDeps = {}): SubtitleToolbar {
  let switchInFlight: string | null = null;
  const onNotice = deps.onNotice;

  function render(selectFacts?: () => SubtitleToolbarFacts): void {
    const factsGetter = selectFacts ?? (() => selectSubtitleToolbarFacts(switchInFlight));
    renderReadingSubtitleTrackPicker(factsGetter, {
      onTrackChange: handleTrackPickerChange,
      ...(onNotice !== undefined ? { onNotice } : {}),
      rerender: () => render()
    });
  }

  function handleTrackPickerChange(select: HTMLSelectElement): void {
    if (select.disabled || switchInFlight !== null) {
      return;
    }
    const option = select.options[select.selectedIndex];
    const rawOrigin = option?.dataset.origin;
    const optionOrigin: SubtitleTrackOrigin | undefined =
      rawOrigin === "asr" || isLocalSubtitleOrigin(rawOrigin) || rawOrigin === "bilibili" || rawOrigin === "youtube"
        ? rawOrigin
        : undefined;
    const optionLang = option?.dataset.label || option?.dataset.lang;
    const target = resolveTrackTarget(
      {
        ...(option?.dataset.id !== undefined ? { id: option.dataset.id } : {}),
        url: isLocalSubtitleOrigin(optionOrigin) ? "" : select.value,
        ...(option?.dataset.lang !== undefined ? { lan: option.dataset.lang } : {}),
        ...(option?.dataset.label !== undefined ? { lanDoc: option.dataset.label } : {}),
        ...(optionLang !== undefined ? { lang: optionLang } : {}),
        ...(optionOrigin !== undefined ? { origin: optionOrigin } : {})
      },
      state.clip.subtitles
    );
    if (target.origin !== "asr" && !isLocalSubtitleOrigin(target.origin) && !target.url) {
      logWarn("[BILISCRIPT] subtitle track is not switchable (no url)", {
        id: target.id
      });
      render();
      return;
    }
    const review = ocrState();
    if (review.mode && review.phase.kind === "saving") {
      render();
      return;
    }
    if (review.mode) cancelOcr();
    if (review.mode || review.phase.kind === "speech") clearOcrNotice();
    const optionValue = select.value;
    switchInFlight = optionValue;
    const expectedRunId = state.clip.fetchRunId;
    setCustomSelectValue(select, optionValue);
    setCustomSelectState(select, { busy: true });
    let switched = false;
    void (async () => {
      try {
        if (isLocalSubtitleOrigin(target.origin)) {
          const track = state.clip.subtitles.find((item) => item.origin === target.origin && item.id === target.id);
          if (!track) return;
          await loadLocalTrack(track, expectedRunId);
          switched = true;
        } else if (target.origin === "asr") {
          const outcome = await requestReaderManualAsr({
            runId: expectedRunId,
            sourceLabel: target.lang,
            onError: (message) => {
              onNotice?.(`字幕切换失败：${message}`);
            }
          });
          switched = outcome === "started";
        } else {
          const chain = await ensureSummarizeChain();
          if (state.clip.site === "youtube") {
            await chain.loadSubtitle({
              url: target.url,
              lang: target.lang,
              runId: expectedRunId,
              subtitleId: target.id,
              forceRefresh: false,
              preferTimedtextPot: true
            });
          } else {
            await chain.loadSubtitle({
              url: target.url,
              lang: target.lang,
              runId: expectedRunId,
              subtitleId: target.id
            });
          }
          switched = true;
        }
        if (switched) await rememberSelectedTrack(expectedRunId);
      } catch (error) {
        onNotice?.(`字幕切换失败：${getErrorMessage(error)}`);
        logWarn("[BILISCRIPT] failed to switch subtitle track", error);
      } finally {
        switchInFlight = null;
        const secondaryOutcome = handleMainSubtitleSwitched(switched);
        render();
        if (secondaryOutcome.kind === "started") {
          projectSecondaryLoad(secondaryOutcome);
        }
        if (switched && state.reader.readingViewOpen) {
          playTrackSwitchAnimation(requireActiveById(ids.readingSubtitleList));
        }
      }
    })();
  }

  let bound = false;

  function bindEvents(): void {
    if (bound) {
      return;
    }
    bound = true;
    subscribeSubtitleStatusPhase((phase) => {
      if (!TRACK_PICKER_PHASES.has(phase)) {
        return;
      }
      if (state.reader.readingViewOpen) {
        render();
      }
    });

    watchStorageKeys(
      (changes) => {
        const synced = syncBilingualSettingsFromStorage(changes);
        if (!synced.changed) {
          return;
        }
        projectSecondaryLoad(synced.loadOutcome);
        render();
      },
      { sync: READER_SETTINGS_WATCH_KEYS }
    );
  }

  const toolbar: SubtitleToolbar = {
    render,
    bindEvents
  };
  activeSubtitleToolbar = toolbar;
  return toolbar;
}

const SUBTITLE_BILINGUAL_SWITCH_LABEL = "双语字幕";
const SUBTITLE_BILINGUAL_BADGE_ID = "biliscript-reading-bilingual-badge";
const SECONDARY_SUBTITLE_FIELD_LABEL = "副字幕轨";
const SINGLE_TRACK_HINT_TEXT = "本视频只有一条字幕轨";

function loadableSecondaryTracks(tracks: SubtitleTrack[]): SubtitleTrack[] {
  return tracks.filter(isLoadableNativeTrack);
}

interface BilingualCardNodes {
  mainSelect: HTMLSelectElement;
  pickerWrapper: HTMLElement;
  root: HTMLElement;
  mainHead: HTMLElement;
  hint: HTMLElement;
  mainList: HTMLElement;
  subCol: HTMLElement;
  subHead: HTMLElement;
  aiRefine: HTMLButtonElement;
  retry: HTMLButtonElement;
  secondaryHost: HTMLElement;
  secondarySelect: HTMLSelectElement;
  empty: HTMLElement;
  footerNote: HTMLElement;
  ocrMenu: HTMLElement;
  toggle: HTMLButtonElement;
  shortsOverlayRow: HTMLElement;
  shortsOverlayToggle: HTMLButtonElement;
  badge: HTMLElement;
  context?: SubtitleToolbarContext;
}

let bilingualCardNodes: BilingualCardNodes | null = null;
const activeBilingualDropdownAnims = new Map<HTMLElement, Animation[]>();
let bilingualMotionCleanupBound = false;

function cancelBilingualDropdownMotion(dropdown: HTMLElement | null | undefined): void {
  if (!dropdown) {
    return;
  }
  const anims = activeBilingualDropdownAnims.get(dropdown);
  if (!anims) {
    return;
  }
  activeBilingualDropdownAnims.delete(dropdown);
  for (const anim of anims) {
    try {
      anim.cancel();
    } catch {
    }
  }
}

function clearAllBilingualDropdownMotions(docFilter?: Document | null): void {
  for (const dropdown of [...activeBilingualDropdownAnims.keys()]) {
    if (docFilter && dropdown.ownerDocument !== docFilter) {
      continue;
    }
    cancelBilingualDropdownMotion(dropdown);
  }
}

function ensureBilingualMotionCleanup(): void {
  if (bilingualMotionCleanupBound) {
    return;
  }
  bilingualMotionCleanupBound = true;
  onActiveHostChange(() => {
    clearAllBilingualDropdownMotions();
  });
  registerDetachedDocumentCleanup((doc) => {
    clearAllBilingualDropdownMotions(doc);
  });
}

function animateBilingualDropdownResize(
  dropdown: HTMLElement,
  subCol: HTMLElement,
  beforeRect: DOMRect,
  dual: boolean
): void {
  ensureBilingualMotionCleanup();
  const isFloating = dropdown.dataset.floating === "true";
  if (isFloating) {
    const naturalRect = dropdown.getBoundingClientRect();
    if (naturalRect.width > 0) {
      const win = resolveNodeWindow(dropdown);
      const viewportWidth = win?.innerWidth || dropdown.ownerDocument?.documentElement?.clientWidth || 0;
      const desiredLeft = Math.round(beforeRect.right - naturalRect.width);
      const maxLeft =
        viewportWidth > 0 ? Math.max(8, Math.round(viewportWidth - naturalRect.width - 8)) : desiredLeft;
      const clampedLeft = Math.max(8, Math.min(desiredLeft, maxLeft));
      dropdown.style.right = "auto";
      dropdown.style.left = `${clampedLeft}px`;
    }
  }

  if (
    prefersReducedMotion(dropdown) ||
    isPanelResizing(dropdown) ||
    typeof dropdown.animate !== "function"
  ) {
    return;
  }

  const afterRect = dropdown.getBoundingClientRect();
  if (afterRect.width <= 0 || Math.abs(afterRect.width - beforeRect.width) < 1) {
    return;
  }

  const spring = getSpringLinearPreset("crisp");
  const tracked: Animation[] = [];
  const keyframes: Keyframe[] = isFloating
    ? [
        { width: `${Math.round(beforeRect.width)}px`, left: `${Math.round(beforeRect.left)}px` },
        { width: `${Math.round(afterRect.width)}px`, left: `${Math.round(afterRect.left)}px` }
      ]
    : [
        { width: `${Math.round(beforeRect.width)}px` },
        { width: `${Math.round(afterRect.width)}px` }
      ];

  try {
    const widthAnim = dropdown.animate(keyframes, {
      duration: spring.durationMs,
      easing: spring.easing,
      fill: "none"
    });
    tracked.push(widthAnim);

    if (dual && !subCol.hidden && typeof subCol.animate === "function") {
      const allowBlur = canUseTransientBlur(subCol);
      const subFrames: Keyframe[] = allowBlur
        ? [
            { opacity: 0, translate: "10px 0", filter: "blur(2px)" },
            { opacity: 1, translate: "0px 0", filter: "blur(0px)" }
          ]
        : [
            { opacity: 0, translate: "10px 0" },
            { opacity: 1, translate: "0px 0" }
          ];
      const subAnim = subCol.animate(subFrames, {
        duration: spring.durationMs,
        easing: spring.easing,
        fill: "none"
      });
      tracked.push(subAnim);
    }

    activeBilingualDropdownAnims.set(dropdown, tracked);
    const onDone = () => {
      if (activeBilingualDropdownAnims.get(dropdown) === tracked) {
        activeBilingualDropdownAnims.delete(dropdown);
      }
    };
    widthAnim.addEventListener("finish", onDone, { once: true });
    widthAnim.addEventListener("cancel", onDone, { once: true });
  } catch {
    cancelBilingualDropdownMotion(dropdown);
  }
}

function buildColumnHead(text: string, doc: Document): HTMLElement {
  const head = doc.createElement("div");
  head.className = "biliscript-bilingual-col-head";
  head.textContent = text;
  return head;
}

function ensureBilingualCard(): BilingualCardNodes | null {
  const mainSelect = activeById(ids.readingSubtitleSelect, "select");
  const pickerWrapper = mainSelect?.closest<HTMLElement>(".biliscript-reading-track-picker") ?? null;
  if (!mainSelect || !pickerWrapper) {
    return null;
  }
  const existing = bilingualCardNodes;
  if (existing && existing.pickerWrapper === pickerWrapper) {
    return existing;
  }
  bilingualCardNodes = buildBilingualCard(mainSelect, pickerWrapper);
  return bilingualCardNodes;
}

function buildBilingualCard(mainSelect: HTMLSelectElement, pickerWrapper: HTMLElement): BilingualCardNodes {
  const doc = resolveNodeDocument(mainSelect);
  const root = doc.createElement("li");
  root.className = "biliscript-bilingual-popover";
  root.setAttribute("role", "presentation");

  const main = doc.createElement("div");
  main.className = "biliscript-bilingual-main";
  const cols = doc.createElement("div");
  cols.className = "biliscript-bilingual-cols";

  const mainCol = doc.createElement("div");
  mainCol.className = "biliscript-bilingual-col";
  mainCol.dataset.col = "main";
  const mainHead = buildColumnHead("主字幕", doc);
  mainHead.hidden = true;
  const hint = doc.createElement("div");
  hint.className = "biliscript-bilingual-hint";
  hint.textContent = SINGLE_TRACK_HINT_TEXT;
  hint.hidden = true;
  const mainList = doc.createElement("ul");
  mainList.className = "biliscript-bilingual-list";
  mainList.setAttribute("role", "presentation");
  mainCol.append(mainHead, hint, mainList);

  const subCol = doc.createElement("div");
  subCol.className = "biliscript-bilingual-col";
  subCol.dataset.col = "sub";
  const subHead = buildColumnHead("副字幕", doc);
  const aiRefine = doc.createElement("button");
  aiRefine.type = "button";
  aiRefine.className = "biliscript-bilingual-ai-refine";
  aiRefine.hidden = true;
  aiRefine.addEventListener("click", handleAiRefineClick);
  const retry = doc.createElement("button");
  retry.type = "button";
  retry.className = "biliscript-bilingual-retry";
  retry.hidden = true;
  retry.addEventListener("click", handleSecondaryRetryClick);
  const secondaryHost = doc.createElement("div");
  secondaryHost.className = "biliscript-bilingual-secondary";
  const secondarySelect = doc.createElement("select");
  secondarySelect.id = ids.readingSecondarySubtitleSelect;
  secondarySelect.className = "biliscript-reading-track-select";
  secondarySelect.setAttribute("aria-label", SECONDARY_SUBTITLE_FIELD_LABEL);
  secondaryHost.appendChild(secondarySelect);
  const empty = doc.createElement("div");
  empty.className = "biliscript-bilingual-empty";
  subCol.append(subHead, aiRefine, retry, empty, secondaryHost);
  cols.append(mainCol, subCol);
  main.appendChild(cols);

  const footer = doc.createElement("div");
  footer.className = "biliscript-bilingual-footer";
  const label = doc.createElement("span");
  label.className = "biliscript-bilingual-footer-label";
  label.textContent = SUBTITLE_BILINGUAL_SWITCH_LABEL;
  const footerNote = doc.createElement("span");
  footerNote.className = "biliscript-bilingual-footer-note";
  footerNote.hidden = true;
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "biliscript-bilingual-switch";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", SUBTITLE_BILINGUAL_SWITCH_LABEL);
  toggle.addEventListener("click", handleBilingualSwitchClick);
  footer.append(label, footerNote, toggle);

  const shortsOverlayRow = doc.createElement("div");
  shortsOverlayRow.className = "biliscript-bilingual-footer biliscript-shorts-overlay-footer";
  shortsOverlayRow.hidden = true;
  const shortsOverlayLabel = doc.createElement("span");
  shortsOverlayLabel.className = "biliscript-bilingual-footer-label";
  shortsOverlayLabel.textContent = "画面双语叠层";
  const shortsOverlayToggle = doc.createElement("button");
  shortsOverlayToggle.type = "button";
  shortsOverlayToggle.className = "biliscript-bilingual-switch";
  shortsOverlayToggle.dataset.biliscriptShortsOverlayToggle = "1";
  shortsOverlayToggle.setAttribute("role", "switch");
  shortsOverlayToggle.setAttribute("aria-checked", "false");
  shortsOverlayToggle.setAttribute("aria-label", "仅本次 Shorts 会话显示画面双语叠层");
  shortsOverlayToggle.addEventListener("click", handleShortsOverlaySwitchClick);
  shortsOverlayRow.append(shortsOverlayLabel, shortsOverlayToggle);

  const badge = doc.createElement("span");
  badge.className = "biliscript-bilingual-badge";
  badge.id = SUBTITLE_BILINGUAL_BADGE_ID;

  const ocrMenu = doc.createElement("div");
  ocrMenu.id = "biliscript-reading-ocr-menu";
  ocrMenu.className = "biliscript-ocr-controls";
  ocrMenu.hidden = true;
  root.append(main, ocrMenu, footer, shortsOverlayRow);
  initCustomSelect(secondarySelect, "custom-select-wrapper biliscript-bilingual-secondary-picker", {
    onChange: handleSecondaryTrackPickerChange,
    inline: true
  });
  return {
    mainSelect,
    pickerWrapper,
    root,
    mainHead,
    hint,
    mainList,
    subCol,
    subHead,
    aiRefine,
    retry,
    secondaryHost,
    secondarySelect,
    empty,
    footerNote,
    ocrMenu,
    toggle,
    shortsOverlayRow,
    shortsOverlayToggle,
    badge
  };
}

function projectBilingualPicker(facts: SubtitleToolbarFacts, context?: SubtitleToolbarContext): void {
  const nodes = ensureBilingualCard();
  if (!nodes) {
    return;
  }
  if (context) {
    nodes.context = context;
  }
  const tracks = facts.tracks;
  const picker = facts.bilingualPicker;
  const dual = picker.bilingual && !picker.switchDisabled;
  const dropdown = nodes.pickerWrapper.querySelector<HTMLElement>(":scope > .custom-select-dropdown");
  const prevDualAttr = nodes.pickerWrapper.dataset.bilingual;
  const isToggle = prevDualAttr !== undefined && (prevDualAttr === "true") !== dual;
  const isOpen = Boolean(
    dropdown &&
      !dropdown.hidden &&
      dropdown.isConnected &&
      dropdown.getAttribute("data-biliscript-closing") !== "1"
  );
  const beforeRect =
    isToggle && isOpen && dropdown && typeof dropdown.getBoundingClientRect === "function"
      ? dropdown.getBoundingClientRect()
      : null;
  cancelBilingualDropdownMotion(dropdown);

  setCustomSelectSlots(nodes.mainSelect, {
    extras: [nodes.root],
    optionsHost: nodes.mainList,
    triggerExtra: dual ? nodes.badge : null
  });

  nodes.pickerWrapper.dataset.bilingual = dual ? "true" : "false";
  nodes.mainHead.hidden = !dual;
  nodes.ocrMenu.hidden = tracks.length === 0;
  if (!nodes.ocrMenu.hidden) renderLocalTrackControls(nodes.ocrMenu);
  nodes.hint.hidden = dual || tracks.length === 0 || !picker.switchDisabled;
  nodes.subCol.hidden = !dual;
  nodes.subHead.textContent = picker.heading;
  const refineAction = dual ? picker.aiRefineAction : null;
  nodes.aiRefine.hidden = !refineAction;
  if (refineAction) {
    nodes.aiRefine.textContent = refineAction.label;
    nodes.aiRefine.dataset.action = refineAction.kind;
    nodes.aiRefine.disabled = picker.selectDisabled;
  } else {
    delete nodes.aiRefine.dataset.action;
  }
  const action = dual ? picker.action : null;
  nodes.retry.hidden = !action;
  if (action) {
    nodes.retry.textContent = action.label;
    nodes.retry.disabled = action.disabled;
  }
  const noteText = dual ? picker.note : "";
  nodes.empty.hidden = !noteText;
  if (noteText) {
    nodes.empty.textContent = noteText;
  }
  const footerNoteText = dual ? picker.footerNote : "";
  nodes.footerNote.hidden = !footerNoteText;
  nodes.footerNote.textContent = footerNoteText;
  nodes.secondaryHost.hidden = !dual;

  if (dual) {
    const options = picker.mode === "translation"
      ? picker.translationOptions.map(({ value, label }) => {
          const lang = escapeHtml(value);
          return `<option value="${lang}" data-lang="${lang}" data-id="translate-${lang}">${escapeHtml(label)}</option>`;
        })
      : buildSecondaryOptions(tracks);
    writeTrackOptions(nodes.secondarySelect, options.join(""));
    setCustomSelectValue(nodes.secondarySelect, picker.selectedValue);
    const language = secondaryLanguageLabel(nodes.secondarySelect);
    nodes.badge.textContent = `+ ${language}`;
    nodes.badge.title = language;
    setCustomSelectState(nodes.secondarySelect, {
      disabled: picker.busy ? false : picker.selectDisabled,
      busy: picker.busy
    });
  } else {
    writeTrackOptions(nodes.secondarySelect, "");
    setCustomSelectState(nodes.secondarySelect, { disabled: true, busy: false });
  }

  const on = picker.bilingual;
  nodes.toggle.setAttribute("aria-checked", on ? "true" : "false");
  nodes.toggle.dataset.on = on ? "true" : "false";
  nodes.toggle.disabled = picker.switchDisabled;

  const onShorts = isYoutubeShortsPage(resolveActiveVideoUrl());
  nodes.shortsOverlayRow.hidden = !onShorts;
  if (onShorts) {
    const overlayOn = nodes.shortsOverlayToggle.dataset.on === "true";
    nodes.shortsOverlayToggle.setAttribute("aria-checked", overlayOn ? "true" : "false");
    nodes.shortsOverlayToggle.disabled = picker.switchDisabled;
  } else {
    nodes.shortsOverlayToggle.dataset.on = "false";
    nodes.shortsOverlayToggle.setAttribute("aria-checked", "false");
  }

  if (isToggle && isOpen && dropdown && beforeRect && beforeRect.width > 0) {
    animateBilingualDropdownResize(dropdown, nodes.subCol, beforeRect, dual);
  }
}

function secondaryLanguageLabel(select: HTMLSelectElement): string {
  const option = select.selectedOptions[0];
  if (!option) return "待选";
  const lang = getLangFamily(option.dataset.lang);
  if (lang === "en") return "英文";
  const name = LIVE_INTERPRET_TARGET_LANG_OPTIONS.find(({ value }) => value === lang)?.label;
  return name || option.dataset.label || option.text;
}

function buildSecondaryOptions(tracks: SubtitleTrack[]): string[] {
  const secondaryTracks = loadableSecondaryTracks(tracks);
  const marked = shouldMarkAiSubtitleTracks(secondaryTracks);
  return secondaryTracks.map((track) => buildSubtitleTrackOptionHtml(track, marked));
}

function projectSecondaryLoad(outcome: SecondaryEnsureOutcome): void {
  if (outcome.kind !== "started") {
    return;
  }
  const nodes = ensureBilingualCard();
  const select = nodes?.secondarySelect ?? null;
  if (select) {
    const hasUrlOption = Array.from(select.options).some((opt) => opt.value === outcome.target.url);
    if (hasUrlOption) {
      setCustomSelectValue(select, outcome.target.url);
    }
    setCustomSelectState(select, { busy: true });
  }
  const rerender = nodes?.context?.rerender ?? renderReadingSubtitleTrackPicker;
  rerender();
  void outcome.settled.then(({ error, fallbackStarted }) => {
    if (error && !fallbackStarted) {
      nodes?.context?.onNotice?.(`副字幕加载失败：${getErrorMessage(error)}`);
    }
    rerender();
  });
}

function handleShortsOverlaySwitchClick(event: Event): void {
  if (isHtmlButton(event.currentTarget) && event.currentTarget.disabled) {
    return;
  }
  const nodes = ensureBilingualCard();
  const prev = nodes ? nodes.shortsOverlayToggle.dataset.on === "true" : false;
  const next = !prev;
  if (nodes) {
    nodes.shortsOverlayToggle.dataset.on = next ? "true" : "false";
    nodes.shortsOverlayToggle.setAttribute("aria-checked", next ? "true" : "false");
  }
  void import("../../live/player-interpret.js")
    .then((mod) => mod.toggleShortsOverlaySession(next))
    .then((enabled) => {
      const currentNodes = ensureBilingualCard();
      if (currentNodes) {
        currentNodes.shortsOverlayToggle.dataset.on = enabled ? "true" : "false";
        currentNodes.shortsOverlayToggle.setAttribute("aria-checked", enabled ? "true" : "false");
      }
    })
    .catch((error) => {
      const currentNodes = ensureBilingualCard();
      if (currentNodes) {
        currentNodes.shortsOverlayToggle.dataset.on = prev ? "true" : "false";
        currentNodes.shortsOverlayToggle.setAttribute("aria-checked", prev ? "true" : "false");
      }
      showSubtitleNotice(`画面双语叠层切换失败：${getErrorMessage(error)}`);
      logWarn("[BILISCRIPT] shorts overlay session toggle failed", error);
    });
}

function handleBilingualSwitchClick(event: Event): void {
  if (isHtmlButton(event.currentTarget) && event.currentTarget.disabled) {
    return;
  }
  const outcome = toggleBilingualSubtitles();
  if (outcome.kind === "started") {
    projectSecondaryLoad(outcome);
    return;
  }
  const nodes = ensureBilingualCard();
  const rerender = nodes?.context?.rerender ?? renderReadingSubtitleTrackPicker;
  rerender();
}

function handleSecondaryTrackPickerChange(select: HTMLSelectElement): void {
  const nodes = ensureBilingualCard();
  const rerender = nodes?.context?.rerender ?? renderReadingSubtitleTrackPicker;
  const option = select.options[select.selectedIndex];
  const outcome = selectSecondaryOption({
    ...(option?.dataset.id !== undefined ? { id: option.dataset.id } : {}),
    url: select.value,
    ...(option?.dataset.lang !== undefined ? { lang: option.dataset.lang } : {}),
    value: select.value
  });
  if (outcome.kind === "translation") {
    return;
  }
  if (outcome.kind === "skipped") {
    rerender();
    return;
  }
  if (outcome.kind === "main-track") {
    rerender();
    if (state.reader.readingViewOpen) {
      playTrackSwitchAnimation(requireActiveById(ids.readingSubtitleList));
    }
    return;
  }
  projectSecondaryLoad(outcome);
  void outcome.settled.then((settlement) => {
    if (!settlement.error && state.reader.readingViewOpen) {
      playTrackSwitchAnimation(requireActiveById(ids.readingSubtitleList));
    }
  });
}

function handleSecondaryRetryClick(): void {
  const outcome = triggerSecondaryAction();
  if (outcome.kind === "started") {
    projectSecondaryLoad(outcome);
  }
}

function handleAiRefineClick(event: Event): void {
  const button = isHtmlButton(event.currentTarget) ? event.currentTarget : null;
  if (!button || button.disabled) {
    return;
  }
  const action = button.dataset.action;
  if (action !== "exit-refine" && action !== "foreign-refine" && action !== "manual-refine") {
    return;
  }
  const nodes = ensureBilingualCard();
  const rerender = nodes?.context?.rerender ?? renderReadingSubtitleTrackPicker;
  const outcome = triggerAiRefineAction(action);
  if (outcome.kind === "started") {
    projectSecondaryLoad(outcome);
    return;
  }
  if (outcome.kind === "translation") {
    void outcome.settled.finally(() => {
      rerender();
    });
    return;
  }
  rerender();
}

let cleanupSubtitleHostBindings: (() => void) | null = null;
let partSearch: ReturnType<typeof bindPartSearch> = null;
let asrRecoveries: ReturnType<typeof bindAsrRecoveries> = null;

export function clearPartSearch(): void {
  partSearch?.clear();
}

export function unbindSubtitleTabEvents(): void {
  clearPartSearch();
  partSearch = null;
  asrRecoveries?.dispose();
  asrRecoveries = null;
  cleanupSubtitleHostBindings?.();
  cleanupSubtitleHostBindings = null;
  bilingualCardNodes = null;
}

export function bindSubtitleTabEvents(toolbarOrDeps?: SubtitleToolbar | { toolbar?: SubtitleToolbar }): void {
  unbindSubtitleTabEvents();

  const toolbar =
    (toolbarOrDeps && "bindEvents" in toolbarOrDeps ? toolbarOrDeps : toolbarOrDeps?.toolbar) ?? activeSubtitleToolbar;
  toolbar?.bindEvents();
  const readingSearchInput = requireActiveById(ids.readingSearchInput, "input");
  partSearch = bindPartSearch(readingSearchInput);
  asrRecoveries = bindAsrRecoveries(activeById(ASR_PARTIAL_ID), () => {
    if (toolbar) toolbar.render();
    else renderReadingSubtitleTrackPicker();
  });
  const SEARCH_DEBOUNCE_MS = 180;
  let searchDebounceTimer: number | null = null;
  const searchRefresh = () => {
    withReader("subtitle search refresh", (reader) => reader.refreshReadingSubtitleSearch());
  };
  const flushSearchDebounce = () => {
    if (searchDebounceTimer === null) {
      return;
    }
    window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
    searchRefresh();
  };
  readingSearchInput.addEventListener("input", () => {
    clearPartSearch();
    if (searchDebounceTimer !== null) {
      window.clearTimeout(searchDebounceTimer);
    }
    searchDebounceTimer = window.setTimeout(() => {
      searchDebounceTimer = null;
      searchRefresh();
    }, SEARCH_DEBOUNCE_MS);
  });
  readingSearchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") {
      return;
    }
    if (event.isComposing) {
      return;
    }
    event.preventDefault();
    flushSearchDebounce();
    withReader("subtitle search keydown", (reader) => {
      if (event.key === "Enter") {
        reader.moveReadingSubtitleSearch(event.shiftKey ? -1 : 1);
        return;
      }
      readingSearchInput.value = "";
      clearPartSearch();
      reader.refreshReadingSubtitleSearch({ scroll: false });
      readingSearchInput.focus({ preventScroll: true });
    });
  });
  requireActiveById(ids.readingSearchPrevBtn).addEventListener("click", () => {
    flushSearchDebounce();
    withReader("subtitle search prev", (reader) => reader.moveReadingSubtitleSearch(-1));
  });
  requireActiveById(ids.readingSearchNextBtn).addEventListener("click", () => {
    flushSearchDebounce();
    withReader("subtitle search next", (reader) => reader.moveReadingSubtitleSearch(1));
  });

  activeById(ids.readingSearchClearBtn)?.addEventListener("click", () => {
    clearPartSearch();
    flushSearchDebounce();
    readingSearchInput.value = "";
    withReader("subtitle search clear", (reader) => {
      reader.refreshReadingSubtitleSearch({ scroll: false });
    });
    readingSearchInput.focus({ preventScroll: true });
  });

  const onDocumentSearchShortcut = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || isShortcutRecordingActive()) {
      return;
    }
    const searchCombo = getShortcutBinding(state.settings, "subtitleSearch");
    if (!searchCombo || !matchShortcutEvent(event, searchCombo)) {
      return;
    }
    if (isReadingSubtitleBodyVisible()) {
      const input = activeById(ids.readingSearchInput, "input");
      if (!input) {
        return;
      }
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.select();
      return;
    }
    if (
      searchCombo !== DEFAULT_SHORTCUTS.subtitleSearch &&
      isReaderViewOpen() &&
      !state.reader.readingSettingsExpanded &&
      !isEditableKeyboardTarget(event.target)
    ) {
      event.preventDefault();
      event.stopPropagation();
      void import("../script-tab-activation.js")
        .then(({ activateScriptTab }) => activateScriptTab("subtitle", { consumeIntent: false }))
        .then(() => {
          const input = activeById(ids.readingSearchInput, "input");
          input?.focus({ preventScroll: true });
          input?.select();
        })
        .catch((error) => logWarn("[BILISCRIPT] subtitle search shortcut failed", error));
    }
  };

  let subtitleCopyInFlight = false;
  let subtitleExportInFlight = false;
  activeById(ASR_PARTIAL_ID)?.querySelector('[data-subtitle-action="retry-asr"]')?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const retryId = state.clip.asrPartial?.retryId;
    if (!isHtmlButton(button) || button.disabled || !retryId) return;
    const runId = state.clip.fetchRunId;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "正在重试…";
    try {
      await requestReaderManualAsr({
        runId,
        retryId,
        isStillActive: () => state.clip.fetchRunId === runId,
        onError: showSubtitleNotice
      });
    } finally {
      button.removeAttribute("aria-busy");
      if (toolbar) toolbar.render();
      else renderReadingSubtitleTrackPicker();
    }
  });
  activeById(ids.readingRegenerateSubtitleBtn, "button")?.addEventListener("click", () => {
    if (isReaderTranscribing()) return;
    const btn = activeById(ids.readingRegenerateSubtitleBtn, "button");
    if (btn?.disabled) return;
    regenerateSecondaryTranslation();
  });
  requireActiveById(ids.readingCopySubtitleBtn).addEventListener("click", async () => {
    if (subtitleCopyInFlight || isReaderTranscribing()) return;
    subtitleCopyInFlight = true;
    try {
      const chain = await ensureSummarizeChain();
      const ok = await chain.copySubtitleTranscript();
      if (ok) {
        flashCopySuccess(requireActiveById(ids.readingCopySubtitleBtn), {
          originalSvg: renderUiIcon("copy"),
          originalLabel: "复制字幕"
        });
      } else {
        flashCopyFailure(requireActiveById(ids.readingCopySubtitleBtn), { originalLabel: "复制字幕" });
      }
    } catch (error) {
      logWarn("[BILISCRIPT] copy subtitle transcript failed", error);
      flashCopyFailure(requireActiveById(ids.readingCopySubtitleBtn), { originalLabel: "复制字幕" });
    } finally {
      subtitleCopyInFlight = false;
    }
  });
  requireActiveById(ids.readingExportSubtitleBtn).addEventListener("click", async () => {
    if (subtitleExportInFlight || isReaderTranscribing()) return;
    subtitleExportInFlight = true;
    try {
      const chain = await ensureSummarizeChain();
      const ok = await chain.downloadSubtitle();
      if (ok) {
        flashCopySuccess(requireActiveById(ids.readingExportSubtitleBtn), {
          originalSvg: READING_DOWNLOAD_ICON,
          originalLabel: "导出字幕",
          copiedLabel: "已导出"
        });
      } else {
        flashCopyFailure(requireActiveById(ids.readingExportSubtitleBtn), {
          originalLabel: "导出字幕",
          failedLabel: "导出失败"
        });
      }
    } catch (error) {
      logWarn("[BILISCRIPT] download subtitle failed", error);
      flashCopyFailure(requireActiveById(ids.readingExportSubtitleBtn), {
        originalLabel: "导出字幕",
        failedLabel: "导出失败"
      });
    } finally {
      subtitleExportInFlight = false;
    }
  });

  requireActiveById(ids.readingFollowBtn).addEventListener("click", () => {
    withReader("resume reader follow", (reader) => reader.resumeReaderFollowPlayback());
  });

  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const syncManualFollowUi = () => {
    projectReaderFollowUi(subtitleScrollFollow.getMode());
  };
  subtitleList.addEventListener(
    "wheel",
    (event) => {
      if (
        subtitleScrollFollow.handleWheel({
          deltaY: event.deltaY,
          deltaX: event.deltaX,
          canScroll: isElementScrollable(subtitleList)
        })
      ) {
        syncManualFollowUi();
      }
    },
    { passive: true }
  );
  subtitleList.addEventListener(
    "touchmove",
    () => {
      if (
        subtitleScrollFollow.handleTouchMove({
          canScroll: isElementScrollable(subtitleList)
        })
      ) {
        syncManualFollowUi();
      }
    },
    { passive: true }
  );
  syncScrollTopRecedeState(subtitleList);
  subtitleList.addEventListener(
    "scroll",
    () => {
      syncScrollTopRecedeState(subtitleList);
      if (subtitleScrollFollow.handleScroll({ scrollTop: subtitleList.scrollTop })) {
        syncManualFollowUi();
      }
    },
    { passive: true }
  );
  subtitleList.addEventListener(
    "scrollend",
    () => {
      subtitleScrollFollow.handleScrollEnd();
    },
    { passive: true }
  );
  subtitleList.addEventListener("keydown", (event) => {
    const editable = isEditableTarget(event.target);
    if (
      subtitleScrollFollow.handleKeyDown({
        key: event.key,
        canScroll: isElementScrollable(subtitleList),
        editable
      })
    ) {
      syncManualFollowUi();
    }
  });
  subtitleList.addEventListener(SCROLLBAR_START, () => {
    subtitleScrollFollow.handlePointerDown({ isDirectContainer: true, isScrollbar: true, canScroll: true });
    syncManualFollowUi();
  });
  subtitleList.addEventListener("pointerdown", (event) => {
    const hasSelection = Boolean(resolveNodeWindow(subtitleList).getSelection()?.toString().trim());
    withReader(null, (reader) => {
      reader.markSubtitlePointerDownSelection(hasSelection);
    });
    const isDirectContainer = event.target === subtitleList;
    const isScrollbar =
      isDirectContainer && isPointerOnVerticalScrollbar(subtitleList, event.clientX);
    if (
      subtitleScrollFollow.handlePointerDown({
        isDirectContainer,
        isScrollbar,
        canScroll: isElementScrollable(subtitleList)
      })
    ) {
      syncManualFollowUi();
    }
  });
  const onScrollPointerRelease = () => {
    subtitleScrollFollow.handlePointerUp();
  };

  let boundShortcutDoc: Document | null = null;
  let boundReleaseWin: Window | null = null;

  const unbindHostListeners = () => {
    safeRemoveListener(boundShortcutDoc, "keydown", onDocumentSearchShortcut);
    safeRemoveListener(boundReleaseWin, "pointerup", onScrollPointerRelease);
    safeRemoveListener(boundReleaseWin, "pointercancel", onScrollPointerRelease);
    safeRemoveListener(boundReleaseWin, "blur", onScrollPointerRelease);
    boundShortcutDoc = null;
    boundReleaseWin = null;
  };

  const bindHostListeners = (doc: Document, win: Window) => {
    unbindHostListeners();
    boundShortcutDoc = doc;
    boundReleaseWin = win;
    if (getRuntimeCapabilities().supportsShortcuts) doc.addEventListener("keydown", onDocumentSearchShortcut);
    win.addEventListener("pointerup", onScrollPointerRelease, { passive: true });
    win.addEventListener("pointercancel", onScrollPointerRelease, { passive: true });
    win.addEventListener("blur", onScrollPointerRelease, { passive: true });
  };

  bindHostListeners(resolveNodeDocument(readingSearchInput), resolveNodeWindow(subtitleList));
  const stopHostWatch = onActiveHostChange((ctx) => {
    unbindHostListeners();
    let connected = false;
    try {
      connected = Boolean(subtitleList.isConnected);
    } catch {
      connected = false;
    }
    if (connected) {
      bindHostListeners(ctx.doc, ctx.win);
    }
  });
  cleanupSubtitleHostBindings = () => {
    stopHostWatch();
    unbindHostListeners();
  };

  let retryFetchInFlight = false;
  subtitleList.addEventListener("click", (event) => {
    if (isElementNode(event.target)) {
      const marker = event.target.closest<HTMLElement>("[data-edit-subtitle]");
      if (marker) return reviewLocalLine(marker);
      if (event.target.closest(".biliscript-ocr-controls")) return;
    }
    const actionNode = isElementNode(event.target) ? event.target.closest("[data-subtitle-action]") : null;
    if (isHtmlElement(actionNode)) {
      const action = actionNode.dataset.subtitleAction;
      if (action === "asr-setup") {
        void beginReaderAsrSetupFlow();
        return;
      }
      if (action === "manual-asr") {
        event.preventDefault();
        event.stopPropagation();
        const button = isHtmlButton(actionNode) ? actionNode : null;
        if (button?.disabled) {
          return;
        }
        if (button) {
          button.disabled = true;
          button.setAttribute("aria-busy", "true");
        }
        const runId = state.clip.fetchRunId;
        void requestReaderManualAsr({
          runId,
          onError: (message) => {
            showSubtitleNotice(message);
          }
        }).then(async (outcome) => {
          if (outcome === "started") await rememberSelectedTrack(runId);
        }).finally(() => {
          if (button && button.isConnected) {
            button.disabled = false;
            button.removeAttribute("aria-busy");
          }
        });
        return;
      }
      if (action === "remove-highlight") {
        event.preventDefault();
        event.stopPropagation();
        const itemEl = actionNode.closest<HTMLElement>(".biliscript-reading-item");
        const idx = Number(itemEl?.dataset.index);
        if (Number.isInteger(idx) && idx >= 0) {
          void removeSubtitleItemHighlight(idx);
        }
        return;
      }
      if (action === "retry-fetch") {
        event.preventDefault();
        event.stopPropagation();
        const button = isHtmlButton(actionNode) ? actionNode : null;
        if (retryFetchInFlight || button?.disabled) {
          return;
        }
        retryFetchInFlight = true;
        if (button) {
          button.disabled = true;
          button.setAttribute("aria-busy", "true");
        }
        void ensureSummarizeChain()
          .then((chain) => chain.refreshClip({ forceRefresh: true }))
          .catch((error) => {
            showSubtitleNotice(`重新抓取字幕失败：${getErrorMessage(error)}`);
            logWarn("[BILISCRIPT] retry fetch clip failed", error);
          })
          .finally(() => {
            retryFetchInFlight = false;
            if (button && button.isConnected) {
              button.disabled = false;
              button.removeAttribute("aria-busy");
            }
          });
        return;
      }
    }
    withReader(null, (reader) => reader.onReadingSubtitleClick(event));
  });
}
