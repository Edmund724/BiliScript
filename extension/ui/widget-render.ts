import { onActiveHostChange } from "../shared/active-host.js";
import {
  isElementNode,
  isHtmlElement,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener
} from "../shared/cross-doc.js";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import {
  GRAPHIC_SOURCE_OPEN_ATTR,
  GRAPHIC_TOOLS_CLASS,
  ensureGraphicCardToolbar
} from "./graphic-card-shell.js";
import {
  WIDGET_BLOCK_ATTR,
  WIDGET_BLOCK_SELECTOR,
  WIDGET_SOURCE_SELECTOR
} from "./markdown-block-constants.js";
import {
  WIDGET_DEFAULT_HEIGHT,
  WIDGET_HANDSHAKE_TIMEOUT_MS,
  clampWidgetHeight,
  parseWidgetToHostMessage,
  readHostWidgetThemeSnapshot,
  type HostToWidgetInitMessage,
  type HostToWidgetThemeMessage
} from "./widget-protocol.js";
import { buildWidgetSandboxDocument } from "./widget-sandbox-doc.js";

const WIDGET_STAGE_CLASS = "biliscript-md-widget-stage";
const WIDGET_FRAME_CLASS = "biliscript-md-widget-frame";
const WIDGET_FALLBACK_CLASS = "biliscript-md-widget-fallback";
const WIDGET_ID_ATTR = "data-biliscript-widget-id";
const WIDGET_SANDBOX_PAGE = "entry/widget-sandbox.html";

const WIDGET_TIMEOUT_MESSAGE = "当前宿主安全策略已限制交互脚本，可展开查看或复制源码";
const WIDGET_RUNTIME_ERROR_MESSAGE = "交互微件运行异常，已显示源码";
const WIDGET_EMPTY_MESSAGE = "交互微件内容为空，已显示源码";

export interface MountedWidgetRecord {
  readonly widgetId: string;
  readonly block: Element;
  readonly iframe: HTMLIFrameElement;
  hostWindow: Window;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  ready: boolean;
  height: number;
}

export type WidgetSeekHandler = (seconds: number, record: MountedWidgetRecord) => void;

const mountedInstances = new Map<string, MountedWidgetRecord>();
const windowListeners = new Map<Window, (event: MessageEvent) => void>();
let widgetSeekHandler: WidgetSeekHandler | null = null;
let widgetIdSeq = 0;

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

function readWidgetSource(block: Element): string {
  return block.querySelector(`${WIDGET_SOURCE_SELECTOR} code`)?.textContent ?? "";
}

function clearHandshakeTimer(record: MountedWidgetRecord): void {
  if (record.handshakeTimer !== null) {
    globalThis.clearTimeout(record.handshakeTimer);
    record.handshakeTimer = null;
  }
}

function releaseUnusedWindowListeners(): void {
  const activeWindows = new Set<Window>();
  for (const record of mountedInstances.values()) {
    activeWindows.add(record.hostWindow);
  }
  for (const [win, listener] of Array.from(windowListeners.entries())) {
    let closed = false;
    try {
      closed = win.closed === true;
    } catch {
      closed = true;
    }
    if (closed || !activeWindows.has(win)) {
      safeRemoveListener(win, "message", listener);
      windowListeners.delete(win);
    }
  }
}

function pruneDisconnectedInstances(): void {
  for (const [id, record] of Array.from(mountedInstances.entries())) {
    if (!record.block.isConnected || !record.iframe.isConnected) {
      clearHandshakeTimer(record);
      mountedInstances.delete(id);
    }
  }
  releaseUnusedWindowListeners();
}

function ensureWindowMessageListener(win: Window): void {
  if (windowListeners.has(win)) {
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
  clearHandshakeTimer(record);
  mountedInstances.delete(widgetId);
  record.iframe.remove();
  releaseUnusedWindowListeners();
}

function markWidgetFallback(block: Element, message: string, detail = ""): void {
  const existingId = block.getAttribute(WIDGET_ID_ATTR);
  if (existingId) {
    disposeWidgetInstance(existingId);
  }
  const doc = resolveNodeDocument(block);
  block.querySelector(`:scope > .${WIDGET_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${WIDGET_FALLBACK_CLASS}`)?.remove();
  block.removeAttribute(GRAPHIC_SOURCE_OPEN_ATTR);
  const note = doc.createElement("div");
  note.className = WIDGET_FALLBACK_CLASS;
  const trimmedDetail = detail.trim();
  note.textContent = trimmedDetail ? `${message}（${trimmedDetail.slice(0, 120)}）` : message;
  block.appendChild(note);
  block.setAttribute(WIDGET_BLOCK_ATTR, "error");
  ensureGraphicCardToolbar(block, {
    getSource: () => readWidgetSource(block),
    canToggleSource: false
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
  const snapshot = readHostWidgetThemeSnapshot(record.block);
  const payload: HostToWidgetInitMessage = {
    type: "biliscript-widget:init",
    widgetId: record.widgetId,
    html: readWidgetSource(record.block),
    theme: snapshot.theme,
    tokens: snapshot.tokens
  };
  try {
    targetWindow.postMessage(payload, "*");
    return true;
  } catch {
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

function sendThemeToWidget(record: MountedWidgetRecord): boolean {
  const targetWindow = record.iframe.contentWindow;
  if (!targetWindow) {
    return false;
  }
  const snapshot = readHostWidgetThemeSnapshot(record.block);
  const payload: HostToWidgetThemeMessage = {
    type: "biliscript-widget:theme",
    widgetId: record.widgetId,
    theme: snapshot.theme,
    tokens: snapshot.tokens
  };
  try {
    targetWindow.postMessage(payload, "*");
    return true;
  } catch {
    return false;
  }
}

function handleWidgetMessageEvent(event: MessageEvent): void {
  const msg = parseWidgetToHostMessage(event.data);
  if (!msg) {
    return;
  }
  const record = mountedInstances.get(msg.widgetId);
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

  if (msg.type === "biliscript-widget:ready") {
    clearHandshakeTimer(record);
    record.ready = true;
    if (!sendInitToWidget(record)) {
      return;
    }
    record.block.setAttribute(WIDGET_BLOCK_ATTR, "done");
    ensureGraphicCardToolbar(record.block, {
      getSource: () => readWidgetSource(record.block),
      canToggleSource: true
    });
    return;
  }

  if (msg.type === "biliscript-widget:resize") {
    const clamped = clampWidgetHeight(msg.height);
    if (clamped === null) {
      return;
    }
    record.height = clamped;
    record.iframe.style.height = `${clamped}px`;
    if (isHtmlElement(record.block)) {
      record.block.dataset.biliscriptWidgetHeight = String(clamped);
    }
    return;
  }

  if (msg.type === "biliscript-widget:seek") {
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
  const doc = resolveNodeDocument(block);
  const win = resolveNodeWindow(block);
  const widgetId = existingId || nextWidgetId();
  block.setAttribute(WIDGET_ID_ATTR, widgetId);

  const stage = doc.createElement("div");
  stage.className = WIDGET_STAGE_CLASS;

  const iframe = doc.createElement("iframe");
  iframe.className = WIDGET_FRAME_CLASS;
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", "AI 交互微件");
  iframe.style.height = `${WIDGET_DEFAULT_HEIGHT}px`;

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
  block.querySelector(`:scope > .${WIDGET_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${WIDGET_FALLBACK_CLASS}`)?.remove();
  block.removeAttribute(GRAPHIC_SOURCE_OPEN_ATTR);
  block.appendChild(stage);
  block.setAttribute(WIDGET_BLOCK_ATTR, "loading");

  const record: MountedWidgetRecord = {
    widgetId,
    block,
    iframe,
    hostWindow: win,
    handshakeTimer: null,
    ready: false,
    height: WIDGET_DEFAULT_HEIGHT
  };

  mountedInstances.set(widgetId, record);
  ensureWindowMessageListener(win);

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
}

onActiveHostChange(() => {
  pruneDisconnectedInstances();
});

export function forEachMountedWidget(visitor: (record: MountedWidgetRecord) => void): void {
  pruneDisconnectedInstances();
  for (const record of Array.from(mountedInstances.values())) {
    visitor(record);
  }
}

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
  for (const record of mountedInstances.values()) {
    clearHandshakeTimer(record);
  }
  mountedInstances.clear();
  widgetSeekHandler = null;
  for (const [win, listener] of Array.from(windowListeners.entries())) {
    safeRemoveListener(win, "message", listener);
    windowListeners.delete(win);
  }
}
