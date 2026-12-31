import { state } from "../state/page-state.js";
import type { QuizAnswer, QuizProgress } from "@biliscript/core/ai/quiz-progress";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import { showPanelToast } from "./panel-toast.js";
import { renderNativeDiagram, type NativeDiagramViewState } from "./native-diagram.js";
import { renderNativeUiWidget, type NativeUiInteractionState } from "./native-ui.js";
import {
  widgetHost,
  type VideoPlayerController,
  type VideoPlayerRangeSessionState,
  type VideoRangeSegment
} from "./widget-player.js";
import {
  getActiveReaderWindow,
  isReaderDetached,
  onActiveHostChange
} from "../shared/active-host.js";
import {
  isElementNode,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow,
  setInnerHtmlPreservingOpenerRealm
} from "../shared/cross-doc.js";
import { formatPlayerClock, formatPlayerRangeLabel } from "@biliscript/core/shared/video-player-control";
import { renderUiIcon } from "./icon-registry.js";
import {
  NATIVE_WIDGET_BLOCK_ATTR,
  NATIVE_WIDGET_BLOCK_SELECTOR,
  NATIVE_WIDGET_KIND_ATTR,
  NATIVE_WIDGET_SOURCE_SELECTOR,
  NATIVE_WIDGET_STREAM_SRC_ATTR
} from "./markdown-block-constants.js";
import {
  buildAnkiExport,
  nativeWidgetKindForFence,
  parseNativeWidgetBlock,
  type NativeCardsData,
  type NativeClipsData,
  type NativeQuizData,
  type NativeQuizQuestion,
  type NativeWidgetKind
} from "@biliscript/core/ai/native-widget-schema";

const PLAY_ICON = renderUiIcon("play", { size: 13 });
const STOP_ICON = renderUiIcon("stop", { size: 13 });
const LOOP_ICON = renderUiIcon("reset", { size: 13 });
const DOWNLOAD_ICON = renderUiIcon("download", { size: 13 });
const CHECK_ICON = renderUiIcon("check", { size: 13 });
const PREV_ICON = renderUiIcon("chevronLeft", { size: 14 });
const NEXT_ICON = renderUiIcon("chevronRight", { size: 14 });

const OPTION_LETTERS = "ABCDEFGH";
const EXPORT_FEEDBACK_MS = 1600;
const LOOP_MATCH_EPSILON = 0.25;

let nextWidgetInstanceId = 0;

interface ActiveWidgetEntry {
  block: Element;
  dispose: () => void;
}

const activeEntries = new Set<ActiveWidgetEntry>();
const blockDisposers = new WeakMap<Element, () => void>();
const streamSignatures = new WeakMap<Element, string>();

type WidgetInteractionState =
  | { kind: "quiz"; items: Record<string, QuizAnswer> }
  | { kind: "cards"; currentIndex: number; flippedByKey: Record<string, boolean> }
  | { kind: "clips"; widgetId: string }
  | ({ kind: "chart" } & NativeDiagramViewState)
  | ({ kind: "flow" } & NativeDiagramViewState)
  | NativeUiInteractionState;

const streamScopeTokens = new WeakMap<Element, object>();
const streamPairRoots = new WeakMap<object, { stableEl: Element; tailEl: Element }>();
const scopeInteractionStates = new WeakMap<object, Map<string, WidgetInteractionState>>();
const quizWriters = new WeakMap<object, (card: string, answer: QuizAnswer | null) => void>();
const pendingQuizWrites = new Map<string, Promise<void>>();

export async function readQuizProgress(id: string): Promise<QuizProgress[]> {
  await pendingQuizWrites.get(id);
  return widgetHost?.quizProgress?.getQuizProgress(id) ?? [];
}

export function bindQuizProgress(
  node: Element, id: string, messageId: string,
  source: { replay: readonly QuizProgress[] } | { committed: Promise<void> }
): void {
  const store = widgetHost?.quizProgress;
  if (!store || !id) return;
  const table = scopeInteractionStates.get(node) ?? new Map<string, WidgetInteractionState>();
  scopeInteractionStates.set(node, table);
  const committed = "committed" in source ? source.committed : undefined;
  const save = (card: string, answer: QuizAnswer | null): void => {
    const pending = Promise.all([pendingQuizWrites.get(id), committed])
      .then(() => store.patchQuizProgress(id, { messageId, card, answer }))
      .catch(() => showPanelToast("自测进度未保存，请检查本机存储空间后重试。"))
      .finally(() => {
        if (pendingQuizWrites.get(id) === pending) pendingQuizWrites.delete(id);
      });
    pendingQuizWrites.set(id, pending);
  };
  quizWriters.set(node, save);
  if ("replay" in source) {
    for (const row of source.replay) {
      if (row.messageId !== messageId) continue;
      const state = table.get(row.card) ?? { kind: "quiz", items: {} };
      if (state.kind !== "quiz") continue;
      state.items[row.answer.question] = row.answer;
      table.set(row.card, state);
    }
    return;
  }
  for (const [card, state] of table) {
    if (state.kind === "quiz") {
      for (const answer of Object.values(state.items)) save(card, answer);
    }
  }
}

export function registerNativeWidgetStreamPair(stableEl: Element, tailEl: Element): void {
  const token = streamScopeTokens.get(stableEl) ?? streamScopeTokens.get(tailEl) ?? {};
  streamScopeTokens.set(stableEl, token);
  streamScopeTokens.set(tailEl, token);
  streamPairRoots.set(token, { stableEl, tailEl });
}

function resolveScopeForBlock(block: Element): { token: object; roots: Element[] } | null {
  const msg = block.closest(".chat-msg-assistant");
  if (msg) {
    return { token: msg, roots: [msg] };
  }
  let cursor: Element | null = block;
  while (cursor) {
    const token = streamScopeTokens.get(cursor);
    if (token) {
      const pair = streamPairRoots.get(token);
      return { token, roots: pair ? [pair.stableEl, pair.tailEl] : [cursor] };
    }
    cursor = cursor.parentElement;
  }
  return null;
}

function resolveInteractionStateKey(block: Element, kind: NativeWidgetKind): { token: object; key: string } {
  const scope = resolveScopeForBlock(block);
  if (!scope) {
    return { token: block, key: `${kind}:0` };
  }
  let index = 0;
  let matched = false;
  for (const root of scope.roots) {
    const blocks = root.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR);
    for (const candidate of blocks) {
      if (candidate === block) {
        matched = true;
        break;
      }
      if (readKind(candidate) === kind) {
        index += 1;
      }
    }
    if (matched) break;
  }
  return { token: scope.token, key: `${kind}:${index}` };
}

function readInteractionState(block: Element, kind: NativeWidgetKind): WidgetInteractionState | undefined {
  const { token, key } = resolveInteractionStateKey(block, kind);
  const existing = scopeInteractionStates.get(token)?.get(key);
  return existing && existing.kind === kind ? existing : undefined;
}

function saveInteractionState(block: Element, state: WidgetInteractionState): void {
  const { token, key } = resolveInteractionStateKey(block, state.kind);
  let table = scopeInteractionStates.get(token);
  if (!table) {
    table = new Map();
    scopeInteractionStates.set(token, table);
  }
  table.set(key, state);
}

export function clearNativeWidgetInteractionState(scope: Element): () => void {
  const snapshot = scopeInteractionStates.get(scope);
  const writer = quizWriters.get(scope);
  quizWriters.delete(scope);
  scopeInteractionStates.delete(scope);
  return () => {
    if (writer) quizWriters.set(scope, writer);
    if (snapshot) {
      scopeInteractionStates.set(scope, snapshot);
    } else {
      scopeInteractionStates.delete(scope);
    }
  };
}

function getOutOfRangeLimit(seconds: number): number | null {
  const limit = widgetHost?.getDiagramSeekLimit?.();
  return typeof limit === "number" && Number.isFinite(limit) && limit > 0 && seconds > limit
    ? limit
    : null;
}

function applyTimestampRangeGuard(btn: HTMLButtonElement, seconds: number): boolean {
  const limit = getOutOfRangeLimit(seconds);
  if (limit === null) {
    btn.disabled = false;
    btn.classList.remove("is-out-of-range");
    btn.removeAttribute("title");
    return false;
  }
  const limitClock = formatPlayerClock(limit);
  btn.disabled = true;
  btn.classList.add("is-out-of-range");
  btn.title = `超出当前视频时长（${limitClock}）`;
  btn.setAttribute("aria-label", `${formatPlayerClock(seconds)}（超出当前视频时长 ${limitClock}）`);
  return true;
}

function disposeWidgetBlock(block: Element): void {
  blockDisposers.get(block)?.();
}

function registerWidgetDisposer(block: Element, dispose: () => void): void {
  disposeWidgetBlock(block);
  const entry: ActiveWidgetEntry = {
    block,
    dispose: () => {
      activeEntries.delete(entry);
      if (blockDisposers.get(block) === entry.dispose) {
        blockDisposers.delete(block);
      }
      dispose();
    }
  };
  blockDisposers.set(block, entry.dispose);
  activeEntries.add(entry);
}

export function cleanupDisconnectedNativeWidgets(): void {
  for (const entry of [...activeEntries]) {
    if (!entry.block.isConnected) {
      entry.dispose();
    }
  }
}

export function getActiveNativeWidgetDisposerCountForTests(): number {
  return activeEntries.size;
}

export function resetNativeWidgetsForTests(): void {
  for (const entry of [...activeEntries]) {
    entry.dispose();
  }
  activeEntries.clear();
  nextWidgetInstanceId = 0;
}

onActiveHostChange(() => {
  cleanupDisconnectedNativeWidgets();
});

function createIconSpan(doc: Document, svgHtml: string, className = "biliscript-nw-icon"): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  setInnerHtmlPreservingOpenerRealm(span, svgHtml);
  return span;
}

function setAlertText(alertEl: HTMLElement, message: string): void {
  alertEl.textContent = message;
  alertEl.hidden = !message;
}

async function seekAndPlayVideo(seconds: number): Promise<string | null> {
  const controller = widgetHost?.getController?.() ?? null;
  if (controller) {
    const res = await controller.executeCommand({ action: "seek", time: seconds });
    if (!res.ok) {
      return res.error;
    }
    if (state.settings.timestampSeekAutoPlay !== false && res.state.paused) {
      await controller.executeCommand({ action: "play" });
    }
    if (isReaderDetached()) {
      getActiveReaderWindow().focus?.();
    }
    return null;
  }
  const sought = await widgetHost?.seek?.(seconds);
  return !sought ? "当前页面没有找到可联动的视频播放器。" : null;
}

function triggerCrossDocTsvDownload(triggerEl: Element, tsvContent: string, filename: string): void {
  const doc = resolveNodeDocument(triggerEl);
  const win = resolveNodeWindow(triggerEl) as Window & {
    Blob?: typeof Blob;
    URL?: typeof URL;
  };
  const BlobCtor = win?.Blob ?? Blob;
  const urlApi = win?.URL && typeof win.URL.createObjectURL === "function" ? win.URL : URL;
  const blob = new BlobCtor([tsvContent], { type: "text/tab-separated-values;charset=utf-8" });
  const url = urlApi.createObjectURL(blob);
  const anchor = doc.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  (doc.body ?? doc.documentElement)?.appendChild(anchor);
  try {
    anchor.click();
    anchor.remove();
  } finally {
    try {
      urlApi.revokeObjectURL(url);
    } catch {
    }
  }
}

function renderClipsWidget(block: Element, data: NativeClipsData): void {
  const doc = resolveNodeDocument(block);
  const existing = readInteractionState(block, "clips");
  const saved = existing?.kind === "clips"
    ? existing
    : { kind: "clips" as const, widgetId: `nw-clips-${++nextWidgetInstanceId}` };
  saveInteractionState(block, saved);
  const widgetId = saved.widgetId;
  const stage = doc.createElement("section");
  stage.className = "biliscript-nw-stage biliscript-nw-clips";
  stage.setAttribute("aria-label", data.title || "精华看点连播单");

  const header = doc.createElement("div");
  header.className = "biliscript-nw-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "biliscript-nw-title-wrap";

  const titleEl = doc.createElement("span");
  titleEl.className = "biliscript-nw-title";
  titleEl.textContent = data.title || "精华看点";

  const metaEl = doc.createElement("span");
  metaEl.className = "biliscript-nw-meta";
  metaEl.textContent = `${data.clips.length} 段`;

  titleWrap.append(titleEl, metaEl);

  const actions = doc.createElement("div");
  actions.className = "biliscript-nw-actions";

  const playAllBtn = doc.createElement("button");
  playAllBtn.type = "button";
  playAllBtn.className = "biliscript-nw-btn biliscript-nw-btn-primary biliscript-nw-clips-play-all";
  playAllBtn.append(createIconSpan(doc, PLAY_ICON));
  const playAllLabel = doc.createElement("span");
  playAllLabel.textContent = "连播全部";
  playAllBtn.append(playAllLabel);

  const pauseResumeBtn = doc.createElement("button");
  pauseResumeBtn.type = "button";
  pauseResumeBtn.className = "biliscript-nw-btn biliscript-nw-clips-pause";
  pauseResumeBtn.hidden = true;
  pauseResumeBtn.textContent = "暂停";

  const exitBtn = doc.createElement("button");
  exitBtn.type = "button";
  exitBtn.className = "biliscript-nw-btn biliscript-nw-clips-exit";
  exitBtn.hidden = true;
  exitBtn.append(createIconSpan(doc, STOP_ICON));
  const exitLabel = doc.createElement("span");
  exitLabel.textContent = "退出连播";
  exitBtn.append(exitLabel);

  actions.append(playAllBtn, pauseResumeBtn, exitBtn);
  header.append(titleWrap);
  if (widgetHost?.getController) header.append(actions);
  stage.appendChild(header);

  const progressBar = doc.createElement("div");
  progressBar.className = "biliscript-nw-clips-progress";
  progressBar.setAttribute("role", "status");
  progressBar.setAttribute("aria-live", "polite");
  progressBar.hidden = true;
  stage.appendChild(progressBar);

  if (data.highlight) {
    const highlightEl = doc.createElement("p");
    highlightEl.className = "biliscript-nw-clips-highlight";
    highlightEl.textContent = data.highlight;
    stage.appendChild(highlightEl);
  }

  const alertEl = doc.createElement("div");
  alertEl.className = "biliscript-nw-alert";
  alertEl.setAttribute("role", "alert");
  alertEl.hidden = true;
  stage.appendChild(alertEl);

  const list = doc.createElement("ol");
  list.className = "biliscript-nw-clip-list";

  const segments: VideoRangeSegment[] = data.clips.map((clip, index) => ({
    id: `${widgetId}:${index}`,
    from: clip.from,
    to: clip.to,
    label: clip.title
  }));

  const rowRefs: Array<{
    item: HTMLLIElement;
    playBtn: HTMLButtonElement;
    loopBtn: HTMLButtonElement;
    loopLabel: HTMLSpanElement;
    from: number;
    to: number;
  }> = [];

  let boundController: VideoPlayerController | null = null;
  let unsubscribeController: (() => void) | null = null;
  let ownedSequenceActive = false;
  let currentPaused = false;

  const isOwnedSequence = (rangeState: VideoPlayerRangeSessionState): boolean =>
    rangeState.mode === "sequence" &&
    Boolean(rangeState.segments[0]?.id?.startsWith(`${widgetId}:`));

  const applyRangeState = (rangeState: VideoPlayerRangeSessionState): void => {
    const owned = isOwnedSequence(rangeState);
    ownedSequenceActive = owned;
    currentPaused = owned && rangeState.mode === "sequence" ? rangeState.paused : false;

    playAllBtn.hidden = owned;
    pauseResumeBtn.hidden = !owned;
    exitBtn.hidden = !owned;

    if (owned && rangeState.mode === "sequence") {
      const idx = rangeState.activeIndex;
      const total = rangeState.segments.length;
      pauseResumeBtn.textContent = rangeState.paused ? "继续" : "暂停";
      pauseResumeBtn.setAttribute("aria-label", rangeState.paused ? "继续连播" : "暂停连播");
      progressBar.textContent = rangeState.paused
        ? `已暂停 ${idx + 1}/${total} · ${rangeState.rangeLabel}${rangeState.label ? ` · ${rangeState.label}` : ""}`
        : `连播中 ${idx + 1}/${total} · ${rangeState.rangeLabel}${rangeState.label ? ` · ${rangeState.label}` : ""}`;
      progressBar.hidden = false;
    } else {
      progressBar.hidden = true;
      progressBar.textContent = "";
    }

    rowRefs.forEach((row, index) => {
      const isSeqActive = owned && rangeState.mode === "sequence" && rangeState.activeIndex === index;
      const isAbLooping =
        rangeState.mode === "ab-loop" &&
        Math.abs(rangeState.from - row.from) <= LOOP_MATCH_EPSILON &&
        Math.abs(rangeState.to - row.to) <= LOOP_MATCH_EPSILON;
      row.item.classList.toggle("is-active", isSeqActive || isAbLooping);
      if (isSeqActive) {
        row.item.setAttribute("aria-current", "true");
      } else {
        row.item.removeAttribute("aria-current");
      }
      row.loopBtn.classList.toggle("is-looping", isAbLooping);
      row.loopBtn.setAttribute("aria-pressed", isAbLooping ? "true" : "false");
      row.loopLabel.textContent = isAbLooping ? "循环中" : "循环";
    });
  };

  const detachSubscription = (): void => {
    const unsub = unsubscribeController;
    unsubscribeController = null;
    boundController = null;
    unsub?.();
  };

  const ensureSubscription = (): VideoPlayerController | null => {
    const latest = widgetHost?.getController?.() ?? null;
    if (latest !== boundController) {
      disposeWidgetBlock(block);
      if (latest) {
        boundController = latest;
        unsubscribeController = latest.subscribeRangeState((nextState) => {
          if (!block.isConnected) {
            disposeWidgetBlock(block);
            return;
          }
          applyRangeState(nextState);
        });
        registerWidgetDisposer(block, detachSubscription);
        applyRangeState(latest.getRangeState());
      } else {
        applyRangeState({ mode: "idle" });
      }
    }
    return boundController;
  };

  playAllBtn.addEventListener("click", async () => {
    setAlertText(alertEl, "");
    const controller = ensureSubscription();
    if (!controller) {
      setAlertText(alertEl, "当前视频播放器尚未就绪，暂无法开启连播。");
      return;
    }
    const res = await controller.startRangeSequence(segments, { startIndex: 0 });
    if (!res.ok) {
      setAlertText(alertEl, res.error);
      return;
    }
    if (isReaderDetached()) {
      getActiveReaderWindow().focus?.();
    }
  });

  pauseResumeBtn.addEventListener("click", async () => {
    setAlertText(alertEl, "");
    const controller = ensureSubscription();
    if (!controller) {
      return;
    }
    const res = await controller.executeCommand({ action: currentPaused ? "play" : "pause" });
    if (!res.ok) {
      setAlertText(alertEl, res.error);
    }
  });

  exitBtn.addEventListener("click", () => {
    setAlertText(alertEl, "");
    const controller = ensureSubscription();
    controller?.stopRangeSession("user-exit");
  });

  data.clips.forEach((clip, index) => {
    const item = doc.createElement("li");
    item.className = "biliscript-nw-clip-item";
    item.setAttribute("data-clip-index", String(index));

    const playBtn = doc.createElement("button");
    playBtn.type = "button";
    playBtn.className = "biliscript-nw-clip-play";
    playBtn.setAttribute(
      "aria-label",
      `播放第 ${index + 1} 段：${clip.title}（${formatPlayerRangeLabel(clip.from, clip.to)}）`
    );

    const headRow = doc.createElement("span");
    headRow.className = "biliscript-nw-clip-head";

    const indexBadge = doc.createElement("span");
    indexBadge.className = "biliscript-nw-clip-index";
    indexBadge.textContent = String(index + 1);

    const clipTitle = doc.createElement("span");
    clipTitle.className = "biliscript-nw-clip-title";
    clipTitle.textContent = clip.title;

    const rangeBadge = doc.createElement("span");
    rangeBadge.className = "biliscript-nw-time-pill";
    rangeBadge.textContent = formatPlayerRangeLabel(clip.from, clip.to);
    const fromLimit = getOutOfRangeLimit(clip.from);
    const toLimit = fromLimit === null ? getOutOfRangeLimit(clip.to) : fromLimit;
    if (toLimit !== null) {
      rangeBadge.title = `超出当前视频时长（${formatPlayerClock(toLimit)}）`;
    }

    headRow.append(indexBadge, clipTitle, rangeBadge);
    playBtn.appendChild(headRow);

    if (clip.summary) {
      const summaryEl = doc.createElement("span");
      summaryEl.className = "biliscript-nw-clip-summary";
      summaryEl.textContent = clip.summary;
      playBtn.appendChild(summaryEl);
    }

    if (fromLimit !== null) {
      playBtn.disabled = true;
      playBtn.classList.add("is-out-of-range");
      playBtn.title = `超出当前视频时长（${formatPlayerClock(fromLimit)}）`;
    }

    playBtn.addEventListener("click", async () => {
      if (getOutOfRangeLimit(clip.from) !== null) return;
      setAlertText(alertEl, "");
      const controller = ensureSubscription();
      if (controller && ownedSequenceActive) {
        const res = await controller.jumpToSequenceIndex(index);
        if (!res.ok) {
          setAlertText(alertEl, res.error);
        }
        return;
      }
      const err = await seekAndPlayVideo(clip.from);
      if (err) {
        setAlertText(alertEl, err);
      }
    });

    const loopBtn = doc.createElement("button");
    loopBtn.type = "button";
    loopBtn.className = "biliscript-nw-btn biliscript-nw-clip-loop";
    loopBtn.setAttribute("aria-pressed", "false");
    loopBtn.setAttribute("aria-label", `单段循环 ${clip.title}`);
    loopBtn.append(createIconSpan(doc, LOOP_ICON));
    const loopLabel = doc.createElement("span");
    loopLabel.textContent = "循环";
    loopBtn.append(loopLabel);
    if (toLimit !== null) {
      loopBtn.disabled = true;
      loopBtn.classList.add("is-out-of-range");
      loopBtn.title = `超出当前视频时长（${formatPlayerClock(toLimit)}）`;
    }

    loopBtn.addEventListener("click", async () => {
      if (getOutOfRangeLimit(clip.to) !== null) return;
      setAlertText(alertEl, "");
      const controller = ensureSubscription();
      if (!controller) {
        setAlertText(alertEl, "当前视频播放器尚未就绪，暂无法开启单段循环。");
        return;
      }
      const curState = controller.getRangeState();
      const sameLoop =
        curState.mode === "ab-loop" &&
        Math.abs(curState.from - clip.from) <= LOOP_MATCH_EPSILON &&
        Math.abs(curState.to - clip.to) <= LOOP_MATCH_EPSILON;
      if (sameLoop) {
        controller.clearAbLoop("user-exit");
        return;
      }
      const res = await controller.startAbLoop({
        from: clip.from,
        to: clip.to,
        label: clip.title
      });
      if (!res.ok) {
        setAlertText(alertEl, res.error);
      }
    });

    item.append(playBtn);
    if (widgetHost?.getController) item.append(loopBtn);
    list.appendChild(item);
    rowRefs.push({ item, playBtn, loopBtn, loopLabel, from: clip.from, to: clip.to });
  });

  stage.appendChild(list);
  disposeWidgetBlock(block);
  block.querySelector(".biliscript-nw-stage")?.remove();
  block.appendChild(stage);

  ensureSubscription();
}

function renderQuizWidget(block: Element, data: NativeQuizData): void {
  const doc = resolveNodeDocument(block);
  const { token, key } = resolveInteractionStateKey(block, "quiz");
  const existing = readInteractionState(block, "quiz");
  const saved: Extract<WidgetInteractionState, { kind: "quiz" }> = existing?.kind === "quiz"
    ? existing
    : { kind: "quiz", items: {} };
  saveInteractionState(block, saved);
  const stage = doc.createElement("section");
  stage.className = "biliscript-nw-stage biliscript-nw-quiz";
  stage.setAttribute("aria-label", data.title || "时间戳自测卡");

  const header = doc.createElement("div");
  header.className = "biliscript-nw-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "biliscript-nw-title-wrap";

  const titleEl = doc.createElement("span");
  titleEl.className = "biliscript-nw-title";
  titleEl.textContent = data.title || "知识自测";

  const scoreEl = doc.createElement("span");
  scoreEl.className = "biliscript-nw-meta biliscript-nw-quiz-score";

  titleWrap.append(titleEl, scoreEl);

  const actions = doc.createElement("div");
  actions.className = "biliscript-nw-actions";

  const resetBtn = doc.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "biliscript-nw-btn biliscript-nw-quiz-reset";
  resetBtn.hidden = true;
  resetBtn.append(createIconSpan(doc, LOOP_ICON));
  const resetLabel = doc.createElement("span");
  resetLabel.textContent = "重做";
  resetBtn.append(resetLabel);

  actions.appendChild(resetBtn);
  header.append(titleWrap, actions);
  stage.appendChild(header);

  const alertEl = doc.createElement("div");
  alertEl.className = "biliscript-nw-alert";
  alertEl.setAttribute("role", "alert");
  alertEl.hidden = true;
  stage.appendChild(alertEl);

  interface QuestionUiState {
    question: string;
    selected: Set<number>;
    submitted: boolean;
    revealedOnly: boolean;
    isCorrect: boolean;
    optionBtns: HTMLButtonElement[];
    submitBtn: HTMLButtonElement | null;
    revealBtn: HTMLButtonElement | null;
    feedbackEl: HTMLDivElement;
    statusEl: HTMLDivElement;
  }

  const states: QuestionUiState[] = [];
  const total = data.questions.length;

  const updateScoreSummary = (): void => {
    let answered = 0;
    let correct = 0;
    for (const s of states) {
      if (s.submitted) {
        answered += 1;
        if (s.isCorrect) {
          correct += 1;
        }
      }
    }
    if (answered === 0) {
      scoreEl.textContent = `${total} 题`;
    } else if (answered === total) {
      scoreEl.textContent = `得分 ${correct}/${total}`;
    } else {
      scoreEl.textContent = `已答 ${answered}/${total} · 对 ${correct}`;
    }
    resetBtn.hidden = !states.some(s => s.submitted || s.revealedOnly || s.selected.size);
  };

  const formatCorrectLetters = (q: NativeQuizQuestion): string =>
    q.answer.map((idx) => OPTION_LETTERS[idx] ?? String(idx + 1)).join("、");

  const syncQuestionView = (q: NativeQuizQuestion, qState: QuestionUiState): void => {
    const answerSet = new Set(q.answer);
    const locked = qState.submitted;

    qState.optionBtns.forEach((btn, idx) => {
      const isSelected = qState.selected.has(idx);
      const isAnswer = answerSet.has(idx);
      btn.disabled = locked;
      if (q.type === "single") {
        btn.setAttribute("aria-checked", isSelected ? "true" : "false");
      } else {
        btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
      }
      btn.classList.toggle("is-selected", !locked && isSelected);
      btn.classList.toggle("is-correct", (locked || qState.revealedOnly) && isAnswer && (isSelected || qState.revealedOnly));
      btn.classList.toggle("is-wrong", locked && isSelected && !isAnswer);
      btn.classList.toggle("is-missed", locked && !isSelected && isAnswer);
    });

    if (qState.submitBtn) {
      qState.submitBtn.hidden = locked;
      qState.submitBtn.disabled = qState.selected.size === 0;
    }
    if (qState.revealBtn) {
      qState.revealBtn.hidden = locked || qState.revealedOnly;
    }

    const showFeedback = locked || qState.revealedOnly;
    qState.feedbackEl.hidden = !showFeedback;
    if (showFeedback) {
      qState.feedbackEl.classList.toggle("is-correct", locked && qState.isCorrect);
      qState.feedbackEl.classList.toggle("is-wrong", locked && !qState.isCorrect);
      if (locked) {
        qState.statusEl.textContent = qState.isCorrect
          ? "回答正确"
          : `回答有误 · 正确答案：${formatCorrectLetters(q)}`;
      } else {
        qState.statusEl.textContent = `参考答案：${formatCorrectLetters(q)}`;
      }
    }
  };

  const persistQuestionState = (qState: QuestionUiState): void => {
    const answer = {
      question: qState.question,
      selected: Array.from(qState.selected),
      submitted: qState.submitted,
      revealedOnly: qState.revealedOnly
    };
    saved.items[qState.question] = answer;
    quizWriters.get(token)?.(key, answer);
  };

  const isCorrect = (q: NativeQuizQuestion, selected: Set<number>) =>
    selected.size === q.answer.length && q.answer.every(idx => selected.has(idx));

  const evaluateQuestion = (q: NativeQuizQuestion, qState: QuestionUiState): void => {
    qState.submitted = true;
    qState.revealedOnly = false;
    qState.isCorrect = isCorrect(q, qState.selected);
    persistQuestionState(qState);
    syncQuestionView(q, qState);
    updateScoreSummary();
  };

  const listWrap = doc.createElement("div");
  listWrap.className = "biliscript-nw-quiz-list";

  data.questions.forEach((q, qIndex) => {
    const item = doc.createElement("section");
    item.className = "biliscript-nw-quiz-item";
    item.setAttribute("data-quiz-index", String(qIndex));

    const stemRow = doc.createElement("div");
    stemRow.className = "biliscript-nw-quiz-stem";

    const stemText = doc.createElement("span");
    stemText.className = "biliscript-nw-quiz-question";
    stemText.textContent = `${qIndex + 1}. ${q.question}`;
    stemRow.appendChild(stemText);

    if (q.type === "multi") {
      const multiTag = doc.createElement("span");
      multiTag.className = "biliscript-nw-tag";
      multiTag.textContent = "多选";
      stemRow.appendChild(multiTag);
    }

    item.appendChild(stemRow);

    const optGroup = doc.createElement("div");
    optGroup.className = "biliscript-nw-quiz-options";
    optGroup.setAttribute("role", q.type === "single" ? "radiogroup" : "group");
    optGroup.setAttribute("aria-label", `第 ${qIndex + 1} 题选项`);

    const optionBtns: HTMLButtonElement[] = [];
    const question = `${qIndex}:${fnv1a32(JSON.stringify([q.type, q.question, q.options, q.answer]))}`;
    const matched = saved.items[question];
    const selected = new Set(matched?.selected.filter(idx => idx >= 0 && idx < q.options.length));
    const qState: QuestionUiState = {
      question,
      selected,
      submitted: matched?.submitted ?? false,
      revealedOnly: matched?.revealedOnly ?? false,
      isCorrect: Boolean(matched?.submitted && isCorrect(q, selected)),
      optionBtns,
      submitBtn: null,
      revealBtn: null,
      feedbackEl: doc.createElement("div"),
      statusEl: doc.createElement("div")
    };

    q.options.forEach((optText, optIndex) => {
      const optBtn = doc.createElement("button");
      optBtn.type = "button";
      optBtn.className = "biliscript-nw-quiz-opt";
      optBtn.setAttribute("data-option-index", String(optIndex));
      if (q.type === "single") {
        optBtn.setAttribute("role", "radio");
        optBtn.setAttribute("aria-checked", "false");
      } else {
        optBtn.setAttribute("aria-pressed", "false");
      }

      const keySpan = doc.createElement("span");
      keySpan.className = "biliscript-nw-quiz-opt-key";
      keySpan.textContent = OPTION_LETTERS[optIndex] ?? String(optIndex + 1);

      const textSpan = doc.createElement("span");
      textSpan.className = "biliscript-nw-quiz-opt-text";
      textSpan.textContent = optText;

      optBtn.append(keySpan, textSpan);
      optBtn.addEventListener("click", () => {
        if (qState.submitted) {
          return;
        }
        if (q.type === "single") {
          qState.selected.clear();
          qState.selected.add(optIndex);
          evaluateQuestion(q, qState);
          return;
        }
        if (qState.selected.has(optIndex)) {
          qState.selected.delete(optIndex);
        } else {
          qState.selected.add(optIndex);
        }
        persistQuestionState(qState);
        syncQuestionView(q, qState);
        updateScoreSummary();
      });

      optGroup.appendChild(optBtn);
      optionBtns.push(optBtn);
    });

    item.appendChild(optGroup);

    const actionRow = doc.createElement("div");
    actionRow.className = "biliscript-nw-quiz-controls";

    if (q.type === "multi") {
      const submitBtn = doc.createElement("button");
      submitBtn.type = "button";
      submitBtn.className = "biliscript-nw-btn biliscript-nw-btn-primary biliscript-nw-quiz-submit";
      submitBtn.textContent = "提交答案";
      submitBtn.disabled = true;
      submitBtn.addEventListener("click", () => {
        if (!qState.submitted && qState.selected.size > 0) {
          evaluateQuestion(q, qState);
        }
      });
      actionRow.appendChild(submitBtn);
      qState.submitBtn = submitBtn;
    }

    const revealBtn = doc.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "biliscript-nw-btn biliscript-nw-quiz-reveal";
    revealBtn.textContent = "查看解析";
    revealBtn.addEventListener("click", () => {
      qState.revealedOnly = true;
      persistQuestionState(qState);
      syncQuestionView(q, qState);
      updateScoreSummary();
    });
    actionRow.appendChild(revealBtn);
    qState.revealBtn = revealBtn;
    item.appendChild(actionRow);

    const feedbackEl = qState.feedbackEl;
    feedbackEl.className = "biliscript-nw-quiz-feedback";
    feedbackEl.setAttribute("role", "status");
    feedbackEl.hidden = true;

    const feedbackHead = doc.createElement("div");
    feedbackHead.className = "biliscript-nw-quiz-feedback-head";

    qState.statusEl.className = "biliscript-nw-quiz-status";
    feedbackHead.appendChild(qState.statusEl);

    if (q.timestamp !== undefined) {
      const ts = q.timestamp;
      const clock = formatPlayerClock(ts);
      const jumpBtn = doc.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "biliscript-nw-ts-btn";
      jumpBtn.setAttribute("data-timestamp-seconds", String(ts));
      jumpBtn.setAttribute("aria-label", `回看视频 ${clock} 讲解`);
      jumpBtn.append(createIconSpan(doc, PLAY_ICON));
      const tsLabel = doc.createElement("span");
      tsLabel.textContent = `回看 ${clock}`;
      jumpBtn.append(tsLabel);
      const outOfRange = applyTimestampRangeGuard(jumpBtn, ts);
      jumpBtn.addEventListener("click", async () => {
        if (outOfRange || getOutOfRangeLimit(ts) !== null) {
          return;
        }
        setAlertText(alertEl, "");
        const err = await seekAndPlayVideo(ts);
        if (err) {
          setAlertText(alertEl, err);
        }
      });
      feedbackHead.appendChild(jumpBtn);
    }

    feedbackEl.appendChild(feedbackHead);

    if (q.explanation) {
      const expEl = doc.createElement("p");
      expEl.className = "biliscript-nw-quiz-explanation";
      expEl.textContent = q.explanation;
      feedbackEl.appendChild(expEl);
    }

    item.appendChild(feedbackEl);
    listWrap.appendChild(item);
    states.push(qState);
    if (qState.selected.size > 0 || qState.submitted || qState.revealedOnly) {
      syncQuestionView(q, qState);
    }
  });

  resetBtn.addEventListener("click", () => {
    setAlertText(alertEl, "");
    saved.items = {};
    quizWriters.get(token)?.(key, null);
    data.questions.forEach((q, idx) => {
      const qState = states[idx]!;
      qState.selected.clear();
      qState.submitted = false;
      qState.revealedOnly = false;
      qState.isCorrect = false;
      syncQuestionView(q, qState);
    });
    updateScoreSummary();
  });

  updateScoreSummary();
  stage.appendChild(listWrap);
  disposeWidgetBlock(block);
  block.querySelector(".biliscript-nw-stage")?.remove();
  block.appendChild(stage);
}

function renderCardsWidget(block: Element, data: NativeCardsData): void {
  const doc = resolveNodeDocument(block);
  const stage = doc.createElement("section");
  stage.className = "biliscript-nw-stage biliscript-nw-cards";
  stage.setAttribute("aria-label", data.title || data.deck || "知识抽认卡");

  const header = doc.createElement("div");
  header.className = "biliscript-nw-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "biliscript-nw-title-wrap";

  const titleEl = doc.createElement("span");
  titleEl.className = "biliscript-nw-title";
  titleEl.textContent = data.title || data.deck || "知识抽认卡";

  const counterEl = doc.createElement("span");
  counterEl.className = "biliscript-nw-meta biliscript-nw-cards-counter";

  titleWrap.append(titleEl, counterEl);

  const actions = doc.createElement("div");
  actions.className = "biliscript-nw-actions";

  const exportBtn = doc.createElement("button");
  exportBtn.type = "button";
  exportBtn.className = "biliscript-nw-btn biliscript-nw-anki-export";
  exportBtn.setAttribute("aria-label", "导出 Anki (.tsv)");
  const exportIcon = createIconSpan(doc, DOWNLOAD_ICON);
  const exportLabel = doc.createElement("span");
  exportLabel.textContent = "导出 Anki";
  exportBtn.append(exportIcon, exportLabel);

  actions.appendChild(exportBtn);
  header.append(titleWrap, actions);
  stage.appendChild(header);

  const alertEl = doc.createElement("div");
  alertEl.className = "biliscript-nw-alert";
  alertEl.setAttribute("role", "alert");
  alertEl.hidden = true;
  stage.appendChild(alertEl);

  const cardSurface = doc.createElement("div");
  cardSurface.className = "biliscript-nw-card-surface";
  cardSurface.setAttribute("role", "button");
  cardSurface.setAttribute("tabindex", "0");
  cardSurface.setAttribute("aria-pressed", "false");

  const cardTop = doc.createElement("div");
  cardTop.className = "biliscript-nw-card-top";

  const sidePill = doc.createElement("span");
  sidePill.className = "biliscript-nw-tag biliscript-nw-card-side";

  const tsBtn = doc.createElement("button");
  tsBtn.type = "button";
  tsBtn.className = "biliscript-nw-ts-btn biliscript-nw-card-ts";
  tsBtn.hidden = true;
  tsBtn.append(createIconSpan(doc, PLAY_ICON));
  const tsText = doc.createElement("span");
  tsBtn.append(tsText);

  cardTop.append(sidePill, tsBtn);

  const cardBody = doc.createElement("div");
  cardBody.className = "biliscript-nw-card-body";

  const cardTags = doc.createElement("div");
  cardTags.className = "biliscript-nw-card-tags";
  cardTags.hidden = true;

  cardSurface.append(cardTop, cardBody, cardTags);
  stage.appendChild(cardSurface);

  const footer = doc.createElement("div");
  footer.className = "biliscript-nw-footer";

  const prevBtn = doc.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "biliscript-nw-btn biliscript-nw-cards-prev";
  prevBtn.setAttribute("aria-label", "上一张抽认卡");
  prevBtn.append(createIconSpan(doc, PREV_ICON));
  const prevLabel = doc.createElement("span");
  prevLabel.textContent = "上一张";
  prevBtn.append(prevLabel);

  const flipBtn = doc.createElement("button");
  flipBtn.type = "button";
  flipBtn.className = "biliscript-nw-btn biliscript-nw-cards-flip";
  flipBtn.textContent = "查看答案";

  const nextBtn = doc.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "biliscript-nw-btn biliscript-nw-cards-next";
  nextBtn.setAttribute("aria-label", "下一张抽认卡");
  const nextLabel = doc.createElement("span");
  nextLabel.textContent = "下一张";
  nextBtn.append(nextLabel, createIconSpan(doc, NEXT_ICON));

  footer.append(prevBtn, flipBtn, nextBtn);
  stage.appendChild(footer);

  const existing = readInteractionState(block, "cards");
  const saved: Extract<WidgetInteractionState, { kind: "cards" }> = existing?.kind === "cards"
    ? existing
    : { kind: "cards", currentIndex: 0, flippedByKey: {} };
  saveInteractionState(block, saved);
  const cardStateKey = (card: NativeCardsData["cards"][number]): string => `${card.id}\u0000${card.front}`;
  const isCardFlipped = (index: number): boolean => {
    const item = data.cards[index];
    return item ? Boolean(saved.flippedByKey[cardStateKey(item)]) : false;
  };
  let currentIndex = Math.max(0, Math.min(data.cards.length - 1, saved.currentIndex));
  let flipped = isCardFlipped(currentIndex);
  let exportTimer = 0;

  const renderCurrentCard = (): void => {
    const card = data.cards[currentIndex];
    if (!card) return;
    saved.currentIndex = currentIndex;
    counterEl.textContent = `${currentIndex + 1} / ${data.cards.length}`;
    cardSurface.classList.toggle("is-flipped", flipped);
    cardSurface.setAttribute("aria-pressed", flipped ? "true" : "false");
    cardSurface.setAttribute(
      "aria-label",
      `第 ${currentIndex + 1} 张抽认卡，当前${flipped ? "背面答案" : "正面问题"}，按回车或空格翻转`
    );
    sidePill.textContent = flipped ? "背面" : "正面";
    cardBody.textContent = flipped ? card.back : card.front;
    flipBtn.textContent = flipped ? "返回问题" : "查看答案";

    if (card.timestamp !== undefined) {
      const clock = formatPlayerClock(card.timestamp);
      tsBtn.hidden = false;
      tsBtn.setAttribute("data-timestamp-seconds", String(card.timestamp));
      tsBtn.setAttribute("aria-label", `跳转到视频 ${clock}`);
      tsText.textContent = clock;
      applyTimestampRangeGuard(tsBtn, card.timestamp);
    } else {
      tsBtn.hidden = true;
      tsBtn.disabled = false;
      tsBtn.classList.remove("is-out-of-range");
      tsBtn.removeAttribute("title");
      tsBtn.removeAttribute("data-timestamp-seconds");
      tsText.textContent = "";
    }

    cardTags.innerHTML = "";
    if (flipped && card.tags.length > 0) {
      cardTags.hidden = false;
      for (const tag of card.tags) {
        const chip = doc.createElement("span");
        chip.className = "biliscript-nw-tag";
        chip.textContent = `#${tag}`;
        cardTags.appendChild(chip);
      }
    } else {
      cardTags.hidden = true;
    }

    prevBtn.disabled = currentIndex <= 0;
    nextBtn.disabled = currentIndex >= data.cards.length - 1;
  };

  let cardAnim: Animation | null = null;

  const animateCardSurface = (keyframes: Keyframe[], duration: number): void => {
    try {
      cardAnim?.cancel();
    } catch {}
    cardAnim = null;
    if (prefersActiveReducedMotion(cardSurface) || typeof cardSurface.animate !== "function") {
      return;
    }
    try {
      cardAnim = cardSurface.animate(keyframes, {
        duration,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)"
      });
    } catch {
      cardAnim = null;
    }
  };

  const toggleFlip = (): void => {
    const card = data.cards[currentIndex];
    if (!card) return;
    flipped = !flipped;
    saved.flippedByKey[cardStateKey(card)] = flipped;
    renderCurrentCard();
    animateCardSurface(
      [
        { opacity: 0.45, transform: "scale(0.985)" },
        { opacity: 1, transform: "scale(1)" }
      ],
      140
    );
  };

  const stepCard = (delta: number): void => {
    const next = Math.max(0, Math.min(data.cards.length - 1, currentIndex + delta));
    if (next === currentIndex) {
      return;
    }
    currentIndex = next;
    flipped = isCardFlipped(currentIndex);
    renderCurrentCard();
    animateCardSurface(
      [
        { opacity: 0, transform: `translateX(${delta > 0 ? 12 : -12}px)` },
        { opacity: 1, transform: "translateX(0)" }
      ],
      160
    );
  };

  tsBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    const card = data.cards[currentIndex];
    if (card?.timestamp === undefined || getOutOfRangeLimit(card.timestamp) !== null) {
      return;
    }
    setAlertText(alertEl, "");
    const err = await seekAndPlayVideo(card.timestamp);
    if (err) {
      setAlertText(alertEl, err);
    }
  });

  cardSurface.addEventListener("click", () => {
    toggleFlip();
  });

  cardSurface.addEventListener("keydown", (event) => {
    if (isElementNode(event.target) && event.target.closest("button")) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggleFlip();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepCard(-1);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      stepCard(1);
    }
  });

  flipBtn.addEventListener("click", () => toggleFlip());
  prevBtn.addEventListener("click", () => stepCard(-1));
  nextBtn.addEventListener("click", () => stepCard(1));

  const clearExportTimer = (): void => {
    if (exportTimer) {
      resolveNodeWindow(block).clearTimeout(exportTimer);
      exportTimer = 0;
    }
  };

  exportBtn.addEventListener("click", () => {
    setAlertText(alertEl, "");
    try {
      const { content, filename } = buildAnkiExport(data, state.clip.title);
      triggerCrossDocTsvDownload(exportBtn, content, filename);
      const win = resolveNodeWindow(exportBtn);
      disposeWidgetBlock(block);
      setInnerHtmlPreservingOpenerRealm(exportIcon, CHECK_ICON);
      exportLabel.textContent = "已导出";
      exportBtn.classList.add("is-exported");
      exportTimer = win.setTimeout(() => {
        exportTimer = 0;
        disposeWidgetBlock(block);
        setInnerHtmlPreservingOpenerRealm(exportIcon, DOWNLOAD_ICON);
        exportLabel.textContent = "导出 Anki";
        exportBtn.classList.remove("is-exported");
      }, EXPORT_FEEDBACK_MS);
      registerWidgetDisposer(block, clearExportTimer);
    } catch {
      setAlertText(alertEl, "导出 Anki 文件失败，请稍后重试。");
    }
  });

  renderCurrentCard();
  disposeWidgetBlock(block);
  block.querySelector(".biliscript-nw-stage")?.remove();
  block.appendChild(stage);
}

function renderFallbackWidget(block: Element, lines: readonly string[]): void {
  const doc = resolveNodeDocument(block);
  const stage = doc.createElement("div");
  stage.className = "biliscript-nw-stage biliscript-nw-fallback-stage";

  const note = doc.createElement("div");
  note.className = "biliscript-nw-fallback-note";
  note.textContent = lines.length
    ? "数据格式不完整，已安全降级为可读列表"
    : "数据格式异常，已回退为原始内容";
  stage.appendChild(note);

  if (lines.length > 0) {
    const ul = doc.createElement("ul");
    ul.className = "biliscript-nw-fallback-list";
    for (const line of lines) {
      const li = doc.createElement("li");
      li.textContent = line;
      ul.appendChild(li);
    }
    stage.appendChild(ul);
    block.setAttribute(NATIVE_WIDGET_BLOCK_ATTR, "fallback");
  } else {
    block.setAttribute(NATIVE_WIDGET_BLOCK_ATTR, "error");
  }

  disposeWidgetBlock(block);
  block.querySelector(".biliscript-nw-stage")?.remove();
  block.appendChild(stage);
}

function readKind(block: Element): NativeWidgetKind | null {
  const kind = block.getAttribute(NATIVE_WIDGET_KIND_ATTR);
  return nativeWidgetKindForFence(`biliscript-${kind}`) ?? null;
}

function readSource(block: Element): string {
  const code = block.querySelector(`${NATIVE_WIDGET_SOURCE_SELECTOR} code`);
  if (code) {
    return code.textContent ?? "";
  }
  const pre = block.querySelector(NATIVE_WIDGET_SOURCE_SELECTOR);
  return pre?.textContent ?? "";
}

export function reuseNativeWidgets(previous: ParentNode, next: ParentNode): (() => void) | undefined {
  const targets = next.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR);
  if (!targets.length) return;
  const originals = previous.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR);
  const moved: Array<{ source: Element; anchor: Text }> = [];
  targets.forEach((target, index) => {
    const source = originals[index];
    if (
      source?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR) === "done" &&
      target.getAttribute(NATIVE_WIDGET_BLOCK_ATTR) === "pending" &&
      readKind(source) === readKind(target) &&
      readSource(source) === readSource(target)
    ) {
      const anchor = source.ownerDocument.createTextNode("");
      source.replaceWith(anchor);
      target.replaceWith(source);
      moved.push({ source, anchor });
    }
  });
  return () => moved.forEach(({ source, anchor }) => anchor.replaceWith(source));
}

function renderParsedNativeWidget(
  block: Element,
  parsed: Extract<ReturnType<typeof parseNativeWidgetBlock>, { ok: true }>
): void {
  if (parsed.kind === "clips") {
    renderClipsWidget(block, parsed.data);
  } else if (parsed.kind === "quiz") {
    renderQuizWidget(block, parsed.data);
  } else if (parsed.kind === "cards") {
    renderCardsWidget(block, parsed.data);
  } else if (parsed.kind === "ui") {
    const existing = readInteractionState(block, "ui");
    const saved: NativeUiInteractionState = existing?.kind === "ui"
      ? existing
      : { kind: "ui", values: {}, byId: {} };
    saveInteractionState(block, saved);
    const stage = renderNativeUiWidget(block, parsed.data, saved, {
      seek: seekAndPlayVideo,
      applyTimestampRangeGuard,
      getOutOfRangeLimit
    });
    disposeWidgetBlock(block);
    block.querySelector(".biliscript-nw-stage")?.remove();
    block.appendChild(stage);
  } else {
    const existing = readInteractionState(block, parsed.kind);
    const viewState = existing?.kind === parsed.kind
      ? existing
      : { kind: parsed.kind, hiddenSeries: new Set<string>() };
    saveInteractionState(block, viewState);
    renderNativeDiagram(block, parsed.data, seekAndPlayVideo, viewState);
  }
}

export function hydrateStreamingNativeWidgets(tailEl: ParentNode): void {
  cleanupDisconnectedNativeWidgets();
  const blocks: Element[] = [];
  if (isElementNode(tailEl) && tailEl.matches(NATIVE_WIDGET_BLOCK_SELECTOR)) {
    blocks.push(tailEl);
  }
  blocks.push(...Array.from(tailEl.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR)));
  for (const block of blocks) {
    if (block.getAttribute(NATIVE_WIDGET_BLOCK_ATTR) !== "streaming") continue;
    const kind = readKind(block);
    if (!kind) continue;
    const rawSource = block.getAttribute(NATIVE_WIDGET_STREAM_SRC_ATTR) ?? "";
    if (!rawSource.trim()) continue;
    const parsed = parseNativeWidgetBlock(kind, rawSource, { streaming: true });
    if (!parsed.ok) continue;
    const signature = `${kind}:${JSON.stringify(parsed.data)}`;
    if (streamSignatures.get(block) === signature && block.querySelector(".biliscript-nw-stage")) {
      continue;
    }
    try {
      renderParsedNativeWidget(block, parsed);
      block.setAttribute("data-biliscript-native-rendered", "true");
      streamSignatures.set(block, signature);
    } catch {
      block.removeAttribute("data-biliscript-native-rendered");
      streamSignatures.delete(block);
    }
  }
}

export function reuseStreamingNativeWidgets(previousRoot: ParentNode, nextRoot: ParentNode): void {
  const originals = Array.from(previousRoot.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR)).filter(
    (el) => el.getAttribute(NATIVE_WIDGET_BLOCK_ATTR) === "streaming" && el.getAttribute("data-biliscript-native-rendered") === "true"
  );
  if (!originals.length) return;
  const targets = Array.from(nextRoot.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR)).filter(
    (el) => el.getAttribute(NATIVE_WIDGET_BLOCK_ATTR) === "streaming"
  );
  targets.forEach((target, index) => {
    const source = originals[index];
    if (!source) return;
    const kind = readKind(target);
    if (!kind || readKind(source) !== kind) return;
    const rawSource = target.getAttribute(NATIVE_WIDGET_STREAM_SRC_ATTR) ?? "";
    if (!rawSource.trim()) return;
    const parsed = parseNativeWidgetBlock(kind, rawSource, { streaming: true });
    if (!parsed.ok) return;
    const signature = `${kind}:${JSON.stringify(parsed.data)}`;
    if (streamSignatures.get(source) !== signature) return;
    source.setAttribute(NATIVE_WIDGET_STREAM_SRC_ATTR, rawSource);
    target.replaceWith(source);
  });
}

function hydrateSingleBlock(block: Element): void {
  const status = block.getAttribute(NATIVE_WIDGET_BLOCK_ATTR);
  if (status !== "pending") {
    return;
  }
  const kind = readKind(block);
  if (!kind) {
    return;
  }
  const source = readSource(block);
  const parsed = parseNativeWidgetBlock(kind, source);
  if (!parsed.ok) {
    renderFallbackWidget(block, parsed.lines);
    return;
  }
  try {
    renderParsedNativeWidget(block, parsed);
    block.setAttribute(NATIVE_WIDGET_BLOCK_ATTR, "done");
  } catch {
    renderFallbackWidget(block, []);
  }
}

export function hydrateNativeWidgetPlaceholders(root: ParentNode): void {
  cleanupDisconnectedNativeWidgets();
  const blocks: Element[] = [];
  if (isElementNode(root) && root.matches(NATIVE_WIDGET_BLOCK_SELECTOR)) {
    blocks.push(root);
  }
  blocks.push(...Array.from(root.querySelectorAll(NATIVE_WIDGET_BLOCK_SELECTOR)));
  for (const block of blocks) {
    hydrateSingleBlock(block);
  }
}
