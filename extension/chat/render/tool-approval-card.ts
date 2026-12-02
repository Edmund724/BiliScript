import type { ToolApprovalDecision, ToolApprovalRequest } from "../../ai/tool-registry.js";
import { resolveNodeDocument } from "../../shared/cross-doc.js";
import { renderUiIcon } from "../../ui/icon-registry.js";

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

  const badge = doc.createElement("span");
  badge.className = "chat-tool-approval-badge";
  badge.textContent = formatApprovalDecisionBadge("pending");

  head.append(icon, title, badge);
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
  actions.append(allowBtn, allowSessionBtn, denyBtn);
  root.appendChild(actions);

  function settle(nextState: Exclude<ToolApprovalCardState, "pending">): void {
    if (state !== "pending") {
      return;
    }
    state = nextState;
    decisionCallback = null;
    root.dataset.approvalState = nextState;
    badge.textContent = formatApprovalDecisionBadge(nextState);
    for (const button of buttons) {
      button.disabled = true;
    }
    actions.hidden = true;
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
    if (state === "pending") {
      settle("cancelled");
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
