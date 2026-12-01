import { normalizeAgentBridgePairingCode } from "../agent-bridge/auth.js";
import { activeById } from "../shared/active-host.js";
import { isElementNode } from "../shared/cross-doc.js";
import { ids } from "../shared/dom-ids.js";
import { escapeHtml } from "../shared/string-utils.js";
import { mountPanelModalShell, type PanelModalShell } from "./focus-scope.js";
import { READING_HEADER_ICONS } from "./reading-header-icons.js";

export interface AgentBridgePairDialogSubmitResult {
  ok: boolean;
  error?: string;
}

export interface OpenAgentBridgePairDialogOptions {
  pairingWindowOpen?: boolean;
  onSubmit: (code: string) => Promise<AgentBridgePairDialogSubmitResult>;
}

interface PairDialogState {
  shell: PanelModalShell | null;
  generation: number;
}

const state: PairDialogState = {
  shell: null,
  generation: 0
};

function closeDialog(generation = state.generation): void {
  if (generation !== state.generation || !state.shell) return;
  const shell = state.shell;
  state.shell = null;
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

  const shell = mountPanelModalShell({
    mountHost,
    hostClassName: "confirm-dialog-host agent-bridge-pair-host",
    dialogSelector: ".agent-bridge-pair-dialog",
    html: `
    <div class="confirm-dialog-mask" data-agent-pair-action="close"></div>
    <section class="confirm-dialog agent-bridge-pair-dialog" role="dialog" aria-modal="true" aria-labelledby="agentBridgePairTitle" aria-describedby="agentBridgePairDescription" tabindex="-1">
      <button type="button" class="agent-bridge-install-close" data-agent-pair-action="close" aria-label="关闭" title="关闭">${READING_HEADER_ICONS.close}</button>
      <h2 id="agentBridgePairTitle">配对本地 Agent</h2>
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
        <p class="biliscript-set-status agent-bridge-pair-status" role="status" aria-live="polite"></p>
        <div class="agent-bridge-pair-actions">
          <button type="button" class="confirm-dialog-cancel" data-agent-pair-action="close">取消</button>
          <button type="submit" class="confirm-dialog-confirm agent-bridge-pair-submit">确认配对</button>
        </div>
      </form>
    </section>`,
    isTopLayer: () => state.generation === generation,
    onRequestDismiss: () => closeDialog(generation),
    onForceDismiss: () => closeDialog(generation)
  });
  state.shell = shell;

  const form = shell.host.querySelector<HTMLFormElement>(".agent-bridge-pair-form");
  const input = shell.host.querySelector<HTMLInputElement>(".agent-bridge-pair-input");
  const statusEl = shell.host.querySelector<HTMLElement>(".agent-bridge-pair-status");
  const submitBtn = shell.host.querySelector<HTMLButtonElement>(".agent-bridge-pair-submit");
  let busy = false;

  const setStatus = (text: string, isError = false): void => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.error = isError ? "true" : "false";
  };

  const setBusy = (nextBusy: boolean): void => {
    busy = nextBusy;
    if (input) input.disabled = nextBusy;
    if (submitBtn) {
      submitBtn.disabled = nextBusy;
      submitBtn.textContent = nextBusy ? "配对中…" : "确认配对";
    }
  };

  input?.addEventListener("input", () => {
    const digits = input.value.replace(/\D+/g, "").slice(0, 4);
    if (input.value !== digits) {
      input.value = digits;
    }
    if (statusEl?.textContent) {
      setStatus("");
    }
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || state.generation !== generation) return;
    const normalized = normalizeAgentBridgePairingCode(input?.value ?? "");
    if (!normalized) {
      setStatus("请输入 4 位数字配对码", true);
      input?.focus();
      return;
    }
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
        setStatus(result.error || "配对失败，请重试", true);
        input?.focus();
        input?.select();
      } catch (error) {
        if (state.generation !== generation) return;
        setBusy(false);
        const message =
          error instanceof Error && error.message
            ? error.message
            : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" && error.message
              ? error.message
              : "配对失败，请重试";
        setStatus(message, true);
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
