import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import {
  destroyShadowTableDialogForDocument,
  openShadowTableDialog
} from "@biliscript/reader/ui/table-viewer-shadow";
import {
  PAGE_TABLE_VIEWER_GLOBAL_KEY,
  PAGE_TABLE_VIEWER_MODE_MESSAGE_TYPE,
  type PageTableViewerOpenPayload
} from "../shared/table-viewer-protocol.js";

interface PageTableViewerController {
  open(payload: PageTableViewerOpenPayload): boolean;
  close(): void;
}

let cachedCssTexts: readonly string[] = [];
let pagehideBound = false;

function notifySidePanelModeChange(owner: string, mode: ReaderTableDisplay): void {
  if (!owner || typeof chrome === "undefined" || typeof chrome.runtime?.sendMessage !== "function") {
    return;
  }
  try {
    chrome.runtime.sendMessage(
      {
        type: PAGE_TABLE_VIEWER_MODE_MESSAGE_TYPE,
        owner,
        mode
      },
      () => {
        void chrome.runtime?.lastError;
      }
    );
  } catch {
  }
}

function bindPagehideCleanup(): void {
  if (pagehideBound || typeof window === "undefined") {
    return;
  }
  pagehideBound = true;
  window.addEventListener("pagehide", () => {
    destroyShadowTableDialogForDocument(document);
  });
}

const controller: PageTableViewerController = {
  open(payload) {
    if (!document.documentElement || !document.body || document.contentType === "application/pdf" || document.hidden) {
      return false;
    }
    if (Array.isArray(payload.cssTexts) && payload.cssTexts.length > 0) {
      cachedCssTexts = payload.cssTexts;
    }
    if (cachedCssTexts.length === 0) {
      return false;
    }
    bindPagehideCleanup();
    const handle = openShadowTableDialog({
      doc: document,
      tableHtml: payload.html,
      mode: payload.mode,
      appearance: {
        theme: payload.theme,
        palette: payload.palette,
        fontSizeScale: payload.fontSizeScale,
        reduceTransparency: payload.reduceTransparency
      },
      cssTexts: cachedCssTexts,
      onModeChange: (mode) => {
        notifySidePanelModeChange(payload.owner, mode);
      }
    });
    return handle !== null;
  },
  close() {
    destroyShadowTableDialogForDocument(document);
  }
};

Reflect.set(globalThis, PAGE_TABLE_VIEWER_GLOBAL_KEY, controller);
