import {
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  getStoredAgentBridgeToken,
  isValidAgentBridgeToken
} from "../agent-bridge/auth.js";
import {
  createRuntimeAgentBridgeHostClient,
  type AgentBridgeHostClient
} from "../agent-bridge/host-client.js";
import type {
  McpConfigSnapshot,
  McpServerRuntimeStatus,
  McpToolsListServerSummary
} from "../agent-bridge/host-protocol.js";
import { MCP_DIRECT_TOOL_LIMIT } from "../ai/mcp-tools-gateway.js";
import {
  buildChatMcpSelection,
  CHAT_MCP_PREFS_STORAGE_KEY,
  DEFAULT_CHAT_MCP_LOCAL_PREFS,
  loadChatMcpLocalPrefs,
  normalizeChatMcpLocalPrefs,
  resolveEffectiveMcpServerNames,
  saveChatMcpLocalPrefs,
  type ChatMcpLocalPrefs,
  type ChatMcpSelection
} from "../chat/mcp-prefs.js";
import { resolveNodeDocument } from "../shared/cross-doc.js";
import { readErrorMessage } from "../shared/error-helpers.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { StorageArea } from "../shared/storage-area.js";
import { renderUiIcon } from "../ui/icon-registry.js";

export interface ChatMcpBridgeStatus {
  connected: boolean;
  paired?: boolean;
  needsPairing?: boolean;
}

export interface ChatMcpMenuDeps {
  container: HTMLElement | null;
  storage?: StorageArea | null;
  hostClient?: AgentBridgeHostClient;
  checkBridgeStatus?: () => Promise<boolean | ChatMcpBridgeStatus>;
  onOpenSettings: () => void;
  onRequestCloseMenu?: () => void;
  onNotice?: (message: string, autoHideMs?: number) => void;
}

export interface ChatMcpMenuController {
  reloadPrefs: () => Promise<void>;
  refresh: (options?: { discoverTools?: boolean }) => Promise<void>;
  applyStorageChanges: (changes: Record<string, chrome.storage.StorageChange>) => void;
  getSelection: () => ChatMcpSelection | null;
  getPrefs: () => ChatMcpLocalPrefs;
  dispose: () => void;
}

interface HostServerSummary {
  name: string;
  enabled: boolean;
  status: string;
  toolCount: number;
  error?: string;
}

const BRIDGE_ICON_SVG = renderUiIcon("bridge", { size: 15 });

async function defaultCheckBridgeStatus(storage?: StorageArea | null): Promise<ChatMcpBridgeStatus> {
  try {
    const resp = await sendRuntimeMessage({ type: "agent-bridge-status" });
    if (resp?.ok === true && resp.connected === true) {
      return { connected: true, paired: true, needsPairing: false };
    }
    if (resp?.ok === true && resp.needsPairing === true) {
      return { connected: false, paired: false, needsPairing: true };
    }
  } catch {
  }
  const token = await getStoredAgentBridgeToken(storage ?? undefined);
  return { connected: false, paired: Boolean(token), needsPairing: false };
}

function buildServerSummaries(
  snapshot: McpConfigSnapshot | null,
  discovered: ReadonlyMap<string, McpToolsListServerSummary>
): HostServerSummary[] {
  if (!snapshot) {
    return [];
  }
  const statusMap = new Map<string, McpServerRuntimeStatus>();
  for (const item of snapshot.statuses ?? []) {
    statusMap.set(item.name, item);
  }
  return snapshot.servers.map((server) => {
    const runtime = statusMap.get(server.name);
    const listed = discovered.get(server.name);
    const status = !server.enabled
      ? "disabled"
      : listed?.status ?? runtime?.status ?? "idle";
    const toolCount = listed?.toolCount ?? runtime?.toolCount ?? 0;
    const error = listed?.error ?? runtime?.error;
    return {
      name: server.name,
      enabled: server.enabled,
      status,
      toolCount,
      ...(error ? { error } : {})
    };
  });
}

export function createChatMcpMenu(deps: ChatMcpMenuDeps): ChatMcpMenuController {
  const hostClient = deps.hostClient ?? createRuntimeAgentBridgeHostClient();
  let disposed = false;
  let prefs: ChatMcpLocalPrefs = { ...DEFAULT_CHAT_MCP_LOCAL_PREFS };
  let committedPrefs: ChatMcpLocalPrefs = { ...DEFAULT_CHAT_MCP_LOCAL_PREFS };
  let bridgeConnected = false;
  let bridgePaired = false;
  let bridgeChecked = false;
  let loading = false;
  let refreshGeneration = 0;
  let persistGeneration = 0;
  let committedPersistGeneration = 0;
  let snapshot: McpConfigSnapshot | null = null;
  const discoveredServers = new Map<string, McpToolsListServerSummary>();

  async function resolveBridgeStatus(): Promise<{ connected: boolean; paired: boolean; needsPairing: boolean }> {
    if (!deps.checkBridgeStatus) {
      const status = await defaultCheckBridgeStatus(deps.storage);
      return {
        connected: status.connected === true,
        paired: status.connected === true ? true : status.paired === true && status.needsPairing !== true,
        needsPairing: status.needsPairing === true
      };
    }
    const raw = await deps.checkBridgeStatus();
    if (typeof raw === "boolean") {
      if (raw) {
        return { connected: true, paired: true, needsPairing: false };
      }
      const token = await getStoredAgentBridgeToken(deps.storage ?? undefined);
      return { connected: false, paired: Boolean(token), needsPairing: false };
    }
    const connected = raw?.connected === true;
    const needsPairing = raw?.needsPairing === true;
    if (connected) {
      return { connected: true, paired: true, needsPairing: false };
    }
    if (needsPairing) {
      return { connected: false, paired: false, needsPairing: true };
    }
    const paired =
      typeof raw?.paired === "boolean"
        ? raw.paired
        : Boolean(await getStoredAgentBridgeToken(deps.storage ?? undefined));
    return { connected: false, paired, needsPairing: false };
  }

  function getEnabledHostServerNames(): string[] | undefined {
    if (!snapshot) {
      return undefined;
    }
    return snapshot.servers.filter((item) => item.enabled).map((item) => item.name);
  }

  function getSelectedEnabledServers(): string[] {
    const enabledNames = getEnabledHostServerNames();
    const resolved = resolveEffectiveMcpServerNames(prefs, enabledNames);
    return resolved ?? [];
  }

  function getSelectedToolCount(selectedNames: readonly string[]): number {
    const summaries = buildServerSummaries(snapshot, discoveredServers);
    const byName = new Map(summaries.map((item) => [item.name, item]));
    let total = 0;
    for (const name of selectedNames) {
      total += byName.get(name)?.toolCount ?? 0;
    }
    return total;
  }

  function formatBadgeText(selectedNames: readonly string[], totalTools: number): string {
    if (loading && !bridgeChecked) {
      return "检测中…";
    }
    if (bridgeChecked && !bridgeConnected) {
      return "未连接";
    }
    if (!prefs.enabled) {
      return "已关";
    }
    if (!snapshot) {
      return "已开启";
    }
    if (selectedNames.length === 0) {
      return "未选服务";
    }
    if (totalTools > MCP_DIRECT_TOOL_LIMIT) {
      return `${selectedNames.length} 服务 · ${totalTools} 工具 · 网关`;
    }
    if (totalTools > 0) {
      return `${selectedNames.length} 服务 · ${totalTools} 工具`;
    }
    return `${selectedNames.length} 服务`;
  }

  function clonePrefs(source: ChatMcpLocalPrefs): ChatMcpLocalPrefs {
    return {
      ...source,
      selectedServers: source.selectedServers ? [...source.selectedServers] : null
    };
  }

  async function persistPrefs(next: ChatMcpLocalPrefs): Promise<boolean> {
    const nextPrefs = normalizeChatMcpLocalPrefs(next);
    const gen = ++persistGeneration;
    prefs = nextPrefs;
    render();
    try {
      await saveChatMcpLocalPrefs(nextPrefs, deps.storage);
      if (disposed) {
        return false;
      }
      if (gen > committedPersistGeneration) {
        committedPersistGeneration = gen;
        committedPrefs = clonePrefs(nextPrefs);
      }
      return gen === persistGeneration;
    } catch (error) {
      if (disposed || gen !== persistGeneration) {
        return false;
      }
      prefs = clonePrefs(committedPrefs);
      render();
      const detail = readErrorMessage(error, "");
      deps.onNotice?.(
        detail ? `保存外部 MCP 偏好失败：${detail}` : "保存外部 MCP 偏好失败，已恢复原设置",
        4000
      );
      return false;
    }
  }

  function toggleMaster(): void {
    if (bridgeChecked && !bridgeConnected) {
      deps.onOpenSettings();
      return;
    }
    const nextEnabled = !prefs.enabled;
    const enabledNames = getEnabledHostServerNames();
    let nextSelected = prefs.selectedServers;
    if (nextEnabled && nextSelected !== null && nextSelected.length === 0 && enabledNames && enabledNames.length > 0) {
      nextSelected = [...enabledNames];
    }
    void persistPrefs({
      ...prefs,
      enabled: nextEnabled,
      selectedServers: nextSelected
    }).then((saved) => {
      if (saved && nextEnabled) {
        void refresh({ discoverTools: true });
      }
    });
  }

  function toggleServer(serverName: string, checked: boolean): void {
    const enabledNames = getEnabledHostServerNames() ?? [];
    const currentSet = new Set(resolveEffectiveMcpServerNames(prefs, enabledNames) ?? []);
    if (checked) {
      currentSet.add(serverName);
    } else {
      currentSet.delete(serverName);
    }
    const nextList = Array.from(currentSet).sort((a, b) => a.localeCompare(b));
    const nextEnabled = checked ? true : nextList.length > 0 ? prefs.enabled : false;
    void persistPrefs({
      ...prefs,
      enabled: nextEnabled,
      selectedServers: nextList
    });
  }

  function shouldRenderSection(): boolean {
    if (bridgeConnected) {
      if (snapshot) {
        return snapshot.servers.length > 0;
      }
      return prefs.everConfiguredExternalMcp;
    }
    if (bridgeChecked) {
      return bridgePaired && prefs.everConfiguredExternalMcp;
    }
    return false;
  }

  function render(): void {
    const container = deps.container;
    if (!container || disposed) {
      return;
    }
    const doc = resolveNodeDocument(container);
    container.innerHTML = "";

    if (!shouldRenderSection()) {
      container.hidden = true;
      return;
    }
    container.hidden = false;

    const selectedNames = getSelectedEnabledServers();
    const totalTools = getSelectedToolCount(selectedNames);
    const isActive = prefs.enabled && (!bridgeChecked || bridgeConnected) && (snapshot === null || selectedNames.length > 0);

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = `chat-mcp-toggle-pill${isActive ? " is-active" : ""}`;
    toggleBtn.dataset.mcpMenuAction = "toggle-master";
    toggleBtn.setAttribute("aria-pressed", String(isActive));

    const iconWrap = doc.createElement("span");
    iconWrap.className = "chat-mcp-toggle-icon";
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.innerHTML = BRIDGE_ICON_SVG;

    const label = doc.createElement("span");
    label.className = "chat-tools-item-label";
    label.textContent = "外部 MCP";

    const badge = doc.createElement("span");
    badge.className = "chat-mcp-summary-badge";
    badge.textContent = formatBadgeText(selectedNames, totalTools);

    toggleBtn.append(iconWrap, label, badge);
    toggleBtn.addEventListener("click", () => {
      toggleMaster();
    });
    container.appendChild(toggleBtn);

    if (bridgeChecked && !bridgeConnected) {
      const offline = doc.createElement("div");
      offline.className = "chat-mcp-hint chat-mcp-hint-compact";
      offline.setAttribute("role", "status");

      const copy = doc.createElement("span");
      copy.className = "chat-mcp-hint-text";
      copy.textContent = "外部 MCP（未连接）";

      const actions = doc.createElement("div");
      actions.className = "chat-mcp-hint-actions";

      const retryBtn = doc.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "chat-mcp-mini-btn";
      retryBtn.dataset.mcpMenuAction = "retry";
      retryBtn.textContent = loading ? "检测中…" : "重试";
      retryBtn.disabled = loading;
      retryBtn.addEventListener("click", () => {
        void refresh({ discoverTools: true });
      });

      const settingsBtn = doc.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.className = "chat-mcp-mini-btn is-primary";
      settingsBtn.dataset.mcpMenuAction = "open-settings";
      settingsBtn.textContent = "去连接";
      settingsBtn.addEventListener("click", () => {
        deps.onOpenSettings();
      });

      actions.append(retryBtn, settingsBtn);
      offline.append(copy, actions);
      container.appendChild(offline);
      return;
    }

    if (!bridgeConnected) {
      return;
    }

    const summaries = buildServerSummaries(snapshot, discoveredServers).filter((item) => item.enabled);
    if (summaries.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "chat-mcp-hint";

      const copy = doc.createElement("span");
      copy.className = "chat-mcp-hint-text";
      copy.textContent = "尚未启用外部 MCP 服务";

      const actions = doc.createElement("div");
      actions.className = "chat-mcp-hint-actions";

      const manageBtn = doc.createElement("button");
      manageBtn.type = "button";
      manageBtn.className = "chat-mcp-mini-btn is-primary";
      manageBtn.dataset.mcpMenuAction = "open-settings";
      manageBtn.textContent = "配置服务";
      manageBtn.addEventListener("click", () => {
        deps.onOpenSettings();
      });

      actions.appendChild(manageBtn);
      empty.append(copy, actions);
      container.appendChild(empty);
      return;
    }

    const list = doc.createElement("div");
    list.className = "chat-mcp-server-list";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "外部 MCP 服务列表");

    const selectedSet = new Set(selectedNames);
    for (const server of summaries) {
      const row = doc.createElement("label");
      row.className = "chat-mcp-server-item";
      row.dataset.mcpServerName = server.name;

      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "chat-mcp-server-checkbox";
      checkbox.checked = prefs.enabled && selectedSet.has(server.name);
      checkbox.addEventListener("change", () => {
        toggleServer(server.name, checkbox.checked);
      });

      const dot = doc.createElement("span");
      dot.className = "chat-mcp-server-dot";
      dot.dataset.state = server.status;
      dot.setAttribute("aria-hidden", "true");

      const nameEl = doc.createElement("span");
      nameEl.className = "chat-mcp-server-name";
      nameEl.textContent = server.name;

      const countEl = doc.createElement("span");
      countEl.className = "chat-mcp-server-count";
      countEl.textContent =
        server.status === "error"
          ? "异常"
          : server.toolCount > 0
            ? `${server.toolCount}`
            : server.status === "connected"
              ? "0"
              : "待机";

      row.append(checkbox, dot, nameEl, countEl);
      list.appendChild(row);
    }
    container.appendChild(list);

    const footer = doc.createElement("div");
    footer.className = "chat-mcp-footer";

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "chat-mcp-mini-btn";
    refreshBtn.dataset.mcpMenuAction = "refresh";
    refreshBtn.disabled = loading;
    refreshBtn.textContent = loading ? "刷新中…" : "刷新";
    refreshBtn.addEventListener("click", () => {
      void refresh({ discoverTools: true });
    });

    const manageBtn = doc.createElement("button");
    manageBtn.type = "button";
    manageBtn.className = "chat-mcp-mini-btn";
    manageBtn.dataset.mcpMenuAction = "open-settings";
    manageBtn.textContent = "管理 MCP";
    manageBtn.addEventListener("click", () => {
      deps.onOpenSettings();
    });

    footer.append(refreshBtn, manageBtn);
    container.appendChild(footer);
  }

  async function refresh({ discoverTools = false }: { discoverTools?: boolean } = {}): Promise<void> {
    if (disposed) {
      return;
    }
    const gen = ++refreshGeneration;
    loading = true;
    render();
    let shouldCloseMenu = false;
    try {
      const status = await resolveBridgeStatus();
      if (disposed || gen !== refreshGeneration) {
        return;
      }
      bridgeChecked = true;
      bridgeConnected = status.connected;
      bridgePaired = status.paired;
      if (!status.connected) {
        snapshot = null;
        discoveredServers.clear();
        if (!status.paired && (prefs.everConfiguredExternalMcp || prefs.enabled)) {
          shouldCloseMenu = prefs.everConfiguredExternalMcp;
          await persistPrefs({
            ...prefs,
            enabled: false,
            everConfiguredExternalMcp: false
          });
        }
        return;
      }
      const nextSnapshot = await hostClient.getMcpConfig();
      if (disposed || gen !== refreshGeneration) {
        return;
      }
      snapshot = nextSnapshot;
      const hasExternalServers = nextSnapshot.servers.length > 0;
      if (hasExternalServers && !prefs.everConfiguredExternalMcp) {
        await persistPrefs({
          ...prefs,
          everConfiguredExternalMcp: true
        });
      } else if (!hasExternalServers && (prefs.everConfiguredExternalMcp || prefs.enabled)) {
        shouldCloseMenu = prefs.everConfiguredExternalMcp;
        discoveredServers.clear();
        await persistPrefs({
          ...prefs,
          enabled: false,
          everConfiguredExternalMcp: false
        });
        return;
      }
      const enabledServers = nextSnapshot.servers.filter((item) => item.enabled).map((item) => item.name);
      if (discoverTools && enabledServers.length > 0) {
        try {
          const listed = await hostClient.listMcpTools({ serverNames: enabledServers });
          if (disposed || gen !== refreshGeneration) {
            return;
          }
          discoveredServers.clear();
          for (const srv of listed.servers ?? []) {
            discoveredServers.set(srv.name, srv);
          }
        } catch {
        }
      }
    } catch {
      if (disposed || gen !== refreshGeneration) {
        return;
      }
      bridgeChecked = true;
      bridgeConnected = false;
      snapshot = null;
      discoveredServers.clear();
    } finally {
      if (!disposed && gen === refreshGeneration) {
        loading = false;
        render();
        if (shouldCloseMenu) {
          deps.onRequestCloseMenu?.();
        }
      }
    }
  }

  async function reloadPrefs(): Promise<void> {
    const [loaded, token] = await Promise.all([
      loadChatMcpLocalPrefs(deps.storage),
      getStoredAgentBridgeToken(deps.storage ?? undefined)
    ]);
    if (disposed) {
      return;
    }
    bridgePaired = Boolean(token);
    if (!bridgePaired && (loaded.everConfiguredExternalMcp || loaded.enabled)) {
      await persistPrefs({
        ...loaded,
        enabled: false,
        everConfiguredExternalMcp: false
      });
      return;
    }
    persistGeneration += 1;
    committedPersistGeneration = persistGeneration;
    prefs = loaded;
    committedPrefs = clonePrefs(loaded);
    render();
  }

  function applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void {
    if (disposed) {
      return;
    }
    if (AGENT_BRIDGE_TOKEN_STORAGE_KEY in changes) {
      const nextToken = changes[AGENT_BRIDGE_TOKEN_STORAGE_KEY]?.newValue;
      const hasValidToken = isValidAgentBridgeToken(nextToken);
      if (!hasValidToken) {
        const hadExternal = prefs.everConfiguredExternalMcp || Boolean(snapshot && snapshot.servers.length > 0);
        bridgePaired = false;
        bridgeConnected = false;
        bridgeChecked = true;
        snapshot = null;
        discoveredServers.clear();
        if (prefs.everConfiguredExternalMcp || prefs.enabled) {
          void persistPrefs({
            ...prefs,
            enabled: false,
            everConfiguredExternalMcp: false
          });
        } else {
          render();
        }
        if (hadExternal) {
          deps.onRequestCloseMenu?.();
        }
      } else {
        bridgePaired = true;
      }
    }
    if (CHAT_MCP_PREFS_STORAGE_KEY in changes) {
      persistGeneration += 1;
      committedPersistGeneration = persistGeneration;
      const prevRevision = prefs.configRevision;
      const prevEverConfigured = prefs.everConfiguredExternalMcp;
      prefs = normalizeChatMcpLocalPrefs(changes[CHAT_MCP_PREFS_STORAGE_KEY]?.newValue);
      committedPrefs = clonePrefs(prefs);
      if (prevEverConfigured && !prefs.everConfiguredExternalMcp) {
        snapshot = null;
        discoveredServers.clear();
        render();
        deps.onRequestCloseMenu?.();
        return;
      }
      render();
      if (prefs.configRevision !== prevRevision && bridgeConnected) {
        void refresh({ discoverTools: prefs.enabled });
      }
    }
  }

  function getSelection(): ChatMcpSelection | null {
    if (bridgeChecked && !bridgeConnected) {
      return null;
    }
    return buildChatMcpSelection(prefs, getEnabledHostServerNames());
  }

  render();

  return {
    reloadPrefs,
    refresh,
    applyStorageChanges,
    getSelection,
    getPrefs: () => ({
      ...prefs,
      selectedServers: prefs.selectedServers ? [...prefs.selectedServers] : null
    }),
    dispose(): void {
      disposed = true;
      refreshGeneration += 1;
    }
  };
}
