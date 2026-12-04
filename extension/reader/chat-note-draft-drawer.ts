import type { NoteExportTarget } from "../core/defaults.js";
import { state } from "../core/state.js";
import { normalizeNoteExportTarget } from "../core/validators.js";
import {
  copyCurrentVideoNote,
  dispatchNoteExport,
  type DispatchNoteExportOptions,
  type DispatchNoteExportResult
} from "../notes/export-actions.js";
import {
  appendToVideoNoteDraft,
  clearVideoNoteDraft,
  countVideoNoteDraftChars,
  loadVideoNoteDraft,
  resolveVideoNoteDraftKey,
  saveVideoNoteDraft,
  subscribeVideoNoteDraftChange,
  type VideoNoteDraftTarget
} from "../notes/note-draft-store.js";
import {
  getCapturedFramesForHistoryIndex,
  getCapturedFramesForMessage,
  getLatestCapturedFrames,
  type NoteKeyframeCandidate
} from "../notes/turn-frame-cache.js";
import { chatSessionState } from "../chat/chat-state.js";
import type { SaveNoteActionResult } from "../chat/render/message-actions.js";
import { CHAT_MARKDOWN_OPTIONS } from "../chat/render/token-stream.js";
import {
  isElementNode,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow,
  setInnerHtmlPreservingOpenerRealm
} from "../shared/cross-doc.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { confirmDialog, type ConfirmDialogOptions } from "../ui/confirm-dialog.js";
import { hydrateMarkdownContent, renderMarkdownStripped } from "../ui/markdown.js";
import {
  animateNavFadeIn,
  cancelNavTransition,
  NAV_ENTER_EASING,
  runHorizontalLayerTransition,
  supportsWebAnimations
} from "../ui/nav-motion.js";
import { getNoteExportActionVisual } from "../ui/note-export-visual.js";
import { linkifyAssistantTimestamps, type TimestampNavDeps } from "../ui/timestamp-nav.js";
import { pinOpenerRealmWrappers } from "./detached-window.js";
import { syncNoteDraftHeaderUi } from "./note-draft-header-ui.js";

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
  confirm?: (options: ConfirmDialogOptions) => Promise<boolean>;
  dispatchExport?: (options?: DispatchNoteExportOptions) => Promise<DispatchNoteExportResult>;
  copyNote?: typeof copyCurrentVideoNote;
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

function mergeFrames(a: readonly NoteKeyframeCandidate[], b: readonly NoteKeyframeCandidate[]): NoteKeyframeCandidate[] {
  const out = [...a];
  for (const f of b) {
    if (!out.some((x) => x.seconds === f.seconds && x.dataUrl === f.dataUrl)) out.push(f);
  }
  return out;
}

export function createChatNoteDraftDrawer(deps: CreateChatNoteDraftDrawerDeps): ChatNoteDraftDrawerController {
  const { els } = deps;
  const confirmPrompt = deps.confirm ?? confirmDialog;
  const runExport = deps.dispatchExport ?? dispatchNoteExport;
  const runCopy = deps.copyNote ?? copyCurrentVideoNote;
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
  let frames: NoteKeyframeCandidate[] = [];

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

  function syncMeta(): void {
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
    if (els.countEl) els.countEl.textContent = has ? `${n} 字` : "空";
    const dis = !has || busy;
    for (const btn of [els.clearBtn, els.copyBtn, els.exportBtn]) if (btn) btn.disabled = dis;
  }

  function syncExportTarget(target?: unknown): void {
    if (!els.exportBtn) return;
    const v = getNoteExportActionVisual(normalizeNoteExportTarget(target ?? deps.getNoteExportTarget?.() ?? state.settings?.noteExportTarget));
    els.exportBtn.dataset.noteTarget = v.target;
    els.exportBtn.textContent = v.target === "obsidian" ? "存入 Obsidian" : "导出 .md";
    els.exportBtn.title = v.label;
    els.exportBtn.setAttribute("aria-label", v.label);
  }

  function renderPreview(): void {
    const p = els.previewEl;
    if (!p) return;
    const trimmed = md.trim();
    if (!trimmed) {
      p.innerHTML = "";
      const el = resolveNodeDocument(p).createElement("div");
      el.className = "chat-note-draft-empty";
      el.textContent = "暂无笔记草稿";
      p.appendChild(el);
      return;
    }
    pinOpenerRealmWrappers(setInnerHtmlPreservingOpenerRealm(p, renderMarkdownStripped(trimmed, CHAT_MARKDOWN_OPTIONS)));
    hydrateMarkdownContent(p);
    linkifyAssistantTimestamps(p, deps.getTimestampNavDeps());
  }

  let activeModeAnim: Animation | null = null;

  function collectVisibleChatSiblings(drawer: HTMLElement): HTMLElement[] {
    const parent = drawer.parentElement;
    if (!parent) return [];
    const result: HTMLElement[] = [];
    for (const child of Array.from(parent.children)) {
      if (
        isElementNode(child) &&
        child !== drawer &&
        !(child as HTMLElement).hidden &&
        !child.classList.contains("chat-history-popover")
      ) {
        result.push(child as HTMLElement);
      }
    }
    return result;
  }

  function clearDrawerClosingState(drawer: HTMLElement): void {
    drawer.removeAttribute("data-biliscript-closing");
    drawer.inert = false;
  }

  function animateModePanel(panel: HTMLElement | null, direction: "forward" | "backward"): void {
    try {
      activeModeAnim?.cancel();
    } catch {}
    activeModeAnim = null;
    if (!panel || !supportsWebAnimations(panel)) return;
    if (prefersActiveReducedMotion(panel)) {
      activeModeAnim = animateNavFadeIn(panel, 120);
      return;
    }
    const fromX = direction === "forward" ? 8 : -8;
    try {
      activeModeAnim = panel.animate(
        [
          { opacity: 0, transform: `translateX(${fromX}px)` },
          { opacity: 1, transform: "translateX(0)" }
        ],
        { duration: 150, easing: NAV_ENTER_EASING }
      );
    } catch {
      activeModeAnim = null;
    }
  }

  function syncMode(): void {
    const ed = mode === "edit";
    const modeGroup = els.previewModeBtn?.parentElement ?? els.editModeBtn?.parentElement ?? null;
    if (modeGroup?.classList.contains("chat-note-draft-mode-group")) {
      modeGroup.setAttribute("data-mode", mode);
    }
    els.previewModeBtn?.classList.toggle("is-active", !ed);
    els.previewModeBtn?.setAttribute("aria-selected", String(!ed));
    els.editModeBtn?.classList.toggle("is-active", ed);
    els.editModeBtn?.setAttribute("aria-selected", String(ed));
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
    const rec = await loadVideoNoteDraft(target);
    if (id !== seq || resolveVideoNoteDraftKey(deps.getDraftTarget())?.key !== r.key) return;
    if (!dirty) { md = rec?.markdown ?? ""; if (els.editorEl) els.editorEl.value = md; }
    syncMeta();
    if (isOpen() && mode === "preview") renderPreview();
  }

  async function open(options?: { mode?: NoteDraftDrawerMode }): Promise<void> {
    const drawer = els.drawer;
    if (!drawer) return;
    const wasOpen = !drawer.hidden;
    deps.onOpen?.();
    await refresh();
    mode = options?.mode ?? (md.trim() ? "preview" : "edit");
    const scope = drawer.parentElement;
    if (scope) cancelNavTransition(scope);
    clearDrawerClosingState(drawer);
    drawer.hidden = false;
    els.triggerBtn?.setAttribute("aria-expanded", "true");
    els.triggerBtn?.classList.add("is-active");
    syncExportTarget(); syncMeta(); syncMode();
    if (!wasOpen && scope && supportsWebAnimations(drawer)) {
      runHorizontalLayerTransition({
        scope,
        direction: "forward",
        incoming: [{ el: drawer, distancePx: 20 }],
        title: drawer.querySelector<HTMLElement>(".chat-note-draft-title"),
        durationEnterMs: 200,
        durationExitMs: 110,
        enterDelayMs: 0
      });
    }
    (mode === "edit" ? els.editorEl : els.backBtn)?.focus({ preventScroll: true });
  }

  async function close({ restoreFocus = true }: { restoreFocus?: boolean } = {}): Promise<void> {
    const drawer = els.drawer;
    if (!drawer) return;
    const was = !drawer.hidden;
    const savePromise = dirty ? flushPendingSave() : null;
    syncMeta();
    const scope = drawer.parentElement;
    if (scope) cancelNavTransition(scope);
    clearDrawerClosingState(drawer);
    drawer.hidden = true;
    els.triggerBtn?.setAttribute("aria-expanded", "false");
    els.triggerBtn?.classList.remove("is-active");
    if (was && scope && supportsWebAnimations(drawer)) {
      drawer.setAttribute("data-biliscript-closing", "1");
      drawer.inert = true;
      const incomingSiblings = collectVisibleChatSiblings(drawer);
      runHorizontalLayerTransition({
        scope,
        direction: "backward",
        outgoing: [{ el: drawer, distancePx: 20 }],
        incoming: incomingSiblings.map((el) => ({ el, distancePx: 14 })),
        durationEnterMs: 190,
        durationExitMs: 110,
        enterDelayMs: 20,
        onExitDone: () => clearDrawerClosingState(drawer)
      });
    }
    if (was) {
      const hasDraft = countVideoNoteDraftChars(md) > 0;
      const handledByCaller = deps.onClose?.({ restoreFocus, hasDraft }) === true;
      if (restoreFocus && !handledByCaller) {
        if (hasDraft && isFocusableControl(els.triggerBtn)) {
          els.triggerBtn.focus({ preventScroll: true });
        } else if (isFocusableControl(els.moreBtn)) {
          els.moreBtn.focus({ preventScroll: true });
        }
      }
    }
    if (savePromise) await savePromise;
  }

  async function setMode(next: NoteDraftDrawerMode, focus = false): Promise<void> {
    const prev = mode;
    if (mode === "edit" && next === "preview") await flushPendingSave();
    mode = next;
    syncMode();
    if (prev !== next) {
      animateModePanel(
        next === "edit" ? els.editorEl : els.previewEl,
        next === "edit" ? "forward" : "backward"
      );
    }
    if (focus) (next === "edit" ? els.editorEl : els.previewModeBtn)?.focus({ preventScroll: true });
  }

  async function withBusy(fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    await flushPendingSave();
    if (!md.trim()) return;
    busy = true; syncMeta();
    try { await fn(); } finally { busy = false; syncMeta(); }
  }

  const toggle = (e?: Event) => { e?.stopPropagation(); void (isOpen() ? close({ restoreFocus: true }) : open()); };

  const bindings: Array<[EventTarget | null, string, EventListener]> = [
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
      const w = resolveNodeWindow(els.editorEl);
      timerWin = w;
      timer = w.setTimeout(() => { timer = null; timerWin = null; void flushPendingSave(); }, debounceMs);
    }],
    [els.editorEl, "blur", () => void flushPendingSave()],
    [els.clearBtn, "click", () => void (async () => {
      if (!md.trim()) return;
      if (!(await confirmPrompt({ title: "清空笔记草稿", message: "清空后不可撤销，是否继续？", confirmText: "清空", danger: true }))) return;
      stopTimer(); dirty = false; dirtyTarget = null;
      await clearVideoNoteDraft(deps.getDraftTarget());
      md = ""; frames = [];
      if (els.editorEl) els.editorEl.value = "";
      syncMeta();
      if (isOpen()) syncMode();
    })()],
    [els.copyBtn, "click", () => void withBusy(async () => {
      deps.onNotice?.((await runCopy({ aiNoteMarkdown: md.trim(), useActiveSessionNote: false, linkifyTimestamps: true })) ? "已复制笔记" : "复制失败", 3000);
    })],
    [els.exportBtn, "click", () => void withBusy(async () => {
      try {
        const merged = mergeFrames(frames, getLatestCapturedFrames());
        const res = await runExport({ aiNoteMarkdown: md.trim(), useActiveSessionNote: false, ...(merged.length ? { capturedFrames: merged } : {}) });
        if (!res.ok) { deps.onNotice?.(res.error || "导出失败", 4000); return; }
        deps.onNotice?.(res.target === "obsidian" ? "已唤起 Obsidian" : res.fileName ? `已导出：${res.fileName}` : "已导出笔记", 3000);
      } catch (e) { deps.onNotice?.(`导出失败：${getErrorMessage(e)}`, 4000); }
    })]
  ];

  for (const [el, ev, fn] of bindings) el?.addEventListener(ev, fn);
  syncExportTarget(); syncMeta();

  const unsub = subscribeVideoNoteDraftChange((ev) => {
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
    handleVideoContextChanged: async () => { await flushPendingSave(); frames = []; if (isOpen()) await close({ restoreFocus: false }); await refresh(); },
    appendReply: async (historyIndex, raw) => {
      await flushPendingSave();
      const target = deps.getDraftTarget();
      if (!target) return { ok: false, error: "缺少视频上下文" };
      const idxF = getCapturedFramesForHistoryIndex(historyIndex);
      frames = mergeFrames(frames, idxF.length ? idxF : getCapturedFramesForMessage(chatSessionState.chatHistory[historyIndex]));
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
    dispose: () => { stopTimer(); unsub(); for (const [el, ev, fn] of bindings) el?.removeEventListener(ev, fn); }
  };
}
