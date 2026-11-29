import { normalizeAgentBridgeTokenInput } from "../agent-bridge/auth.js";
import { AGENT_BRIDGE_ORIGIN_PATTERN } from "../agent-bridge/protocol.js";
import { DEFAULT_SETTINGS, type Settings } from "../core/defaults.js";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "../core/validators.js";
import { resolveNodeWindow, writeActiveClipboardText } from "../shared/cross-doc.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { openAgentBridgeInstallDialog } from "./agent-bridge-install-dialog.js";
import { DEFAULT_COPY_FEEDBACK_MS } from "./copy-feedback.js";
import { syncToggleSwitch } from "./toggle-switch.js";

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
  agentBridgeToken: HTMLInputElement;
  agentBridgeTokenToggleBtn: HTMLButtonElement;
  agentBridgeTokenCopyBtn: HTMLButtonElement;
  agentBridgeTokenResetBtn: HTMLButtonElement;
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
  onAddressViewClosed(options?: { focusButton?: boolean }): void;
  getSummaryState(): AgentBridgeSettingsState;
  dispose(): void;
}

export function bindAgentBridgeSettings(
  elements: AgentBridgeSettingsElements,
  setStatus: (text: string, isError?: boolean) => void,
  options?: AgentBridgeSettingsOptions
): AgentBridgeSettingsController {
  let disposed = false;
  let savedUrl = DEFAULT_SETTINGS.agentBridgeUrl;
  let savedToken = "";
  let tokenVisible = false;
  let tokenBusy = false;
  let tokenCopyTimer: ReturnType<typeof setTimeout> | null = null;
  let connected = false;
  let pending: "connect" | "disconnect" | null = null;
  let addressOpen = false;
  let statusGeneration = 0;
  let addressBusy = false;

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
    button.disabled = pending !== null;
    button.dataset.state = pending === "connect" ? "connecting" : connected ? "connected" : "disconnected";
    button.textContent = pending === "connect" ? "连接中…" : pending === "disconnect" ? "断开中…" : connected ? "断开" : "去连接";
    button.setAttribute("aria-label", connected ? "断开本地 Agent" : "连接本地 Agent");
  }

  function renderToken(): void {
    elements.agentBridgeToken.type = tokenVisible ? "text" : "password";
    elements.agentBridgeToken.value = savedToken;
    elements.agentBridgeTokenToggleBtn.textContent = tokenVisible ? "隐藏" : "查看";
    elements.agentBridgeTokenToggleBtn.setAttribute("aria-pressed", tokenVisible ? "true" : "false");
    elements.agentBridgeTokenCopyBtn.disabled = tokenBusy || !savedToken;
    elements.agentBridgeTokenResetBtn.disabled = tokenBusy;
  }

  function clearTokenCopyTimer(): void {
    if (tokenCopyTimer !== null) {
      clearTimeout(tokenCopyTimer);
      tokenCopyTimer = null;
    }
  }

  async function loadToken(): Promise<void> {
    if (disposed) return;
    try {
      const response = await sendRuntimeMessage({ type: "agent-bridge-token-get" });
      if (disposed) return;
      if (response?.ok && typeof response.token === "string") {
        savedToken = response.token;
        renderToken();
      }
    } catch {
    }
  }

  async function copyToken(): Promise<void> {
    if (disposed || !savedToken) return;
    clearTokenCopyTimer();
    try {
      await writeActiveClipboardText(savedToken, resolveNodeWindow(elements.agentBridgeToken));
      if (disposed) return;
      elements.agentBridgeTokenCopyBtn.textContent = "已复制";
      setStatus("已复制握手令牌");
      tokenCopyTimer = setTimeout(() => {
        tokenCopyTimer = null;
        if (!disposed) {
          elements.agentBridgeTokenCopyBtn.textContent = "复制";
        }
      }, DEFAULT_COPY_FEEDBACK_MS);
    } catch {
      if (disposed) return;
      tokenVisible = true;
      renderToken();
      elements.agentBridgeToken.focus();
      elements.agentBridgeToken.select();
      setStatus("复制失败，已选中令牌，请手动复制", true);
    }
  }

  async function resetToken(): Promise<void> {
    if (disposed || tokenBusy) return;
    tokenBusy = true;
    renderToken();
    try {
      const response = await sendRuntimeMessage({ type: "agent-bridge-token-reset" });
      if (disposed) return;
      if (!response?.ok || !response.token) {
        setStatus((!response?.ok && response?.error) || "重置令牌失败", true);
        return;
      }
      savedToken = response.token;
      setStatus("已重新生成握手令牌，请同步更新本机配置");
      void refresh();
    } catch (error) {
      if (!disposed) {
        setStatus((error as Error).message || "重置令牌失败", true);
      }
    } finally {
      if (!disposed) {
        tokenBusy = false;
        renderToken();
      }
    }
  }

  async function saveEditedToken(): Promise<void> {
    if (disposed || tokenBusy) return;
    const raw = elements.agentBridgeToken.value;
    if (raw === savedToken) return;
    const normalized = normalizeAgentBridgeTokenInput(raw);
    if (!normalized) {
      elements.agentBridgeToken.value = savedToken;
      setStatus("握手令牌必须是 64 位十六进制字符串", true);
      return;
    }
    tokenBusy = true;
    renderToken();
    try {
      const response = await sendRuntimeMessage({ type: "agent-bridge-token-set", token: normalized });
      if (disposed) return;
      if (!response?.ok || !response.token) {
        elements.agentBridgeToken.value = savedToken;
        setStatus((!response?.ok && response?.error) || "更新令牌失败", true);
        return;
      }
      savedToken = response.token;
      setStatus("已更新握手令牌");
      void refresh();
    } catch (error) {
      if (!disposed) {
        elements.agentBridgeToken.value = savedToken;
        setStatus((error as Error).message || "更新令牌失败", true);
      }
    } finally {
      if (!disposed) {
        tokenBusy = false;
        renderToken();
      }
    }
  }

  async function refresh(): Promise<void> {
    if (disposed || pending) return;
    const generation = ++statusGeneration;
    try {
      const response = await sendRuntimeMessage({ type: "agent-bridge-status" });
      if (disposed || generation !== statusGeneration) return;
      connected = response?.ok === true && response.connected === true;
    } catch {
      if (disposed || generation !== statusGeneration) return;
      connected = false;
    }
    renderConnection();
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
    if (testing) elements.agentBridgeTestBtn.textContent = "测试中…";
    if (!busy) elements.agentBridgeTestBtn.textContent = "测试";
  }

  function openAddress(): void {
    addressOpen = true;
    elements.agentBridgeUrl.value = savedUrl;
    setAddressStatus("");
    options?.onOpenAddress?.();
    elements.agentBridgeUrl.focus({ preventScroll: true });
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
        setStatus("已断开本地 Agent");
      } catch (error) {
        if (disposed) return;
        setStatus((error as Error).message || "断开失败", true);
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
        openAgentBridgeInstallDialog(savedUrl);
        return;
      }
      const saved = await sendRuntimeMessage({ type: "save-settings", settings: { enableAgentBridge: true } });
      if (disposed) return;
      if (!saved?.ok) {
        setStatus(saved?.error || "无法启用本地 Agent 桥接", true);
        return;
      }
      elements.enableAgentBridge.checked = true;
      syncToggleSwitch(elements.enableAgentBridge);
      setStatus("本地 Agent 已连接");
    } catch {
      if (disposed) return;
      connected = false;
      openAgentBridgeInstallDialog(savedUrl);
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
      setAddressStatus(
        ok ? "连接成功" : (!response?.ok && response?.error) || "连接失败，请确认本地 Agent 已启动且握手令牌一致",
        !ok
      );
    } catch {
      if (disposed) return;
      setAddressStatus("连接失败，请确认本地 Agent 已启动且握手令牌一致", true);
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
      setAddressStatus((error as Error).message || "保存失败", true);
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
  elements.agentBridgeTokenToggleBtn.addEventListener("click", () => {
    tokenVisible = !tokenVisible;
    renderToken();
  });
  elements.agentBridgeTokenCopyBtn.addEventListener("click", () => void copyToken());
  elements.agentBridgeTokenResetBtn.addEventListener("click", () => void resetToken());
  elements.agentBridgeToken.addEventListener("change", () => void saveEditedToken());
  renderConnection();
  renderAddressSummary();
  renderToken();

  return {
    sync(settings) {
      if (disposed) return;
      elements.enableAgentBridge.checked = settings.enableAgentBridge === true;
      savedUrl = normalizeAgentBridgeUrl(settings.agentBridgeUrl);
      if (!addressOpen) elements.agentBridgeUrl.value = savedUrl;
      emitStateChange();
      void refresh();
      void loadToken();
    },
    updateUrl(value) {
      if (disposed) return;
      savedUrl = normalizeAgentBridgeUrl(value);
      if (!addressOpen) elements.agentBridgeUrl.value = savedUrl;
      emitStateChange();
    },
    refresh,
    onAddressViewClosed,
    getSummaryState,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTokenCopyTimer();
      statusGeneration += 1;
      pending = null;
      addressOpen = false;
      addressBusy = false;
      tokenBusy = false;
    }
  };
}
