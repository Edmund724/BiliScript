import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import {
  normalizeAsrAutoFallback,
  shouldAutoTranscribeOnDemand,
  shouldAutoTranscribeOnVideoOpen
} from "@biliscript/core/settings/validators";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { mountChatPanel, type ChatDraft } from "../chat/panel.js";
import { clipState, state, transitionReaderShell } from "../core/state.js";
import type { ReaderEvent, ReaderSnapshot, ReaderTask } from "../host/contracts.js";
import { bindReaderSession, type ReaderClient } from "../host/session.js";
import { requirePanelElement } from "../shared/panel-element.js";
import { mountNoteDrawer } from "../notes/drawer.js";
import { attachSegmentedControl } from "../ui/segmented-control.js";
import type { mountSettingsPanel } from "../ui/settings-panel.js";
import { setWidgetHost } from "../ui/widget-player.js";
import { mountOverview } from "./overview-panel.js";
import { ids, setReaderActiveScriptTab, type ReaderScriptTab } from "./state.js";
import { mountSubtitlePanel } from "./subtitle-panel.js";
import { buildReaderTabsHtml } from "./tabs.js";

export type ReaderOptions = (
  | { openSettings(): void; mountSettings?: never }
  | { mountSettings: typeof mountSettingsPanel; openSettings?: never }
) & {
  openAiSetup?(): void;
  initialTab?: ReaderScriptTab;
  initialConversationId?: ReaderSnapshot["conversationId"];
  supportsNotes?: boolean;
  supportsHighlights?: boolean;
  supportsExport?: boolean;
  supportsAsr?: boolean;
  supportsSeek?: boolean;
  copyTimestamp?(seconds: number): Promise<void>;
};

export type ReaderOnDemandAsrResult =
  | { ok: true }
  | { ok: false; cancelled?: boolean; error?: string; reported?: boolean };

export interface ReadingPanelContext {
  options: ReaderOptions;
  client: ReaderClient;
  session: DisposableContext;
  clipKey: string;
  snapshot: ReaderSnapshot;
  seek(seconds: number): Promise<boolean>;
  reveal(seconds: number): boolean;
  report(error: unknown, source?: ReaderTask["kind"]): void;
  clearError(source: ReaderTask["kind"]): void;
  updateSettings(patch: Partial<KnownSettings>): void;
  jumpLabel: string;
  settingsReady: Promise<void>;
  ensureSubtitlesForAiAction(options?: {
    onProgress?: (message: string) => void;
    isCancelled?: () => boolean;
  }): Promise<ReaderOnDemandAsrResult>;
  cancelActiveAsr(): Promise<void>;
}

function applyClip(clip: ReaderSnapshot["clip"]): void {
  clipState.setSite(clip.site ?? "bilibili");
  clipState.setBvid(clip.bvid ?? "");
  clipState.setCid(clip.cid ?? "");
  clipState.setCurrentUrl(clip.url ?? "");
  clipState.setTitle(clip.title || clip.pageTitle || "");
  clipState.setUploadDate(clip.uploadDate ?? "");
  clipState.setAuthor(clip.author ?? "");
  clipState.setPageIndex(clip.pageIndex ?? 1);
  clipState.setPageTitle(clip.pageTitle ?? "");
  clipState.setVideoDuration(clip.videoDuration ?? 0);
  clipState.setChapters(clip.chapters ?? []);
  clipState.setSubtitles(clip.subtitleOptions ?? []);
  clipState.setSelectedSubtitleId(clip.selectedSubtitleId ?? "");
  clipState.setSelectedSubtitleLang(clip.selectedSubtitleLang ?? clip.subtitleLang ?? "");
  clipState.setSubtitleBody(clip.subtitleBody ?? []);
  const danmakuDigest = compactDanmakuDigest(clip.danmakuDigest);
  clipState.setDanmakuDigest(danmakuDigest);
  clipState.setDanmakuStatus(danmakuDigest ? "present" : (clip.danmakuStatus ?? "empty"));
  clipState.setDanmakuNotice("");
  clipState.clearSecondarySubtitle();
  state.reader.setActiveSubtitleIndex(-1);
  state.reader.setActiveChapterIndex(-1);
  state.reader.setSettingsExpanded(false);
}

interface ReaderResume {
  tab: number;
  draft?: ChatDraft;
}

const tabNames = ["subtitle", "overview", "chat"] as const;

function mountSnapshot(
  root: HTMLElement,
  client: ReaderClient,
  clipKey: string,
  initial: ReaderSnapshot,
  resume: ReaderResume,
  session: DisposableContext,
  options: ReaderOptions
): (event: ReaderEvent) => void {
  const snapshot = { ...initial, clip: { ...initial.clip } };
  const { clip } = snapshot;
  const { signal } = session;
  const view = root.ownerDocument.createElement("section");
  view.id = ids.readingView;
  view.className = "open biliscript-reader-panel";
  view.innerHTML = `
    <section id="${ids.readingScriptPanel}" class="biliscript-reading-script-panel" aria-label="文摘面板">
      <header class="biliscript-reader-header">
        <h1 id="${ids.readingMeta}"></h1>
        <button type="button" data-reader-action="notes">笔记</button>
        <button type="button" data-reader-action="settings" aria-expanded="false" aria-controls="${ids.readingSettingsPanel}">设置</button>
      </header>
      <p role="alert" hidden></p>
      ${buildReaderTabsHtml()}
      <section id="${ids.readingTabBodySubtitle}" class="biliscript-reading-tab-body" role="tabpanel" aria-label="字幕"></section>
      <section id="${ids.readingTabBodyOverview}" class="biliscript-reading-tab-body" role="tabpanel" aria-label="概览"></section>
      <section id="${ids.readingTabBodyChat}" class="biliscript-reading-tab-body" role="tabpanel" aria-label="AI 对话"></section>
      <section id="${ids.readingSettingsPanel}" hidden></section>
      <section data-reader-notes hidden></section>
    </section>`;
  root.replaceChildren(view);
  applyClip(clip);
  transitionReaderShell("open");
  session.track(() => {
    view.remove();
    setWidgetHost(undefined);
    setReaderActiveScriptTab("subtitle");
    applyClip({});
    state.setSettings({ ...DEFAULT_SETTINGS });
    transitionReaderShell("closed");
  });

  const element = (selector: string) => requirePanelElement(view, selector);
  element(`#${ids.readingMeta}`).textContent = clipState.title || "未命名视频";
  const alert = element('[role="alert"]');
  let errorSource: ReaderTask["kind"] | undefined;
  function report(error: unknown, source?: ReaderTask["kind"]): void {
    if (session.disposed) return;
    errorSource = source;
    alert.hidden = false;
    alert.textContent = getErrorMessage(error, "操作失败，请重试。");
  }
  function clearError(source: ReaderTask["kind"]): void {
    if (errorSource !== source) return;
    errorSource = undefined;
    alert.hidden = true;
    alert.textContent = "";
  }
  function reveal(seconds: number): boolean {
    activateTab(0);
    return subtitle.reveal(seconds);
  }
  async function seek(seconds: number): Promise<boolean> {
    if (session.disposed) return false;
    if (options.supportsSeek === false) return reveal(seconds);
    try {
      await client.player.seek({ clipKey, seconds, ...(clip.pageIndex !== undefined ? { pageIndex: clip.pageIndex } : {}) });
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }
  setWidgetHost({ seek });
  const jumpLabel = options.supportsSeek === false ? "定位字幕" : client.capabilities.hasEmbeddedPlayer
    ? "跳播此处"
    : clip.site === "youtube" ? "在 YouTube 跳播此处" : "在 B 站跳播此处";
  let changes: Partial<KnownSettings> = {};
  let autoAsrTriggered = false;
  const settingsReady = client.host.getSettings().then(settings => {
    if (!session.disposed) {
      applySettings({ ...settings, ...changes }, true);
      if (
        !autoAsrTriggered &&
        options.supportsAsr !== false &&
        snapshot.asrEligible === true &&
        clipState.subtitleBody.length === 0 &&
        shouldAutoTranscribeOnVideoOpen(state.settings.asrAutoFallback)
      ) {
        autoAsrTriggered = true;
        void subtitle.startAsrIfIdle();
      }
    }
  }).catch(report);
  async function ensureSubtitlesForAiAction(opts?: {
    onProgress?: (message: string) => void;
    isCancelled?: () => boolean;
  }): Promise<ReaderOnDemandAsrResult> {
    if (opts?.isCancelled?.()) {
      return { ok: false, cancelled: true };
    }
    if (clipState.subtitleBody.length > 0) {
      return { ok: true };
    }
    if (options.supportsAsr === false || snapshot.asrEligible !== true) {
      return { ok: true };
    }
    await settingsReady;
    if (session.disposed || opts?.isCancelled?.()) {
      return { ok: false, cancelled: true };
    }
    if (clipState.subtitleBody.length > 0) {
      return { ok: true };
    }
    if (subtitle.isAsrActive()) {
      return subtitle.ensureAsrReady(opts);
    }
    if (!shouldAutoTranscribeOnDemand(state.settings.asrAutoFallback)) {
      return {
        ok: false,
        error: "当前视频无字幕且已设为「从不自动」转写，请先在「字幕」页手动点击「语音转写」。"
      };
    }
    return subtitle.ensureAsrReady(opts);
  }
  const context: ReadingPanelContext = {
    options,
    session,
    client,
    snapshot,
    clipKey,
    report,
    clearError,
    seek,
    reveal,
    updateSettings: settingsChanged,
    jumpLabel,
    settingsReady,
    ensureSubtitlesForAiAction,
    cancelActiveAsr: () => subtitle.cancelActiveAsr()
  };
  const panels = [
    element(`#${ids.readingTabBodySubtitle}`),
    element(`#${ids.readingTabBodyOverview}`),
    element(`#${ids.readingTabBodyChat}`)
  ] as const;
  const tablist = element('[role="tablist"]');
  const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const settingsRoot = element(`#${ids.readingSettingsPanel}`);
  const settingsButton = element('[data-reader-action="settings"]');
  const segments = attachSegmentedControl({
    tablist,
    getTabs: () => tabs,
    getActiveIndex: () => resume.tab,
    onSelect: activateTab,
    enableKeyboard: client.capabilities.supportsShortcuts
  });
  session.track(() => segments.destroy());

  function activateTab(index: number, options?: { moveFocus: boolean }): void {
    const name = tabNames[index];
    if (!name) return;
    resume.tab = index;
    setReaderActiveScriptTab(name);
    tablist.dataset.activeTab = name;
    tablist.dataset.activeIndex = String(index);
    tabs.forEach((tab, i) => {
      const active = index === i;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle("is-active", active);
      const panel = panels[i];
      if (!panel) return;
      panel.hidden = !active || !settingsRoot.hidden;
      panel.classList.toggle("is-active", active);
    });
    if (options?.moveFocus) tabs[index]?.focus();
    segments.sync();
  }
  tabs.forEach((tab, i) => tab.addEventListener("click", () => activateTab(i), { signal }));
  activateTab(resume.tab);

  const overview = mountOverview(panels[1], context);
  const subtitle = mountSubtitlePanel(panels[0], context);
  const notesButton = element('[data-reader-action="notes"]');
  const notes = options.supportsNotes === false ? undefined :
    mountNoteDrawer(element("[data-reader-notes]"), client, clipKey, snapshot, session, options.supportsExport !== false);
  if (notes) notesButton.addEventListener("click", notes.open, { signal });
  else notesButton.remove();
  const setup = options.initialConversationId ? undefined : options.openAiSetup;
  const chat = setup ? undefined : mountChatPanel(panels[2], context, notes?.append, resume.draft);
  if (chat) session.track(() => { resume.draft = chat.getDraft(); });
  if (setup) {
    panels[2].innerHTML = '<p>请先配置 AI 平台和默认模型。</p><button type="button">配置 AI 平台</button>';
    panels[2].querySelector("button")?.addEventListener("click", setup, { signal });
  }
  if (options.openSettings) {
    settingsButton.removeAttribute("aria-expanded");
    settingsButton.removeAttribute("aria-controls");
  }
  let settingsMounted = false;
  settingsButton.addEventListener("click", () => {
    if (options.openSettings) return options.openSettings();
    const expanded = Boolean(settingsRoot.hidden);
    settingsRoot.hidden = !expanded;
    state.reader.setSettingsExpanded(expanded);
    settingsButton.setAttribute("aria-expanded", String(expanded));
    settingsButton.textContent = expanded ? "返回" : "设置";
    tablist.hidden = expanded;
    activateTab(resume.tab);
    if (!settingsMounted) {
      options.mountSettings(settingsRoot, client, session, settingsChanged);
      settingsMounted = true;
    }
  }, { signal });

  const systemDark = view.ownerDocument.defaultView?.matchMedia?.("(prefers-color-scheme: dark)");
  function updateTheme(): void {
    const { readerTheme, readerPalette } = state.settings;
    view.dataset.theme = readerTheme === "dark" || (readerTheme !== "light" && systemDark?.matches) ? "dark" : "light";
    view.dataset.palette = readerPalette;
    view.dataset.biliscriptReduceTransparency = state.settings.reduceTransparency ? "1" : "0";
  }
  systemDark?.addEventListener?.("change", updateTheme, { signal });
  updateTheme();
  function settingsChanged(patch: Partial<KnownSettings>): void {
    changes = { ...changes, ...patch };
    applySettings(patch, false);
  }
  function applySettings(settings: Partial<KnownSettings>, initial: boolean): void {
    const normalized =
      settings.asrAutoFallback !== undefined
        ? { ...settings, asrAutoFallback: normalizeAsrAutoFallback(settings.asrAutoFallback) }
        : { ...settings };
    if (initial && subtitle.hasChosenBilingual()) delete normalized.bilingualSubtitles;
    state.patchSettings(normalized);
    updateTheme();
    overview.applySettings();
    chat?.applySettings();
    subtitle.applySettings(normalized, initial);
  }
  return (event) => {
    if (event.type === "settings") settingsChanged(event.changes);
    overview.handle(event);
    subtitle.handle(event);
    chat?.handle(event);
  };
}

export function mountReader(root: HTMLElement, client: ReaderClient, clipKey: string, options: ReaderOptions): { dispose(): void } {
  const loading = root.ownerDocument.createElement("p");
  loading.setAttribute("role", "status");
  loading.textContent = "正在加载文摘…";
  root.replaceChildren(loading);
  const initialTab = options.initialTab ?? (options.openAiSetup ? "subtitle" : "overview");
  const resume: ReaderResume = { tab: tabNames.indexOf(initialTab) };
  let current: DisposableContext | undefined;
  let handle: ((event: ReaderEvent) => void) | undefined;
  function showError(error: unknown): void {
    current?.dispose();
    handle = undefined;
    loading.setAttribute("role", "alert");
    loading.textContent = getErrorMessage(error, "文摘加载失败，请重试。");
    root.replaceChildren(loading);
  }
  try {
    const session = bindReaderSession(client, clipKey, (event, parent) => {
      if (event.type === "load-error") {
        showError(event.error);
        return;
      }
      if (event.type !== "snapshot") {
        handle?.(event);
        return;
      }
      handle = undefined;
      current?.dispose();
      const child = parent.createChild();
      current = child;
      try {
        const dispatch = mountSnapshot(root, client, clipKey, event.snapshot, resume, child, options);
        if (!child.disposed) handle = dispatch;
      } catch (error) {
        if (!child.disposed) showError(error);
      }
    });
    session.track(() => loading.remove());
    return { dispose: session.dispose };
  } catch (error) {
    showError(error);
    return { dispose: () => loading.remove() };
  }
}
