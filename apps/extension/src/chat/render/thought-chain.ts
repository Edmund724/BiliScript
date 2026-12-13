import { getActiveReaderDocument, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { resolveNodeDocument, resolveNodeWindow, safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { createNumberFlow, type NumberFlowController } from "@biliscript/reader/ui/number-flow";
import { resolveSourceSiteBadge, type ResolvedSourceSiteBadge } from "@biliscript/reader/ui/source-site-icons";
import { isPanelResizing, prefersReducedMotion, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { formatExternalUrlViaLabel } from "@biliscript/core/shared/external-content";
import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import { createChatImageViewButton, type ChatImageViewer } from "../chat-image-viewer.js";
import type {
  ChatToolStatusEvent,
  ChatVideoFrameToolStatusEvent,
  ChatVideoNavigationPhase,
  ChatVideoNavigationToolStatusEvent
} from "../protocol.js";
import type { ChatSearchSource, HistorySearchTurn, HistoryTimelineStep } from "../search-sources.js";
import type { SourcePreviewController } from "./source-preview.js";
import { renderThinkingTextLines, type ThinkingBufferController } from "./thinking-buffer.js";
import { createToolApprovalCard, type ToolApprovalCardHandle } from "./tool-approval-card.js";

const THINKING_ICON_SVG = renderUiIcon("sparkle");
const STEP_CHEVRON_ICON_SVG = renderUiIcon("chevronDown");
const STEP_SEARCH_ICON_SVG = renderUiIcon("search");
const STEP_EXTERNAL_LINK_ICON_SVG = renderUiIcon("externalLink");
const STEP_VIDEO_NAV_TRANSCRIPT_ICON_SVG = renderUiIcon("bookMarked");
const STEP_VIDEO_NAV_FRAMES_ICON_SVG = renderUiIcon("play");
const STEP_VIDEO_NAV_GENERAL_ICON_SVG = renderUiIcon("sparkle");

function createChevronSpan(
  className: string,
  doc: Document = getActiveReaderDocument()
): HTMLSpanElement {
  const chevron = doc.createElement("span");
  chevron.className = className;
  chevron.innerHTML = READING_CHEVRON_DOWN_ICON.trim();
  return chevron;
}

function extractSourceHost(url: string): string {
  const trimmed = String(url || "").trim();
  if (!trimmed) {
    return "";
  }
  try {
    return new URL(trimmed).hostname;
  } catch {
    return "";
  }
}

function syncSourcesScrollFade(wrap: HTMLElement | null): void {
  if (!wrap) {
    return;
  }
  const scrollable = wrap.scrollHeight > wrap.clientHeight + 2;
  const atBottom = !scrollable || wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 2;
  wrap.classList.toggle("is-scrollable", scrollable);
  wrap.classList.toggle("is-at-bottom", atBottom);
}

export type ThoughtStatus = "searching" | "done" | "failed" | "cancelled";
export type ThoughtStepKind =
  | "read_subtitles"
  | "read_transcript_range"
  | "read_external_url"
  | "custom_tool"
  | "capture_video_frame_at_time"
  | "web_search"
  | "video_navigation"
  | "thinking";

export interface SearchSubCallState {
  id?: string;
  query: string;
  status: ThoughtStatus;
  resultCount: number;
  platform: string;
}

export interface ThoughtStepState {
  row: HTMLElement;
  headBtn: HTMLButtonElement;
  markerEl: HTMLElement;
  callId?: string;
  kind: ThoughtStepKind;
  navPhase?: ChatVideoNavigationPhase;
  status: ThoughtStatus;
  titleEl: HTMLElement;
  detailEl: HTMLElement;
  noteEl: HTMLElement;
  panel: HTMLDivElement;
  bodyEl: HTMLElement;
  collapsible: boolean;
  collapsed: boolean;
  userToggled: boolean;
  frameCount: number;
  expectedFrameCount: number;
  resultCount?: number;
  startTime?: number;
  elapsedMs?: number;
  implicit?: boolean;
  searchCalls: SearchSubCallState[];
  sourcesWrap: HTMLElement | null;
  validExternalSourceCount: number;
}

export type SummaryMetricKey =
  | "thinkingDuration"
  | "frames"
  | "searchResults"
  | "externalUrls"
  | "citedSubtitles"
  | "videoNavSteps"
  | "transcriptRanges"
  | "customTools";

interface SummaryMetricSlot {
  el: HTMLSpanElement;
  flow: NumberFlowController;
}

interface SummaryMetricSnapshot {
  readonly value: number;
  readonly text: string;
}

interface SummaryTextPart {
  readonly kind: "text";
  readonly text: string;
}

interface SummaryMetricPart {
  readonly kind: "metric";
  readonly key: SummaryMetricKey;
  readonly prefix: string;
  readonly value: number;
  readonly format: (n: number) => string;
  readonly suffix: string;
  readonly className?: string;
}

type SummaryPart = SummaryTextPart | SummaryMetricPart;

type SummaryRenderToken =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "metric"; readonly part: SummaryMetricPart };

export interface ThoughtChainState {
  root: HTMLDivElement;
  headBtn: HTMLButtonElement;
  summaryEl: HTMLElement;
  summaryMetrics: Map<SummaryMetricKey, SummaryMetricSlot>;
  lastSummaryMetricCounts: Map<SummaryMetricKey, SummaryMetricSnapshot>;
  summaryStructureSig: string;
  sourceCapsuleEl: HTMLSpanElement;
  sourceStackEl: HTMLSpanElement;
  sourceCountEl: HTMLSpanElement;
  sourceCountFlow: NumberFlowController;
  sourceSrEl: HTMLSpanElement;
  lastSourceCapsuleSig: string;
  stepsEl: HTMLElement;
  innerEl: HTMLElement;
  announcerEl: HTMLElement;
  steps: ThoughtStepState[];
  approvalCards: Map<string, ToolApprovalCardHandle>;
  sources: ChatSearchSource[];
  status: ThoughtStatus;
  collapsed: boolean;
  userToggled: boolean;
  stoppedWithoutBody: boolean;
  citedSubtitleCount: number;
  activeThinkingStep: ThoughtStepState | null;
  thinkingElapsedMs: number | null;
  thinkingTickTimer: ReturnType<typeof setTimeout> | null;
  thinkingLiveSeconds: number;
  activeMotionCleanups: Map<HTMLElement, () => void>;
  stopMotionHostWatch: (() => void) | null;
  exemptMsgEl: HTMLElement | null;
}

export interface ThoughtChainDeps {
  messages: HTMLElement;
  imageViewer: ChatImageViewer;
  thinkingBuffer: ThinkingBufferController;
  sourcePreview: SourcePreviewController;
}

export type TerminalThinkingFallbackOptions =
  | { mode: "message"; citedSubtitleCount: number; thinking?: string }
  | { mode: "stopped-without-body"; thinking?: string; createIfMissing: boolean }
  | { mode: "failed" };

export interface ThoughtChainController {
  beginInPlaceEdit: (node: HTMLDivElement, mode: "replace" | "continue") => () => void;
  setSubtitleContextCount: (node: HTMLElement, count: number) => void;
  flushPendingThinking: (node: HTMLElement) => void;
  cancelAllThinkingFrames: (node: HTMLElement) => void;
  collapseOnBodyStart: (node: HTMLDivElement) => void;
  appendThinkingStep: (node: HTMLDivElement | null, text: unknown, forceNewStep: boolean) => ThoughtStepState | null;
  applySearchStatus: (node: HTMLDivElement | null, msg: ChatToolStatusEvent) => void;
  showToolApproval: (
    node: HTMLDivElement | null,
    request: ToolApprovalRequest,
    onDecision: (decision: ToolApprovalDecision) => void
  ) => ToolApprovalCardHandle | null;
  cancelToolApproval: (node: HTMLDivElement | null, requestId?: string) => void;
  completeVideoNavigation: (node: HTMLDivElement | null) => void;
  settleTools: (node: HTMLDivElement | null, status: "failed" | "cancelled") => void;
  takeSearchSources: (node: HTMLDivElement | null) => ChatSearchSource[];
  clearThoughtChain: (node: HTMLDivElement | null) => void;
  cancelAllMotion: () => void;
  attachHistorySearchToThoughtChain: (node: HTMLDivElement, turn: HistorySearchTurn) => void;
  applyTerminalThinkingFallback: (node: HTMLDivElement, opts: TerminalThinkingFallbackOptions) => HTMLDivElement | null;
}

function resolveToolKind(msg: ChatToolStatusEvent): Exclude<ThoughtStepKind, "thinking"> {
  switch (msg.tool) {
    case "read_subtitles":
      return "read_subtitles";
    case "read_transcript_range":
      return "read_transcript_range";
    case "read_external_url":
      return "read_external_url";
    case "custom_tool":
      return "custom_tool";
    case "capture_video_frame_at_time":
      return "capture_video_frame_at_time";
    case "video_navigation":
      return "video_navigation";
    case "web_search":
    case undefined:
      return "web_search";
    default: {
      const _exhaustive: never = msg;
      void _exhaustive;
      return "web_search";
    }
  }
}

function defaultVideoNavLabel(
  phase: ChatVideoNavigationPhase | undefined,
  status: ThoughtStatus
): string {
  if (phase === "transcript") {
    if (status === "searching") return "正在检视字幕";
    if (status === "done") return "已检视字幕";
    return "检视字幕";
  }
  if (phase === "frames") {
    if (status === "searching") return "正在加载画面片段";
    if (status === "done") return "已加载画面片段";
    return "加载画面片段";
  }
  if (status === "searching") return "正在浏览视频内容";
  if (status === "done") return "已浏览视频内容";
  return "浏览视频内容";
}

function resolveVideoNavDoneTitle(step: ThoughtStepState, explicitLabel?: string): string {
  const trimmed = typeof explicitLabel === "string" ? explicitLabel.trim() : "";
  if (trimmed) {
    return trimmed.startsWith("正在") ? `已${trimmed.slice(2)}` : trimmed;
  }
  if (step.navPhase) {
    return defaultVideoNavLabel(step.navPhase, "done");
  }
  const current = step.titleEl.textContent?.trim() || "";
  if (current.startsWith("正在")) {
    return `已${current.slice(2)}`;
  }
  return current || "已浏览视频内容";
}

function resolveVideoNavDetail(msg: ChatVideoNavigationToolStatusEvent): string {
  if (typeof msg.detail === "string" && msg.detail.trim()) {
    return msg.detail.trim();
  }
  const query = typeof msg.query === "string" ? msg.query.trim() : "";
  const label = typeof msg.label === "string" ? msg.label.trim() : "";
  if (query && query !== label) {
    return query;
  }
  return "";
}

function videoNavIconSvg(phase: ChatVideoNavigationPhase | undefined): string {
  if (phase === "transcript") return STEP_VIDEO_NAV_TRANSCRIPT_ICON_SVG;
  if (phase === "frames") return STEP_VIDEO_NAV_FRAMES_ICON_SVG;
  return STEP_VIDEO_NAV_GENERAL_ICON_SVG;
}

function formatVideoFrameTime(seconds: unknown): string {
  const formatted = formatClock(seconds, { hours: "auto" });
  return formatted.includes(":") && formatted.split(":").length === 2
    ? formatted.padStart(5, "0")
    : formatted;
}

function formatSpanSeconds(spanSeconds: number): string {
  return Number.isInteger(spanSeconds) ? String(spanSeconds) : Number(spanSeconds.toFixed(1)).toString();
}

function formatVideoFrameDetail(msg: ChatVideoFrameToolStatusEvent): string {
  const validTimes = Array.isArray(msg.targetTimes)
    ? msg.targetTimes.filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t >= 0)
    : [];
  const positiveSpan =
    typeof msg.spanSeconds === "number" && Number.isFinite(msg.spanSeconds) && msg.spanSeconds > 0
      ? msg.spanSeconds
      : 0;
  if (validTimes.length > 3) {
    const head = validTimes
      .slice(0, 2)
      .map((t) => formatVideoFrameTime(t))
      .join("、");
    return `${head} 等 ${validTimes.length} 处`;
  }
  if (validTimes.length >= 2) {
    return validTimes.map((t) => formatVideoFrameTime(t)).join("、");
  }
  if (validTimes.length === 1) {
    const single = formatVideoFrameTime(validTimes[0]);
    return positiveSpan > 0 ? `${single} (±${formatSpanSeconds(positiveSpan)}s)` : single;
  }
  const target = formatVideoFrameTime(msg.targetTime);
  if (positiveSpan > 0) {
    return `${target} (±${formatSpanSeconds(positiveSpan)}s)`;
  }
  return `${target} 附近`;
}

function formatThinkingSeconds(elapsedMs: number): string {
  const clampedMs = Math.max(100, elapsedMs);
  return (clampedMs / 1000).toFixed(1);
}

function stepTitleByKind(kind: ThoughtStepKind, status: ThoughtStatus): string {
  if (kind === "read_subtitles") return "读取字幕";
  if (kind === "read_transcript_range") return "精读逐字稿";
  if (kind === "read_external_url") return "读取外链";
  if (kind === "custom_tool") return "工具调用";
  if (kind === "capture_video_frame_at_time") return "采样关键帧";
  if (kind === "web_search") return "联网检索";
  if (kind === "video_navigation") return defaultVideoNavLabel("general", status);
  if (status === "searching") return "思考中…";
  if (status === "cancelled" || status === "failed") return "思考已停止";
  return "思考已完成";
}

function syncStepMarker(step: ThoughtStepState): void {
  const doc = resolveNodeDocument(step.markerEl);
  step.markerEl.innerHTML = "";
  if (step.collapsible && !step.collapsed) {
    const chevron = doc.createElement("span");
    chevron.className = "chat-thought-step-chevron";
    chevron.innerHTML = STEP_CHEVRON_ICON_SVG;
    step.markerEl.appendChild(chevron);
    return;
  }
  if (step.kind === "web_search") {
    const icon = doc.createElement("span");
    icon.className = "chat-thought-step-icon";
    icon.innerHTML = STEP_SEARCH_ICON_SVG;
    step.markerEl.appendChild(icon);
    return;
  }
  if (step.kind === "read_external_url") {
    const icon = doc.createElement("span");
    icon.className = "chat-thought-step-icon";
    icon.innerHTML = STEP_EXTERNAL_LINK_ICON_SVG;
    step.markerEl.appendChild(icon);
    return;
  }
  if (step.kind === "video_navigation") {
    const icon = doc.createElement("span");
    icon.className = "chat-thought-step-icon";
    icon.innerHTML = videoNavIconSvg(step.navPhase);
    step.markerEl.appendChild(icon);
    return;
  }
  const dot = doc.createElement("span");
  dot.className = "chat-thought-step-dot";
  step.markerEl.appendChild(dot);
}

const THOUGHT_TRACK_FALLBACK_MS = 400;
const chainByRoot = new WeakMap<HTMLElement, ThoughtChainState>();
const activeMotionChains = new Set<ThoughtChainState>();

function isGridRowsTransitionEvent(event: Event): boolean {
  if (!("propertyName" in event)) {
    return true;
  }
  const propertyName = event.propertyName;
  return typeof propertyName !== "string" || propertyName === "" || propertyName === "grid-template-rows";
}

function scheduleTrackTimeout(node: Node, callback: () => void, delayMs: number): () => void {
  const win = resolveNodeWindow(node);
  let active = true;
  let winTimer: number | null = null;
  let globalTimer: ReturnType<typeof setTimeout> | null = null;
  let timerWin: Window | null = null;

  const run = () => {
    if (!active) return;
    active = false;
    winTimer = null;
    globalTimer = null;
    timerWin = null;
    callback();
  };

  try {
    if (win && win.closed !== true && typeof win.setTimeout === "function") {
      timerWin = win;
      winTimer = win.setTimeout(run, delayMs);
    } else {
      globalTimer = setTimeout(run, delayMs);
    }
  } catch {
    timerWin = null;
    winTimer = null;
    globalTimer = setTimeout(run, delayMs);
  }

  return () => {
    if (!active) return;
    active = false;
    const targetWin = timerWin;
    const targetWinTimer = winTimer;
    const targetGlobalTimer = globalTimer;
    timerWin = null;
    winTimer = null;
    globalTimer = null;
    if (targetWinTimer !== null && targetWin) {
      try {
        targetWin.clearTimeout(targetWinTimer);
        return;
      } catch {
      }
    }
    try {
      if (targetGlobalTimer !== null) {
        clearTimeout(targetGlobalTimer);
      } else if (targetWinTimer !== null) {
        clearTimeout(targetWinTimer);
      }
    } catch {
    }
  };
}

function releaseChainMotionFlagsIfIdle(chain: ThoughtChainState): void {
  if (chain.activeMotionCleanups.size > 0) {
    return;
  }
  delete chain.root.dataset.motionAnimating;
  if (chain.exemptMsgEl) {
    delete chain.exemptMsgEl.dataset.motionAnimating;
    chain.exemptMsgEl = null;
  }
  if (chain.stopMotionHostWatch) {
    const stop = chain.stopMotionHostWatch;
    chain.stopMotionHostWatch = null;
    stop();
  }
  activeMotionChains.delete(chain);
}

function clearTrackMotionExemption(chain: ThoughtChainState, trackEl: HTMLElement): void {
  const existing = chain.activeMotionCleanups.get(trackEl);
  if (existing) {
    chain.activeMotionCleanups.delete(trackEl);
    existing();
  }
  releaseChainMotionFlagsIfIdle(chain);
}

function clearChainMotionExemptions(chain: ThoughtChainState): void {
  const cleanups = Array.from(chain.activeMotionCleanups.values());
  chain.activeMotionCleanups.clear();
  for (const cleanup of cleanups) {
    cleanup();
  }
  releaseChainMotionFlagsIfIdle(chain);
}

function beginTrackMotionExemption(chain: ThoughtChainState, trackEl: HTMLElement): void {
  const prevCleanup = chain.activeMotionCleanups.get(trackEl);
  if (prevCleanup) {
    chain.activeMotionCleanups.delete(trackEl);
    prevCleanup();
  }

  const msgEl = chain.root.closest<HTMLElement>(".chat-msg");
  const isStreaming = Boolean(msgEl?.classList.contains("chat-msg-streaming"));
  const docClosed = resolveNodeDocument(chain.root).defaultView?.closed === true;
  if (
    !chain.root.isConnected ||
    !msgEl ||
    docClosed ||
    isStreaming ||
    prefersReducedMotion(trackEl) ||
    isPanelResizing(trackEl)
  ) {
    releaseChainMotionFlagsIfIdle(chain);
    return;
  }

  chain.root.dataset.motionAnimating = "1";
  if (msgEl) {
    if (chain.exemptMsgEl && chain.exemptMsgEl !== msgEl) {
      delete chain.exemptMsgEl.dataset.motionAnimating;
    }
    chain.exemptMsgEl = msgEl;
    msgEl.dataset.motionAnimating = "1";
  }

  let finished = false;

  const detach = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    safeRemoveListener(trackEl, "transitionend", onTransitionDone);
    safeRemoveListener(trackEl, "transitioncancel", onTransitionDone);
    cancelFallback();
  };

  const settle = (): void => {
    if (finished) {
      return;
    }
    detach();
    if (chain.activeMotionCleanups.get(trackEl) === detach) {
      chain.activeMotionCleanups.delete(trackEl);
    }
    releaseChainMotionFlagsIfIdle(chain);
  };

  const onTransitionDone = (event: Event): void => {
    if (event.target !== trackEl || !isGridRowsTransitionEvent(event)) {
      return;
    }
    settle();
  };

  trackEl.addEventListener("transitionend", onTransitionDone);
  trackEl.addEventListener("transitioncancel", onTransitionDone);

  const cancelFallback = scheduleTrackTimeout(trackEl, settle, THOUGHT_TRACK_FALLBACK_MS);
  chain.activeMotionCleanups.set(trackEl, detach);
  activeMotionChains.add(chain);

  if (!chain.stopMotionHostWatch) {
    chain.stopMotionHostWatch = onActiveHostChange(() => {
      clearChainMotionExemptions(chain);
    });
  }
}

function setStepCollapsed(
  step: ThoughtStepState,
  collapsed: boolean,
  opts: { immediate?: boolean } = {}
): void {
  if (!step.collapsible) {
    step.collapsed = true;
    step.row.classList.add("is-step-collapsed");
    step.headBtn.removeAttribute("aria-expanded");
    syncStepMarker(step);
    return;
  }
  const changed = step.collapsed !== collapsed;
  step.collapsed = collapsed;
  step.row.classList.toggle("is-step-collapsed", collapsed);
  step.headBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  syncStepMarker(step);
  if (changed) {
    const chainRoot = step.row.closest<HTMLElement>(".chat-thought-chain");
    const chain = chainRoot ? chainByRoot.get(chainRoot) : undefined;
    if (chain) {
      if (opts.immediate) {
        clearTrackMotionExemption(chain, step.panel);
      } else {
        beginTrackMotionExemption(chain, step.panel);
      }
    }
  }
  if (!collapsed && step.sourcesWrap) {
    syncSourcesScrollFade(step.sourcesWrap);
  }
}

function setStepCollapsible(step: ThoughtStepState, collapsible: boolean, defaultCollapsed = true): void {
  const wasCollapsible = step.collapsible;
  step.collapsible = collapsible;
  step.row.classList.toggle("is-collapsible", collapsible);
  step.headBtn.disabled = !collapsible;
  if (!collapsible) {
    setStepCollapsed(step, true);
    return;
  }
  if (!wasCollapsible) {
    setStepCollapsed(step, defaultCollapsed);
  } else {
    step.headBtn.setAttribute("aria-expanded", step.collapsed ? "false" : "true");
    syncStepMarker(step);
  }
}

const MAX_SOURCE_CAPSULE_BADGES = 3;
const THINKING_TICK_INTERVAL_MS = 1000;

function stopThinkingTicker(chain: ThoughtChainState): void {
  if (chain.thinkingTickTimer !== null) {
    const id = chain.thinkingTickTimer;
    chain.thinkingTickTimer = null;
    globalThis.clearTimeout(id);
  }
  chain.thinkingLiveSeconds = 0;
}

function disposeThoughtChainMotion(chain: ThoughtChainState): void {
  stopThinkingTicker(chain);
  clearChainMotionExemptions(chain);
  chain.sourceCountFlow.destroy();
  for (const slot of chain.summaryMetrics.values()) {
    slot.flow.destroy();
  }
  chain.summaryMetrics.clear();
  chain.lastSummaryMetricCounts.clear();
  chain.summaryStructureSig = "";
}

function scheduleThinkingTick(chain: ThoughtChainState): void {
  if (chain.thinkingTickTimer !== null) {
    return;
  }
  const active = chain.activeThinkingStep;
  if (
    !chain.root.isConnected ||
    !active ||
    active.status !== "searching" ||
    typeof active.startTime !== "number"
  ) {
    return;
  }
  chain.thinkingTickTimer = globalThis.setTimeout(() => {
    chain.thinkingTickTimer = null;
    const step = chain.activeThinkingStep;
    if (
      !chain.root.isConnected ||
      !step ||
      step.status !== "searching" ||
      typeof step.startTime !== "number"
    ) {
      chain.thinkingLiveSeconds = 0;
      return;
    }
    const totalMs = (chain.thinkingElapsedMs ?? 0) + Math.max(0, Date.now() - step.startTime);
    const nextSeconds = Math.max(1, Math.floor(totalMs / 1000));
    if (nextSeconds !== chain.thinkingLiveSeconds) {
      chain.thinkingLiveSeconds = nextSeconds;
      updateThoughtChainHeader(chain);
    }
    scheduleThinkingTick(chain);
  }, THINKING_TICK_INTERVAL_MS);
}

function flattenSummaryParts(parts: readonly SummaryPart[]): SummaryRenderToken[] {
  const rawTokens: SummaryRenderToken[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) {
      continue;
    }
    if (i > 0) {
      rawTokens.push({ type: "text", text: " · " });
    }
    if (part.kind === "text") {
      rawTokens.push({ type: "text", text: part.text });
    } else {
      if (part.prefix) {
        rawTokens.push({ type: "text", text: part.prefix });
      }
      rawTokens.push({ type: "metric", part });
      if (part.suffix) {
        rawTokens.push({ type: "text", text: part.suffix });
      }
    }
  }

  const merged: SummaryRenderToken[] = [];
  for (const token of rawTokens) {
    const prev = merged[merged.length - 1];
    if (token.type === "text" && prev && prev.type === "text") {
      merged[merged.length - 1] = { type: "text", text: prev.text + token.text };
    } else {
      merged.push(token);
    }
  }
  return merged;
}

function setSummaryPlainText(chain: ThoughtChainState, text: string): void {
  if (chain.summaryMetrics.size > 0) {
    for (const slot of chain.summaryMetrics.values()) {
      slot.flow.destroy();
    }
    chain.summaryMetrics.clear();
  }
  chain.summaryStructureSig = `P:${text}`;
  chain.summaryEl.textContent = text;
}

function renderSummaryParts(
  chain: ThoughtChainState,
  parts: readonly SummaryPart[],
  immediate: boolean
): void {
  if (parts.length === 0) {
    setSummaryPlainText(chain, "思考过程");
    return;
  }

  const tokens = flattenSummaryParts(parts);
  const hasMetric = tokens.some((token) => token.type === "metric");
  if (!hasMetric) {
    const plain = tokens.map((token) => (token.type === "text" ? token.text : "")).join("");
    setSummaryPlainText(chain, plain);
    return;
  }

  const doc = resolveNodeDocument(chain.summaryEl);
  const structureSig = tokens
    .map((token) => (token.type === "text" ? `T:${token.text}` : `M:${token.part.key}:${token.part.className ?? ""}`))
    .join("|");

  const nextMetricKeys = new Set<SummaryMetricKey>();
  for (const token of tokens) {
    if (token.type === "metric") {
      nextMetricKeys.add(token.part.key);
    }
  }

  let canFastPath =
    chain.summaryStructureSig === structureSig && chain.summaryEl.childNodes.length === tokens.length;
  if (canFastPath) {
    for (const key of nextMetricKeys) {
      const slot = chain.summaryMetrics.get(key);
      if (!slot || slot.el.parentNode !== chain.summaryEl || slot.el.ownerDocument !== doc) {
        canFastPath = false;
        break;
      }
    }
  }

  if (canFastPath) {
    for (const token of tokens) {
      if (token.type === "metric") {
        const slot = chain.summaryMetrics.get(token.part.key);
        slot?.flow.setNumeric(token.part.value, token.part.format, { immediate });
        chain.lastSummaryMetricCounts.set(token.part.key, {
          value: token.part.value,
          text: token.part.format(token.part.value)
        });
      }
    }
    return;
  }

  for (const [key, slot] of Array.from(chain.summaryMetrics.entries())) {
    if (!nextMetricKeys.has(key) || slot.el.ownerDocument !== doc) {
      slot.flow.destroy();
      if (slot.el.parentNode === chain.summaryEl) {
        slot.el.remove();
      }
      chain.summaryMetrics.delete(key);
    }
  }

  const metricSlots = new Map<SummaryMetricKey, SummaryMetricSlot>();
  for (const token of tokens) {
    if (token.type !== "metric") {
      continue;
    }
    let slot = chain.summaryMetrics.get(token.part.key);
    if (!slot) {
      const el = doc.createElement("span");
      if (token.part.className) {
        el.className = token.part.className;
      }
      const prevSnapshot = chain.lastSummaryMetricCounts.get(token.part.key);
      const flow =
        !immediate && prevSnapshot !== undefined && prevSnapshot.value !== token.part.value
          ? createNumberFlow(el, {
              initialText: prevSnapshot.text,
              initialNumericValue: prevSnapshot.value
            })
          : createNumberFlow(el);
      slot = { el, flow };
      chain.summaryMetrics.set(token.part.key, slot);
    } else if (token.part.className && slot.el.className !== token.part.className) {
      slot.el.className = `${token.part.className} biliscript-nf`;
    }
    metricSlots.set(token.part.key, slot);
  }

  const survivingEls = new Set<Node>();
  for (const slot of metricSlots.values()) {
    survivingEls.add(slot.el);
  }
  for (const child of Array.from(chain.summaryEl.childNodes)) {
    if (child.nodeType !== 3 && !survivingEls.has(child)) {
      child.remove();
    }
  }

  let cursor: ChildNode | null = chain.summaryEl.firstChild;
  for (const token of tokens) {
    if (token.type === "text") {
      if (cursor && cursor.nodeType === 3) {
        if (cursor.textContent !== token.text) {
          cursor.textContent = token.text;
        }
        cursor = cursor.nextSibling;
      } else {
        chain.summaryEl.insertBefore(doc.createTextNode(token.text), cursor);
      }
    } else {
      const slot = metricSlots.get(token.part.key);
      if (!slot) {
        continue;
      }
      const targetEl = slot.el;
      if (targetEl.parentNode === chain.summaryEl) {
        while (cursor && cursor !== targetEl && cursor.nodeType === 3) {
          const next = cursor.nextSibling;
          cursor.remove();
          cursor = next;
        }
      }
      if (cursor === targetEl) {
        cursor = cursor.nextSibling;
      } else {
        chain.summaryEl.insertBefore(targetEl, cursor);
      }
    }
  }

  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }

  chain.summaryStructureSig = structureSig;
  for (const token of tokens) {
    if (token.type === "metric") {
      const slot = metricSlots.get(token.part.key);
      slot?.flow.setNumeric(token.part.value, token.part.format, { immediate });
      chain.lastSummaryMetricCounts.set(token.part.key, {
        value: token.part.value,
        text: token.part.format(token.part.value)
      });
    }
  }
}

function summarizeChainExternalSources(sources: readonly ChatSearchSource[]): {
  totalCount: number;
  badges: ResolvedSourceSiteBadge[];
} {
  let totalCount = 0;
  const seen = new Set<string>();
  const badges: ResolvedSourceSiteBadge[] = [];
  for (const source of sources) {
    const badge = resolveSourceSiteBadge(source.url);
    if (!badge) {
      continue;
    }
    totalCount += 1;
    if (badges.length >= MAX_SOURCE_CAPSULE_BADGES) {
      continue;
    }
    const key = badge.kind === "icon" ? `site:${badge.site}` : `host:${badge.host}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    badges.push(badge);
  }
  return { totalCount, badges };
}

function syncThoughtChainSourceCapsule(chain: ThoughtChainState, immediate = false): number {
  const summary = summarizeChainExternalSources(chain.sources);
  const sig =
    summary.totalCount === 0
      ? "0"
      : `${summary.totalCount}|${summary.badges
          .map((badge) =>
            badge.kind === "icon"
              ? `i:${badge.site}:${badge.host}`
              : `m:${badge.tone}:${badge.letter}:${badge.host}`
          )
          .join(",")}`;

  if (chain.lastSourceCapsuleSig !== sig) {
    chain.lastSourceCapsuleSig = sig;
    chain.sourceCapsuleEl.dataset.sourceCount = String(summary.totalCount);
    chain.sourceStackEl.innerHTML = "";
    const doc = resolveNodeDocument(chain.sourceStackEl);
    const badgeCount = summary.badges.length;
    for (let i = 0; i < badgeCount; i += 1) {
      const badge = summary.badges[i];
      if (!badge) {
        continue;
      }
      const badgeEl = doc.createElement("span");
      badgeEl.className = "chat-thought-source-badge";
      badgeEl.dataset.kind = badge.kind;
      badgeEl.dataset.host = badge.host;
      badgeEl.style.zIndex = String(badgeCount - i);
      if (badge.kind === "icon") {
        badgeEl.dataset.site = badge.site;
        badgeEl.innerHTML = badge.svg;
      } else {
        badgeEl.dataset.tone = badge.tone;
        badgeEl.textContent = badge.letter;
      }
      chain.sourceStackEl.appendChild(badgeEl);
    }
    if (summary.totalCount > 0) {
      chain.sourceCountFlow.setNumeric(summary.totalCount, String, { immediate });
      chain.sourceSrEl.textContent = `，${summary.totalCount} 个来源`;
      chain.sourceCapsuleEl.setAttribute("aria-label", `${summary.totalCount} 个来源`);
    } else {
      chain.sourceCountFlow.setValue("", { immediate: true });
      chain.sourceSrEl.textContent = "";
      chain.sourceCapsuleEl.removeAttribute("aria-label");
    }
  }

  const visible = chain.collapsed && summary.totalCount > 0;
  chain.sourceCapsuleEl.classList.toggle("is-visible", visible);
  chain.sourceCapsuleEl.dataset.visible = visible ? "1" : "0";
  chain.sourceCapsuleEl.setAttribute("aria-hidden", visible ? "false" : "true");
  return summary.totalCount;
}

function setThoughtChainCollapsed(
  chain: ThoughtChainState,
  collapsed: boolean,
  opts: { immediate?: boolean } = {}
): void {
  const changed = chain.collapsed !== collapsed;
  chain.collapsed = collapsed;
  chain.root.classList.toggle("chat-thought-chain-collapsed", collapsed);
  chain.root.classList.toggle("chat-thinking-collapsed", collapsed);
  chain.headBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  if (opts.immediate) {
    clearChainMotionExemptions(chain);
  } else if (changed) {
    beginTrackMotionExemption(chain, chain.root);
  }
  updateThoughtChainHeader(chain, opts);
  if (!collapsed) {
    for (const step of chain.steps) {
      if (!step.collapsed && step.sourcesWrap) {
        syncSourcesScrollFade(step.sourcesWrap);
      }
    }
  }
}

function buildThoughtChainShell(
  opts: { collapsed?: boolean } = {},
  doc: Document = getActiveReaderDocument()
): ThoughtChainState {
  const collapsed = Boolean(opts.collapsed);
  const root = doc.createElement("div");
  root.className = [
    "chat-thought-chain",
    "chat-thinking",
    "chat-thinking-collapsible",
    ...(collapsed ? ["chat-thought-chain-collapsed", "chat-thinking-collapsed"] : [])
  ].join(" ");
  root.dataset.status = "searching";

  const headBtn = doc.createElement("button");
  headBtn.type = "button";
  headBtn.className = "chat-thought-chain-head chat-thinking-label";
  headBtn.disabled = false;
  headBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");

  const icon = doc.createElement("span");
  icon.className = "chat-thought-chain-icon chat-thinking-icon";
  icon.innerHTML = THINKING_ICON_SVG;

  const summaryEl = doc.createElement("span");
  summaryEl.className = "chat-thought-chain-summary chat-thinking-label-text";
  summaryEl.textContent = "思考过程";

  const sourceCapsuleEl = doc.createElement("span");
  sourceCapsuleEl.className = "chat-thought-source-capsule";
  sourceCapsuleEl.dataset.sourceCount = "0";
  sourceCapsuleEl.dataset.visible = "0";
  sourceCapsuleEl.setAttribute("aria-hidden", "true");

  const sourceStackEl = doc.createElement("span");
  sourceStackEl.className = "chat-thought-source-stack";
  sourceStackEl.setAttribute("aria-hidden", "true");

  const sourceCountEl = doc.createElement("span");
  sourceCountEl.className = "chat-thought-source-count";
  sourceCountEl.setAttribute("aria-hidden", "true");

  const sourceSrEl = doc.createElement("span");
  sourceSrEl.className = "chat-thought-source-sr";

  sourceCapsuleEl.append(sourceStackEl, sourceCountEl, sourceSrEl);

  headBtn.append(
    icon,
    summaryEl,
    sourceCapsuleEl,
    createChevronSpan("chat-thought-chain-chevron chat-thinking-chevron", doc)
  );

  const body = doc.createElement("div");
  body.className = "chat-thought-chain-body";
  const innerEl = doc.createElement("div");
  innerEl.className = "chat-thought-chain-inner";
  const stepsEl = doc.createElement("div");
  stepsEl.className = "chat-thought-chain-steps";
  innerEl.appendChild(stepsEl);
  body.appendChild(innerEl);

  const announcerEl = doc.createElement("div");
  announcerEl.className = "chat-search-announcer";
  announcerEl.setAttribute("role", "status");
  announcerEl.setAttribute("aria-live", "polite");
  announcerEl.setAttribute("aria-atomic", "true");

  root.append(headBtn, body, announcerEl);

  const chain: ThoughtChainState = {
    root,
    headBtn,
    summaryEl,
    summaryMetrics: new Map(),
    lastSummaryMetricCounts: new Map(),
    summaryStructureSig: "P:思考过程",
    sourceCapsuleEl,
    sourceStackEl,
    sourceCountEl,
    sourceCountFlow: createNumberFlow(sourceCountEl),
    sourceSrEl,
    lastSourceCapsuleSig: "0",
    stepsEl,
    innerEl,
    announcerEl,
    steps: [],
    approvalCards: new Map(),
    sources: [],
    status: "searching",
    collapsed,
    userToggled: false,
    stoppedWithoutBody: false,
    citedSubtitleCount: 0,
    activeThinkingStep: null,
    thinkingElapsedMs: null,
    thinkingTickTimer: null,
    thinkingLiveSeconds: 0,
    activeMotionCleanups: new Map(),
    stopMotionHostWatch: null,
    exemptMsgEl: null
  };
  chainByRoot.set(root, chain);

  headBtn.addEventListener("click", () => {
    chain.userToggled = true;
    const nextCollapsed = !chain.collapsed;
    setThoughtChainCollapsed(chain, nextCollapsed);
    if (!nextCollapsed) {
      const firstSourceStep = chain.steps.find(
        (step) => step.collapsible && step.validExternalSourceCount > 0
      );
      if (firstSourceStep && firstSourceStep.collapsed) {
        setStepCollapsed(firstSourceStep, false);
      }
    }
  });

  return chain;
}

function createThoughtStep(
  kind: ThoughtStepKind,
  detail: string,
  noteText: string,
  status: ThoughtStatus,
  opts: {
    callId?: string;
    navPhase?: ChatVideoNavigationPhase;
    implicit?: boolean;
    thinkingText?: string;
    collapsible?: boolean;
    collapsed?: boolean;
    title?: string;
    doc?: Document;
  } = {}
): ThoughtStepState {
  const doc = opts.doc ?? getActiveReaderDocument();
  const collapsible = opts.collapsible ?? kind === "thinking";
  const collapsed = collapsible ? (opts.collapsed ?? false) : true;

  const row = doc.createElement("div");
  row.className = [
    "chat-thought-step",
    status === "searching"
      ? "is-running"
      : status === "failed"
        ? "is-failed"
        : status === "cancelled"
          ? "is-cancelled"
          : "is-done",
    ...(collapsible ? ["is-collapsible"] : []),
    ...(collapsed ? ["is-step-collapsed"] : [])
  ].join(" ");
  row.dataset.stepKind = kind;
  if (opts.navPhase) {
    row.dataset.navPhase = opts.navPhase;
  }

  const headBtn = doc.createElement("button");
  headBtn.type = "button";
  headBtn.className = "chat-thought-step-head";
  headBtn.disabled = !collapsible;
  if (collapsible) {
    headBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }

  const markerEl = doc.createElement("span");
  markerEl.className = "chat-thought-step-marker";

  const line = doc.createElement("span");
  line.className = "chat-thought-step-row";

  const titleEl = doc.createElement("span");
  titleEl.className = "chat-thought-step-title";
  titleEl.textContent = opts.title ?? stepTitleByKind(kind, status);

  const detailEl = doc.createElement("span");
  detailEl.className = "chat-thought-step-detail";
  detailEl.textContent = detail;

  const noteEl = doc.createElement("span");
  noteEl.className = "chat-thought-step-meta";
  noteEl.textContent = noteText;

  line.append(titleEl, detailEl, noteEl);
  headBtn.append(markerEl, line);

  const panel = doc.createElement("div");
  panel.className = "chat-thought-step-panel";
  const panelInner = doc.createElement("div");
  panelInner.className = "chat-thought-step-panel-inner";

  const bodyEl = doc.createElement("div");
  if (kind === "thinking") {
    bodyEl.className = "chat-thinking-text";
    if (opts.thinkingText) {
      renderThinkingTextLines(bodyEl, opts.thinkingText);
    }
  } else {
    bodyEl.className = "chat-thought-step-body";
  }
  panelInner.appendChild(bodyEl);
  panel.appendChild(panelInner);

  row.append(headBtn, panel);

  const step: ThoughtStepState = {
    row,
    headBtn,
    markerEl,
    ...(opts.callId !== undefined ? { callId: opts.callId } : {}),
    kind,
    ...(opts.navPhase !== undefined ? { navPhase: opts.navPhase } : {}),
    status,
    titleEl,
    detailEl,
    noteEl,
    panel,
    bodyEl,
    collapsible,
    collapsed,
    userToggled: false,
    frameCount: 0,
    expectedFrameCount: 1,
    ...(opts.implicit !== undefined ? { implicit: opts.implicit } : {}),
    searchCalls: [],
    sourcesWrap: null,
    validExternalSourceCount: 0
  };

  syncStepMarker(step);

  headBtn.addEventListener("click", () => {
    if (!step.collapsible) {
      return;
    }
    step.userToggled = true;
    setStepCollapsed(step, !step.collapsed);
  });

  return step;
}

function applyStepStatus(
  step: ThoughtStepState,
  status: ThoughtStatus,
  noteText: string,
  titleText?: string
): void {
  step.status = status;
  step.row.classList.remove("is-running", "is-done", "is-failed", "is-cancelled");
  step.row.classList.add(
    status === "searching"
      ? "is-running"
      : status === "failed"
        ? "is-failed"
        : status === "cancelled"
          ? "is-cancelled"
          : "is-done"
  );
  if (titleText !== undefined) {
    step.titleEl.textContent = titleText;
  } else if (step.kind === "thinking") {
    step.titleEl.textContent = stepTitleByKind("thinking", status);
  }
  step.noteEl.textContent = noteText;
}

function syncMergedSearchStep(step: ThoughtStepState): void {
  const uniqueQueries: string[] = [];
  const uniquePlatforms: string[] = [];
  for (const call of step.searchCalls) {
    const q = call.query.trim();
    if (q && !uniqueQueries.includes(q)) {
      uniqueQueries.push(q);
    }
    const p = call.platform.trim();
    if (p && !uniquePlatforms.includes(p)) {
      uniquePlatforms.push(p);
    }
  }
  const platformText = uniquePlatforms.join(" / ");
  const runningCalls = step.searchCalls.filter((call) => call.status === "searching");
  const totalCount = step.searchCalls.reduce((sum, call) => sum + call.resultCount, 0);
  step.resultCount = totalCount;

  if (runningCalls.length > 0) {
    const activeQuery = runningCalls[runningCalls.length - 1]?.query.trim() || uniqueQueries.join(" · ");
    step.detailEl.textContent = activeQuery;
    applyStepStatus(step, "searching", "搜索中…", "联网检索");
    return;
  }

  step.detailEl.textContent = uniqueQueries.join(" · ");
  const hasFailed = step.searchCalls.some((call) => call.status === "failed");
  const hasCancelled = step.searchCalls.some((call) => call.status === "cancelled");

  if (hasFailed) {
    if (totalCount > 0) {
      applyStepStatus(
        step,
        "failed",
        platformText ? `${platformText} · 部分失败` : "部分失败",
        `搜索 ${totalCount} 个网页`
      );
    } else {
      applyStepStatus(step, "failed", "搜索失败", "联网检索");
    }
    return;
  }

  if (hasCancelled) {
    if (totalCount > 0) {
      applyStepStatus(step, "cancelled", "已取消", `搜索 ${totalCount} 个网页`);
    } else {
      applyStepStatus(step, "cancelled", "已取消", "联网检索");
    }
    return;
  }

  applyStepStatus(step, "done", platformText, `搜索 ${totalCount} 个网页`);
}

function findPendingApprovalCard(chain: ThoughtChainState): ToolApprovalCardHandle | null {
  let pending: ToolApprovalCardHandle | null = null;
  for (const card of chain.approvalCards.values()) {
    if (card.getState() === "pending") {
      pending = card;
    }
  }
  return pending;
}

function syncThoughtChainStatus(chain: ThoughtChainState): void {
  const pendingApproval = findPendingApprovalCard(chain);
  const running = chain.steps.filter((step) => step.status === "searching");
  if (pendingApproval || running.length > 0) {
    chain.status = "searching";
  } else if (chain.steps.some((step) => step.status === "failed")) {
    chain.status = "failed";
  } else if (chain.steps.length > 0 && chain.steps.every((step) => step.status === "cancelled")) {
    chain.status = "cancelled";
  } else if (
    chain.steps.some((step) => step.status === "cancelled") &&
    !chain.steps.some((step) => step.kind === "thinking" && step.status === "done")
  ) {
    const lastStep = chain.steps[chain.steps.length - 1];
    chain.status = lastStep?.status ?? "done";
  } else {
    chain.status = "done";
  }
  chain.root.dataset.status = chain.status;
}

function updateThoughtChainHeader(
  chain: ThoughtChainState,
  opts: { immediate?: boolean } = {}
): void {
  const immediate = Boolean(opts.immediate);
  syncThoughtChainStatus(chain);
  const validExternalSourceCount = syncThoughtChainSourceCapsule(chain, immediate);
  const pendingApproval = findPendingApprovalCard(chain);
  if (pendingApproval) {
    const title = pendingApproval.root.querySelector(".chat-tool-approval-title")?.textContent?.trim() || "";
    setSummaryPlainText(chain, title ? `等待操作确认 · ${title}` : "等待操作确认…");
    return;
  }
  const running = chain.steps.filter((step) => step.status === "searching");
  const current = running[running.length - 1];
  if (current) {
    const detail = current.detailEl.textContent?.trim() || "";
    if (current.kind === "read_subtitles") {
      setSummaryPlainText(chain, detail ? `读取字幕 · ${detail}…` : "读取字幕中…");
    } else if (current.kind === "read_transcript_range") {
      setSummaryPlainText(chain, detail ? `精读逐字稿 · ${detail}…` : "精读逐字稿中…");
    } else if (current.kind === "read_external_url") {
      setSummaryPlainText(chain, detail ? `读取外链 · ${detail}…` : "读取外链中…");
    } else if (current.kind === "custom_tool") {
      const title = current.titleEl.textContent?.trim() || "执行工具";
      setSummaryPlainText(chain, detail ? `${title} · ${detail}…` : `${title}中…`);
    } else if (current.kind === "capture_video_frame_at_time") {
      setSummaryPlainText(chain, detail ? `采样关键帧 · ${detail}…` : "采样关键帧中…");
    } else if (current.kind === "web_search") {
      setSummaryPlainText(chain, detail ? `联网检索 · ${detail}…` : "联网检索中…");
    } else if (current.kind === "video_navigation") {
      const title = current.titleEl.textContent?.trim() || "正在浏览视频内容";
      setSummaryPlainText(chain, detail ? `${title} · ${detail}…` : `${title}…`);
    } else if (chain.thinkingLiveSeconds >= 1) {
      renderSummaryParts(
        chain,
        [
          {
            kind: "metric",
            key: "thinkingDuration",
            prefix: "思考中 ",
            value: chain.thinkingLiveSeconds,
            format: String,
            suffix: "s",
            className: "chat-thinking-duration-num"
          }
        ],
        immediate
      );
    } else {
      setSummaryPlainText(chain, "深度思考中…");
    }
    return;
  }

  if (chain.stoppedWithoutBody) {
    setSummaryPlainText(chain, "已停止");
    return;
  }

  const parts: SummaryPart[] = [];
  const hasThinking = chain.steps.some((step) => step.kind === "thinking");
  if (hasThinking) {
    if (chain.thinkingElapsedMs !== null) {
      const secs = formatThinkingSeconds(chain.thinkingElapsedMs);
      parts.push({
        kind: "metric",
        key: "thinkingDuration",
        prefix: "已思考 ",
        value: Number(secs),
        format: () => secs,
        suffix: "s",
        className: "chat-thinking-duration-num"
      });
    } else {
      parts.push({ kind: "text", text: "思考过程" });
    }
  }

  const videoNavSteps = chain.steps.filter((step) => step.kind === "video_navigation");
  if (videoNavSteps.length > 0) {
    const doneNavSteps = videoNavSteps.filter((step) => step.status === "done");
    if (doneNavSteps.length === 1 && doneNavSteps[0]) {
      const singleTitle = doneNavSteps[0].titleEl.textContent?.trim() || "已浏览视频内容";
      parts.push({ kind: "text", text: singleTitle });
    } else if (doneNavSteps.length > 1) {
      parts.push({
        kind: "metric",
        key: "videoNavSteps",
        prefix: "已浏览视频 ",
        value: doneNavSteps.length,
        format: String,
        suffix: " 步"
      });
    } else if (videoNavSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "视频导航失败" });
    } else if (videoNavSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    }
  }

  const frameSteps = chain.steps.filter((step) => step.kind === "capture_video_frame_at_time");
  if (frameSteps.length > 0) {
    const totalFrames = frameSteps.reduce((sum, step) => sum + step.frameCount, 0);
    if (totalFrames > 0) {
      parts.push({
        kind: "metric",
        key: "frames",
        prefix: "采样 ",
        value: totalFrames,
        format: String,
        suffix: " 张画面"
      });
    } else if (frameSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "未取到画面" });
    } else if (frameSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    }
  }

  const showSourceCapsule = chain.collapsed && validExternalSourceCount > 0;

  const searchSteps = chain.steps.filter((step) => step.kind === "web_search");
  if (searchSteps.length > 0) {
    const searchCount = searchSteps.reduce((sum, step) => sum + (step.resultCount ?? 0), 0);
    const hasValidSearchSources = searchSteps.some((step) => step.validExternalSourceCount > 0);
    if (searchCount > 0) {
      if (!(showSourceCapsule && hasValidSearchSources)) {
        parts.push({
          kind: "metric",
          key: "searchResults",
          prefix: "联网检索 ",
          value: searchCount,
          format: String,
          suffix: " 条"
        });
      }
    } else if (searchSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "搜索失败" });
    } else if (searchSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    } else {
      parts.push({ kind: "text", text: "联网检索 0 条" });
    }
  }

  const externalUrlSteps = chain.steps.filter((step) => step.kind === "read_external_url");
  if (externalUrlSteps.length > 0) {
    const doneExt = externalUrlSteps.filter((step) => step.status === "done");
    const hasValidExternalUrlSources = externalUrlSteps.some((step) => step.validExternalSourceCount > 0);
    if (doneExt.length > 0) {
      if (!(showSourceCapsule && hasValidExternalUrlSources)) {
        if (doneExt.length === 1 && doneExt[0]) {
          const extDetail = doneExt[0].detailEl.textContent?.trim() || "";
          parts.push({ kind: "text", text: extDetail ? `已读外链 · ${extDetail}` : "已读外链" });
        } else {
          parts.push({
            kind: "metric",
            key: "externalUrls",
            prefix: "已读 ",
            value: doneExt.length,
            format: String,
            suffix: " 个外链"
          });
        }
      }
    } else if (externalUrlSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "外链读取失败" });
    } else if (externalUrlSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    }
  }

  const transcriptRangeSteps = chain.steps.filter((step) => step.kind === "read_transcript_range");
  if (transcriptRangeSteps.length > 0) {
    const doneRangeSteps = transcriptRangeSteps.filter((step) => step.status === "done");
    if (doneRangeSteps.length === 1 && doneRangeSteps[0]) {
      const rangeDetail = doneRangeSteps[0].detailEl.textContent?.trim() || "";
      parts.push({ kind: "text", text: rangeDetail ? `精读 ${rangeDetail}` : "已精读逐字稿" });
    } else if (doneRangeSteps.length > 1) {
      parts.push({
        kind: "metric",
        key: "transcriptRanges",
        prefix: "精读 ",
        value: doneRangeSteps.length,
        format: String,
        suffix: " 段逐字稿"
      });
    } else if (transcriptRangeSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "逐字稿精读失败" });
    } else if (transcriptRangeSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    }
  }

  const customToolSteps = chain.steps.filter((step) => step.kind === "custom_tool");
  if (customToolSteps.length > 0) {
    const doneCustom = customToolSteps.filter((step) => step.status === "done");
    if (doneCustom.length === 1 && doneCustom[0]) {
      parts.push({ kind: "text", text: doneCustom[0].titleEl.textContent?.trim() || "已执行工具" });
    } else if (doneCustom.length > 1) {
      parts.push({
        kind: "metric",
        key: "customTools",
        prefix: "执行 ",
        value: doneCustom.length,
        format: String,
        suffix: " 次工具"
      });
    } else if (customToolSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "工具执行失败" });
    } else if (customToolSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    }
  }

  const explicitSubtitleSteps = chain.steps.filter((step) => step.kind === "read_subtitles" && !step.implicit);
  if (chain.citedSubtitleCount > 0) {
    parts.push({
      kind: "metric",
      key: "citedSubtitles",
      prefix: "参考 ",
      value: chain.citedSubtitleCount,
      format: String,
      suffix: " 处字幕"
    });
  } else if (explicitSubtitleSteps.length > 0) {
    const doneCount = explicitSubtitleSteps.reduce((sum, step) => sum + (step.resultCount ?? 0), 0);
    if (doneCount > 0) {
      parts.push({
        kind: "metric",
        key: "citedSubtitles",
        prefix: "参考 ",
        value: doneCount,
        format: String,
        suffix: " 处字幕"
      });
    } else if (explicitSubtitleSteps.some((step) => step.status === "failed")) {
      parts.push({ kind: "text", text: "字幕读取失败" });
    } else if (explicitSubtitleSteps.some((step) => step.status === "cancelled")) {
      parts.push({ kind: "text", text: "已取消" });
    } else if (parts.length === 0) {
      parts.push({ kind: "text", text: "已读取字幕" });
    }
  }

  renderSummaryParts(chain, parts, immediate);
}

function announceToolTerminal(
  chain: ThoughtChainState,
  step: ThoughtStepState,
  status: Exclude<ThoughtStatus, "searching">
): void {
  const isFrame = step.kind === "capture_video_frame_at_time";
  const isSubtitle = step.kind === "read_subtitles";
  const isTranscriptRange = step.kind === "read_transcript_range";
  const isExternalUrl = step.kind === "read_external_url";
  const isCustomTool = step.kind === "custom_tool";
  const isVideoNav = step.kind === "video_navigation";
  const missing = Math.max(0, step.expectedFrameCount - step.frameCount);
  const rangeDetail = step.detailEl.textContent?.trim() || "";
  const customTitle = step.titleEl.textContent?.trim() || "工具";
  const text = status === "done"
    ? isFrame
      ? `已获取 ${step.frameCount} 张画面${missing ? `，缺失 ${missing} 张` : ""}`
      : isTranscriptRange
        ? rangeDetail
          ? `已精读 ${rangeDetail} 逐字稿`
          : "逐字稿精读完成"
        : isExternalUrl
          ? rangeDetail
            ? `已读取外链：${rangeDetail}`
            : "外链读取完成"
          : isCustomTool
            ? `${customTitle}已完成`
            : isSubtitle
              ? typeof step.resultCount === "number" ? `已读取 ${step.resultCount} 处字幕` : "字幕读取完成"
              : isVideoNav
                ? step.titleEl.textContent?.trim() || "视频内容浏览完成"
                : `搜索完成，共 ${chain.sources.length} 条来源`
    : status === "failed"
      ? isFrame
        ? "未取到画面，已按文字继续"
        : isTranscriptRange
          ? "逐字稿精读失败"
          : isExternalUrl
            ? "外链读取失败"
            : isCustomTool
              ? `${customTitle}失败`
              : isSubtitle
                ? "字幕读取失败"
                : isVideoNav
                  ? "视频导航失败"
                  : "搜索失败"
      : isFrame
        ? "画面截取已取消"
        : isTranscriptRange
          ? "逐字稿精读已取消"
          : isExternalUrl
            ? "外链读取已取消"
            : isCustomTool
              ? `${customTitle}已取消`
              : isSubtitle
                ? "字幕读取已取消"
                : isVideoNav
                  ? "视频导航已取消"
                  : "搜索已取消";
  chain.announcerEl.setAttribute("role", status === "failed" ? "alert" : "status");
  chain.announcerEl.setAttribute("aria-live", status === "failed" ? "assertive" : "polite");
  chain.announcerEl.textContent = text;
}

export function createThoughtChainController(deps: ThoughtChainDeps): ThoughtChainController {
  const thoughtChainStates = new WeakMap<HTMLElement, ThoughtChainState>();
  const subtitleContextCounts = new WeakMap<HTMLElement, number>();
  const settledSearchTurns = new WeakSet<HTMLElement>();

  function cancelChainThinkingFrames(chain: ThoughtChainState): void {
    stopThinkingTicker(chain);
    for (const step of chain.steps) {
      if (step.kind === "thinking") {
        deps.thinkingBuffer.cancelFrame(step.bodyEl);
      }
    }
  }

  function collapseStepsForOverview(
    chain: ThoughtChainState,
    opts: { exclude?: ThoughtStepState | null; immediate?: boolean } = {}
  ): void {
    for (const step of chain.steps) {
      if (step === opts.exclude || !step.collapsible || step.userToggled) {
        continue;
      }
      setStepCollapsed(step, true, opts.immediate ? { immediate: true } : undefined);
    }
  }

  function beginInPlaceEdit(node: HTMLDivElement, mode: "replace" | "continue"): () => void {
    const originalChain = thoughtChainStates.get(node) ?? null;
    if (originalChain) {
      cancelChainThinkingFrames(originalChain);
    }
    if (mode === "replace") {
      thoughtChainStates.delete(node);
    }
    settledSearchTurns.delete(node);
    return () => {
      clearThoughtChain(node);
      if (originalChain) {
        thoughtChainStates.set(node, originalChain);
      }
    };
  }

  function setSubtitleContextCount(node: HTMLElement, count: number): void {
    if (Number.isFinite(count) && count > 0) {
      subtitleContextCounts.set(node, Math.floor(count));
    } else {
      subtitleContextCounts.delete(node);
    }
  }

  function flushPendingThinking(node: HTMLElement): void {
    const chain = thoughtChainStates.get(node);
    if (!chain) {
      return;
    }
    for (const step of chain.steps) {
      if (step.kind === "thinking") {
        deps.thinkingBuffer.flushNode(step.bodyEl);
      }
    }
  }

  function cancelAllThinkingFrames(node: HTMLElement): void {
    const chain = thoughtChainStates.get(node);
    if (chain) {
      cancelChainThinkingFrames(chain);
    }
  }

  function ensureImplicitSubtitleStep(node: HTMLElement, chain: ThoughtChainState, incomingKind: ThoughtStepKind): void {
    if (incomingKind === "read_subtitles" || incomingKind === "video_navigation") {
      return;
    }
    const subtitleCount = subtitleContextCounts.get(node) ?? 0;
    if (subtitleCount <= 0) {
      return;
    }
    if (chain.steps.some((step) => step.kind === "read_subtitles")) {
      return;
    }
    const step = createThoughtStep("read_subtitles", `共 ${subtitleCount} 条字幕`, "已完成", "done", {
      implicit: true,
      collapsible: false,
      doc: resolveNodeDocument(node)
    });
    chain.steps.unshift(step);
    chain.stepsEl.prepend(step.row);
  }

  function ensureThoughtChain(node: HTMLDivElement, opts: { collapsed?: boolean } = {}): ThoughtChainState {
    let chain = thoughtChainStates.get(node);
    if (!chain) {
      chain = buildThoughtChainShell({ collapsed: opts.collapsed ?? false }, resolveNodeDocument(node));
      thoughtChainStates.set(node, chain);
      node.prepend(chain.root);
    } else if (!chain.root.parentNode) {
      node.prepend(chain.root);
    }
    return chain;
  }

  function settleThoughtChainThinking(
    chain: ThoughtChainState,
    opts: { stopped?: boolean; autoCollapse?: boolean } = {}
  ): ThoughtStepState | null {
    stopThinkingTicker(chain);
    let settledAny = false;
    let lastSettled: ThoughtStepState | null = null;
    for (const step of chain.steps) {
      if (step.kind !== "thinking") {
        continue;
      }
      deps.thinkingBuffer.flushNode(step.bodyEl);
      if (step.status === "searching") {
        settledAny = true;
        lastSettled = step;
        if (opts.stopped) {
          applyStepStatus(step, "cancelled", "", "思考已停止");
        } else {
          const elapsed =
            typeof step.startTime === "number" ? Math.max(0, Date.now() - step.startTime) : 0;
          step.elapsedMs = elapsed;
          chain.thinkingElapsedMs = (chain.thinkingElapsedMs ?? 0) + elapsed;
          applyStepStatus(step, "done", `${formatThinkingSeconds(elapsed)}s`, "思考已完成");
        }
        step.bodyEl.scrollTop = 0;
        syncScrollTopRecedeState(step.bodyEl);
        if (opts.autoCollapse && !step.userToggled) {
          setStepCollapsed(step, true);
        }
      }
    }
    chain.activeThinkingStep = null;
    if (settledAny) {
      updateThoughtChainHeader(chain);
    }
    return lastSettled;
  }

  function settleRunningVideoNavigationSteps(
    chain: ThoughtChainState,
    status: "done" | "failed" | "cancelled"
  ): boolean {
    let settledAny = false;
    for (const step of chain.steps) {
      if (step.kind !== "video_navigation" || step.status !== "searching") {
        continue;
      }
      settledAny = true;
      if (status === "done") {
        applyStepStatus(step, "done", "已完成", resolveVideoNavDoneTitle(step));
      } else if (status === "failed") {
        applyStepStatus(step, "failed", "视频导航失败", defaultVideoNavLabel(step.navPhase, "failed"));
      } else {
        applyStepStatus(step, "cancelled", "已取消", defaultVideoNavLabel(step.navPhase, "cancelled"));
      }
    }
    return settledAny;
  }

  function completeVideoNavigation(node: HTMLDivElement | null): void {
    if (!node) {
      return;
    }
    const chain = thoughtChainStates.get(node);
    if (!chain) {
      return;
    }
    if (settleRunningVideoNavigationSteps(chain, "done")) {
      updateThoughtChainHeader(chain);
    }
  }

  function collapseOnBodyStart(node: HTMLDivElement): void {
    const chain = thoughtChainStates.get(node);
    if (!chain) {
      return;
    }
    const hadRunningThinking = chain.steps.some((step) => step.kind === "thinking" && step.status === "searching");
    const hadRunningVideoNav = chain.steps.some(
      (step) => step.kind === "video_navigation" && step.status === "searching"
    );
    const hasUncollapsedVideoNav =
      !chain.collapsed && !chain.userToggled && chain.steps.some((step) => step.kind === "video_navigation");
    if (!hadRunningThinking && !hadRunningVideoNav && !hasUncollapsedVideoNav) {
      return;
    }
    settleThoughtChainThinking(chain, { autoCollapse: true });
    const settledNav = settleRunningVideoNavigationSteps(chain, "done");
    collapseStepsForOverview(chain);
    if (settledNav) {
      updateThoughtChainHeader(chain);
    }
    if (!chain.steps.some((step) => step.status === "searching") && !findPendingApprovalCard(chain)) {
      setThoughtChainCollapsed(chain, true);
    }
  }

  function appendThinkingStep(node: HTMLDivElement | null, text: unknown, forceNewStep: boolean): ThoughtStepState | null {
    if (!node) {
      return null;
    }
    const chain = ensureThoughtChain(node, { collapsed: false });
    ensureImplicitSubtitleStep(node, chain, "thinking");
    if (forceNewStep && chain.activeThinkingStep) {
      settleThoughtChainThinking(chain, { autoCollapse: true });
    }
    let step = forceNewStep ? null : chain.activeThinkingStep;
    if (!step) {
      collapseStepsForOverview(chain);
      step = createThoughtStep("thinking", "", "", "searching", {
        collapsible: true,
        collapsed: false,
        title: "思考中…",
        doc: resolveNodeDocument(node)
      });
      step.startTime = Date.now();
      chain.steps.push(step);
      chain.stepsEl.appendChild(step.row);
      chain.activeThinkingStep = step;
      if (!chain.userToggled) {
        setThoughtChainCollapsed(chain, false);
      }
      updateThoughtChainHeader(chain);
      scheduleThinkingTick(chain);
    }
    deps.thinkingBuffer.append(step.bodyEl, text);
    return step;
  }

  function appendStepSources(
    chain: ThoughtChainState,
    step: ThoughtStepState,
    sources: ChatSearchSource[],
    opts: { paid?: boolean; notice?: string } = {}
  ): void {
    if (!sources.length && !opts.notice) {
      return;
    }
    const doc = resolveNodeDocument(step.bodyEl);
    if (!step.sourcesWrap) {
      step.sourcesWrap = doc.createElement("div");
      step.sourcesWrap.className = "chat-search-sources";
      step.sourcesWrap.addEventListener(
        "scroll",
        () => {
          deps.sourcePreview.hide();
          syncSourcesScrollFade(step.sourcesWrap);
        },
        { passive: true }
      );
      step.bodyEl.appendChild(step.sourcesWrap);
    }
    if (opts.notice && !step.sourcesWrap.querySelector(".chat-search-sources-notice")) {
      const notice = doc.createElement("div");
      notice.className = "chat-search-sources-notice";
      notice.textContent = opts.notice;
      step.sourcesWrap.appendChild(notice);
    }
    for (const source of sources) {
      const index = chain.sources.length + 1;
      const marked: ChatSearchSource = opts.paid ? { ...source, paid: true } : source;
      chain.sources.push(marked);
      if (resolveSourceSiteBadge(source.url) !== null) {
        step.validExternalSourceCount += 1;
      }
      const row = doc.createElement("button");
      row.type = "button";
      row.className = "chat-search-source-row";
      row.setAttribute("title", source.url || source.title);

      const idx = doc.createElement("span");
      idx.className = "chat-search-source-idx";
      idx.textContent = String(index);

      const title = doc.createElement("span");
      title.className = "chat-search-source-title";
      title.textContent = source.title || source.url;

      row.append(idx, title);
      if (marked.paid) {
        const badge = doc.createElement("span");
        badge.className = "chat-search-source-paid";
        badge.textContent = "付费";
        row.appendChild(badge);
      }
      const host = extractSourceHost(source.url);
      if (host) {
        const hostEl = doc.createElement("span");
        hostEl.className = "chat-search-source-host";
        hostEl.textContent = host;
        row.appendChild(hostEl);
      }
      row.addEventListener("click", () => {
        deps.sourcePreview.openUrl(source.url);
      });
      deps.sourcePreview.bindAnchor(row, source);
      step.sourcesWrap.appendChild(row);
    }
    setStepCollapsible(step, true, true);
    syncSourcesScrollFade(step.sourcesWrap);
  }

  function appendVideoFrameList(
    step: ThoughtStepState,
    msg: Extract<ChatVideoFrameToolStatusEvent, { status: "done" }>
  ): void {
    const frames = Array.isArray(msg.frames) ? msg.frames.slice(0, 6) : [];
    step.frameCount = typeof msg.resultCount === "number" ? msg.resultCount : frames.length;
    step.expectedFrameCount = msg.expectedCount ?? (frames.length || 1);
    if (!frames.length) {
      return;
    }
    const doc = resolveNodeDocument(step.bodyEl);
    const list = doc.createElement("div");
    list.className = "chat-video-frame-results";
    step.bodyEl.appendChild(list);
    for (const frame of frames) {
      const time = formatVideoFrameTime(frame.currentTime);
      const item = doc.createElement("div");
      item.className = "chat-video-frame-item";
      const button = createChatImageViewButton(frame.image, deps.imageViewer, `视频在 ${time} 的实际画面`);
      button.setAttribute("aria-label", `查看 ${time} 的实际画面`);
      button.title = `查看 ${time} 的实际画面`;
      const caption = doc.createElement("span");
      caption.className = "chat-video-frame-time";
      caption.textContent = time;
      item.append(button, caption);
      list.appendChild(item);
    }
    setStepCollapsible(step, true, false);
  }

  function findSearchSubCall(
    chain: ThoughtChainState,
    callId?: string
  ): { step: ThoughtStepState; subCall: SearchSubCallState } | null {
    if (callId) {
      for (const step of chain.steps) {
        if (step.kind !== "web_search") {
          continue;
        }
        const subCall = step.searchCalls.find((candidate) => candidate.id === callId);
        if (subCall) {
          return { step, subCall };
        }
      }
      return null;
    }
    for (let i = chain.steps.length - 1; i >= 0; i -= 1) {
      const step = chain.steps[i];
      if (!step || step.kind !== "web_search") {
        continue;
      }
      for (let j = step.searchCalls.length - 1; j >= 0; j -= 1) {
        const subCall = step.searchCalls[j];
        if (subCall && subCall.status === "searching") {
          return { step, subCall };
        }
      }
    }
    return null;
  }

  function applySearchStatus(node: HTMLDivElement | null, msg: ChatToolStatusEvent): void {
    if (!node || !node.parentNode || settledSearchTurns.has(node)) {
      return;
    }
    const kind = resolveToolKind(msg);
    const chain = ensureThoughtChain(node, { collapsed: false });
    ensureImplicitSubtitleStep(node, chain, kind);

    const detailText =
      msg.tool === "capture_video_frame_at_time"
        ? formatVideoFrameDetail(msg)
        : msg.tool === "video_navigation"
          ? resolveVideoNavDetail(msg)
          : msg.tool === "read_external_url"
            ? msg.status === "done"
              ? (typeof msg.title === "string" && msg.title.trim()) ||
                (typeof msg.domain === "string" && msg.domain.trim()) ||
                String(msg.query || "")
              : String(msg.query || "") ||
                (typeof msg.domain === "string" ? msg.domain.trim() : "") ||
                (typeof msg.url === "string" ? msg.url.trim() : "")
            : String(msg.query || "");

    if (msg.tool === "video_navigation") {
      const phase = msg.phase ?? "general";
      if (msg.status === "searching") {
        settleThoughtChainThinking(chain, { autoCollapse: true });
        const title = (typeof msg.label === "string" && msg.label.trim()) || defaultVideoNavLabel(phase, "searching");
        const existing = msg.callId ? chain.steps.find((candidate) => candidate.callId === msg.callId) : undefined;
        if (existing && existing.kind === "video_navigation") {
          existing.navPhase = phase;
          existing.row.dataset.navPhase = phase;
          if (detailText) {
            existing.detailEl.textContent = detailText;
          }
          syncStepMarker(existing);
          applyStepStatus(existing, "searching", "进行中…", title);
        } else {
          const step = createThoughtStep("video_navigation", detailText, "进行中…", "searching", {
            ...(msg.callId !== undefined ? { callId: msg.callId } : {}),
            navPhase: phase,
            title,
            collapsible: false,
            collapsed: true,
            doc: resolveNodeDocument(node)
          });
          chain.steps.push(step);
          chain.stepsEl.appendChild(step.row);
        }
        chain.announcerEl.textContent = "";
        if (!chain.userToggled) {
          setThoughtChainCollapsed(chain, false);
        }
        updateThoughtChainHeader(chain);
        return;
      }

      let step = msg.callId
        ? chain.steps.find((candidate) => candidate.callId === msg.callId && candidate.kind === "video_navigation")
        : [...chain.steps].reverse().find((candidate) => candidate.kind === "video_navigation" && candidate.status === "searching");
      if (!step && msg.status === "done") {
        const doneTitle = (typeof msg.label === "string" && msg.label.trim()) || defaultVideoNavLabel(phase, "done");
        step = createThoughtStep("video_navigation", detailText, "已完成", "done", {
          ...(msg.callId !== undefined ? { callId: msg.callId } : {}),
          navPhase: phase,
          title: doneTitle,
          collapsible: false,
          collapsed: true,
          doc: resolveNodeDocument(node)
        });
        chain.steps.push(step);
        chain.stepsEl.appendChild(step.row);
        const runningTools = chain.steps.filter((candidate) => candidate.kind !== "thinking" && candidate.status === "searching");
        updateThoughtChainHeader(chain);
        if (!runningTools.length) {
          announceToolTerminal(chain, step, "done");
        }
        return;
      }
      if (!step || step.status !== "searching") {
        return;
      }
      if (msg.phase) {
        step.navPhase = msg.phase;
        step.row.dataset.navPhase = msg.phase;
        syncStepMarker(step);
      }
      if (detailText) {
        step.detailEl.textContent = detailText;
      }
      if (msg.status === "failed") {
        applyStepStatus(step, "failed", "视频导航失败", defaultVideoNavLabel(step.navPhase, "failed"));
      } else if (msg.status === "cancelled") {
        applyStepStatus(step, "cancelled", "已取消", defaultVideoNavLabel(step.navPhase, "cancelled"));
      } else {
        applyStepStatus(step, "done", "已完成", resolveVideoNavDoneTitle(step, msg.label));
      }
      const runningTools = chain.steps.filter((candidate) => candidate.kind !== "thinking" && candidate.status === "searching");
      updateThoughtChainHeader(chain);
      if (!runningTools.length) {
        announceToolTerminal(chain, step, msg.status);
      }
      return;
    }

    if (msg.status === "searching") {
      settleThoughtChainThinking(chain, { autoCollapse: true });

      if (kind === "web_search") {
        if (msg.callId && findSearchSubCall(chain, msg.callId)) {
          return;
        }
        const lastStep = chain.steps[chain.steps.length - 1];
        let step: ThoughtStepState;
        if (lastStep && lastStep.kind === "web_search") {
          step = lastStep;
        } else {
          step = createThoughtStep("web_search", detailText, "搜索中…", "searching", {
            collapsible: false,
            collapsed: true,
            doc: resolveNodeDocument(node)
          });
          chain.steps.push(step);
          chain.stepsEl.appendChild(step.row);
        }
        step.searchCalls.push({
          ...(msg.callId !== undefined ? { id: msg.callId } : {}),
          query: detailText,
          status: "searching",
          resultCount: 0,
          platform: ""
        });
        syncMergedSearchStep(step);
        chain.announcerEl.textContent = "";
        if (!chain.userToggled) {
          setThoughtChainCollapsed(chain, false);
        }
        updateThoughtChainHeader(chain);
        return;
      }

      const implicitSub =
        kind === "read_subtitles"
          ? chain.steps.find((candidate) => candidate.kind === "read_subtitles" && candidate.implicit)
          : undefined;
      if (implicitSub) {
        implicitSub.implicit = false;
        if (msg.callId !== undefined) {
          implicitSub.callId = msg.callId;
        } else {
          delete implicitSub.callId;
        }
        implicitSub.detailEl.textContent = detailText;
        applyStepStatus(implicitSub, "searching", "读取中…");
        chain.announcerEl.textContent = "";
        updateThoughtChainHeader(chain);
        return;
      }
      const existing = msg.callId ? chain.steps.find((candidate) => candidate.callId === msg.callId) : undefined;
      if (existing) {
        return;
      }
      const runningMeta =
        kind === "capture_video_frame_at_time"
          ? "截取中…"
          : kind === "read_transcript_range"
            ? "精读中…"
            : kind === "custom_tool"
              ? "执行中…"
              : "读取中…";
      const customStepTitle =
        msg.tool === "custom_tool"
          ? (typeof msg.label === "string" && msg.label.trim()) || msg.toolName || "工具调用"
          : undefined;
      const step = createThoughtStep(kind, detailText, runningMeta, "searching", {
        ...(msg.callId !== undefined ? { callId: msg.callId } : {}),
        ...(customStepTitle !== undefined ? { title: customStepTitle } : {}),
        collapsible: false,
        collapsed: true,
        doc: resolveNodeDocument(node)
      });
      chain.steps.push(step);
      chain.stepsEl.appendChild(step.row);
      chain.announcerEl.textContent = "";
      if (!chain.userToggled) {
        setThoughtChainCollapsed(chain, false);
      }
      updateThoughtChainHeader(chain);
      return;
    }

    if (msg.tool === "web_search" || msg.tool === undefined) {
      const matched = findSearchSubCall(chain, msg.callId);
      if (!matched || matched.subCall.status !== "searching") {
        return;
      }
      const { step, subCall } = matched;
      if (msg.status === "failed" || msg.status === "cancelled") {
        subCall.status = msg.status;
      } else if (msg.status === "done") {
        subCall.status = "done";
        subCall.platform = String(msg.platform || "").trim();
        subCall.resultCount =
          typeof msg.resultCount === "number"
            ? msg.resultCount
            : Array.isArray(msg.sources)
              ? msg.sources.length
              : 0;
        if (Array.isArray(msg.sources) && (msg.sources.length || msg.paidFallbackNotice)) {
          appendStepSources(chain, step, msg.sources, {
            ...(msg.paid !== undefined ? { paid: msg.paid } : {}),
            ...(msg.paidFallbackNotice !== undefined ? { notice: msg.paidFallbackNotice } : {})
          });
        }
      }
      syncMergedSearchStep(step);
      const runningTools = chain.steps.filter((candidate) => candidate.kind !== "thinking" && candidate.status === "searching");
      updateThoughtChainHeader(chain);
      if (!runningTools.length) {
        announceToolTerminal(chain, step, msg.status);
      }
      return;
    }

    let step = msg.callId
      ? chain.steps.find((candidate) => candidate.callId === msg.callId)
      : [...chain.steps].reverse().find((candidate) => candidate.kind === kind && candidate.status === "searching");

    if (!step && kind === "read_subtitles") {
      const implicitSub = chain.steps.find((candidate) => candidate.kind === "read_subtitles" && candidate.implicit);
      if (implicitSub) {
        implicitSub.implicit = false;
        if (msg.callId !== undefined) {
          implicitSub.callId = msg.callId;
        } else {
          delete implicitSub.callId;
        }
        implicitSub.detailEl.textContent = detailText;
        step = implicitSub;
      } else {
        step = createThoughtStep(kind, detailText, "", "searching", {
          ...(msg.callId !== undefined ? { callId: msg.callId } : {}),
          collapsible: false,
          collapsed: true,
          doc: resolveNodeDocument(node)
        });
        chain.steps.push(step);
        chain.stepsEl.appendChild(step.row);
      }
    }

    if (!step || step.status !== "searching") {
      return;
    }

    if (msg.status === "failed" || msg.status === "cancelled") {
      const failureText =
        kind === "capture_video_frame_at_time"
          ? "未取到画面，已按文字继续"
          : kind === "read_transcript_range"
            ? "逐字稿精读失败"
            : kind === "read_external_url"
              ? "外链读取失败"
              : kind === "custom_tool"
                ? "执行失败"
                : "字幕读取失败";
      applyStepStatus(step, msg.status, msg.status === "failed" ? failureText : "已取消");
    } else if (msg.tool === "capture_video_frame_at_time") {
      appendVideoFrameList(step, msg);
      const missing = Math.max(0, step.expectedFrameCount - step.frameCount);
      applyStepStatus(step, "done", `${step.frameCount} 张${missing ? `，缺失 ${missing} 张` : ""}`);
    } else if (msg.tool === "read_transcript_range") {
      if (detailText) {
        step.detailEl.textContent = detailText;
      }
      if (typeof msg.resultCount === "number") {
        step.resultCount = msg.resultCount;
      } else {
        delete step.resultCount;
      }
      const metaText =
        typeof msg.resultCount === "number"
          ? msg.truncated
            ? `${msg.resultCount} 条（已截断）`
            : `${msg.resultCount} 条`
          : "已完成";
      applyStepStatus(step, "done", metaText);
    } else if (msg.tool === "read_external_url") {
      if (detailText) {
        step.detailEl.textContent = detailText;
      }
      const viaLabel = formatExternalUrlViaLabel(msg.via);
      const metaText = viaLabel
        ? msg.truncated
          ? `${viaLabel} · 已截断`
          : viaLabel
        : msg.truncated
          ? "已截断"
          : "已完成";
      const resolvedSources: ChatSearchSource[] =
        Array.isArray(msg.sources) && msg.sources.length > 0
          ? msg.sources
          : msg.url
            ? [
                {
                  title: msg.title || msg.domain || msg.url,
                  url: msg.url,
                  snippet: ""
                }
              ]
            : [];
      if (resolvedSources.length > 0) {
        appendStepSources(chain, step, resolvedSources);
      }
      applyStepStatus(step, "done", metaText);
    } else if (msg.tool === "custom_tool") {
      if (detailText) {
        step.detailEl.textContent = detailText;
      }
      if (typeof msg.resultCount === "number") {
        step.resultCount = msg.resultCount;
      }
      const metaText =
        typeof msg.meta === "string" && msg.meta.trim()
          ? msg.meta.trim()
          : typeof msg.resultCount === "number"
            ? `${msg.resultCount} 项`
            : "已完成";
      applyStepStatus(step, "done", metaText);
    } else if (msg.tool === "read_subtitles") {
      if (typeof msg.resultCount === "number") {
        step.resultCount = msg.resultCount;
      } else {
        delete step.resultCount;
      }
      applyStepStatus(step, "done", typeof msg.resultCount === "number" ? `${msg.resultCount} 处` : "已完成");
    }

    const runningTools = chain.steps.filter((candidate) => candidate.kind !== "thinking" && candidate.status === "searching");
    updateThoughtChainHeader(chain);
    if (!runningTools.length) {
      announceToolTerminal(chain, step, msg.status);
    }
  }

  function showToolApproval(
    node: HTMLDivElement | null,
    request: ToolApprovalRequest,
    onDecision: (decision: ToolApprovalDecision) => void
  ): ToolApprovalCardHandle | null {
    if (!node || !node.parentNode || settledSearchTurns.has(node)) {
      return null;
    }
    const chain = ensureThoughtChain(node, { collapsed: false });
    settleThoughtChainThinking(chain, { autoCollapse: true });
    const existing = chain.approvalCards.get(request.requestId);
    if (existing) {
      existing.dispose();
      existing.root.remove();
      chain.approvalCards.delete(request.requestId);
    }
    const card = createToolApprovalCard({
      doc: resolveNodeDocument(node),
      request,
      onDecision: (decision) => {
        updateThoughtChainHeader(chain);
        onDecision(decision);
      }
    });
    chain.approvalCards.set(request.requestId, card);
    chain.stepsEl.appendChild(card.root);
    setThoughtChainCollapsed(chain, false);
    updateThoughtChainHeader(chain);
    chain.announcerEl.setAttribute("role", "alert");
    chain.announcerEl.setAttribute("aria-live", "assertive");
    chain.announcerEl.textContent = `需要确认：${request.title}`;
    card.focusPrimary();
    return card;
  }

  function cancelToolApproval(node: HTMLDivElement | null, requestId?: string): void {
    if (!node) {
      return;
    }
    const chain = thoughtChainStates.get(node);
    if (!chain || chain.approvalCards.size === 0) {
      return;
    }
    let changed = false;
    if (requestId) {
      const card = chain.approvalCards.get(requestId);
      if (card && card.getState() === "pending") {
        card.settle("cancelled");
        changed = true;
      }
    } else {
      for (const card of chain.approvalCards.values()) {
        if (card.getState() === "pending") {
          card.settle("cancelled");
          changed = true;
        }
      }
    }
    if (changed) {
      updateThoughtChainHeader(chain);
    }
  }

  function settleTools(node: HTMLDivElement | null, status: "failed" | "cancelled"): void {
    if (!node) {
      return;
    }
    settledSearchTurns.add(node);
    deps.sourcePreview.hide();
    const chain = thoughtChainStates.get(node);
    if (!chain) {
      return;
    }
    let settledApproval = false;
    for (const card of chain.approvalCards.values()) {
      if (card.getState() === "pending") {
        card.settle("cancelled");
        settledApproval = true;
      }
    }
    const runningTools = chain.steps.filter((step) => step.kind !== "thinking" && step.status === "searching");
    if (!runningTools.length) {
      if (settledApproval) {
        updateThoughtChainHeader(chain);
      }
      return;
    }
    for (const step of runningTools) {
      if (step.kind === "web_search") {
        for (const subCall of step.searchCalls) {
          if (subCall.status === "searching") {
            subCall.status = status;
          }
        }
        syncMergedSearchStep(step);
        continue;
      }
      if (step.kind === "video_navigation") {
        applyStepStatus(
          step,
          status,
          status === "failed" ? "视频导航失败" : "已取消",
          defaultVideoNavLabel(step.navPhase, status)
        );
        continue;
      }
      const failureText =
        step.kind === "capture_video_frame_at_time"
          ? "未取到画面，已按文字继续"
          : step.kind === "read_transcript_range"
            ? "逐字稿精读失败"
            : step.kind === "read_external_url"
              ? "外链读取失败"
              : step.kind === "custom_tool"
                ? "执行失败"
                : "字幕读取失败";
      applyStepStatus(step, status, status === "failed" ? failureText : "已取消");
    }
    const latest = runningTools[runningTools.length - 1];
    updateThoughtChainHeader(chain);
    if (latest) {
      announceToolTerminal(chain, latest, status);
    }
  }

  function takeSearchSources(node: HTMLDivElement | null): ChatSearchSource[] {
    if (!node) {
      return [];
    }
    deps.sourcePreview.hide();
    return thoughtChainStates.get(node)?.sources.slice() ?? [];
  }

  function cancelAllMotion(): void {
    for (const chain of Array.from(activeMotionChains)) {
      if (!chain.root.isConnected || deps.messages.contains(chain.root)) {
        clearChainMotionExemptions(chain);
      }
    }
  }

  function clearThoughtChain(node: HTMLDivElement | null): void {
    if (!node) {
      return;
    }
    const chain = thoughtChainStates.get(node);
    if (chain) {
      cancelChainThinkingFrames(chain);
      disposeThoughtChainMotion(chain);
      for (const card of chain.approvalCards.values()) {
        card.dispose();
      }
      chain.approvalCards.clear();
      chain.root.remove();
    }
    thoughtChainStates.delete(node);
    settledSearchTurns.delete(node);
    deps.sourcePreview.hide();
  }

  function buildHistoryTimelineSteps(
    chain: ThoughtChainState,
    timeline: readonly HistoryTimelineStep[],
    doc: Document
  ): ThoughtStepState[] {
    const built: ThoughtStepState[] = [];
    for (const item of timeline) {
      if (item.kind === "thinking") {
        if (!item.text.trim()) {
          continue;
        }
        built.push(
          createThoughtStep("thinking", "", "", "done", {
            thinkingText: item.text,
            collapsible: true,
            collapsed: true,
            title: "思考已完成",
            doc
          })
        );
      } else if (item.kind === "web_search") {
        const step = createThoughtStep("web_search", "", "", "done", {
          collapsible: false,
          collapsed: true,
          doc
        });
        item.queries.forEach((query, i) => {
          step.searchCalls.push({
            query,
            status: "done",
            resultCount: item.resultCounts[i] ?? 0,
            platform: ""
          });
        });
        if (!step.searchCalls.length && item.sources.length) {
          step.searchCalls.push({
            query: "",
            status: "done",
            resultCount: item.sources.length,
            platform: ""
          });
        }
        if (item.sources.length) {
          appendStepSources(chain, step, item.sources);
        }
        syncMergedSearchStep(step);
        built.push(step);
      } else if (item.kind === "capture_video_frame_at_time") {
        const step = createThoughtStep("capture_video_frame_at_time", item.detail, "已完成", "done", {
          collapsible: false,
          collapsed: true,
          doc
        });
        step.frameCount = item.count;
        built.push(step);
      } else if (item.kind === "read_subtitles") {
        const step = createThoughtStep(
          "read_subtitles",
          item.detail,
          typeof item.resultCount === "number" ? `${item.resultCount} 处` : "已完成",
          "done",
          {
            collapsible: false,
            collapsed: true,
            doc
          }
        );
        if (typeof item.resultCount === "number") {
          step.resultCount = item.resultCount;
        }
        built.push(step);
      } else if (item.kind === "read_transcript_range") {
        const step = createThoughtStep(
          "read_transcript_range",
          item.detail,
          typeof item.resultCount === "number" ? `${item.resultCount} 条` : "已完成",
          "done",
          {
            collapsible: false,
            collapsed: true,
            doc
          }
        );
        if (typeof item.resultCount === "number") {
          step.resultCount = item.resultCount;
        }
        built.push(step);
      } else if (item.kind === "read_external_url") {
        const viaLabel = formatExternalUrlViaLabel(item.via);
        const step = createThoughtStep(
          "read_external_url",
          item.title || item.domain || item.detail,
          viaLabel || "已完成",
          "done",
          {
            collapsible: false,
            collapsed: true,
            doc
          }
        );
        if (item.sources.length) {
          appendStepSources(chain, step, item.sources);
        }
        built.push(step);
      } else if (item.kind === "custom_tool") {
        const step = createThoughtStep(
          "custom_tool",
          item.detail,
          "已完成",
          "done",
          {
            title: item.label,
            collapsible: false,
            collapsed: true,
            doc
          }
        );
        built.push(step);
      }
    }
    return built;
  }

  function attachHistorySearchToThoughtChain(node: HTMLDivElement, turn: HistorySearchTurn): void {
    const doc = resolveNodeDocument(node);
    const existing = thoughtChainStates.get(node);
    const chain = existing ?? buildThoughtChainShell({ collapsed: true }, doc);
    if (!existing) {
      thoughtChainStates.set(node, chain);
      const uniqueTs = new Set(
        Array.from(node.querySelectorAll<HTMLElement>(".chat-timestamp-link"))
          .map((el) => el.dataset.timestampSeconds)
          .filter(Boolean)
      );
      chain.citedSubtitleCount = uniqueTs.size;
      node.prepend(chain.root);
    }

    const timeline: HistoryTimelineStep[] =
      Array.isArray(turn.timeline) && turn.timeline.length > 0
        ? turn.timeline
        : turn.queries.length || turn.sources.length
          ? [
              {
                kind: "web_search",
                queries: turn.queries,
                resultCounts: turn.resultCounts,
                sources: turn.sources
              }
            ]
          : [];

    const historyRows = buildHistoryTimelineSteps(chain, timeline, doc);
    const firstThinking = chain.steps.find((step) => step.kind === "thinking");
    if (firstThinking) {
      const insertIdx = chain.steps.indexOf(firstThinking);
      chain.steps.splice(insertIdx, 0, ...historyRows);
      for (const row of historyRows) {
        chain.stepsEl.insertBefore(row.row, firstThinking.row);
      }
    } else {
      chain.steps.push(...historyRows);
      for (const row of historyRows) {
        chain.stepsEl.appendChild(row.row);
      }
    }

    if (!chain.stoppedWithoutBody) {
      collapseStepsForOverview(chain, { immediate: true });
      setThoughtChainCollapsed(chain, true, { immediate: true });
    }
    updateThoughtChainHeader(chain, { immediate: true });
  }

  function applyTerminalThinkingFallback(
    node: HTMLDivElement,
    opts: TerminalThinkingFallbackOptions
  ): HTMLDivElement | null {
    if (opts.mode === "message") {
      let chain = thoughtChainStates.get(node);
      if (chain) {
        chain.stoppedWithoutBody = false;
        settleThoughtChainThinking(chain, { autoCollapse: true });
        collapseStepsForOverview(chain);
        chain.citedSubtitleCount = opts.citedSubtitleCount;
        setThoughtChainCollapsed(chain, true);
        updateThoughtChainHeader(chain);
        return chain.root;
      }
      if (typeof opts.thinking === "string" && opts.thinking.trim()) {
        const doc = resolveNodeDocument(node);
        chain = buildThoughtChainShell({ collapsed: true }, doc);
        const step = createThoughtStep("thinking", "", "", "done", {
          thinkingText: opts.thinking,
          collapsible: true,
          collapsed: true,
          title: "思考已完成",
          doc
        });
        chain.steps.push(step);
        chain.stepsEl.appendChild(step.row);
        chain.citedSubtitleCount = opts.citedSubtitleCount;
        thoughtChainStates.set(node, chain);
        updateThoughtChainHeader(chain, { immediate: true });
        return chain.root;
      }
      return null;
    }

    if (opts.mode === "stopped-without-body") {
      let chain = thoughtChainStates.get(node);
      if (opts.createIfMissing) {
        if (!chain && typeof opts.thinking === "string" && opts.thinking.trim()) {
          const doc = resolveNodeDocument(node);
          chain = buildThoughtChainShell({ collapsed: false }, doc);
          const step = createThoughtStep("thinking", "", "", "cancelled", {
            thinkingText: opts.thinking,
            collapsible: true,
            collapsed: false,
            title: "思考已停止",
            doc
          });
          chain.steps.push(step);
          chain.stepsEl.appendChild(step.row);
          thoughtChainStates.set(node, chain);
        }
        if (!chain) {
          return null;
        }
      } else if (!chain || (chain.steps.length === 0 && chain.approvalCards.size === 0)) {
        return null;
      }
      chain.stoppedWithoutBody = true;
      const lastStopped = settleThoughtChainThinking(chain, { stopped: true, autoCollapse: false });
      collapseStepsForOverview(chain, { exclude: lastStopped ?? chain.steps[chain.steps.length - 1] ?? null });
      setThoughtChainCollapsed(chain, false);
      updateThoughtChainHeader(chain);
      return chain.root;
    }

    const chain = thoughtChainStates.get(node);
    const keepChain = Boolean(
      chain && (chain.steps.some((step) => step.kind !== "thinking") || chain.approvalCards.size > 0)
    );
    if (chain) {
      settleThoughtChainThinking(chain, { stopped: true, autoCollapse: true });
      collapseStepsForOverview(chain);
      setThoughtChainCollapsed(chain, true);
      updateThoughtChainHeader(chain);
    }
    return keepChain && chain ? chain.root : null;
  }

  return {
    beginInPlaceEdit,
    setSubtitleContextCount,
    flushPendingThinking,
    cancelAllThinkingFrames,
    collapseOnBodyStart,
    appendThinkingStep,
    applySearchStatus,
    showToolApproval,
    cancelToolApproval,
    completeVideoNavigation,
    settleTools,
    takeSearchSources,
    clearThoughtChain,
    cancelAllMotion,
    attachHistorySearchToThoughtChain,
    applyTerminalThinkingFallback
  };
}
