import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import {
  mountMarkdownTableViewer,
  type MarkdownTableViewerHandle
} from "@biliscript/reader/ui/markdown-table-layout";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { isTagElement } from "@biliscript/reader/shared/cross-doc";
import {
  TABLE_VIEWER_CHANNEL_NAME,
  parseTableViewerMessage,
  type TableViewerChannelMessage
} from "../shared/table-viewer-protocol.js";

const searchParams = new URLSearchParams(window.location.search);
const owner = searchParams.get("owner") || "";
const closeSvg = searchParams.get("closeSvg") || "";
const root = document.documentElement;
const body = document.getElementById("biliscriptTableViewerBody");
const toolbar = document.getElementById("biliscriptTableViewerToolbar");
const closeButton = document.getElementById("biliscriptTableViewerClose");

let channel: BroadcastChannel | null = null;
let handle: MarkdownTableViewerHandle | null = null;
let currentWindowId: number | null = null;
let enteredFullscreen = false;
let isClosing = false;
let resizeCheckSeq = 0;

function postMessage(message: TableViewerChannelMessage): void {
  channel?.postMessage(message);
}

function normalizeScale(scale: unknown): number {
  return typeof scale === "number" && Number.isFinite(scale) ? Math.min(130, Math.max(70, scale)) : 100;
}

function applyFontScale(scale: unknown): void {
  root.style.setProperty("--biliscript-reader-font-scale", String(normalizeScale(scale) / 100));
}

function applyReduceTransparency(enabled: boolean): void {
  if (enabled) {
    root.setAttribute("data-biliscript-reduce-transparency", "1");
  } else {
    root.removeAttribute("data-biliscript-reduce-transparency");
  }
}

async function closeViewerWindow(): Promise<void> {
  if (isClosing) {
    return;
  }
  isClosing = true;
  try {
    let id = currentWindowId;
    if (id === null && typeof chrome !== "undefined" && chrome.windows) {
      const current = await chrome.windows.getCurrent();
      id = typeof current.id === "number" ? current.id : null;
    }
    if (id !== null && chrome.windows && typeof chrome.windows.remove === "function") {
      await chrome.windows.remove(id);
      return;
    }
  } catch {
  }
  window.close();
}

async function enterWindowFullscreen(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.windows) {
    return;
  }
  try {
    const current = await chrome.windows.getCurrent();
    if (typeof current.id !== "number") {
      return;
    }
    currentWindowId = current.id;
    await chrome.windows.update(current.id, { state: "fullscreen" });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const win = await chrome.windows.get(current.id);
      if (win.state === "fullscreen") {
        enteredFullscreen = true;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    enteredFullscreen = false;
  } catch {
    enteredFullscreen = false;
  }
}

async function onWindowResize(): Promise<void> {
  if (!enteredFullscreen || isClosing) {
    return;
  }
  const seq = ++resizeCheckSeq;
  try {
    const current = await chrome.windows.getCurrent();
    if (seq !== resizeCheckSeq || isClosing) {
      return;
    }
    if (current.state && current.state !== "fullscreen") {
      await closeViewerWindow();
    }
  } catch {
  }
}

function onKeydownCapture(event: KeyboardEvent): void {
  if (event.key !== "Escape") {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  void closeViewerWindow();
}

function renderTable(payload: {
  html: string;
  mode: ReaderTableDisplay;
  fontSizeScale: number;
  reduceTransparency: boolean;
}): void {
  if (!body || !toolbar) {
    return;
  }
  applyFontScale(payload.fontSizeScale);
  applyReduceTransparency(payload.reduceTransparency);
  const template = document.createElement("template");
  template.innerHTML = payload.html;
  const table = template.content.querySelector("table");
  if (!isTagElement(table, "table")) {
    body.replaceChildren();
    return;
  }
  handle?.destroy();
  handle = mountMarkdownTableViewer(body, table, {
    mode: payload.mode,
    toolbarContainer: toolbar,
    onModeChange: (mode) => {
      postMessage({ type: "mode", owner, mode });
    }
  });
}

function readSnapshotResolvedTheme(): "light" | "dark" {
  try {
    const raw = window.localStorage.getItem("biliscript_theme_snapshot_v1");
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && "resolved" in parsed && parsed.resolved === "dark") {
        return "dark";
      }
      if (parsed && typeof parsed === "object" && "resolved" in parsed && parsed.resolved === "light") {
        return "light";
      }
    }
  } catch {
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyThemeValues(values: Record<string, unknown>): void {
  if ("readerTheme" in values || "readerThemeUserSet" in values) {
    const raw = values.readerTheme;
    const mode =
      raw === "bilibili" || raw === "system"
        ? raw
        : (raw === "light" || raw === "dark") && values.readerThemeUserSet === true
          ? raw
          : "bilibili";
    const resolved = mode === "dark" || mode === "light"
      ? mode
      : mode === "system"
        ? window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
        : readSnapshotResolvedTheme();
    root.setAttribute("data-theme", resolved);
  }
  if ("readerPalette" in values) {
    root.setAttribute("data-palette", values.readerPalette === "editorial" ? "editorial" : "flyme");
  }
  if ("readerFontSizeScale" in values) {
    applyFontScale(values.readerFontSizeScale);
  }
  if ("reduceTransparency" in values) {
    applyReduceTransparency(Boolean(values.reduceTransparency));
  }
}

function applyStoredThemeChange(changes: Record<string, chrome.storage.StorageChange>): void {
  const values: Record<string, unknown> = {};
  for (const key of Object.keys(changes)) {
    values[key] = changes[key]?.newValue;
  }
  applyThemeValues(values);
}

if (document.body) {
  bindOverlayScrollbars(document.body, ".biliscript-table-viewer-body,.biliscript-md-table-scroll");
}

if (closeButton) {
  closeButton.innerHTML = closeSvg || "×";
  closeButton.addEventListener("click", () => {
    void closeViewerWindow();
  });
}

if (owner && typeof BroadcastChannel !== "undefined") {
  channel = new BroadcastChannel(TABLE_VIEWER_CHANNEL_NAME);
  channel.addEventListener("message", (event: MessageEvent) => {
    const message = parseTableViewerMessage(event.data);
    if (!message || message.owner !== owner) {
      return;
    }
    if (message.type === "render") {
      renderTable(message);
      return;
    }
    if (message.type === "mode") {
      handle?.setMode(message.mode);
    }
  });
  postMessage({ type: "ready", owner });
  window.addEventListener("pageshow", () => {
    postMessage({ type: "ready", owner });
  });
}

if (typeof chrome !== "undefined" && chrome.storage?.sync) {
  chrome.storage.sync
    .get(["readerTheme", "readerThemeUserSet", "readerPalette", "readerFontSizeScale", "reduceTransparency"])
    .then((items) => applyThemeValues(items))
    .catch(() => undefined);
}

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync") {
      applyStoredThemeChange(changes);
    }
  });
}

window.addEventListener("keydown", onKeydownCapture, true);
window.addEventListener("resize", () => {
  void onWindowResize();
});
if (typeof chrome !== "undefined" && chrome.windows?.onBoundsChanged) {
  chrome.windows.onBoundsChanged.addListener((win) => {
    if (enteredFullscreen && !isClosing && win.id === currentWindowId && win.state && win.state !== "fullscreen") {
      void closeViewerWindow();
    }
  });
}

void enterWindowFullscreen();
