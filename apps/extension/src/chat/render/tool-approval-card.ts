import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isHtmlElement, resolveNodeDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion
} from "@biliscript/reader/ui/spring-motion";

export type ToolApprovalCardState = "pending" | "allowed" | "allowed-session" | "denied" | "cancelled";

export interface ToolApprovalCardHandle {
  readonly requestId: string;
  readonly root: HTMLDivElement;
  getState(): ToolApprovalCardState;
  settle(state: Exclude<ToolApprovalCardState, "pending">): void;
  focusPrimary(): void;
  dispose(): void;
}

export interface CreateToolApprovalCardOptions {
  doc: Document;
  request: ToolApprovalRequest;
  onDecision: (decision: ToolApprovalDecision) => void;
}

const LOCK_ICON_SVG = renderUiIcon("lock");
const BADGE_EXIT_DURATION_MS = 140;
const BADGE_ENTER_DURATION_MS = 200;
const BADGE_CROSSFADE_FALLBACK_MS = 260;

function scheduleCardTimeout(node: Node, callback: () => void, delayMs: number): () => void {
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

function attachAnimSettled(anim: Animation, onDone: () => void): void {
  if (typeof anim.addEventListener === "function") {
    try {
      anim.addEventListener("finish", onDone, { once: true });
      anim.addEventListener("cancel", onDone, { once: true });
      return;
    } catch {
    }
  }
  anim.onfinish = onDone;
  anim.oncancel = onDone;
}

export function formatApprovalDecisionBadge(state: ToolApprovalCardState): string {
  switch (state) {
    case "pending":
      return "待确认";
    case "allowed":
      return "已允许";
    case "allowed-session":
      return "本会话已允许";
    case "denied":
      return "已拒绝";
    case "cancelled":
      return "已取消";
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export function decisionToApprovalCardState(decision: ToolApprovalDecision): Exclude<ToolApprovalCardState, "pending"> {
  if (decision === "allow") return "allowed";
  if (decision === "allow-session") return "allowed-session";
  return "denied";
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return Boolean((el as HTMLElement).isContentEditable);
}

export function createToolApprovalCard({
  doc,
  request,
  onDecision
}: CreateToolApprovalCardOptions): ToolApprovalCardHandle {
  let state: ToolApprovalCardState = "pending";
  let decisionCallback: ((decision: ToolApprovalDecision) => void) | null = onDecision;

  const root = doc.createElement("div");
  root.className = "chat-tool-approval-card";
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", `工具执行审批：${request.title}`);
  root.tabIndex = -1;
  root.dataset.approvalRequestId = request.requestId;
  root.dataset.approvalTool = request.toolName;
  root.dataset.approvalState = "pending";
  if (request.riskLevel) {
    root.dataset.riskLevel = request.riskLevel;
  }

  const head = doc.createElement("div");
  head.className = "chat-tool-approval-head";

  const icon = doc.createElement("span");
  icon.className = "chat-tool-approval-icon";
  icon.innerHTML = LOCK_ICON_SVG;

  const title = doc.createElement("span");
  title.className = "chat-tool-approval-title";
  title.textContent = request.title;

  const badgeSlot = doc.createElement("span");
  badgeSlot.className = "chat-tool-approval-badge-slot";

  const badge = doc.createElement("span");
  badge.className = "chat-tool-approval-badge";
  badge.textContent = formatApprovalDecisionBadge("pending");

  badgeSlot.appendChild(badge);
  head.append(icon, title, badgeSlot);
  root.appendChild(head);

  const summaryText = String(request.summary || "").trim();
  if (summaryText && summaryText !== request.title) {
    const summary = doc.createElement("div");
    summary.className = "chat-tool-approval-summary";
    summary.textContent = summaryText;
    root.appendChild(summary);
  }

  const detailText = String(request.detail || "").trim();
  if (detailText) {
    const detail = doc.createElement("div");
    detail.className = "chat-tool-approval-detail";
    detail.textContent = detailText;
    root.appendChild(detail);
  }

  const argsPreview = String(request.argsPreview || "").trim();
  if (argsPreview) {
    const pre = doc.createElement("pre");
    pre.className = "chat-tool-approval-args";
    pre.textContent = argsPreview;
    root.appendChild(pre);
  }

  const actions = doc.createElement("div");
  actions.className = "chat-tool-approval-actions";
  actions.setAttribute("role", "group");
  actions.setAttribute("aria-label", "审批操作");

  const actionsInner = doc.createElement("div");
  actionsInner.className = "chat-tool-approval-actions-inner";

  const allowBtn = doc.createElement("button");
  allowBtn.type = "button";
  allowBtn.className = "chat-tool-approval-btn chat-tool-approval-btn-primary";
  allowBtn.dataset.approvalAction = "allow";
  allowBtn.textContent = "允许";

  const allowSessionBtn = doc.createElement("button");
  allowSessionBtn.type = "button";
  allowSessionBtn.className = "chat-tool-approval-btn";
  allowSessionBtn.dataset.approvalAction = "allow-session";
  allowSessionBtn.textContent = "本会话始终允许";

  const denyBtn = doc.createElement("button");
  denyBtn.type = "button";
  denyBtn.className = "chat-tool-approval-btn chat-tool-approval-btn-deny";
  denyBtn.dataset.approvalAction = "deny";
  denyBtn.textContent = "拒绝";

  const buttons = [allowBtn, allowSessionBtn, denyBtn];
  actionsInner.append(allowBtn, allowSessionBtn, denyBtn);
  actions.appendChild(actionsInner);
  root.appendChild(actions);

  let cleanupBadgeMotion: (() => void) | null = null;

  function cancelBadgeMotion(): void {
    const clear = cleanupBadgeMotion;
    cleanupBadgeMotion = null;
    if (clear) {
      clear();
    }
  }

  function runBadgeCrossFade(prevText: string): void {
    cancelBadgeMotion();
    const ownerDoc = resolveNodeDocument(root);
    if (
      !root.isConnected ||
      ownerDoc.defaultView?.closed === true ||
      prefersReducedMotion(root) ||
      isPanelResizing(root)
    ) {
      return;
    }

    const ghost = ownerDoc.createElement("span");
    ghost.className = "chat-tool-approval-badge chat-tool-approval-badge-ghost";
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("data-biliscript-closing", "1");
    ghost.textContent = prevText;
    badgeSlot.insertBefore(ghost, badge);

    let settled = false;
    let exitAnim: Animation | null = null;
    let enterAnim: Animation | null = null;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cancelFallback();
      stopHostWatch();
      if (exitAnim) {
        try {
          if (typeof exitAnim.cancel === "function") {
            exitAnim.cancel();
          }
        } catch {
        }
        exitAnim = null;
      }
      if (enterAnim) {
        try {
          if (typeof enterAnim.cancel === "function") {
            enterAnim.cancel();
          }
        } catch {
        }
        enterAnim = null;
      }
      ghost.remove();
      if (cleanupBadgeMotion === finish) {
        cleanupBadgeMotion = null;
      }
    };

    const cancelFallback = scheduleCardTimeout(root, finish, BADGE_CROSSFADE_FALLBACK_MS);
    const stopHostWatch = onActiveHostChange(finish);
    cleanupBadgeMotion = finish;

    let remaining = 0;
    const onPartDone = (): void => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    const crisp = getSpringLinearPreset("crisp");
    if (typeof ghost.animate === "function") {
      try {
        exitAnim = ghost.animate(
          [
            { opacity: 1, transform: "translate3d(0px, 0px, 0)" },
            { opacity: 0, transform: "translate3d(0px, -2px, 0)" }
          ],
          {
            duration: BADGE_EXIT_DURATION_MS,
            easing: "cubic-bezier(0.32, 0.72, 0, 1)",
            fill: "forwards"
          }
        );
      } catch {
        exitAnim = null;
      }
      if (exitAnim) {
        remaining += 1;
        attachAnimSettled(exitAnim, onPartDone);
      }
    }

    if (typeof badge.animate === "function") {
      try {
        enterAnim = badge.animate(
          [
            { opacity: 0, transform: "translate3d(0px, 2px, 0)" },
            { opacity: 1, transform: "translate3d(0px, 0px, 0)" }
          ],
          {
            duration: BADGE_ENTER_DURATION_MS,
            easing: crisp.easing,
            fill: "none"
          }
        );
      } catch {
        enterAnim = null;
      }
      if (enterAnim) {
        remaining += 1;
        attachAnimSettled(enterAnim, onPartDone);
      }
    }
  }

  function settleInternal(
    nextState: Exclude<ToolApprovalCardState, "pending">,
    immediate = false
  ): void {
    if (state !== "pending") {
      return;
    }
    const prevBadgeText = badge.textContent || "";
    state = nextState;
    decisionCallback = null;
    root.dataset.approvalState = nextState;
    badge.textContent = formatApprovalDecisionBadge(nextState);
    const ownerDoc = resolveNodeDocument(root);
    const activeEl = ownerDoc.activeElement;
    if (isHtmlElement(activeEl) && actions.contains(activeEl)) {
      try {
        activeEl.blur();
      } catch {
      }
    }
    for (const button of buttons) {
      button.disabled = true;
    }
    actions.setAttribute("inert", "");
    actions.inert = true;
    actions.setAttribute("aria-hidden", "true");
    actions.hidden = true;
    if (!immediate) {
      runBadgeCrossFade(prevBadgeText);
    }
  }

  function settle(nextState: Exclude<ToolApprovalCardState, "pending">): void {
    settleInternal(nextState, false);
  }

  function triggerDecision(decision: ToolApprovalDecision): void {
    if (state !== "pending") {
      return;
    }
    const cb = decisionCallback;
    settle(decisionToApprovalCardState(decision));
    cb?.(decision);
  }

  allowBtn.addEventListener("click", () => triggerDecision("allow"));
  allowSessionBtn.addEventListener("click", () => triggerDecision("allow-session"));
  denyBtn.addEventListener("click", () => triggerDecision("deny"));

  const onKeyDown = (event: KeyboardEvent): void => {
    if (state !== "pending") {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      triggerDecision("deny");
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const ownerDoc = resolveNodeDocument(root);
      const currentEl = ownerDoc.activeElement && buttons.includes(ownerDoc.activeElement as HTMLButtonElement)
        ? ownerDoc.activeElement
        : event.target;
      const currentIdx = buttons.findIndex((btn) => btn === currentEl);
      if (currentIdx >= 0) {
        event.preventDefault();
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const nextBtn = buttons[(currentIdx + delta + buttons.length) % buttons.length];
        nextBtn?.focus({ preventScroll: true });
      }
    }
  };
  root.addEventListener("keydown", onKeyDown);

  function focusPrimary(): void {
    if (state !== "pending" || !root.isConnected || root.closest("[inert]")) {
      return;
    }
    const ownerDoc = resolveNodeDocument(root);
    const activeEl = ownerDoc.activeElement;
    if (activeEl && activeEl !== ownerDoc.body && isEditableElement(activeEl)) {
      return;
    }
    const readerRoot = root.closest("#biliscript-reading-view");
    if (
      activeEl &&
      activeEl !== ownerDoc.body &&
      activeEl !== ownerDoc.documentElement &&
      readerRoot &&
      !readerRoot.contains(activeEl)
    ) {
      return;
    }
    allowBtn.focus({ preventScroll: true });
  }

  function dispose(): void {
    cancelBadgeMotion();
    if (state === "pending") {
      settleInternal("cancelled", true);
    }
    root.removeEventListener("keydown", onKeyDown);
  }

  return {
    requestId: request.requestId,
    root,
    getState: () => state,
    settle,
    focusPrimary,
    dispose
  };
}
