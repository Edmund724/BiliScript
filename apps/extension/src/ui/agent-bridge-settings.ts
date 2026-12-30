import {
  AGENT_BRIDGE_ORIGIN_PATTERN,
  buildAgentBridgeDiagnostics,
  redactAgentBridgeDiagnosticText,
  type AgentBridgeDiagnosticCheck
} from "../agent-bridge/protocol.js";
import { DEFAULT_SETTINGS, type Settings } from "@biliscript/core/settings/defaults";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "@biliscript/core/settings/validators";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { openAgentBridgeInstallDialog } from "./agent-bridge-install-dialog.js";
import { closeAgentBridgePairDialog, openAgentBridgePairDialog } from "./agent-bridge-pair-dialog.js";
import { syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";

export interface AgentBridgeSettingsElements {
  enableAgentBridge: HTMLInputElement;
  agentBridgeConnectBtn: HTMLButtonElement;
  agentBridgeAddressBtn: HTMLButtonElement;
  agentBridgeAddressSummary: HTMLElement;
  agentBridgeUrl: HTMLInputElement;
  agentBridgeResetUrlBtn: HTMLButtonElement;
  agentBridgeTestBtn: HTMLButtonElement;
  agentBridgeSaveBtn: HTMLButtonElement;
  agentBridgeAddressStatus: HTMLElement;
  agentBridgeDiagRefreshBtn?: HTMLButtonElement;
  agentBridgeDiagSummary?: HTMLElement;
  agentBridgeDiagList?: HTMLElement;
}

export interface AgentBridgeSettingsState {
  enabled: boolean;
  connected: boolean;
  savedUrl: string;
}

export interface AgentBridgeSettingsOptions {
  onOpenAddress?: () => void;
  onStateChange?: (state: AgentBridgeSettingsState) => void;
}

export interface AgentBridgeSettingsController {
  sync(settings: Settings): void;
  updateUrl(value: unknown): void;
  refresh(): Promise<void>;
  prepareAddressView(): void;
  onAddressViewClosed(options?: { focusButton?: boolean }): void;
  hasUnsavedChanges(): boolean;
  discardUnsavedChanges(): void;
  getSummaryState(): AgentBridgeSettingsState;
  dispose(): void;
}

function formatBridgeOutdatedMessage(response: object): string {
  const version = "bridgeVersion" in response && typeof response.bridgeVersion === "string" && response.bridgeVersion.trim()
    ? response.bridgeVersion.trim()
    : "";
  const protocol = "protocolVersion" in response && typeof response.protocolVersion === "number" && Number.isInteger(response.protocolVersion)
    ? response.protocolVersion
    : null;
  if (version && protocol !== null) {
    return `检测到旧版 Bridge（v${version}，协议 v${protocol}），请完全重启客户端或运行新版 CLI 自动替换后重试`;
  }
  if (version) {
    return `检测到旧版 Bridge（v${version}），请完全重启客户端或运行新版 CLI 自动替换后重试`;
  }
  return "检测到旧版 Bridge 或 DSH 插件，请完全重启客户端或运行新版 CLI 自动替换后重试";
}

export function bindAgentBridgeSettings(
  elements: AgentBridgeSettingsElements,
  setStatus: (text: string, isError?: boolean) => void,
  options?: AgentBridgeSettingsOptions
): AgentBridgeSettingsController {
  let disposed = false;
  let savedUrl = DEFAULT_SETTINGS.agentBridgeUrl;
  let connected = false;
  let diagnostics: AgentBridgeDiagnosticCheck[] = [];
  let pending: "connect" | "disconnect" | null = null;
  let addressOpen = false;
  let statusGeneration = 0;
  let addressBusy = false;
  let diagBusy = false;

  function renderDiagnostics(): void {
    const list = elements.agentBridgeDiagList;
    const summaryEl = elements.agentBridgeDiagSummary;
    if (!list) return;
    list.replaceChildren();
    let errorCount = 0;
    let warnCount = 0;
    let okCount = 0;
    for (const check of diagnostics) {
      if (check.status === "error") errorCount += 1;
      else if (check.status === "warn") warnCount += 1;
      else if (check.status === "ok") okCount += 1;

      const row = document.createElement("div");
      row.className = "biliscript-agent-diag-row";
      row.dataset.diagId = check.id;
      row.dataset.status = check.status;

      const main = document.createElement("div");
      main.className = "biliscript-agent-diag-main";

      const dot = document.createElement("span");
      dot.className = "provider-row-dot biliscript-agent-diag-dot";
      dot.dataset.status = check.status;
      dot.setAttribute("aria-hidden", "true");

      const label = document.createElement("span");
      label.className = "biliscript-agent-diag-label";
      label.textContent = check.label;

      const text = document.createElement("span");
      text.className = "biliscript-agent-diag-text";
      text.dataset.status = check.status;
      text.textContent = redactAgentBridgeDiagnosticText(check.summary);

      main.append(dot, label, text);
      row.append(main);

      if (check.repairHint && (check.status === "error" || check.status === "warn" || check.status === "skip")) {
        const hint = document.createElement("div");
        hint.className = "biliscript-agent-diag-hint";
        hint.dataset.status = check.status;
        hint.textContent = redactAgentBridgeDiagnosticText(check.repairHint);
        row.append(hint);
      }
      list.append(row);
    }
    if (summaryEl) {
      if (diagnostics.length === 0) {
        summaryEl.textContent = "";
        delete summaryEl.dataset.state;
      } else if (errorCount > 0) {
        summaryEl.textContent = `${errorCount} 项异常`;
        summaryEl.dataset.state = "error";
      } else if (warnCount > 0) {
        summaryEl.textContent = `${warnCount} 项待处理`;
        summaryEl.dataset.state = "warn";
      } else {
        summaryEl.textContent = `${okCount} 项正常`;
        summaryEl.dataset.state = "ok";
      }
    }
  }

  function setDiagBusy(busy: boolean): void {
    diagBusy = busy;
    const button = elements.agentBridgeDiagRefreshBtn;
    if (!button) return;
    button.disabled = busy;
    if (busy) {
      button.setAttribute("aria-busy", "true");
    } else {
      button.removeAttribute("aria-busy");
    }
  }

  function getSummaryState(): AgentBridgeSettingsState {
    return {
      enabled: elements.enableAgentBridge.checked,
      connected,
      savedUrl
    };
  }

  function renderAddressSummary(): void {
    elements.agentBridgeAddressSummary.textContent = savedUrl;
  }

  function emitStateChange(): void {
    if (disposed) return;
    renderAddressSummary();
    options?.onStateChange?.(getSummaryState());
  }

  function renderConnection(): void {
    const button = elements.agentBridgeConnectBtn;
    const isPending = pending !== null;
    button.disabled = isPending;
    if (isPending) {
      button.setAttribute("aria-busy", "true");
    } else {
      button.removeAttribute("aria-busy");
    }
    button.dataset.state = pending === "connect" ? "connecting" : connected ? "connected" : "disconnected";
    button.textContent = pending === "connect" ? "连接中…" : pending === "disconnect" ? "断开中…" : connected ? "断开" : "去连接";
    button.setAttribute("aria-label", connected ? "断开本地 Agent" : "连接本地 Agent");
  }

  async function refresh(): Promise<void> {
    if (disposed || pending) return;
    const generation = ++statusGeneration;
    setDiagBusy(true);
    try {
      const response = await sendRuntimeMessage({ type: "agent-bridge-status" });
      if (disposed || generation !== statusGeneration) return;
      connected = response?.ok === true && response.connected === true;
      if (response?.ok === true && Array.isArray(response.diagnostics)) {
        diagnostics = response.diagnostics;
      } else if (response?.ok === true) {
        diagnostics = buildAgentBridgeDiagnostics(
          {
            connected: response.connected === true,
            ...(response.needsPairing ? { needsPairing: true } : {}),
            ...(response.pairingWindowOpen ? { pairingWindowOpen: true } : {}),
            ...(response.bridgeOutdated ? { bridgeOutdated: true } : {}),
            ...(response.bridgeVersion ? { bridgeVersion: response.bridgeVersion } : {}),
            ...(response.protocolVersion !== undefined ? { protocolVersion: response.protocolVersion } : {})
          },
          {
            url: savedUrl,
            ...(response.asr ? { asr: response.asr } : {})
          }
        );
      } else {
        diagnostics = buildAgentBridgeDiagnostics({ connected: false }, { url: savedUrl });
      }
    } catch {
      if (disposed || generation !== statusGeneration) return;
      connected = false;
      diagnostics = buildAgentBridgeDiagnostics({ connected: false }, { url: savedUrl });
    } finally {
      if (!disposed && generation === statusGeneration) {
        setDiagBusy(false);
      }
    }
    renderConnection();
    renderDiagnostics();
    emitStateChange();
  }

  function setAddressStatus(text: string, isError = false): void {
    elements.agentBridgeAddressStatus.textContent = text;
    elements.agentBridgeAddressStatus.dataset.error = isError ? "true" : "false";
  }

  function setAddressBusy(busy: boolean, testing = false): void {
    addressBusy = busy;
    elements.agentBridgeResetUrlBtn.disabled = busy;
    elements.agentBridgeTestBtn.disabled = busy;
    elements.agentBridgeSaveBtn.disabled = busy;
    if (busy && testing) {
      elements.agentBridgeTestBtn.setAttribute("aria-busy", "true");
      elements.agentBridgeSaveBtn.removeAttribute("aria-busy");
      elements.agentBridgeTestBtn.textContent = "测试中…";
    } else if (busy) {
      elements.agentBridgeTestBtn.removeAttribute("aria-busy");
      elements.agentBridgeSaveBtn.setAttribute("aria-busy", "true");
    } else {
      elements.agentBridgeTestBtn.removeAttribute("aria-busy");
      elements.agentBridgeSaveBtn.removeAttribute("aria-busy");
      elements.agentBridgeTestBtn.textContent = "测试";
    }
  }

  function prepareAddressView(): void {
    addressOpen = true;
    elements.agentBridgeUrl.value = savedUrl;
    setAddressStatus("");
  }

  function openAddress(): void {
    if (options?.onOpenAddress) {
      options.onOpenAddress();
      return;
    }
    prepareAddressView();
    elements.agentBridgeUrl.focus({ preventScroll: true });
  }

  function hasUnsavedChanges(): boolean {
    if (disposed) return false;
    return elements.agentBridgeUrl.value.trim() !== savedUrl;
  }

  function discardUnsavedChanges(): void {
    if (disposed) return;
    elements.agentBridgeUrl.value = savedUrl;
    setAddressStatus("");
  }

  function onAddressViewClosed({ focusButton = true }: { focusButton?: boolean } = {}): void {
    const wasOpen = addressOpen;
    addressOpen = false;
    if (!wasOpen) return;
    if (focusButton) {
      elements.agentBridgeAddressBtn.focus({ preventScroll: true });
    }
    void refresh();
  }

  function readAddress(): string | null {
    const url = parseAgentBridgeUrl(elements.agentBridgeUrl.value);
    if (!url) setAddressStatus("请输入带端口的本机 WebSocket 地址，例如 ws://127.0.0.1:18492", true);
    return url;
  }

  async function enableBridgeAfterConnected(): Promise<void> {
    const saved = await sendRuntimeMessage({ type: "save-settings", settings: { enableAgentBridge: true } });
    if (disposed) return;
    if (!saved?.ok) {
      setStatus(saved?.error || "无法启用本地 Agent 桥接", true);
      return;
    }
    elements.enableAgentBridge.checked = true;
    syncToggleSwitch(elements.enableAgentBridge);
    setStatus("本地 Agent 已连接");
  }

  function promptPairing(pairingWindowOpen: boolean): void {
    openAgentBridgePairDialog({
      pairingWindowOpen,
      returnFocus: elements.agentBridgeConnectBtn,
      onSubmit: async (code) => {
        const pairResponse = await sendRuntimeMessage({ type: "agent-bridge-pair", code });
        if (disposed) return { ok: false };
        if (pairResponse?.ok === true && pairResponse.connected === true) {
          connected = true;
          renderConnection();
          emitStateChange();
          await enableBridgeAfterConnected();
          return { ok: true };
        }
        return {
          ok: false,
          error: pairResponse?.error || "配对失败，请重试"
        };
      }
    });
  }

  async function connect(): Promise<void> {
    if (disposed) return;
    statusGeneration++;
    if (connected) {
      pending = "disconnect";
      renderConnection();
      try {
        const response = await sendRuntimeMessage({ type: "save-settings", settings: { enableAgentBridge: false } });
        if (disposed) return;
        if (!response?.ok) {
          setStatus(response?.error || "断开失败", true);
          return;
        }
        elements.enableAgentBridge.checked = false;
        syncToggleSwitch(elements.enableAgentBridge);
        connected = false;
        diagnostics = buildAgentBridgeDiagnostics({ connected: false }, { url: savedUrl });
        renderDiagnostics();
        setStatus("已断开本地 Agent");
      } catch (error) {
        if (disposed) return;
        setStatus(readErrorMessage(error, "断开失败"), true);
      } finally {
        if (!disposed) {
          pending = null;
          renderConnection();
          emitStateChange();
        }
      }
      return;
    }

    pending = "connect";
    renderConnection();
    try {
      const permission = await requestProviderOriginsViaBackground([AGENT_BRIDGE_ORIGIN_PATTERN]);
      if (disposed) return;
      if (!permission.ok) {
        connected = false;
        setStatus(permission.error || "未授权本机连接权限", true);
        return;
      }
      const response = await sendRuntimeMessage({ type: "agent-bridge-connect" });
      if (disposed) return;
      connected = response?.ok === true && response.connected === true;
      if (!connected) {
        if (response?.ok === true && response.needsPairing === true) {
          diagnostics = buildAgentBridgeDiagnostics(
            {
              connected: false,
              needsPairing: true,
              pairingWindowOpen: response.pairingWindowOpen === true
            },
            { url: savedUrl }
          );
          renderDiagnostics();
          pending = null;
          renderConnection();
          promptPairing(response.pairingWindowOpen === true);
          return;
        }
        if (response?.ok === true && response.bridgeOutdated === true) {
          diagnostics = buildAgentBridgeDiagnostics(
            {
              connected: false,
              bridgeOutdated: true,
              ...(response.bridgeVersion ? { bridgeVersion: response.bridgeVersion } : {}),
              ...(response.protocolVersion !== undefined ? { protocolVersion: response.protocolVersion } : {})
            },
            { url: savedUrl }
          );
          renderDiagnostics();
          setStatus(formatBridgeOutdatedMessage(response), true);
          return;
        }
        diagnostics = buildAgentBridgeDiagnostics({ connected: false }, { url: savedUrl });
        renderDiagnostics();
        pending = null;
        renderConnection();
        openAgentBridgeInstallDialog(savedUrl, { returnFocus: elements.agentBridgeConnectBtn });
        return;
      }
      await enableBridgeAfterConnected();
      if (!disposed) {
        pending = null;
        renderConnection();
        emitStateChange();
        await refresh();
      }
    } catch {
      if (disposed) return;
      connected = false;
      pending = null;
      renderConnection();
      openAgentBridgeInstallDialog(savedUrl, { returnFocus: elements.agentBridgeConnectBtn });
    } finally {
      if (!disposed) {
        pending = null;
        renderConnection();
        emitStateChange();
      }
    }
  }

  async function testAddress(): Promise<void> {
    if (disposed) return;
    const url = readAddress();
    if (!url || addressBusy) return;
    elements.agentBridgeUrl.value = url;
    setAddressBusy(true, true);
    setAddressStatus("");
    try {
      const permission = await requestProviderOriginsViaBackground([AGENT_BRIDGE_ORIGIN_PATTERN]);
      if (disposed) return;
      if (!permission.ok) {
        setAddressStatus(permission.error || "未授权本机连接权限", true);
        return;
      }
      const response = await sendRuntimeMessage({ type: "agent-bridge-test", url });
      if (disposed) return;
      const ok = response?.ok === true && response.connected === true;
      if (ok) {
        setAddressStatus("连接成功", false);
        return;
      }
      if (response?.ok === true && response.needsPairing === true) {
        setAddressStatus("已发现本地 Bridge，请点击「去连接」输入 4 位配对码", false);
        return;
      }
      if (response?.ok === true && response.bridgeOutdated === true) {
        setAddressStatus(formatBridgeOutdatedMessage(response), true);
        return;
      }
      setAddressStatus(
        (!response?.ok && response?.error) || "连接失败，请确认本地 Agent 已启动",
        true
      );
    } catch {
      if (disposed) return;
      setAddressStatus("连接失败，请确认本地 Agent 已启动", true);
    } finally {
      if (!disposed) {
        setAddressBusy(false);
      }
    }
  }

  async function saveAddress(): Promise<void> {
    if (disposed) return;
    const url = readAddress();
    if (!url || addressBusy) return;
    setAddressBusy(true);
    try {
      const response = await sendRuntimeMessage({ type: "save-settings", settings: { agentBridgeUrl: url } });
      if (disposed) return;
      if (!response?.ok) {
        setAddressStatus(response?.error || "保存失败", true);
        return;
      }
      savedUrl = url;
      elements.agentBridgeUrl.value = url;
      setAddressStatus("已保存");
      emitStateChange();
      void refresh();
    } catch (error) {
      if (disposed) return;
      setAddressStatus(readErrorMessage(error, "保存失败"), true);
    } finally {
      if (!disposed) {
        setAddressBusy(false);
      }
    }
  }

  elements.agentBridgeConnectBtn.addEventListener("click", () => void connect());
  elements.agentBridgeAddressBtn.addEventListener("click", openAddress);
  elements.agentBridgeResetUrlBtn.addEventListener("click", () => {
    elements.agentBridgeUrl.value = DEFAULT_SETTINGS.agentBridgeUrl;
    setAddressStatus("");
    elements.agentBridgeUrl.focus();
  });
  elements.agentBridgeTestBtn.addEventListener("click", () => void testAddress());
  elements.agentBridgeSaveBtn.addEventListener("click", () => void saveAddress());
  elements.agentBridgeDiagRefreshBtn?.addEventListener("click", () => {
    if (!diagBusy) void refresh();
  });
  elements.agentBridgeUrl.value = savedUrl;
  renderConnection();
  renderAddressSummary();
  renderDiagnostics();

  return {
    sync(settings) {
      if (disposed) return;
      elements.enableAgentBridge.checked = settings.enableAgentBridge === true;
      savedUrl = normalizeAgentBridgeUrl(settings.agentBridgeUrl);
      if (!addressOpen) elements.agentBridgeUrl.value = savedUrl;
      emitStateChange();
      void refresh();
    },
    updateUrl(value) {
      if (disposed) return;
      savedUrl = normalizeAgentBridgeUrl(value);
      if (!addressOpen) elements.agentBridgeUrl.value = savedUrl;
      emitStateChange();
    },
    refresh,
    prepareAddressView,
    onAddressViewClosed,
    hasUnsavedChanges,
    discardUnsavedChanges,
    getSummaryState,
    dispose() {
      if (disposed) return;
      disposed = true;
      closeAgentBridgePairDialog();
      statusGeneration += 1;
      pending = null;
      addressOpen = false;
      addressBusy = false;
      diagBusy = false;
    }
  };
}
