import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import { logWarn } from "@biliscript/core/shared/logging";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { state } from "@biliscript/reader/state/page-state";
import {
  TABLE_VIEWER_CHANNEL_NAME,
  TABLE_VIEWER_HTML_PATH,
  parseTableViewerMessage,
  type TableViewerChannelMessage
} from "../shared/table-viewer-protocol.js";

const POPUP_INITIAL_WIDTH = 1200;
const POPUP_INITIAL_HEIGHT = 800;

let channel: BroadcastChannel | null = null;
let trackedWindowId: number | null = null;
let creatingPromise: Promise<boolean> | null = null;
let latestHtml = "";
let latestMode: ReaderTableDisplay = "auto";
let latestModeCallback: ((mode: ReaderTableDisplay) => void) | null = null;
let listeningWindowRemoved = false;

const ownerToken = createOwnerToken();

function createOwnerToken(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function postMessage(message: TableViewerChannelMessage): void {
  channel?.postMessage(message);
}

function postRender(): void {
  if (!channel || !latestHtml) {
    return;
  }
  postMessage({
    type: "render",
    owner: ownerToken,
    html: latestHtml,
    mode: latestMode,
    fontSizeScale: typeof state.settings?.readerFontSizeScale === "number" ? state.settings.readerFontSizeScale : 100,
    reduceTransparency: Boolean(state.settings?.reduceTransparency)
  });
}

function onChannelMessage(event: MessageEvent): void {
  const message = parseTableViewerMessage(event.data);
  if (!message || message.owner !== ownerToken) {
    return;
  }
  if (message.type === "ready") {
    postRender();
    return;
  }
  if (message.type === "mode") {
    latestMode = message.mode;
    latestModeCallback?.(message.mode);
  }
}

function onWindowRemoved(windowId: number): void {
  if (trackedWindowId !== windowId) {
    return;
  }
  trackedWindowId = null;
}

function ensureInfrastructure(): boolean {
  if (typeof chrome === "undefined" || !chrome.windows || typeof chrome.windows.create !== "function") {
    return false;
  }
  if (typeof BroadcastChannel === "undefined") {
    return false;
  }
  if (!channel) {
    channel = new BroadcastChannel(TABLE_VIEWER_CHANNEL_NAME);
    channel.addEventListener("message", onChannelMessage);
  }
  if (!listeningWindowRemoved) {
    chrome.windows.onRemoved.addListener(onWindowRemoved);
    listeningWindowRemoved = true;
  }
  return true;
}

async function createViewerWindow(): Promise<boolean> {
  try {
    const params = new URLSearchParams({
      owner: ownerToken,
      closeSvg: renderUiIcon("close")
    });
    const url = `${chrome.runtime.getURL(TABLE_VIEWER_HTML_PATH)}?${params.toString()}`;
    const created = await chrome.windows.create({
      url,
      type: "popup",
      width: POPUP_INITIAL_WIDTH,
      height: POPUP_INITIAL_HEIGHT,
      focused: true
    });
    if (typeof created.id !== "number") {
      return false;
    }
    trackedWindowId = created.id;
    postRender();
    return true;
  } catch (error) {
    logWarn("[BILISCRIPT] failed to create table viewer window", error);
    return false;
  }
}

export async function openSidePanelTableViewer(
  request: { readonly tableHtml: string; readonly mode: ReaderTableDisplay },
  onViewerModeChange: (mode: ReaderTableDisplay) => void
): Promise<boolean> {
  if (!ensureInfrastructure()) {
    return false;
  }
  latestHtml = request.tableHtml;
  latestMode = request.mode;
  latestModeCallback = onViewerModeChange;

  if (trackedWindowId !== null) {
    try {
      await chrome.windows.get(trackedWindowId);
      postRender();
      await chrome.windows.update(trackedWindowId, { focused: true });
      return true;
    } catch {
      trackedWindowId = null;
    }
  }

  if (creatingPromise) {
    return creatingPromise;
  }
  creatingPromise = createViewerWindow().finally(() => {
    creatingPromise = null;
  });
  return creatingPromise;
}
