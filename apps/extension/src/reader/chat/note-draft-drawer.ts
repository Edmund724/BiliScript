import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import { normalizeNoteExportTarget } from "@biliscript/core/settings/validators";
import {
  copyNoteDraftMarkdown,
  dispatchNoteExport,
  type DispatchNoteExportOptions,
  type DispatchNoteExportResult
} from "../../notes/export-actions.js";
import {
  appendToVideoNoteDraft,
  clearVideoNoteDraft,
  countVideoNoteDraftChars,
  loadVideoNoteDraft,
  resolveVideoNoteDraftKey,
  saveVideoNoteDraft,
  subscribeVideoNoteDraftChange,
  type VideoNoteDraftTarget
} from "../../notes/note-draft-store.js";
import {
  getCapturedFramesForHistoryIndex,
  getCapturedFramesForMessage,
  getLatestCapturedFrames,
  type NoteKeyframeCandidate
} from "@biliscript/reader/notes/turn-frame-cache";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import type { SaveNoteActionResult } from "@biliscript/reader/chat/render/message-actions";
import { CHAT_MARKDOWN_OPTIONS } from "@biliscript/reader/chat/render/token-stream";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isHtmlElement,
  resolveNodeDocument,
  resolveNodeWindow,
  setInnerHtmlPreservingOpenerRealm
} from "@biliscript/reader/shared/cross-doc";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot
} from "@biliscript/reader/ui/flip-motion";
import { hydrateMarkdownContent, renderMarkdownStripped } from "@biliscript/reader/ui/markdown";
import { stopReadingSpeech, toggleReadingSpeech } from "../speech.js";
import {
  cancelPanelOverlapTransition,
  cleanupClosingPanel,
  runPanelOverlapTransition
} from "@biliscript/reader/ui/panel-switch-motion";
import { attachSegmentedControl, type SegmentedControlHandle } from "@biliscript/reader/ui/segmented-control";
import { createNumberFlow, type NumberFlowController } from "@biliscript/reader/ui/number-flow";
import { getNoteExportActionVisual } from "@biliscript/reader/ui/note-export-visual";
import { linkifyAssistantTimestamps, type TimestampNavDeps } from "@biliscript/reader/ui/timestamp-nav";
import {
  syncChatSheetStateAttributes,
  type ChatSurfaceStack
} from "@biliscript/reader/views/chat-popovers";
import { pinOpenerRealmWrappers } from "../window/detached.js";
import { formatNoteDraftCharCountText, syncNoteDraftHeaderUi } from "./note-draft-header-ui.js";
import {
  invalidateReaderUndoAction,
  pushReaderUndoAction,
  syncReaderUndoCapsuleLayout
} from "../undo-controller.js";

export type NoteDraftDrawerMode = "preview" | "edit";

export interface ChatNoteDraftDrawerElements {
  triggerBtn: HTMLButtonElement | null;
  triggerBadge: HTMLElement | null;
  moreBtn?: HTMLButtonElement | null;
  moreNoteDraftBtn?: HTMLButtonElement | null;
  drawer: HTMLElement | null;
  backBtn: HTMLButtonElement | null;
  countEl: HTMLElement | null;
  previewModeBtn: HTMLButtonElement | null;
  editModeBtn: HTMLButtonElement | null;
  previewEl: HTMLElement | null;
  editorEl: HTMLTextAreaElement | null;
  clearBtn: HTMLButtonElement | null;
  copyBtn: HTMLButtonElement | null;
  exportBtn: HTMLButtonElement | null;
}

export interface CreateChatNoteDraftDrawerDeps {
  els: ChatNoteDraftDrawerElements;
  getDraftTarget: () => VideoNoteDraftTarget | null;
  getTimestampNavDeps: () => TimestampNavDeps;
  getNoteExportTarget?: () => NoteExportTarget;
  onNotice?: (message: string, autoHideMs?: number) => void;
  onOpen?: () => void;
  onClose?: (options: { restoreFocus: boolean; hasDraft: boolean }) => boolean | void;
  surfaceStack?: ChatSurfaceStack;
  surfaceId?: string;
  dispatchExport?: (options?: DispatchNoteExportOptions) => Promise<DispatchNoteExportResult>;
  copyDraft?: typeof copyNoteDraftMarkdown;
  saveDebounceMs?: number;
}

export interface ChatNoteDraftDrawerController {
  isOpen: () => boolean;
  open: (options?: { mode?: NoteDraftDrawerMode }) => Promise<void>;
  close: (options?: { restoreFocus?: boolean }) => Promise<void>;
  toggle: (event?: Event) => void;
  refresh: () => Promise<void>;
  handleVideoContextChanged: () => Promise<void>;
  appendReply: (historyIndex: number, raw: string) => Promise<SaveNoteActionResult>;
  syncExportTarget: (target?: unknown) => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
  flushPendingSave: () => Promise<void>;
  dispose: () => void;
}

function collectPreviewEntries(previewEl: HTMLElement): Array<readonly [string, HTMLElement]> {
  const entries: Array<readonly [string, HTMLElement]> = [];
  const seen = new Map<string, number>();
  const pushElement = (el: HTMLElement): void => {
    const sig = `${el.tagName}:${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)}`;
    const idx = seen.get(sig) ?? 0;
    seen.set(sig, idx + 1);
    entries.push([`${sig}#${idx}`, el]);
  };
  for (const child of Array.from(previewEl.children)) {
    if (!isHtmlElement(child) || child.classList.contains("chat-note-draft-empty")) continue;
    const tag = child.tagName.toUpperCase();
    if (tag === "UL" || tag === "OL") {
      const listItems = Array.from(child.children).filter(
        (li): li is HTMLElement => isHtmlElement(li) && li.tagName.toUpperCase() === "LI"
      );
      if (listItems.length > 0) {
        for (const li of listItems) {
          pushElement(li);
        }
        continue;
      }
    }
    pushElement(child);
  }
  return entries;
}

function mergeFrames(a: readonly NoteKeyframeCandidate[], b: readonly NoteKeyframeCandidate[]): NoteKeyframeCandidate[] {
  const out = [...a];
  for (const f of b) {
    if (!out.some((x) => x.seconds === f.seconds && x.dataUrl === f.dataUrl)) out.push(f);
  }
  return out;
}

function cloneFrames(list: readonly NoteKeyframeCandidate[] | undefined): NoteKeyframeCandidate[] {
  if (!list || list.length === 0) return [];
  return list.map((f) => ({ seconds: f.seconds, dataUrl: f.dataUrl }));
}

export function createChatNoteDraftDrawer(deps: CreateChatNoteDraftDrawerDeps): ChatNoteDraftDrawerController {
  const { els } = deps;
  const speech = els.drawer?.querySelector<HTMLButtonElement>('button[data-speech-action="note"]') ?? null;
  const runExport = deps.dispatchExport ?? dispatchNoteExport;
  const runCopyDraft = deps.copyDraft ?? copyNoteDraftMarkdown;
  const debounceMs = deps.saveDebounceMs ?? 350;

  let mode: NoteDraftDrawerMode = "preview";
  let curKey = "";
  let md = "";
  let dirty = false;
  let dirtyTarget: VideoNoteDraftTarget | null = null;
  let seq = 0;
  let timer: number | null = null;
  let timerWin: Window | null = null;
  let busy = false;
  let busyBtn: HTMLButtonElement | null = null;
  let frames: NoteKeyframeCandidate[] = [];
  const draftFramesByKey = new Map<string, NoteKeyframeCandidate[]>();
  const draftWriteVersions = new Map<string, number>();
  let pendingCloseSave: Promise<void> | null = null;
  let lastRenderedPreviewKey = "";
  const surfaceId = deps.surfaceId ?? "note-draft";
  const countFlow: NumberFlowController | null = els.countEl ? createNumberFlow(els.countEl) : null;
  let modeSegmentedControl: SegmentedControlHandle | null = null;
  let modeSegmentedControlDoc: Document | null = null;
  const modeScrollPositions = new WeakMap<HTMLElement, { top: number; left: number }>();

  const getDraftWriteVersion = (key: string): number => draftWriteVersions.get(key) ?? 0;
  const noteDraftWritten = (key: string): void => {
    if (!key) return;
    draftWriteVersions.set(key, getDraftWriteVersion(key) + 1);
    invalidateReaderUndoAction({ kind: "note-draft", videoKey: key });
  };

  const isOpen = () => Boolean(els.drawer && !els.drawer.hidden);
  const stopTimer = () => {
    if (timer === null) return;
    try { (timerWin ?? window).clearTimeout(timer); } catch {}
    timer = null;
    timerWin = null;
  };

  function isFocusableControl(el: HTMLElement | null | undefined): el is HTMLElement {
    return Boolean(el && el.isConnected && !el.hidden);
  }

  function syncMeta(options?: { immediate?: boolean }): void {
    const n = countVideoNoteDraftChars(md);
    const has = syncNoteDraftHeaderUi(
      {
        triggerBtn: els.triggerBtn,
        triggerBadge: els.triggerBadge,
        moreBtn: els.moreBtn,
        moreNoteDraftBtn: els.moreNoteDraftBtn
      },
      n
    );
    if (countFlow) {
      countFlow.setValue(formatNoteDraftCharCountText(n), {
        ...(options?.immediate || !isOpen() ? { immediate: true } : {}),
        ...(has ? { numericValue: n } : {})
      });
    }
    for (const btn of [els.clearBtn, els.copyBtn, els.exportBtn]) {
      if (!btn) continue;
      const isBusyTrigger = busy && btn === busyBtn;
      btn.disabled = !has || (busy && !isBusyTrigger);
      if (isBusyTrigger) {
        btn.setAttribute("aria-busy", "true");
      } else {
        btn.removeAttribute("aria-busy");
      }
    }
    if (speech) {
      if (!has) stopReadingSpeech(speech);
      speech.disabled = !has;
    }
  }

  function syncExportTarget(target?: unknown): void {
    if (!els.exportBtn) return;
    const v = getNoteExportActionVisual(normalizeNoteExportTarget(target ?? deps.getNoteExportTarget?.() ?? state.settings?.noteExportTarget));
    els.exportBtn.dataset.noteTarget = v.target;
    els.exportBtn.textContent = v.target === "obsidian" ? "存入 Obsidian" : "导出 .md";
    els.exportBtn.title = v.label;
    els.exportBtn.setAttribute("aria-label", v.label);
  }

  function resolveModeGroup(): HTMLElement | null {
    const candidate = els.previewModeBtn?.parentElement ?? els.editModeBtn?.parentElement ?? null;
    return candidate?.classList.contains("chat-note-draft-mode-group") ? candidate : null;
  }

  function resolveModeScope(): HTMLElement | null {
    return els.previewEl?.parentElement ?? els.editorEl?.parentElement ?? els.drawer ?? null;
  }

  function saveModeScrollPosition(el: HTMLElement | null): void {
    if (!el) return;
    modeScrollPositions.set(el, { top: el.scrollTop, left: el.scrollLeft });
  }

  function restoreModeScrollPosition(el: HTMLElement | null): void {
    if (!el) return;
    const saved = modeScrollPositions.get(el);
    if (!saved) return;
    modeScrollPositions.delete(el);
    el.scrollTop = saved.top;
    el.scrollLeft = saved.left;
  }

  function clearModeScrollPositions(): void {
    if (els.previewEl) modeScrollPositions.delete(els.previewEl);
    if (els.editorEl) modeScrollPositions.delete(els.editorEl);
  }

  function cancelPreviewFlipMotion(): void {
    const p = els.previewEl;
    if (!p) return;
    cancelFlipExitGhosts(p);
    cancelFlipAnimations(collectPreviewEntries(p).map(([, el]) => el));
  }

  function cancelModeTransition(): void {
    cancelPanelOverlapTransition(resolveModeScope());
    cleanupClosingPanel(els.previewEl);
    cleanupClosingPanel(els.editorEl);
  }

  function cancelPreviewMotion(): void {
    cancelModeTransition();
    cancelPreviewFlipMotion();
  }

  function mountModeSegmentedControl(): void {
    modeSegmentedControl?.destroy();
    modeSegmentedControl = null;
    modeSegmentedControlDoc = null;
    const modeGroup = resolveModeGroup();
    if (!modeGroup) return;
    modeSegmentedControlDoc = resolveNodeDocument(modeGroup);
    modeSegmentedControl = attachSegmentedControl({
      tablist: modeGroup,
      getTabs: () =>
        [els.previewModeBtn, els.editModeBtn].filter((btn): btn is HTMLButtonElement => Boolean(btn)),
      getActiveIndex: () => (mode === "edit" ? 1 : 0),
      onSelect: (index, { moveFocus }) => {
        const next: NoteDraftDrawerMode = index === 1 ? "edit" : "preview";
        void setMode(next, false);
        if (moveFocus) {
          (next === "edit" ? els.editModeBtn : els.previewModeBtn)?.focus({ preventScroll: true });
        }
      }
    });
  }

  function ensureModeSegmentedControlCurrent(): void {
    const modeGroup = resolveModeGroup();
    if (!modeGroup) return;
    const doc = resolveNodeDocument(modeGroup);
    if (!modeSegmentedControl || modeSegmentedControlDoc !== doc) {
      mountModeSegmentedControl();
    }
  }

  function renderPreview(): void {
    const p = els.previewEl;
    if (!p) return;
    const canAnimate = isOpen() && mode === "preview" && Boolean(curKey) && lastRenderedPreviewKey === curKey;
    const prevEntries = canAnimate ? collectPreviewEntries(p) : [];
    const snapshot = prevEntries.length > 0 ? captureKeyedFlipSnapshot(prevEntries) : null;
    const prevKeys = new Set<string>(prevEntries.map(([key]) => key));
    const trimmed = md.trim();
    if (!trimmed) {
      if (snapshot) {
        const toExit = prevEntries.slice(0, 4);
        for (const [key, oldEl] of toExit) {
          animateFlipExit(oldEl, {
            host: p.parentElement,
            scope: p,
            guardTarget: p,
            rect: snapshot.getRect(key)
          });
        }
        snapshot.cancel();
      }
      p.innerHTML = "";
      const el = resolveNodeDocument(p).createElement("div");
      el.className = "chat-note-draft-empty";
      el.textContent = "暂无笔记草稿";
      p.appendChild(el);
      if (canAnimate && prevEntries.length > 0) {
        animateFlipEnter(el, { spring: "crisp", offsetY: 4, scaleFrom: 0.98 });
      }
      lastRenderedPreviewKey = curKey;
      return;
    }
    pinOpenerRealmWrappers(setInnerHtmlPreservingOpenerRealm(p, renderMarkdownStripped(trimmed, CHAT_MARKDOWN_OPTIONS)));
    hydrateMarkdownContent(p);
    linkifyAssistantTimestamps(p, { ...deps.getTimestampNavDeps(), tooltipContainer: p });
    if (canAnimate) {
      const nextEntries = collectPreviewEntries(p);
      const nextKeys = new Set<string>(nextEntries.map(([key]) => key));
      if (snapshot) {
        const removed = prevEntries.filter(([key]) => !nextKeys.has(key));
        if (removed.length > 0 && removed.length <= 4) {
          for (const [key, oldEl] of removed) {
            animateFlipExit(oldEl, {
              host: p.parentElement,
              scope: p,
              guardTarget: p,
              rect: snapshot.getRect(key)
            });
          }
        }
        snapshot.play(nextEntries, { spring: "crisp", axis: "y" });
      }
      const added = nextEntries.filter(([key]) => !prevKeys.has(key));
      if (added.length > 0 && added.length <= 4) {
        for (const [, el] of added) {
          animateFlipEnter(el, { spring: "crisp", offsetY: -6, scaleFrom: 0.98 });
        }
      }
    }
    lastRenderedPreviewKey = curKey;
  }

  function resolveExitFocusElement(): HTMLElement | null {
    const hasDraft = countVideoNoteDraftChars(md) > 0;
    if (hasDraft && isFocusableControl(els.triggerBtn)) {
      return els.triggerBtn;
    }
    if (isFocusableControl(els.moreBtn)) {
      return els.moreBtn;
    }
    return null;
  }

  function syncMode(options?: { animateIndicator?: boolean }): void {
    const ed = mode === "edit";
    const modeGroup = resolveModeGroup();
    if (modeGroup) {
      modeGroup.setAttribute("data-mode", mode);
      modeGroup.setAttribute("data-segment-count", "2");
      modeGroup.setAttribute("data-active-index", ed ? "1" : "0");
    }
    els.previewModeBtn?.classList.toggle("is-active", !ed);
    els.previewModeBtn?.setAttribute("aria-selected", String(!ed));
    if (els.previewModeBtn) els.previewModeBtn.tabIndex = ed ? -1 : 0;
    els.editModeBtn?.classList.toggle("is-active", ed);
    els.editModeBtn?.setAttribute("aria-selected", String(ed));
    if (els.editModeBtn) els.editModeBtn.tabIndex = ed ? 0 : -1;
    ensureModeSegmentedControlCurrent();
    modeSegmentedControl?.sync({ animate: options?.animateIndicator === true });
    if (els.previewEl) els.previewEl.hidden = ed;
    if (els.editorEl) {
      els.editorEl.hidden = !ed;
      if (ed && els.editorEl.value !== md) els.editorEl.value = md;
    }
    if (!ed) renderPreview();
  }

  async function flushPendingSave(): Promise<void> {
    stopTimer();
    if (!dirty) return;
    const target = dirtyTarget ?? deps.getDraftTarget();
    const text = els.editorEl ? els.editorEl.value : md;
    dirty = false;
    dirtyTarget = null;
    if (!target) return;
    const res = await saveVideoNoteDraft(target, text);
    if (!res.ok) { deps.onNotice?.(res.error || "保存失败", 4000); return; }
    const active = resolveVideoNoteDraftKey(deps.getDraftTarget())?.key;
    if (active && active === resolveVideoNoteDraftKey(target)?.key) { md = res.record?.markdown ?? ""; syncMeta(); }
  }

  async function refresh(): Promise<void> {
    const id = ++seq, target = deps.getDraftTarget(), r = resolveVideoNoteDraftKey(target);
    if (!r) {
      await flushPendingSave();
      curKey = ""; md = ""; frames = [];
      if (els.editorEl && !dirty) els.editorEl.value = "";
      syncMeta();
      if (isOpen()) syncMode();
      return;
    }
    if (curKey && curKey !== r.key) { await flushPendingSave(); frames = []; }
    curKey = r.key;
    frames = cloneFrames(draftFramesByKey.get(r.key));
    const rec = await loadVideoNoteDraft(target);
    if (id !== seq || resolveVideoNoteDraftKey(deps.getDraftTarget())?.key !== r.key) return;
    if (!dirty) { md = rec?.markdown ?? ""; if (els.editorEl) els.editorEl.value = md; }
    syncMeta();
    if (isOpen() && mode === "preview") renderPreview();
  }

  async function open(options?: { mode?: NoteDraftDrawerMode }): Promise<void> {
    const drawer = els.drawer;
    if (!drawer) return;
    deps.onOpen?.();
    await refresh();
    mode = options?.mode ?? (md.trim() ? "preview" : "edit");
    cancelModeTransition();
    syncExportTarget(); syncMeta(); syncMode({ animateIndicator: false });
    if (deps.surfaceStack) {
      deps.surfaceStack.open(surfaceId);
      ensureModeSegmentedControlCurrent();
      modeSegmentedControl?.sync({ animate: false });
      syncReaderUndoCapsuleLayout();
      return;
    }
    drawer.hidden = false;
    syncChatSheetStateAttributes(drawer, surfaceId);
    els.triggerBtn?.setAttribute("aria-expanded", "true");
    els.triggerBtn?.classList.add("is-active");
    ensureModeSegmentedControlCurrent();
    modeSegmentedControl?.sync({ animate: false });
    syncReaderUndoCapsuleLayout();
    (mode === "edit" ? els.editorEl : els.backBtn)?.focus({ preventScroll: true });
  }

  function handleDrawerClosed(restoreFocus: boolean): boolean {
    if (speech) stopReadingSpeech(speech);
    cancelPreviewMotion();
    lastRenderedPreviewKey = "";
    const savePromise = dirty ? flushPendingSave() : null;
    if (savePromise) {
      pendingCloseSave = savePromise;
      void savePromise.finally(() => {
        if (pendingCloseSave === savePromise) {
          pendingCloseSave = null;
        }
      });
    }
    syncMeta();
    syncReaderUndoCapsuleLayout();
    const hasDraft = countVideoNoteDraftChars(md) > 0;
    return deps.onClose?.({ restoreFocus, hasDraft }) === true;
  }

  async function close({ restoreFocus = true }: { restoreFocus?: boolean } = {}): Promise<void> {
    const drawer = els.drawer;
    if (!drawer) return;
    if (deps.surfaceStack) {
      deps.surfaceStack.close(surfaceId, {
        restoreFocus,
        focus: restoreFocus ? "trigger" : "none"
      });
      syncReaderUndoCapsuleLayout();
      if (pendingCloseSave) await pendingCloseSave;
      return;
    }
    const was = !drawer.hidden;
    if (speech) stopReadingSpeech(speech);
    cancelPreviewMotion();
    lastRenderedPreviewKey = "";
    const savePromise = dirty ? flushPendingSave() : null;
    syncMeta();
    drawer.hidden = true;
    syncChatSheetStateAttributes(drawer, null, { onlyIfActiveId: surfaceId });
    els.triggerBtn?.setAttribute("aria-expanded", "false");
    els.triggerBtn?.classList.remove("is-active");
    syncReaderUndoCapsuleLayout();
    if (was) {
      const hasDraft = countVideoNoteDraftChars(md) > 0;
      const handledByCaller = deps.onClose?.({ restoreFocus, hasDraft }) === true;
      if (restoreFocus && !handledByCaller) {
        resolveExitFocusElement()?.focus({ preventScroll: true });
      }
    }
    if (savePromise) await savePromise;
  }

  if (deps.surfaceStack) {
    deps.surfaceStack.register({
      id: surfaceId,
      kind: "sheet",
      element: els.drawer,
      trigger: els.triggerBtn,
      triggerActiveClass: "is-active",
      escPriority: 60,
      sheetTitleSelector: ".chat-note-draft-title",
      dismissOnOutsideClick: false,
      openFocusTarget: () => (mode === "edit" ? els.editorEl : els.backBtn),
      exitFocusTarget: resolveExitFocusElement,
      onClose: ({ restoreFocus = true }) => handleDrawerClosed(restoreFocus)
    });
  }

  async function setMode(next: NoteDraftDrawerMode, focus = false): Promise<void> {
    const prev = mode;
    if (prev === next) {
      if (focus) (next === "edit" ? els.editorEl : els.previewModeBtn)?.focus({ preventScroll: true });
      return;
    }
    const outgoing = prev === "edit" ? els.editorEl : els.previewEl;
    const incoming = next === "edit" ? els.editorEl : els.previewEl;
    if (outgoing && !outgoing.hidden) {
      saveModeScrollPosition(outgoing);
    }
    let savePromise: Promise<void> | null = null;
    if (prev === "edit" && next === "preview" && dirty) {
      if (els.editorEl) {
        md = els.editorEl.value;
      }
      savePromise = flushPendingSave();
    }
    if (next === "edit") {
      cancelPreviewFlipMotion();
      lastRenderedPreviewKey = "";
    }
    const mdBeforeSave = md;
    mode = next;
    syncMode({ animateIndicator: true });
    restoreModeScrollPosition(incoming);
    const scope = resolveModeScope();
    if (scope && isOpen()) {
      runPanelOverlapTransition({
        scope,
        outgoing,
        incoming,
        direction: next === "edit" ? "forward" : "backward"
      });
    } else {
      cancelModeTransition();
    }
    if (focus) (next === "edit" ? els.editorEl : els.previewModeBtn)?.focus({ preventScroll: true });
    if (savePromise) {
      await savePromise;
      if (mode === "preview" && isOpen() && md !== mdBeforeSave) {
        renderPreview();
      }
    }
  }

  async function withBusy(fn: () => Promise<void>, triggerBtn: HTMLButtonElement | null = null): Promise<void> {
    if (busy) return;
    await flushPendingSave();
    if (!md.trim()) return;
    busy = true;
    busyBtn = triggerBtn;
    syncMeta();
    try { await fn(); } finally { busy = false; busyBtn = null; syncMeta(); }
  }

  const toggle = (e?: Event) => { e?.stopPropagation(); void (isOpen() ? close({ restoreFocus: true }) : open()); };

  function readNote(): void {
    if (!speech) return;
    const { editorEl, previewEl } = els;
    if (mode === "edit" && editorEl) {
      const selected = editorEl.value.slice(editorEl.selectionStart, editorEl.selectionEnd).trim();
      const body = resolveNodeDocument(editorEl).createElement("div");
      body.innerHTML = renderMarkdownStripped(selected || editorEl.value, CHAT_MARKDOWN_OPTIONS);
      toggleReadingSpeech(speech, body);
      return;
    }
    if (!previewEl) return;
    const selection = resolveNodeWindow(previewEl).getSelection();
    const selected = selection && previewEl.contains(selection.anchorNode) && previewEl.contains(selection.focusNode)
      ? selection.toString().trim() : "";
    toggleReadingSpeech(speech, selected || previewEl);
  }

  const bindings: Array<[EventTarget | null, string, EventListener]> = [
    [speech, "mousedown", event => event.preventDefault()],
    [speech, "click", readNote],
    [els.triggerBtn, "click", toggle],
    [els.backBtn, "click", () => void close({ restoreFocus: true })],
    [els.previewModeBtn, "click", () => void setMode("preview")],
    [els.editModeBtn, "click", () => void setMode("edit", true)],
    [els.editorEl, "input", () => {
      if (!els.editorEl) return;
      md = els.editorEl.value; syncMeta(); stopTimer();
      dirty = true;
      const t = deps.getDraftTarget();
      dirtyTarget = t ? { ...t } : null;
      const activeKey = resolveVideoNoteDraftKey(t)?.key ?? curKey;
      if (activeKey && md.trim()) {
        noteDraftWritten(activeKey);
      }
      const w = resolveNodeWindow(els.editorEl);
      timerWin = w;
      timer = w.setTimeout(() => { timer = null; timerWin = null; void flushPendingSave(); }, debounceMs);
    }],
    [els.editorEl, "blur", () => void flushPendingSave()],
    [els.clearBtn, "click", () => void (async () => {
      const snapshotMarkdown = (dirty && els.editorEl ? els.editorEl.value : md).trim();
      if (!snapshotMarkdown) return;
      const rawTarget = deps.getDraftTarget();
      const resolved = resolveVideoNoteDraftKey(rawTarget);
      if (!rawTarget || !resolved) return;
      const snapshotTarget: VideoNoteDraftTarget = { ...rawTarget };
      const snapshotKey = resolved.key;
      const snapshotFrames = cloneFrames(frames);
      const versionAtStart = getDraftWriteVersion(snapshotKey);

      stopTimer();
      dirty = false;
      dirtyTarget = null;
      md = "";
      frames = [];
      draftFramesByKey.delete(snapshotKey);
      if (els.editorEl) els.editorEl.value = "";
      syncMeta();
      if (isOpen()) syncMode();
      if (els.clearBtn && resolveNodeDocument(els.clearBtn).activeElement === els.clearBtn) {
        (mode === "edit" ? els.editorEl : els.backBtn)?.focus({ preventScroll: true });
      }

      const cleared = await clearVideoNoteDraft(snapshotTarget);
      if (!cleared) {
        if (resolveVideoNoteDraftKey(deps.getDraftTarget())?.key === snapshotKey && !dirty && !md) {
          md = snapshotMarkdown;
          frames = cloneFrames(snapshotFrames);
          if (snapshotFrames.length > 0) {
            draftFramesByKey.set(snapshotKey, cloneFrames(snapshotFrames));
          }
          if (els.editorEl) els.editorEl.value = md;
          syncMeta();
          if (isOpen()) syncMode();
        }
        deps.onNotice?.("清空笔记草稿失败，请重试", 4000);
        return;
      }
      if (getDraftWriteVersion(snapshotKey) !== versionAtStart) {
        return;
      }
      pushReaderUndoAction({
        label: "已清空笔记草稿",
        kind: "note-draft",
        videoKey: snapshotKey,
        onUndo: async () => {
          const res = await saveVideoNoteDraft(snapshotTarget, snapshotMarkdown);
          if (!res.ok) {
            deps.onNotice?.(res.error || "恢复笔记草稿失败", 4000);
            return;
          }
          if (snapshotFrames.length > 0) {
            const merged = mergeFrames(draftFramesByKey.get(snapshotKey) ?? [], snapshotFrames);
            draftFramesByKey.set(snapshotKey, merged);
          }
          const activeKey = resolveVideoNoteDraftKey(deps.getDraftTarget())?.key;
          if (activeKey && activeKey === snapshotKey) {
            curKey = snapshotKey;
            frames = cloneFrames(draftFramesByKey.get(snapshotKey));
            const restoredMd = res.record?.markdown ?? snapshotMarkdown;
            if (md !== restoredMd) {
              md = restoredMd;
              if (els.editorEl) els.editorEl.value = md;
              syncMeta();
              if (isOpen() && mode === "preview") renderPreview();
            }
          }
        }
      });
    })()],
    [els.copyBtn, "click", () => void withBusy(async () => {
      const target = deps.getDraftTarget();
      const resolvedTarget = resolveVideoNoteDraftKey(target);
      const pageUrl = typeof target?.url === "string" ? target.url.trim() : "";
      const copied = await runCopyDraft({
        markdown: md.trim(),
        ...(resolvedTarget?.site ? { site: resolvedTarget.site } : {}),
        ...(resolvedTarget?.bvid ? { bvid: resolvedTarget.bvid } : {}),
        ...(pageUrl ? { pageUrl } : {})
      });
      deps.onNotice?.(copied ? "已复制笔记" : "复制失败", 3000);
    }, els.copyBtn)],
    [els.exportBtn, "click", () => void withBusy(async () => {
      try {
        const merged = mergeFrames(frames, getLatestCapturedFrames());
        const res = await runExport({ aiNoteMarkdown: md.trim(), useActiveSessionNote: false, ...(merged.length ? { capturedFrames: merged } : {}) });
        if (!res.ok) { deps.onNotice?.(res.error || "导出失败", 4000); return; }
        deps.onNotice?.(res.target === "obsidian" ? "已唤起 Obsidian" : res.fileName ? `已导出：${res.fileName}` : "已导出笔记", 3000);
      } catch (e) { deps.onNotice?.(`导出失败：${getErrorMessage(e)}`, 4000); }
    }, els.exportBtn)]
  ];

  for (const [el, ev, fn] of bindings) el?.addEventListener(ev, fn);
  mountModeSegmentedControl();
  syncExportTarget(); syncMeta();

  const stopHostWatch = onActiveHostChange(() => {
    cancelPreviewMotion();
    countFlow?.cancel();
    mountModeSegmentedControl();
  });

  const unsub = subscribeVideoNoteDraftChange((ev) => {
    if (ev.record && ev.record.markdown.trim()) {
      noteDraftWritten(ev.key);
    }
    const a = resolveVideoNoteDraftKey(deps.getDraftTarget());
    if (!a || a.key !== ev.key || dirty) return;
    curKey = a.key; md = ev.record?.markdown ?? "";
    if (els.editorEl) els.editorEl.value = md;
    syncMeta();
    if (isOpen() && mode === "preview") renderPreview();
  });

  return {
    isOpen,
    open,
    close,
    toggle,
    refresh,
    handleVideoContextChanged: async () => { cancelPreviewMotion(); clearModeScrollPositions(); lastRenderedPreviewKey = ""; await flushPendingSave(); frames = []; if (isOpen()) await close({ restoreFocus: false }); await refresh(); },
    appendReply: async (historyIndex, raw) => {
      await flushPendingSave();
      const target = deps.getDraftTarget();
      if (!target) return { ok: false, error: "缺少视频上下文" };
      const resolved = resolveVideoNoteDraftKey(target);
      if (resolved && String(raw || "").trim()) {
        noteDraftWritten(resolved.key);
      }
      const idxF = getCapturedFramesForHistoryIndex(historyIndex);
      frames = mergeFrames(frames, idxF.length ? idxF : getCapturedFramesForMessage(chatSessionState.chatHistory[historyIndex]));
      if (resolved && frames.length > 0) {
        draftFramesByKey.set(resolved.key, cloneFrames(frames));
      }
      const res = await appendToVideoNoteDraft(target, raw);
      if (!res.ok) return { ok: false, error: res.error || "追加失败" };
      md = res.record?.markdown ?? "";
      if (els.editorEl && !dirty) els.editorEl.value = md;
      syncMeta();
      if (isOpen() && mode === "preview") renderPreview();
      return { ok: true, label: "已追加至笔记" };
    },
    syncExportTarget,
    handleEscapeKey: (e) => { if (e.key !== "Escape" || !isOpen()) return false; e.preventDefault(); void close({ restoreFocus: true }); return true; },
    flushPendingSave,
    dispose: () => { stopHostWatch(); cancelPreviewMotion(); clearModeScrollPositions(); modeSegmentedControl?.destroy(); modeSegmentedControl = null; modeSegmentedControlDoc = null; countFlow?.destroy(); lastRenderedPreviewKey = ""; draftFramesByKey.clear(); draftWriteVersions.clear(); stopTimer(); unsub(); for (const [el, ev, fn] of bindings) el?.removeEventListener(ev, fn); }
  };
}
