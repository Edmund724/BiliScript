import { confirmDialogHost } from "./dialog-host.js";
import { bindOverlayScrollbars } from "./overlay-scrollbar.js";
import { state as readerState } from "../state/page-state.js";
import { activeById, getOpenerDocument } from "../shared/active-host.js";
import { isElementNode, isHtmlElement, safeRemoveListener } from "../shared/cross-doc.js";
import { ids } from "../shared/dom-ids.js";
import { normalizeReaderPalette } from "@biliscript/core/shared/reader-theme";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { mountPanelModalShell, type PanelModalShell } from "./focus-scope.js";

const HOST_CONFIRM_PORTAL_ID = "biliscript-host-confirm-portal";
const CANCEL_ACTIVATION_GUARD_MS = 400;

export interface ConfirmDialogOptions {
  message: string;
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  mountHost?: HTMLElement;
  allowHostPortal?: boolean;
  onTrustedConfirm?: () => void;
}

export type ConfirmDialogResult = "confirmed" | "cancelled" | "view-destroyed";

interface ConfirmState {
  open: boolean;
  shell: PanelModalShell | null;
  portalCleanup: (() => void) | null;
  activationCleanup: (() => void) | null;
  generation: number;
}

const state: ConfirmState = {
  open: false,
  shell: null,
  portalCleanup: null,
  activationCleanup: null,
  generation: 0
};

let nextDialogId = 0;
let resolvePending: (result: ConfirmDialogResult) => void = () => {};

function isHostFullscreenActive(doc: Document): boolean {
  return confirmDialogHost?.isFullscreen(doc) ?? Boolean(doc.fullscreenElement);
}

function resolveHostPortalParent(doc: Document): HTMLElement | null {
  const fullscreenHost = confirmDialogHost?.getFullscreenHost() ?? doc.fullscreenElement;
  if (isHtmlElement(fullscreenHost) && fullscreenHost.ownerDocument === doc) {
    return fullscreenHost;
  }
  return doc.body || doc.documentElement || null;
}

function mountHostConfirmPortal(): { portal: HTMLElement; cleanup: () => void } | null {
  const doc = getOpenerDocument();
  const parent = resolveHostPortalParent(doc);
  if (!parent) {
    return null;
  }
  doc.getElementById(HOST_CONFIRM_PORTAL_ID)?.remove();
  const portal = doc.createElement("div");
  portal.id = HOST_CONFIRM_PORTAL_ID;
  portal.className = "biliscript-host-confirm-portal";
  portal.setAttribute("data-biliscript-extension-node", "host-confirm-portal");
  const theme = readerState.settings.readerTheme;
  portal.dataset.theme = confirmDialogHost?.resolveTheme(doc) ??
    (theme === "dark" || theme === "light" ? theme : readerState.reader.readingTheme);
  portal.dataset.palette = normalizeReaderPalette(readerState.settings?.readerPalette);
  if (readerState.settings?.reduceTransparency === true) {
    portal.dataset.biliscriptReduceTransparency = "1";
  }
  parent.appendChild(portal);
  const disposeScrollbars = bindOverlayScrollbars(portal, ".confirm-dialog");

  const onFullscreenChange = () => {
    if (!portal.isConnected) {
      return;
    }
    const nextParent = resolveHostPortalParent(doc);
    if (nextParent && portal.parentElement !== nextParent) {
      nextParent.appendChild(portal);
      portal
        .querySelector<HTMLElement>(".confirm-dialog-cancel, .confirm-dialog")
        ?.focus({ preventScroll: true });
    }
  };
  doc.addEventListener("fullscreenchange", onFullscreenChange);

  return {
    portal,
    cleanup: () => {
      disposeScrollbars();
      safeRemoveListener(doc, "fullscreenchange", onFullscreenChange);
      try {
        portal.remove();
      } catch {
      }
    }
  };
}

export function isConfirmDialogOpen(): boolean {
  return state.open;
}

function settle(generation: number, result: ConfirmDialogResult): void {
  if (generation !== state.generation || !state.open) {
    return;
  }
  state.open = false;
  const shell = state.shell;
  const portalCleanup = state.portalCleanup;
  const activationCleanup = state.activationCleanup;
  state.shell = null;
  state.portalCleanup = null;
  state.activationCleanup = null;
  const cb = resolvePending;
  resolvePending = () => {};
  try {
    shell?.dispose();
  } catch {
  } finally {
    activationCleanup?.();
    portalCleanup?.();
    cb(result);
  }
}

export function closeConfirmDialog(): void {
  settle(state.generation, "cancelled");
}

export function dismissConfirmDialog(): void {
  settle(state.generation, "view-destroyed");
}

export async function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return (await confirmDialogWithResult(options)) === "confirmed";
}

function attachConfirmDialogShell(
  generation: number,
  mountHost: HTMLElement,
  portalCleanup: (() => void) | null,
  options: ConfirmDialogOptions
): void {
  const confirmText = options.confirmText || "确定";
  const cancelText = options.cancelText?.trim() || "取消";
  const title = options.title?.trim() || "请确认";
  const dialogId = `confirm-dialog-${++nextDialogId}`;
  const isHostPortal = portalCleanup !== null;
  const mountedAt = Date.now();
  const shell = mountPanelModalShell({
    mountHost,
    hostClassName: "confirm-dialog-host",
    dialogSelector: ".confirm-dialog",
    initialFocusSelector: ".confirm-dialog-cancel",
    ...(isHostPortal ? { isolateSiblings: false, closeOnSettingsHidden: false } : {}),
    html: `
    <div class="confirm-dialog-mask" data-confirm-dialog-action="cancel"></div>
    <section class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="${dialogId}-title" aria-describedby="${dialogId}-message" tabindex="-1">
      <h2 class="confirm-dialog-title" id="${dialogId}-title">${escapeHtml(title)}</h2>
      <p class="confirm-dialog-message" id="${dialogId}-message">${escapeHtml(options.message)}</p>
      <footer class="confirm-dialog-foot">
        <button type="button" class="confirm-dialog-cancel" data-confirm-dialog-action="cancel">${escapeHtml(cancelText)}</button>
        <button type="button" class="confirm-dialog-confirm${options.danger ? " confirm-dialog-confirm-danger" : ""}" data-confirm-dialog-action="confirm">${escapeHtml(confirmText)}</button>
      </footer>
    </section>`,
    isTopLayer: () => state.generation === generation,
    onRequestDismiss: () => settle(generation, "cancelled"),
    onForceDismiss: () => settle(generation, "cancelled")
  });
  state.shell = shell;
  state.portalCleanup = portalCleanup;

  const dialogDoc = shell.host.ownerDocument;
  const onKeyDownCapture = (event: KeyboardEvent): void => {
    if (!event.repeat) return;
    if (
      event.key !== "Enter" &&
      event.key !== " " &&
      event.key !== "Spacebar" &&
      event.code !== "Space"
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  dialogDoc.addEventListener("keydown", onKeyDownCapture, true);
  state.activationCleanup = () => {
    safeRemoveListener(dialogDoc, "keydown", onKeyDownCapture, true);
  };

  shell.host.addEventListener("click", (event) => {
    const action = isElementNode(event.target)
      ? event.target.closest<HTMLElement>("[data-confirm-dialog-action]")?.dataset.confirmDialogAction
      : undefined;
    if (action === "confirm") {
      if (options.onTrustedConfirm) {
        if (!event.isTrusted) return;
        options.onTrustedConfirm();
      }
      settle(generation, "confirmed");
    } else if (action === "cancel") {
      if (event.detail > 1 && Date.now() - mountedAt < CANCEL_ACTIVATION_GUARD_MS) {
        return;
      }
      settle(generation, "cancelled");
    }
  });
}

export function confirmDialogWithResult(options: ConfirmDialogOptions): Promise<ConfirmDialogResult> {
  settle(state.generation, "cancelled");
  let mountHost: HTMLElement | null = options.mountHost || null;
  let useHostPortal = false;
  if (!mountHost) {
    const readingView = activeById(ids.readingView);
    const readingViewUsable =
      readingView !== null &&
      readingView.isConnected &&
      (options.allowHostPortal !== true ||
        readingView.dataset.biliscriptDetached === "1" ||
        (readingView.classList.contains("open") &&
          !isHostFullscreenActive(readingView.ownerDocument || getOpenerDocument())));
    if (readingViewUsable && readingView) {
      mountHost = readingView;
    } else if (options.allowHostPortal === true) {
      useHostPortal = true;
    }
  }
  if (!mountHost && !useHostPortal) {
    return Promise.resolve("cancelled");
  }
  const generation = state.generation + 1;
  state.generation = generation;
  state.open = true;

  const pending = new Promise<ConfirmDialogResult>((resolve) => {
    resolvePending = resolve;
  });

  if (mountHost) {
    attachConfirmDialogShell(generation, mountHost, null, options);
    return pending;
  }

  void (async () => {
    try {
      await confirmDialogHost?.ensureReaderStyles();
    } catch {
    }
    if (generation !== state.generation || !state.open) {
      return;
    }
    const mounted = mountHostConfirmPortal();
    if (!mounted) {
      settle(generation, "cancelled");
      return;
    }
    attachConfirmDialogShell(generation, mounted.portal, mounted.cleanup, options);
  })();

  return pending;
}
