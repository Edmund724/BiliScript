import { normalizeAgentBridgePairingCode } from "../agent-bridge/auth.js";
import { activeById } from "@biliscript/reader/shared/active-host";
import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { mountPanelModalShell, type PanelModalShell } from "@biliscript/reader/ui/focus-scope";
import {
  cancelFormShake,
  setControlInvalidState,
  shakeFormTarget,
  upgradeFormErrorSlot,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import { READING_HEADER_ICONS } from "@biliscript/reader/ui/reading-header-icons";

export type AgentBridgePairDialogSubmitResult =
  | { ok: true }
  | { ok: false; error?: string };

export interface OpenAgentBridgePairDialogOptions {
  pairingWindowOpen?: boolean;
  returnFocus?: HTMLElement | null;
  onSubmit: (code: string) => Promise<AgentBridgePairDialogSubmitResult>;
}

interface PairDialogState {
  shell: PanelModalShell | null;
  statusSlot: FormErrorSlotController | null;
  generation: number;
}

const state: PairDialogState = {
  shell: null,
  statusSlot: null,
  generation: 0
};

function closeDialog(generation = state.generation): void {
  if (generation !== state.generation || !state.shell) return;
  const shell = state.shell;
  const statusSlot = state.statusSlot;
  state.shell = null;
  state.statusSlot = null;
  cancelFormShake(shell.host.querySelector<HTMLElement>(".agent-bridge-pair-input"));
  cancelFormShake(shell.host.querySelector<HTMLElement>(".agent-bridge-pair-submit"));
  statusSlot?.destroy();
  try {
    shell.dispose();
  } catch {
  }
}

export function closeAgentBridgePairDialog(): void {
  closeDialog();
}

export function openAgentBridgePairDialog(options: OpenAgentBridgePairDialogOptions): void {
  closeDialog();
  const mountHost = activeById(ids.readingView);
  if (!mountHost) return;
  const generation = state.generation + 1;
  state.generation = generation;
  const description = options.pairingWindowOpen
    ? "输入终端或客户端显示的 4 位配对码。"
    : "在 DSH / MCP 发起一次调用或运行 biliscript pair 获取 4 位配对码。";
  let busy = false;

  const shell = mountPanelModalShell({
    mountHost,
    hostClassName: "confirm-dialog-host agent-bridge-pair-host",
    dialogSelector: ".agent-bridge-pair-dialog",
    ...(options.returnFocus !== undefined ? { returnFocus: options.returnFocus } : {}),
    html: `
    <div class="confirm-dialog-mask" data-agent-pair-action="close"></div>
    <section class="confirm-dialog agent-bridge-pair-dialog" role="dialog" aria-modal="true" aria-labelledby="agentBridgePairTitle" aria-describedby="agentBridgePairDescription" tabindex="-1">
      <header class="agent-bridge-dialog-head agent-bridge-pair-head biliscript-subpage-nav-bar biliscript-subpage-nav-bar--close-only">
        <h2 id="agentBridgePairTitle" class="biliscript-subpage-nav-title">配对本地 Agent</h2>
        <button type="button" class="agent-bridge-install-close biliscript-subpage-nav-btn" data-agent-pair-action="close" aria-label="关闭" title="关闭">${READING_HEADER_ICONS.close}</button>
      </header>
      <p id="agentBridgePairDescription" class="agent-bridge-install-desc">${escapeHtml(description)}</p>
      <form class="agent-bridge-pair-form">
        <input
          type="text"
          class="biliscript-set-input agent-bridge-pair-input"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="4"
          placeholder="0000"
          aria-label="4 位配对码"
        />
        <p id="agentBridgePairStatus" class="biliscript-set-status agent-bridge-pair-status" role="status" aria-live="polite" hidden></p>
        <div class="agent-bridge-pair-actions">
          <button type="button" class="confirm-dialog-cancel" data-agent-pair-action="close">取消</button>
          <button type="submit" class="confirm-dialog-confirm agent-bridge-pair-submit">确认配对</button>
        </div>
      </form>
    </section>`,
    isTopLayer: () => state.generation === generation,
    onRequestDismiss: () => {
      if (!busy) closeDialog(generation);
    },
    onForceDismiss: () => closeDialog(generation)
  });
  state.shell = shell;

  const form = shell.host.querySelector<HTMLFormElement>(".agent-bridge-pair-form");
  const input = shell.host.querySelector<HTMLInputElement>(".agent-bridge-pair-input");
  const statusEl = shell.host.querySelector<HTMLElement>(".agent-bridge-pair-status");
  const submitBtn = shell.host.querySelector<HTMLButtonElement>(".agent-bridge-pair-submit");
  const cancelBtn = shell.host.querySelector<HTMLButtonElement>(".confirm-dialog-cancel");
  const closeBtn = shell.host.querySelector<HTMLButtonElement>(".agent-bridge-install-close");
  const statusSlot = statusEl
    ? upgradeFormErrorSlot(statusEl, {
        role: "status",
        ariaLive: "polite",
        toneMode: "status"
      })
    : null;
  state.statusSlot = statusSlot;

  const setStatus = (text: string, isError = false): void => {
    if (statusSlot) {
      if (text) {
        statusSlot.show(text, { isError });
      } else {
        statusSlot.clear();
      }
      return;
    }
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.error = isError ? "true" : "false";
  };

  const setBusy = (nextBusy: boolean): void => {
    busy = nextBusy;
    if (input) input.disabled = nextBusy;
    if (cancelBtn) cancelBtn.disabled = nextBusy;
    if (closeBtn) closeBtn.disabled = nextBusy;
    if (submitBtn) {
      submitBtn.disabled = nextBusy;
      if (nextBusy) {
        submitBtn.setAttribute("aria-busy", "true");
      } else {
        submitBtn.removeAttribute("aria-busy");
      }
      submitBtn.textContent = nextBusy ? "配对中…" : "确认配对";
    }
  };

  input?.addEventListener("input", () => {
    const digits = input.value.replace(/\D+/g, "").slice(0, 4);
    if (input.value !== digits) {
      input.value = digits;
    }
    setControlInvalidState(input, false, { describedById: "agentBridgePairStatus" });
    if (statusSlot?.isOpen() || statusEl?.textContent) {
      setStatus("");
    }
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || state.generation !== generation) return;
    const normalized = normalizeAgentBridgePairingCode(input?.value ?? "");
    if (!normalized) {
      setControlInvalidState(input, true, { describedById: "agentBridgePairStatus" });
      setStatus("请输入 4 位数字配对码", true);
      shakeFormTarget(input);
      input?.focus();
      return;
    }
    setControlInvalidState(input, false, { describedById: "agentBridgePairStatus" });
    setBusy(true);
    setStatus("");
    void (async () => {
      try {
        const result = await options.onSubmit(normalized);
        if (state.generation !== generation) return;
        if (result.ok) {
          closeDialog(generation);
          return;
        }
        setBusy(false);
        setControlInvalidState(input, true, { describedById: "agentBridgePairStatus" });
        setStatus(result.error || "配对失败，请重试", true);
        shakeFormTarget(submitBtn);
        input?.focus();
        input?.select();
      } catch (error) {
        if (state.generation !== generation) return;
        setBusy(false);
        setControlInvalidState(input, true, { describedById: "agentBridgePairStatus" });
        setStatus(readErrorMessage(error, "配对失败，请重试"), true);
        shakeFormTarget(submitBtn);
        input?.focus();
        input?.select();
      }
    })();
  });

  shell.host.addEventListener("click", (event) => {
    if (!isElementNode(event.target)) return;
    const actionTarget = event.target.closest<HTMLElement>("[data-agent-pair-action]");
    if (!actionTarget) return;
    if (actionTarget.dataset.agentPairAction === "close" && !busy) {
      closeDialog(generation);
    }
  });

  input?.focus({ preventScroll: true });
}
