import { state } from "../core/state.js";
import { activeById, getActiveReaderDocument, onActiveHostChange } from "../shared/active-host.js";
import {
  isElementNode,
  isHtmlElement,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  safeRemoveListener
} from "../shared/cross-doc.js";
import {
  checkHostPermissionViaBackground,
  getHostPermissionGateStatus,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  hostPermissionErrorMessage,
  permissionDeniedErrorMessage,
  requestProviderOriginsViaBackground,
  toPermissionMatchPattern
} from "../core/host-permissions.js";
import { classifyOverviewSetupError } from "../core/overview-setup-error.js";
import { escapeHtml } from "../shared/string-utils.js";
import { getErrorMessage, isAbortedMarkerError } from "../shared/error-helpers.js";
import { ensureReaderChatStyles } from "../shared/style-injector.js";
import { hydrateMarkdownContent, renderMarkdown } from "../ui/markdown.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { createFocusScope, type FocusScope } from "../ui/focus-scope.js";
import { resolveActiveProvider } from "../ai/active-provider.js";
import { getSettings } from "../core/runtime.js";
import { resolveWebSearchRuntime, type WebSearchRuntime } from "../search/search-runtime.js";
import { logWarn } from "../shared/logging.js";
import { ids } from "./state.js";
import { setPendingExplainIntent } from "./explain-intent.js";
import { registerExplainCardClickHandler } from "./explain-pop-ui.js";
import { beginReaderAiSetupFlow, invalidateReaderSetupFlows } from "./setup-resume.js";
import {
  closeReaderSettingsMode,
  hasReaderSettingsOverlayOpen,
  onReaderSettingsClosed
} from "./settings-mode.js";
import { findSubtitleItem } from "./subtitle-item-dom.js";
import { activateScriptTab } from "./script-tab-activation.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  applyElementTriggerOrigin,
  cancelTriggerExit,
  captureTriggerRect
} from "../ui/trigger-motion.js";

type ExplainCardPhase = "loading" | "ready" | "error";

interface ExplainCardState {
  open: boolean;
  phase: ExplainCardPhase;
  selection: string;
  line: string;
  from: number;
  index: number;
  text: string;
  error: string;
  controller: AbortController | null;
  runId: number;
  searching: boolean;
  notice: string;
  permissionOrigin: string;
  grantingPermission: boolean;
}

const card: ExplainCardState = {
  open: false,
  phase: "loading",
  selection: "",
  line: "",
  from: 0,
  index: -1,
  text: "",
  error: "",
  controller: null,
  runId: 0,
  searching: false,
  notice: "",
  permissionOrigin: "",
  grantingPermission: false
};

export interface ReaderExplainCardPayload {
  selection: string;
  line: string;
  from: number;
  index: number;
}

let pendingReturnFocus: HTMLElement | null = null;
let cardFocusScope: FocusScope | null = null;
let pendingInitialFocus = false;
let pendingCardEnterAnimation = false;
let cardTriggerRect: DOMRect | null = null;
let visibilityDoc: Document | null = null;
let activeHostUnsubscribe: (() => void) | null = null;
let settingsClosedUnsubscribe: (() => void) | null = null;

function handlePermissionVisibilityChange(): void {
  if (!visibilityDoc) {
    return;
  }
  if (visibilityDoc.visibilityState !== "visible" || visibilityDoc.hidden === true) {
    return;
  }
  void recheckExplainPermission();
}

function detachPermissionRecoveryListeners(): void {
  if (settingsClosedUnsubscribe) {
    settingsClosedUnsubscribe();
    settingsClosedUnsubscribe = null;
  }
  if (visibilityDoc) {
    safeRemoveListener(visibilityDoc, "visibilitychange", handlePermissionVisibilityChange);
    visibilityDoc = null;
  }
  if (activeHostUnsubscribe) {
    activeHostUnsubscribe();
    activeHostUnsubscribe = null;
  }
}

function syncPermissionRecoveryListeners(): void {
  const shouldListen = card.open && card.phase === "error" && Boolean(card.permissionOrigin);
  if (!shouldListen) {
    detachPermissionRecoveryListeners();
    return;
  }
  if (!settingsClosedUnsubscribe) {
    settingsClosedUnsubscribe = onReaderSettingsClosed(() => {
      void recheckExplainPermission();
    });
  }
  const nextDoc = typeof document !== "undefined" ? getActiveReaderDocument() : null;
  if (!nextDoc) {
    if (visibilityDoc) {
      safeRemoveListener(visibilityDoc, "visibilitychange", handlePermissionVisibilityChange);
      visibilityDoc = null;
    }
  } else if (visibilityDoc !== nextDoc) {
    if (visibilityDoc) {
      safeRemoveListener(visibilityDoc, "visibilitychange", handlePermissionVisibilityChange);
    }
    visibilityDoc = nextDoc;
    visibilityDoc.addEventListener("visibilitychange", handlePermissionVisibilityChange);
  }
  if (!activeHostUnsubscribe) {
    activeHostUnsubscribe = onActiveHostChange(() => {
      syncPermissionRecoveryListeners();
    });
  }
}

function isCardFocusActive(): boolean {
  return !state.reader.readingSettingsExpanded && !hasReaderSettingsOverlayOpen();
}

function focusExplainDialog(): void {
  const root = getCardRoot();
  const dialog = root?.querySelector<HTMLElement>(".biliscript-reading-explain-card-dialog");
  dialog?.focus?.({ preventScroll: true });
}

function getCardRoot(): HTMLElement | null {
  return activeById(ids.readingExplainCard);
}

function getClipBody(): { from: number; content: string }[] {
  return Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
}

function ensureCardShell(root: HTMLElement): HTMLElement {
  const existing = root.querySelector<HTMLElement>(".biliscript-reading-explain-card-dialog");
  if (existing && cardFocusScope) {
    return existing;
  }
  root.innerHTML = `
    <div class="biliscript-reading-explain-card-mask" data-explain-card-action="close"></div>
    <section class="biliscript-reading-explain-card-dialog" role="dialog" aria-modal="true" aria-label="解释" tabindex="-1">
      <header class="biliscript-reading-explain-card-head">
        <span class="biliscript-reading-explain-card-title">解释</span>
        <button type="button" class="biliscript-reading-explain-card-close" data-explain-card-action="close" title="关闭" aria-label="关闭解释">${renderUiIcon("close", { size: 16 })}</button>
      </header>
      <div class="biliscript-reading-explain-card-quote"></div>
      <div class="biliscript-reading-explain-card-content"></div>
    </section>
  `;
  const dialog = root.querySelector<HTMLElement>(".biliscript-reading-explain-card-dialog");
  if (!dialog) {
    throw new Error("Missing explain card dialog");
  }
  return dialog;
}

function renderCard(): void {
  const root = getCardRoot();
  if (!root) {
    return;
  }
  if (!card.open) {
    cardFocusScope?.dispose(false);
    cardFocusScope = null;
    root.hidden = true;
    root.innerHTML = "";
    return;
  }
  if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
    ensureReaderChatStyles();
  }
  root.hidden = false;

  const docActive = resolveNodeDocument(root).activeElement;
  const activeEl = isHtmlElement(docActive) ? docActive : null;
  const wasFocusInsideCard = Boolean(activeEl && root.contains(activeEl));
  const activeAction = wasFocusInsideCard ? activeEl?.dataset.explainCardAction ?? "" : "";

  const setupClass = card.phase === "error" ? classifyOverviewSetupError(card.error) : null;
  const hasPermissionOrigin = card.phase === "error" && !setupClass && Boolean(card.permissionOrigin);
  const bodyHtml =
    card.phase === "loading"
      ? `
        <div class="biliscript-reading-explain-card-state">
          <span class="biliscript-reading-explain-card-dot" aria-hidden="true"></span>
          <span>${card.searching ? "正在联网搜索…" : "正在解释…"}</span>
        </div>
        <div class="biliscript-reading-explain-card-skeleton" aria-hidden="true">
          <span class="biliscript-reading-explain-card-skeleton-line is-long"></span>
          <span class="biliscript-reading-explain-card-skeleton-line is-mid"></span>
          <span class="biliscript-reading-explain-card-skeleton-line is-short"></span>
        </div>
      `
      : card.phase === "error"
        ? `
          <div class="biliscript-reading-explain-card-state is-error">${escapeHtml(card.error || "解释失败")}</div>
          <div class="biliscript-reading-explain-card-actions">
            ${
              setupClass
                ? `<button type="button" class="biliscript-reading-mini-btn is-primary" data-explain-card-action="setup">去设置</button>`
                : hasPermissionOrigin
                  ? `<button type="button" class="biliscript-reading-mini-btn is-primary" data-explain-card-action="grant-permission"${card.grantingPermission ? " disabled" : ""}>${card.grantingPermission ? "等待授权…" : "允许权限并重试"}</button>`
                  : `<button type="button" class="biliscript-reading-mini-btn" data-explain-card-action="retry">重试</button>`
            }
          </div>
        `
        : `<div class="biliscript-reading-explain-card-answer markdown-body">${renderMarkdown(card.text)}</div>`;
  const noticeHtml = card.notice
    ? `<div class="biliscript-reading-explain-card-notice">${escapeHtml(card.notice)}</div>`
    : "";
  const showAskChat = card.phase === "ready" || (card.phase === "error" && !setupClass && !hasPermissionOrigin);

  const dialog = ensureCardShell(root);
  const quoteEl = dialog.querySelector<HTMLElement>(".biliscript-reading-explain-card-quote");
  if (quoteEl) {
    quoteEl.textContent = card.selection;
  }
  const contentEl = dialog.querySelector<HTMLElement>(".biliscript-reading-explain-card-content");
  const prevPhase = contentEl?.dataset.explainPhase;
  if (contentEl) {
    contentEl.dataset.explainPhase = card.phase;
    contentEl.innerHTML = `${bodyHtml}${noticeHtml}`;
    hydrateMarkdownContent(contentEl);
  }
  const existingFooter = dialog.querySelector<HTMLElement>(".biliscript-reading-explain-card-foot");
  let newlyAddedFooter: HTMLElement | null = null;
  if (showAskChat) {
    if (!existingFooter) {
      const footer = resolveNodeDocument(dialog).createElement("footer");
      footer.className = "biliscript-reading-explain-card-foot";
      footer.innerHTML = `<button type="button" class="biliscript-reading-mini-btn" data-explain-card-action="ask-chat">去对话追问</button>`;
      dialog.appendChild(footer);
      newlyAddedFooter = footer;
    }
  } else {
    existingFooter?.remove();
  }

  if (
    !pendingCardEnterAnimation &&
    contentEl &&
    prevPhase &&
    prevPhase !== card.phase &&
    !prefersActiveReducedMotion(contentEl) &&
    typeof contentEl.animate === "function"
  ) {
    try {
      contentEl.animate(
        [
          { opacity: 0, transform: "translateY(4px)" },
          { opacity: 1, transform: "translateY(0)" }
        ],
        { duration: 150, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }
      );
      newlyAddedFooter?.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: 150, easing: "ease-out" }
      );
    } catch {}
  }

  if (pendingCardEnterAnimation) {
    pendingCardEnterAnimation = false;
    animateTriggerEnter({
      target: dialog,
      mask: root.querySelector<HTMLElement>(".biliscript-reading-explain-card-mask"),
      trigger: cardTriggerRect,
      fallbackOrigin: "bottom center",
      fromScale: 0.92,
      durationMs: 190
    });
  } else {
    applyElementTriggerOrigin(dialog, cardTriggerRect, "bottom center");
  }

  const overlayBlocked = !isCardFocusActive();
  if (!cardFocusScope) {
    const returnFocus = pendingReturnFocus;
    pendingReturnFocus = null;
    cardFocusScope = createFocusScope(dialog, {
      initialFocus: dialog,
      returnFocus,
      fallbackReturnFocus: () =>
        card.index >= 0 ? findSubtitleItem(activeById(ids.readingSubtitleList), card.index) : null,
      isActive: isCardFocusActive,
      onEscape: () => closeReaderExplainCard()
    });
    if (!overlayBlocked) {
      pendingInitialFocus = false;
    }
    return;
  }

  if (!overlayBlocked) {
    if (pendingInitialFocus) {
      pendingInitialFocus = false;
      focusExplainDialog();
    } else if (wasFocusInsideCard) {
      const currentActive = resolveNodeDocument(root).activeElement;
      if (!isHtmlElement(currentActive) || !dialog.contains(currentActive)) {
        const matching = activeAction
          ? dialog.querySelector<HTMLElement>(`[data-explain-card-action="${activeAction}"]:not([disabled])`) ?? null
          : null;
        if (matching) {
          matching.focus?.({ preventScroll: true });
        } else {
          focusExplainDialog();
        }
      }
    }
  }
}

function startExplainRequest(): void {
  const runId = card.runId;
  card.phase = "loading";
  card.text = "";
  card.error = "";
  card.searching = false;
  card.notice = "";
  card.permissionOrigin = "";
  card.grantingPermission = false;
  syncPermissionRecoveryListeners();
  renderCard();

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  card.controller = controller;

  void (async () => {
    let resolvedPermissionOrigin: string | null = null;
    try {
      const provider = await resolveActiveProvider();
      resolvedPermissionOrigin = toPermissionMatchPattern(provider?.baseUrl);
      const { explainSelection } = await import("../ai/explain.js");
      const settings = await getSettings();
      if (runId !== card.runId) {
        return;
      }
      let webSearch: WebSearchRuntime | undefined;
      if (settings.webSearchEnabled !== false) {
        const resolved = await resolveWebSearchRuntime({ signal: controller?.signal ?? null, provider });
        webSearch = resolved.runtime;
        if (!webSearch && resolved.notice && runId === card.runId) {
          card.notice = resolved.notice;
          renderCard();
        }
      }
      const text = await explainSelection({
        provider,
        site: state.clip.site,
        videoTitle: state.clip.title,
        selection: card.selection,
        line: card.line,
        from: card.from,
        index: card.index,
        body: getClipBody(),
        ...(controller?.signal !== undefined ? { signal: controller.signal } : {}),
        ...(webSearch !== undefined ? { webSearch } : {}),
        onSearchStatus: (payload) => {
          if (runId !== card.runId) {
            return;
          }
          card.searching = payload.status === "searching";
          if (card.phase === "loading") {
            renderCard();
          }
        },
        onNotice: (notice) => {
          if (runId === card.runId) {
            card.notice = String(notice || "");
            renderCard();
          }
        }
      });
      if (runId !== card.runId) {
        return;
      }
      card.phase = "ready";
      card.text = text;
      card.searching = false;
      card.permissionOrigin = "";
      card.grantingPermission = false;
      syncPermissionRecoveryListeners();
      renderCard();
    } catch (error) {
      if (runId !== card.runId || isAbortedMarkerError(error)) {
        return;
      }
      logWarn("[BILISCRIPT] explain selection failed", error);
      const rawErrorText = getErrorMessage(error);
      const isSetupError = classifyOverviewSetupError(rawErrorText) !== null;
      const permissionDenied =
        !isSetupError &&
        Boolean(resolvedPermissionOrigin) &&
        getHostPermissionGateStatus(error) === "denied";
      card.phase = "error";
      card.error = rawErrorText;
      card.searching = false;
      card.permissionOrigin = permissionDenied && resolvedPermissionOrigin ? resolvedPermissionOrigin : "";
      card.grantingPermission = false;
      syncPermissionRecoveryListeners();
      renderCard();
    }
  })();
}

function grantExplainPermission(): void {
  if (!card.open || card.phase !== "error" || !card.permissionOrigin || card.grantingPermission) {
    return;
  }
  const origin = card.permissionOrigin;
  const targetRunId = card.runId;
  const targetBvid = String(state.clip.bvid || "");
  const targetCid = String(state.clip.cid || "");
  const targetSelection = card.selection;
  const targetLine = card.line;
  const requestPromise = requestProviderOriginsViaBackground([origin]);
  card.grantingPermission = true;
  renderCard();

  const isStillTarget = (): boolean =>
    card.open &&
    card.phase === "error" &&
    card.runId === targetRunId &&
    String(state.clip.bvid || "") === targetBvid &&
    String(state.clip.cid || "") === targetCid &&
    card.selection === targetSelection &&
    card.line === targetLine;

  void requestPromise.then(
    (result) => {
      if (!isStillTarget()) {
        return;
      }
      if (result?.ok) {
        card.permissionOrigin = "";
        card.grantingPermission = false;
        card.runId += 1;
        startExplainRequest();
        return;
      }
      if (getHostPermissionGateStatus(result?.error) === "ipc-error") {
        card.permissionOrigin = "";
        card.grantingPermission = false;
        card.error = HOST_IPC_ERROR_HINT;
        syncPermissionRecoveryListeners();
        renderCard();
        return;
      }
      card.grantingPermission = false;
      card.permissionOrigin = origin;
      card.error = result?.error || permissionDeniedErrorMessage([origin]);
      syncPermissionRecoveryListeners();
      renderCard();
    },
    () => {
      if (!isStillTarget()) {
        return;
      }
      card.permissionOrigin = "";
      card.grantingPermission = false;
      card.error = HOST_IPC_ERROR_HINT;
      syncPermissionRecoveryListeners();
      renderCard();
    }
  );
}

async function recheckExplainPermission(): Promise<void> {
  if (!card.open || card.phase !== "error" || !card.permissionOrigin || card.grantingPermission) {
    return;
  }
  const targetRunId = card.runId;
  const targetBvid = String(state.clip.bvid || "");
  const targetCid = String(state.clip.cid || "");
  const targetSelection = card.selection;
  const targetLine = card.line;
  const prevOrigin = card.permissionOrigin;

  const isStillCurrent = (): boolean =>
    card.open &&
    card.phase === "error" &&
    card.runId === targetRunId &&
    String(state.clip.bvid || "") === targetBvid &&
    String(state.clip.cid || "") === targetCid &&
    card.selection === targetSelection &&
    card.line === targetLine &&
    card.permissionOrigin === prevOrigin &&
    !card.grantingPermission;

  let resolvedOrigin: string | null = null;
  try {
    const provider = await resolveActiveProvider();
    resolvedOrigin = toPermissionMatchPattern(provider?.baseUrl);
  } catch (error) {
    if (!isStillCurrent()) {
      return;
    }
    card.permissionOrigin = "";
    card.grantingPermission = false;
    card.error = getErrorMessage(error);
    syncPermissionRecoveryListeners();
    renderCard();
    return;
  }

  if (!isStillCurrent()) {
    return;
  }

  const permission = await checkHostPermissionViaBackground(resolvedOrigin ?? "");

  if (!isStillCurrent()) {
    return;
  }

  if (permission.granted) {
    card.permissionOrigin = "";
    card.grantingPermission = false;
    card.runId += 1;
    startExplainRequest();
    return;
  }

  if (permission.status === "ipc-error" || permission.status === "invalid-origin") {
    card.permissionOrigin = "";
    card.grantingPermission = false;
    card.error = hostPermissionErrorMessage(permission.status);
    syncPermissionRecoveryListeners();
    renderCard();
    return;
  }

  if (resolvedOrigin && resolvedOrigin !== prevOrigin) {
    card.permissionOrigin = resolvedOrigin;
    card.grantingPermission = false;
    card.error = HOST_PERMISSION_HINT;
    syncPermissionRecoveryListeners();
    renderCard();
  }
}

function beginExplainSetup(): void {
  if (!card.open) {
    return;
  }
  const errorClass = classifyOverviewSetupError(card.error);
  if (!errorClass) {
    return;
  }
  const targetRunId = card.runId;
  const targetBvid = String(state.clip.bvid || "");
  const targetCid = String(state.clip.cid || "");
  const targetSelection = card.selection;
  const targetLine = card.line;

  void beginReaderAiSetupFlow({
    scope: "explain",
    errorClass,
    isStillValid: () =>
      card.open
      && card.runId === targetRunId
      && String(state.clip.bvid || "") === targetBvid
      && String(state.clip.cid || "") === targetCid
      && card.selection === targetSelection
      && card.line === targetLine,
    onResume: () => {
      card.runId += 1;
      startExplainRequest();
      closeReaderSettingsMode({ restoreFocus: false });
      pendingInitialFocus = false;
      focusExplainDialog();
    },
    onCancel: (reason) => {
      if (reason === "stale") {
        closeReaderSettingsMode({ restoreFocus: true });
      }
    }
  });
}

export function openReaderExplainCard(payload: ReaderExplainCardPayload): void {
  const selection = String(payload?.selection || "").trim();
  const line = String(payload?.line || "").trim();
  if (!selection) {
    return;
  }
  registerExplainCardClickHandler(onReaderExplainCardClick);
  const root = getCardRoot();
  const pop = activeById(ids.readingExplainPop);
  const popBtn = pop?.querySelector<HTMLElement>(".biliscript-reading-explain-btn") ?? null;
  const subtitleList = activeById(ids.readingSubtitleList);
  const nextIndex = Number.isFinite(Number(payload?.index)) ? Number(payload.index) : -1;
  const fallbackItem = nextIndex >= 0 ? findSubtitleItem(subtitleList, nextIndex) : null;
  if (root) {
    cancelTriggerExit(root);
  }
  const popRect = pop && !pop.hidden ? captureTriggerRect(popBtn || pop) : null;
  cardTriggerRect = popRect ?? captureTriggerRect(fallbackItem) ?? cardTriggerRect;
  if (pop) {
    pop.hidden = true;
    delete pop.dataset.itemIndex;
  }
  if (!card.open) {
    const doc = resolveNodeDocument(root ?? pop ?? subtitleList);
    const active = isHtmlElement(doc.activeElement) ? doc.activeElement : null;
    const fromCardOrPop = Boolean(active && ((root && root.contains(active)) || (pop && pop.contains(active))));
    pendingReturnFocus =
      active && active.isConnected && !fromCardOrPop && active !== doc.body && active !== doc.documentElement
        ? active
        : fallbackItem;
    pendingCardEnterAnimation = true;
  }
  pendingInitialFocus = true;
  invalidateReaderSetupFlows("explain");
  card.controller?.abort();
  card.runId += 1;
  card.open = true;
  card.selection = selection;
  card.line = line || selection;
  card.from = Number(payload?.from) || 0;
  card.index = nextIndex;
  startExplainRequest();
}

export function closeReaderExplainCard(options?: { restoreFocus?: boolean }): void {
  detachPermissionRecoveryListeners();
  if (!card.open) {
    return;
  }
  const shouldRestoreFocus = options?.restoreFocus !== false;
  pendingReturnFocus = null;
  pendingInitialFocus = false;
  invalidateReaderSetupFlows("explain");
  const scope = cardFocusScope;
  cardFocusScope = null;
  card.controller?.abort();
  card.controller = null;
  card.runId += 1;
  card.open = false;
  card.text = "";
  card.error = "";
  card.searching = false;
  card.notice = "";
  card.permissionOrigin = "";
  card.grantingPermission = false;
  pendingCardEnterAnimation = false;
  const savedTriggerRect = cardTriggerRect;
  cardTriggerRect = null;
  const root = getCardRoot();
  const dialog = root?.querySelector<HTMLElement>(".biliscript-reading-explain-card-dialog");
  const mask = root?.querySelector<HTMLElement>(".biliscript-reading-explain-card-mask") ?? null;
  if (root && dialog) {
    animateTriggerExit({
      target: dialog,
      host: root,
      mask,
      trigger: savedTriggerRect,
      fallbackOrigin: "bottom center",
      toScale: 0.93,
      durationMs: 130,
      onFinish: () => {
        if (!card.open) {
          renderCard();
        }
      }
    });
  } else {
    renderCard();
  }
  scope?.dispose(shouldRestoreFocus);
}

export function onReaderExplainCardClick(event: MouseEvent): void {
  const target = isElementNode(event.target)
    ? event.target.closest<HTMLElement>("[data-explain-card-action]")
    : null;
  if (!target) {
    return;
  }
  event.stopPropagation();
  const action = target.dataset.explainCardAction;
  if (action === "close") {
    closeReaderExplainCard();
    return;
  }
  if (action === "retry") {
    if (card.open) {
      card.runId += 1;
      startExplainRequest();
    }
    return;
  }
  if (action === "grant-permission") {
    grantExplainPermission();
    return;
  }
  if (action === "setup") {
    beginExplainSetup();
    return;
  }
  if (action === "ask-chat") {
    const explanation = card.phase === "ready" && card.text.trim() ? card.text.trim() : undefined;
    setPendingExplainIntent({
      from: card.from,
      content: card.line,
      selection: card.selection,
      ...(explanation ? { explanation } : {}),
      createdAt: Date.now()
    });
    closeReaderExplainCard({ restoreFocus: false });
    void activateScriptTab("chat");
  }
}

export function isReaderExplainCardOpen(): boolean {
  return card.open;
}

registerExplainCardClickHandler(onReaderExplainCardClick);
