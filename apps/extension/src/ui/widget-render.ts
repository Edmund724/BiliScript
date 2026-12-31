import { registerDetachedDocumentCleanup } from "../reader/window/detached.js";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isElementNode,
  isHtmlElement,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener
} from "@biliscript/reader/shared/cross-doc";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import {
  GRAPHIC_TOOLS_CLASS,
  ensureGraphicCardToolbar,
  expandGraphic
} from "@biliscript/reader/ui/graphic-card-shell";
import { widgetHost } from "@biliscript/reader/ui/widget-player";
import {
  WIDGET_BLOCK_ATTR,
  WIDGET_BLOCK_SELECTOR,
  WIDGET_SOURCE_SELECTOR
} from "@biliscript/reader/ui/markdown-block-constants";
import { resolveIntersectionObserver } from "@biliscript/reader/ui/viewport-hydrate";
import {
  WIDGET_DEFAULT_HEIGHT,
  WIDGET_HANDSHAKE_TIMEOUT_MS,
  WIDGET_INLINE_MAX_HEIGHT,
  WIDGET_MAX_HEIGHT,
  clampInlineWidgetHeight,
  clampWidgetHeight,
  parseWidgetPortMessage,
  parseWidgetToHostMessage,
  readHostWidgetThemeSnapshot,
  type HostToWidgetInitMessage,
  type HostToWidgetModeMessage,
  type HostToWidgetTimeMessage,
  type HostToWidgetThemeMessage,
  type HostToWidgetVisibilityMessage
} from "./widget-protocol.js";
import { addWidgetRepair, getWidgetParameters, setWidgetParameters, updateWidgetLayoutNotice } from "./widget-actions.js";
import { buildWidgetSandboxDocument } from "./widget-sandbox-doc.js";

const WIDGET_STAGE_CLASS = "biliscript-md-widget-stage";
const WIDGET_TITLE = "交互工具";
const WIDGET_FRAME_CLASS = "biliscript-md-widget-frame";
const WIDGET_FALLBACK_CLASS = "biliscript-md-widget-fallback";
const WIDGET_HIBERNATED_CLASS = "biliscript-md-widget-hibernated";
const WIDGET_WAKE_BTN_CLASS = "biliscript-md-widget-wake-btn";
const WIDGET_ID_ATTR = "data-biliscript-widget-id";
const WIDGET_SANDBOX_PAGE = "entry/widget-sandbox.html";
const WIDGET_SCOPE_SELECTOR =
  ".chat-messages, #biliscript-reading-chat-messages, #biliscript-reading-view";

const WIDGET_TIMEOUT_MESSAGE = "当前宿主安全策略已限制交互脚本，可展开查看或复制源码";
const WIDGET_RUNTIME_ERROR_MESSAGE = "交互微件运行异常，已显示源码";
const WIDGET_EMPTY_MESSAGE = "交互微件内容为空，已显示源码";
const WIDGET_WAKE_LABEL = "恢复交互微件";

export const WIDGET_MAX_ACTIVE_INSTANCES = 3;

export interface MountedWidgetRecord {
  readonly widgetId: string;
  readonly block: Element;
  readonly iframe: HTMLIFrameElement;
  hostWindow: Window | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  interactionController: AbortController | null;
  ready: boolean;
  height: number;
  reportedHeight: number;
  overflowX: boolean;
  lastActiveAt: number;
  inViewport: boolean;
  paused: boolean;
  watching: boolean;
  lastTime: number | null;
  port: MessagePort | null;
}

export type WidgetSeekHandler = (seconds: number, record: MountedWidgetRecord) => void;

const mountedInstances = new Map<string, MountedWidgetRecord>();
const windowListeners = new Map<Window, (event: MessageEvent) => void>();
let lifecycleObserver: IntersectionObserver | null = null;
let lifecycleObserverDoc: Document | null = null;
let widgetSeekHandler: WidgetSeekHandler | null = null;
let widgetIdSeq = 0;
let widgetActivitySeq = 0;

export function setWidgetSeekHandler(handler: WidgetSeekHandler | null): () => void {
  const previous = widgetSeekHandler;
  widgetSeekHandler = handler;
  return () => {
    if (widgetSeekHandler === handler) {
      widgetSeekHandler = previous;
    }
  };
}

function nextWidgetId(): string {
  return `biliscript-widget-${++widgetIdSeq}`;
}

function touchWidgetRecord(record: MountedWidgetRecord): void {
  record.lastActiveAt = ++widgetActivitySeq;
}

function readWidgetSource(block: Element): string {
  return block.querySelector(`${WIDGET_SOURCE_SELECTOR} code`)?.textContent ?? "";
}

function readSavedWidgetHeight(block: Element): number {
  if (!isHtmlElement(block)) {
    return WIDGET_DEFAULT_HEIGHT;
  }
  const parsed = Number(block.dataset.biliscriptWidgetHeight);
  return clampInlineWidgetHeight(parsed) ?? WIDGET_DEFAULT_HEIGHT;
}

function resolveWidgetScope(block: Element): Element | Document {
  return block.closest(WIDGET_SCOPE_SELECTOR) ?? resolveNodeDocument(block);
}

function isWindowClosedSafe(win: Window | null): boolean {
  if (!win) {
    return true;
  }
  try {
    return win.closed === true;
  } catch {
    return true;
  }
}

function doesWindowMatchDocument(win: Window | null, targetDoc: Document): boolean {
  if (!win) {
    return false;
  }
  try {
    if (targetDoc.defaultView && win === targetDoc.defaultView) {
      return true;
    }
    return win.document === targetDoc;
  } catch {
    return false;
  }
}

function clearHandshakeTimer(record: MountedWidgetRecord): void {
  if (record.handshakeTimer !== null) {
    globalThis.clearTimeout(record.handshakeTimer);
    record.handshakeTimer = null;
  }
}

function abortInteractionController(record: MountedWidgetRecord): void {
  if (record.interactionController) {
    record.interactionController.abort();
    record.interactionController = null;
  }
}

function attachWidgetInteractionListener(record: MountedWidgetRecord): void {
  abortInteractionController(record);
  const controller = new AbortController();
  const onInteract = (): void => {
    touchWidgetRecord(record);
  };
  record.block.addEventListener("pointerdown", onInteract, {
    passive: true,
    signal: controller.signal
  });
  record.block.addEventListener("focusin", onInteract, {
    passive: true,
    signal: controller.signal
  });
  record.interactionController = controller;
}

function resetLifecycleObserver(): void {
  if (lifecycleObserver) {
    try {
      lifecycleObserver.disconnect();
    } catch {
    }
    lifecycleObserver = null;
  }
  lifecycleObserverDoc = null;
}

function unobserveWidgetBlock(block: Element): void {
  if (!lifecycleObserver) {
    return;
  }
  try {
    lifecycleObserver.unobserve(block);
  } catch {
  }
}

function ensureLifecycleObserver(block: Element): IntersectionObserver | null {
  const doc = resolveNodeDocument(block);
  if (lifecycleObserver && lifecycleObserverDoc !== doc) {
    resetLifecycleObserver();
  }
  if (lifecycleObserver) {
    return lifecycleObserver;
  }
  const Obs = resolveIntersectionObserver(block);
  if (typeof Obs !== "function") {
    return null;
  }
  lifecycleObserverDoc = doc;
  lifecycleObserver = new Obs((entries) => {
    for (const entry of entries) {
      const target = entry.target;
      if (!target.isConnected) {
        unobserveWidgetBlock(target);
        continue;
      }
      const status = target.getAttribute(WIDGET_BLOCK_ATTR);
      if (status === "hibernated") {
        if (entry.isIntersecting) {
          unobserveWidgetBlock(target);
          wakeHibernatedWidget(target);
        }
        continue;
      }
      const widgetId = target.getAttribute(WIDGET_ID_ATTR);
      if (!widgetId) {
        unobserveWidgetBlock(target);
        continue;
      }
      const record = mountedInstances.get(widgetId);
      if (!record) {
        unobserveWidgetBlock(target);
        continue;
      }
      record.inViewport = entry.isIntersecting;
      if (entry.isIntersecting) {
        touchWidgetRecord(record);
        sendVisibilityToWidget(record, false);
      } else {
        enforceActiveWidgetLimit(resolveWidgetScope(record.block));
        if (mountedInstances.get(widgetId) === record) {
          sendVisibilityToWidget(record, true);
        }
      }
    }
  });
  return lifecycleObserver;
}

function observeWidgetLifecycle(block: Element): void {
  const obs = ensureLifecycleObserver(block);
  if (!obs) {
    return;
  }
  try {
    obs.observe(block);
  } catch {
  }
}

function isWidgetOffscreen(record: MountedWidgetRecord): boolean {
  if (record.iframe.closest(".biliscript-widget-dialog")) return false;
  if (!record.inViewport || !record.block.isConnected) {
    return true;
  }
  const rect = record.block.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return false;
  }
  const win = resolveNodeWindow(record.block);
  return rect.bottom < 0 || rect.top > win.innerHeight;
}

function releaseUnusedWindowListeners(): void {
  const activeWindows = new Set<Window>();
  for (const record of mountedInstances.values()) {
    if (record.hostWindow && !isWindowClosedSafe(record.hostWindow)) {
      activeWindows.add(record.hostWindow);
    }
  }
  for (const [win, listener] of Array.from(windowListeners.entries())) {
    if (isWindowClosedSafe(win) || !activeWindows.has(win)) {
      safeRemoveListener(win, "message", listener);
      windowListeners.delete(win);
    }
  }
}

function clearRecordRuntimeResources(record: MountedWidgetRecord): void {
  record.iframe.closest<HTMLDialogElement>(".biliscript-widget-dialog")?.close();
  record.port?.close();
  record.port = null;
  clearHandshakeTimer(record);
  abortInteractionController(record);
  unobserveWidgetBlock(record.block);
  record.hostWindow = null;
}

function unregisterWidget(record: MountedWidgetRecord): void {
  mountedInstances.delete(record.widgetId);
  clearRecordRuntimeResources(record);
}

function pruneDisconnectedInstances(excludeWidgetId?: string): void {
  for (const record of Array.from(mountedInstances.values())) {
    if (record.widgetId === excludeWidgetId) {
      continue;
    }
    if (!record.block.isConnected || !record.iframe.isConnected) {
      unregisterWidget(record);
    }
  }
  releaseUnusedWindowListeners();
}

function ensureWindowMessageListener(win: Window): void {
  if (windowListeners.has(win) || isWindowClosedSafe(win)) {
    return;
  }
  const listener = (event: MessageEvent): void => {
    handleWidgetMessageEvent(event);
  };
  win.addEventListener("message", listener);
  windowListeners.set(win, listener);
}

export function disposeWidgetInstance(widgetId: string): void {
  const record = mountedInstances.get(widgetId);
  if (!record) {
    return;
  }
  unregisterWidget(record);
  record.iframe.remove();
  releaseUnusedWindowListeners();
}

export function disposeAllWidgets(root?: ParentNode | null): void {
  if (!root) {
    const records = Array.from(mountedInstances.values());
    mountedInstances.clear();
    for (const record of records) {
      clearRecordRuntimeResources(record);
      record.iframe.remove();
    }
    resetLifecycleObserver();
    releaseUnusedWindowListeners();
    return;
  }
  for (const record of Array.from(mountedInstances.values())) {
    if (root.contains(record.block)) {
      unregisterWidget(record);
      record.iframe.remove();
    }
  }
  releaseUnusedWindowListeners();
}

function clearWidgetDisplay(block: Element): void {
  block.querySelector(`:scope > .${WIDGET_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${WIDGET_HIBERNATED_CLASS}`)?.remove();
  block.querySelector(`:scope > .${WIDGET_FALLBACK_CLASS}`)?.remove();
}

function appendHibernatedPlaceholder(block: Element, lockedHeight: number): void {
  const doc = resolveCreationDocument(block);
  const holder = doc.createElement("div");
  holder.className = WIDGET_HIBERNATED_CLASS;
  holder.style.height = `${lockedHeight}px`;
  holder.style.minHeight = `${lockedHeight}px`;

  const wakeBtn = doc.createElement("button");
  wakeBtn.type = "button";
  wakeBtn.className = WIDGET_WAKE_BTN_CLASS;
  wakeBtn.textContent = WIDGET_WAKE_LABEL;
  wakeBtn.addEventListener("click", () => {
    wakeHibernatedWidget(block);
  });

  holder.appendChild(wakeBtn);
  block.appendChild(holder);
}

function hibernateWidgetInstance(widgetId: string): void {
  const record = mountedInstances.get(widgetId);
  if (!record) {
    return;
  }
  const block = record.block;
  const lockedHeight = clampInlineWidgetHeight(record.height) ?? readSavedWidgetHeight(block);

  disposeWidgetInstance(widgetId);

  if (!block.isConnected) {
    return;
  }
  clearWidgetDisplay(block);
  block.setAttribute(WIDGET_BLOCK_ATTR, "hibernated");
  if (isHtmlElement(block)) {
    block.dataset.biliscriptWidgetHeight = String(lockedHeight);
  }
  appendHibernatedPlaceholder(block, lockedHeight);
  ensureGraphicCardToolbar(block, {
    title: WIDGET_TITLE,
    getSource: () => readWidgetSource(block)
  });
  observeWidgetLifecycle(block);
}

function enforceActiveWidgetLimit(
  scope: Element | Document,
  protectedWidgetId?: string
): void {
  pruneDisconnectedInstances(protectedWidgetId);
  const scoped = Array.from(mountedInstances.values()).filter(
    (record) => resolveWidgetScope(record.block) === scope
  );
  if (scoped.length <= WIDGET_MAX_ACTIVE_INSTANCES) {
    return;
  }
  const candidates = scoped
    .filter((record) => record.widgetId !== protectedWidgetId && isWidgetOffscreen(record))
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt);

  let activeCount = scoped.length;
  for (const victim of candidates) {
    if (activeCount <= WIDGET_MAX_ACTIVE_INSTANCES) {
      break;
    }
    hibernateWidgetInstance(victim.widgetId);
    activeCount -= 1;
  }
}

function wakeHibernatedWidget(block: Element): void {
  if (!block.isConnected || block.getAttribute(WIDGET_BLOCK_ATTR) !== "hibernated") {
    return;
  }
  const source = readWidgetSource(block);
  if (!source.trim()) {
    markWidgetFallback(block, WIDGET_EMPTY_MESSAGE);
    return;
  }
  mountWidgetSandbox(block);
}

function markWidgetFallback(block: Element, message: string, detail = ""): void {
  const existingId = block.getAttribute(WIDGET_ID_ATTR);
  if (existingId) {
    disposeWidgetInstance(existingId);
  }
  clearWidgetDisplay(block);
  const note = resolveCreationDocument(block).createElement("div");
  note.className = WIDGET_FALLBACK_CLASS;
  const trimmedDetail = detail.trim();
  note.textContent = trimmedDetail ? `${message}（${trimmedDetail.slice(0, 120)}）` : message;
  block.querySelector(".biliscript-widget-quote")?.remove();
  updateWidgetLayoutNotice(block, false, false);
  if (message !== WIDGET_TIMEOUT_MESSAGE) addWidgetRepair(block, note, note.textContent);
  block.appendChild(note);
  block.setAttribute(WIDGET_BLOCK_ATTR, "error");
  ensureGraphicCardToolbar(block, {
    title: WIDGET_TITLE,
    getSource: () => readWidgetSource(block)
  });
}

function resolveSandboxFrameUrl(widgetId: string): string | null {
  if (isFirefoxRuntime()) {
    return null;
  }
  try {
    const getUrl = typeof chrome !== "undefined" ? chrome.runtime?.getURL : undefined;
    if (typeof getUrl !== "function") {
      return null;
    }
    const base = getUrl(WIDGET_SANDBOX_PAGE);
    if (typeof base !== "string" || !base.startsWith("chrome-extension://")) {
      return null;
    }
    return `${base}?widgetId=${encodeURIComponent(widgetId)}`;
  } catch {
    return null;
  }
}

function sendInitToWidget(record: MountedWidgetRecord): boolean {
  const targetWindow = record.iframe.contentWindow;
  if (!targetWindow) {
    markWidgetFallback(record.block, WIDGET_RUNTIME_ERROR_MESSAGE);
    return false;
  }
  const payload: HostToWidgetInitMessage = {
    type: "biliscript-widget:init",
    widgetId: record.widgetId,
    html: readWidgetSource(record.block),
    state: getWidgetParameters(record.block),
    expanded: isWidgetExpanded(record),
    ...readHostWidgetThemeSnapshot(record.block)
  };
  record.port?.close();
  const { port1, port2 } = new MessageChannel();
  record.port = port1;
  port1.onmessage = event => {
    if (record.port !== port1 || !record.block.isConnected || !record.iframe.isConnected) return;
    const msg = parseWidgetPortMessage(event.data, record.widgetId);
    if (!msg) return;
    if (msg.type === "biliscript-widget:watch") {
      record.watching = msg.enabled;
      record.lastTime = null;
      return;
    }
    touchWidgetRecord(record);
    setWidgetParameters(record.block, msg.state);
  };
  try {
    targetWindow.postMessage(payload, "*", [port2]);
    return true;
  } catch {
    port2.close();
    markWidgetFallback(record.block, WIDGET_RUNTIME_ERROR_MESSAGE);
    return false;
  }
}

function returnFocusToWidgetCard(block: Element): void {
  const toolbarBtn = block.querySelector<HTMLButtonElement>(
    `:scope > .${GRAPHIC_TOOLS_CLASS} button:not([hidden]):not([disabled])`
  );
  if (toolbarBtn) {
    toolbarBtn.focus({ preventScroll: true });
    return;
  }
  if (isHtmlElement(block)) {
    if (!block.hasAttribute("tabindex")) {
      block.setAttribute("tabindex", "-1");
    }
    block.focus({ preventScroll: true });
  }
}

function isWidgetExpanded(record: MountedWidgetRecord): boolean {
  return Boolean(record.iframe.closest(".biliscript-widget-dialog"));
}

function sendModeToWidget(record: MountedWidgetRecord, expanded: boolean): void {
  const targetWindow = record.iframe.contentWindow;
  if (!targetWindow) {
    return;
  }
  const payload: HostToWidgetModeMessage = {
    type: "biliscript-widget:mode",
    widgetId: record.widgetId,
    expanded
  };
  try {
    targetWindow.postMessage(payload, "*");
  } catch {
  }
}

function sendVisibilityToWidget(record: MountedWidgetRecord, paused: boolean): boolean {
  if (!record.ready || !record.block.isConnected || !record.iframe.isConnected) {
    return false;
  }
  const targetWindow = record.iframe.contentWindow;
  if (!targetWindow) {
    return false;
  }
  const nextPaused = isWidgetExpanded(record) ? false : paused;
  if (record.paused === nextPaused) {
    return false;
  }
  const payload: HostToWidgetVisibilityMessage = {
    type: "biliscript-widget:visibility",
    widgetId: record.widgetId,
    paused: nextPaused
  };
  try {
    targetWindow.postMessage(payload, "*");
    record.paused = nextPaused;
    return true;
  } catch {
    return false;
  }
}

function applyWidgetHeightAndNotice(record: MountedWidgetRecord): void {
  const expanded = isWidgetExpanded(record);
  const clamped = clampWidgetHeight(record.reportedHeight, expanded);
  if (clamped === null) {
    return;
  }
  const inlineClamped = !expanded && record.reportedHeight > WIDGET_INLINE_MAX_HEIGHT;
  const tooTall = record.reportedHeight > WIDGET_MAX_HEIGHT;
  record.height = clamped;
  record.iframe.style.height = `${clamped}px`;
  if (isHtmlElement(record.block)) {
    record.block.dataset.biliscriptWidgetHeight = String(
      clampInlineWidgetHeight(record.reportedHeight) ?? WIDGET_DEFAULT_HEIGHT
    );
    if (inlineClamped) {
      record.block.dataset.biliscriptWidgetClamped = "true";
    } else {
      delete record.block.dataset.biliscriptWidgetClamped;
    }
  }
  const stage = record.iframe.parentElement;
  updateWidgetLayoutNotice(
    record.block,
    record.overflowX,
    tooTall,
    !expanded && stage
      ? { inlineClamped, onExpand: trigger => openWidgetDialog(record, trigger) }
      : { inlineClamped }
  );
}

function openWidgetDialog(record: MountedWidgetRecord, trigger: HTMLButtonElement): void {
  const stage = record.iframe.parentElement;
  if (!stage || isWidgetExpanded(record)) {
    return;
  }
  expandGraphic(stage, WIDGET_TITLE, trigger, "biliscript-widget-dialog", undefined, () => {
    if (!record.block.isConnected || !record.iframe.isConnected || mountedInstances.get(record.widgetId) !== record) {
      return;
    }
    sendModeToWidget(record, false);
    sendVisibilityToWidget(record, !record.inViewport);
    applyWidgetHeightAndNotice(record);
    const doc = resolveNodeDocument(record.block);
    if (!record.block.contains(doc.activeElement)) {
      returnFocusToWidgetCard(record.block);
    }
  });
  if (isWidgetExpanded(record)) {
    sendModeToWidget(record, true);
    sendVisibilityToWidget(record, false);
    applyWidgetHeightAndNotice(record);
  }
}

function sendThemeToWidget(record: MountedWidgetRecord): boolean {
  const targetWindow = record.iframe.contentWindow;
  if (!targetWindow) {
    return false;
  }
  const payload: HostToWidgetThemeMessage = {
    type: "biliscript-widget:theme",
    widgetId: record.widgetId,
    ...readHostWidgetThemeSnapshot(record.block)
  };
  try {
    targetWindow.postMessage(payload, "*");
    return true;
  } catch {
    return false;
  }
}

export function syncWidgetPlayback(seconds: number): void {
  if (!mountedInstances.size || !Number.isFinite(seconds) || seconds < 0) return;
  for (const record of mountedInstances.values()) {
    if (!record.watching || record.lastTime === seconds || !record.ready) continue;
    if (!record.block.isConnected || !record.iframe.isConnected) {
      disposeWidgetInstance(record.widgetId);
      continue;
    }
    if (!record.inViewport && !record.iframe.closest(".biliscript-widget-dialog")) continue;
    if (!widgetHost?.canSeekDiagram?.(seconds)) return;
    const message: HostToWidgetTimeMessage = { type: "biliscript-widget:time", widgetId: record.widgetId, seconds };
    record.iframe.contentWindow?.postMessage(message, "*");
    record.lastTime = seconds;
  }
}

function handleWidgetMessageEvent(event: MessageEvent): void {
  const record = mountedInstances.get(event.data?.widgetId);
  if (!record) {
    return;
  }
  if (!record.block.isConnected || !record.iframe.isConnected) {
    disposeWidgetInstance(record.widgetId);
    return;
  }
  const frameWin = record.iframe.contentWindow;
  if (!frameWin || event.source !== frameWin) {
    return;
  }
  const msg = parseWidgetToHostMessage(event.data);
  if (!msg) return;

  if (msg.type === "biliscript-widget:ready") {
    clearHandshakeTimer(record);
    record.watching = false;
    record.lastTime = null;
    record.paused = false;
    record.ready = true;
    if (!sendInitToWidget(record)) {
      return;
    }
    record.block.setAttribute(WIDGET_BLOCK_ATTR, "done");
    if (!record.inViewport && !isWidgetExpanded(record)) {
      sendVisibilityToWidget(record, true);
    }
    const stage = record.iframe.parentElement;
    if (stage && !record.block.querySelector(".biliscript-md-graphic-expand")) {
      const toolbar = ensureGraphicCardToolbar(record.block, {
        title: WIDGET_TITLE,
        getSource: () => readWidgetSource(record.block),
        expandLabel: "放大交互工具",
        onExpand: trigger => openWidgetDialog(record, trigger)
      });
      toolbar.querySelector(".biliscript-md-graphic-expand")?.setAttribute("aria-haspopup", "dialog");
    }
    return;
  }

  if (msg.type === "biliscript-widget:resize") {
    if (clampWidgetHeight(msg.height) === null) {
      return;
    }
    record.reportedHeight = msg.height;
    record.overflowX = msg.overflowX;
    applyWidgetHeightAndNotice(record);
    return;
  }

  if (msg.type === "biliscript-widget:seek") {
    touchWidgetRecord(record);
    if (!widgetSeekHandler) {
      return;
    }
    try {
      widgetSeekHandler(msg.seconds, record);
    } catch {
    }
    return;
  }

  if (msg.type === "biliscript-widget:escape") {
    const dialog = record.iframe.closest<HTMLDialogElement>(".biliscript-widget-dialog");
    if (dialog) {
      dialog.close();
      return;
    }
    returnFocusToWidgetCard(record.block);
    return;
  }

  if (msg.type === "biliscript-widget:error") {
    markWidgetFallback(record.block, WIDGET_RUNTIME_ERROR_MESSAGE, msg.message);
  }
}

function mountWidgetSandbox(block: Element): void {
  const existingId = block.getAttribute(WIDGET_ID_ATTR);
  if (existingId && mountedInstances.has(existingId)) {
    return;
  }
  const doc = resolveCreationDocument(block);
  const win = resolveNodeWindow(block);
  const widgetId = existingId || nextWidgetId();
  const initialHeight = readSavedWidgetHeight(block);
  block.setAttribute(WIDGET_ID_ATTR, widgetId);

  const stage = doc.createElement("div");
  stage.className = WIDGET_STAGE_CLASS;

  const iframe = doc.createElement("iframe");
  iframe.className = WIDGET_FRAME_CLASS;
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", "AI 交互工具");
  iframe.style.height = `${initialHeight}px`;

  const sandboxUrl = resolveSandboxFrameUrl(widgetId);
  try {
    if (sandboxUrl) {
      iframe.src = sandboxUrl;
    } else {
      iframe.srcdoc = buildWidgetSandboxDocument(widgetId);
    }
  } catch {
    markWidgetFallback(block, WIDGET_TIMEOUT_MESSAGE);
    return;
  }

  stage.appendChild(iframe);
  clearWidgetDisplay(block);
  block.appendChild(stage);
  block.setAttribute(WIDGET_BLOCK_ATTR, "loading");

  const record: MountedWidgetRecord = {
    widgetId,
    block,
    iframe,
    hostWindow: win,
    handshakeTimer: null,
    interactionController: null,
    ready: false,
    height: initialHeight,
    reportedHeight: initialHeight,
    overflowX: false,
    lastActiveAt: ++widgetActivitySeq,
    inViewport: true,
    paused: false,
    watching: false,
    lastTime: null,
    port: null
  };

  mountedInstances.set(widgetId, record);
  attachWidgetInteractionListener(record);
  ensureWindowMessageListener(win);
  observeWidgetLifecycle(block);

  record.handshakeTimer = globalThis.setTimeout(() => {
    record.handshakeTimer = null;
    if (mountedInstances.get(widgetId) !== record || record.ready) {
      return;
    }
    if (!record.block.isConnected) {
      disposeWidgetInstance(widgetId);
      return;
    }
    markWidgetFallback(record.block, WIDGET_TIMEOUT_MESSAGE);
  }, WIDGET_HANDSHAKE_TIMEOUT_MS);

  enforceActiveWidgetLimit(resolveWidgetScope(block), widgetId);
}

function cleanupWidgetResourcesForDocument(targetDoc: Document): void {
  if (lifecycleObserverDoc === targetDoc) {
    resetLifecycleObserver();
  }
  for (const [win, listener] of Array.from(windowListeners.entries())) {
    if (isWindowClosedSafe(win) || doesWindowMatchDocument(win, targetDoc)) {
      safeRemoveListener(win, "message", listener);
      windowListeners.delete(win);
    }
  }
  for (const record of mountedInstances.values()) {
    if (doesWindowMatchDocument(record.hostWindow, targetDoc)) {
      clearHandshakeTimer(record);
      abortInteractionController(record);
      record.hostWindow = null;
    }
  }
}

function rebindWidgetsToActiveHost(activeDoc: Document): void {
  resetLifecycleObserver();
  pruneDisconnectedInstances();
  for (const record of Array.from(mountedInstances.values())) {
    const currentWin = resolveNodeWindow(record.block);
    if (isWindowClosedSafe(currentWin)) {
      unregisterWidget(record);
      continue;
    }
    if (record.hostWindow !== currentWin) {
      clearHandshakeTimer(record);
      record.hostWindow = currentWin;
      attachWidgetInteractionListener(record);
      ensureWindowMessageListener(currentWin);
    } else if (!record.interactionController) {
      attachWidgetInteractionListener(record);
    }
    observeWidgetLifecycle(record.block);
  }
  const hibernatedBlocks = activeDoc.querySelectorAll(
    `${WIDGET_BLOCK_SELECTOR}[${WIDGET_BLOCK_ATTR}="hibernated"]`
  );
  for (const block of Array.from(hibernatedBlocks)) {
    observeWidgetLifecycle(block);
  }
  releaseUnusedWindowListeners();
}

const handleActiveHostChange = ({ doc }: { doc: Document }): void => {
  rebindWidgetsToActiveHost(doc);
};

registerDetachedDocumentCleanup((targetDoc) => {
  cleanupWidgetResourcesForDocument(targetDoc);
});

let stopHostWatch = onActiveHostChange(handleActiveHostChange);

export function syncMountedWidgetThemes(root?: ParentNode | null): number {
  pruneDisconnectedInstances();
  let synced = 0;
  for (const record of Array.from(mountedInstances.values())) {
    if (!record.ready) {
      continue;
    }
    if (root && !root.contains(record.block)) {
      continue;
    }
    if (sendThemeToWidget(record)) {
      synced += 1;
    }
  }
  return synced;
}

export function hydrateWidgetPlaceholders(root: ParentNode): void {
  pruneDisconnectedInstances();
  const blocks = Array.from(
    isElementNode(root) && root.matches(WIDGET_BLOCK_SELECTOR)
      ? [root, ...root.querySelectorAll(WIDGET_BLOCK_SELECTOR)]
      : root.querySelectorAll(WIDGET_BLOCK_SELECTOR)
  ).filter((block) => block.getAttribute(WIDGET_BLOCK_ATTR) === "pending");

  for (const block of blocks) {
    const source = readWidgetSource(block);
    if (!source.trim()) {
      markWidgetFallback(block, WIDGET_EMPTY_MESSAGE);
      continue;
    }
    mountWidgetSandbox(block);
  }
}

export function resetWidgetBridgeForTests(): void {
  disposeAllWidgets();
  widgetSeekHandler = null;
  stopHostWatch();
  stopHostWatch = onActiveHostChange(handleActiveHostChange);
}
