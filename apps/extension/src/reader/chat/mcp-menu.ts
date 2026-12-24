import {
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  getStoredAgentBridgeToken,
  isValidAgentBridgeToken
} from "../../agent-bridge/auth.js";
import {
  createRuntimeAgentBridgeHostClient,
  type AgentBridgeHostClient
} from "../../agent-bridge/host-client.js";
import type {
  McpConfigSnapshot,
  McpServerRuntimeStatus,
  McpToolsListServerSummary
} from "../../agent-bridge/host-protocol.js";
import { MCP_DIRECT_TOOL_LIMIT } from "../../ai/mcp-tools-gateway.js";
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
} from "../../chat/mcp-prefs.js";
import { isHtmlElement, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import {
  createCollapsibleController,
  type CollapsibleController
} from "@biliscript/reader/ui/collapsible-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";

export const ENABLE_AGENT_BRIDGE_STORAGE_KEY = "enableAgentBridge";

export interface ChatMcpBridgeStatus {
  connected: boolean;
  paired?: boolean;
  needsPairing?: boolean;
}

export interface ChatMcpMenuDeps {
  container: HTMLElement | null;
  storage?: StorageArea | null;
  syncStorage?: StorageArea | null;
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

function sanitizeMcpError(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\bBearer\s+\S+/gi, "Bearer ***")
    .replace(/\b(sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/g, "$1-***")
    .replace(/\b(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/gi, "$1=***")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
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
  let bridgeEnabled = false;
  let bridgeEnabledLoaded = false;
  let bridgeConnected = false;
  let bridgePaired = false;
  let bridgeChecked = false;
  let loading = false;
  let refreshGeneration = 0;
  let persistGeneration = 0;
  let committedPersistGeneration = 0;
  let snapshot: McpConfigSnapshot | null = null;
  const discoveredServers = new Map<string, McpToolsListServerSummary>();
  let bodyExpanded = true;
  let hasBodyContent = false;
  const bodyId = `${deps.container?.id || "biliscript-reading-chat-mcp"}-body`;
  let shell: {
    doc: Document;
    accordion: HTMLElement;
    toggleBtn: HTMLButtonElement;
    badge: HTMLSpanElement;
    expandBtn: HTMLButtonElement;
    content: HTMLElement;
    collapsible: CollapsibleController;
  } | null = null;

  function destroyShell(): void {
    if (!shell) {
      return;
    }
    shell.collapsible.destroy();
    shell = null;
  }

  function syncBodyCollapsible(immediate = false): void {
    if (!shell) {
      return;
    }
    const expanded = hasBodyContent && bodyExpanded;
    shell.expandBtn.hidden = !hasBodyContent;
    shell.accordion.classList.toggle("is-open", expanded);
    shell.collapsible.setExpanded(expanded, { immediate });
  }

  function resetBridgeConnection(bumpRefresh = false): void {
    if (bumpRefresh) refreshGeneration += 1;
    loading = false;
    bridgeConnected = false;
    bridgeChecked = true;
    snapshot = null;
    discoveredServers.clear();
  }

  async function readBridgeEnabled(): Promise<boolean> {
    const syncArea =
      deps.syncStorage !== undefined
        ? deps.syncStorage
        : typeof chrome !== "undefined"
          ? chrome.storage?.sync ?? null
          : null;
    if (typeof syncArea?.get !== "function") return false;
    try {
      return (await syncArea.get([ENABLE_AGENT_BRIDGE_STORAGE_KEY]))?.[ENABLE_AGENT_BRIDGE_STORAGE_KEY] === true;
    } catch {
      return false;
    }
  }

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
    if (!bridgeEnabled) {
      return false;
    }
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

  function ensureShell(container: HTMLElement, doc: Document): NonNullable<typeof shell> {
    if (shell && shell.doc === doc && shell.accordion.parentElement === container) {
      return shell;
    }
    destroyShell();
    container.innerHTML = "";

    const accordion = doc.createElement("div");
    accordion.className = "chat-mcp-accordion";

    const row = doc.createElement("div");
    row.className = "chat-mcp-row";

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "chat-mcp-toggle-pill";
    toggleBtn.dataset.mcpMenuAction = "toggle-master";
    toggleBtn.setAttribute("aria-pressed", "false");

    const iconWrap = doc.createElement("span");
    iconWrap.className = "chat-mcp-toggle-icon";
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.innerHTML = BRIDGE_ICON_SVG;

    const label = doc.createElement("span");
    label.className = "chat-tools-item-label";
    label.textContent = "外部 MCP";

    const badge = doc.createElement("span");
    badge.className = "chat-mcp-summary-badge";

    toggleBtn.append(iconWrap, label, badge);
    toggleBtn.addEventListener("click", () => {
      toggleMaster();
    });

    const expandBtn = doc.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "chat-mcp-expand-toggle";
    expandBtn.dataset.mcpMenuAction = "toggle-expand";
    expandBtn.setAttribute("aria-controls", bodyId);
    expandBtn.setAttribute("aria-expanded", "false");
    expandBtn.setAttribute("aria-label", "切换外部 MCP 服务列表");
    expandBtn.setAttribute("title", "切换外部 MCP 服务列表");
    expandBtn.innerHTML = READING_CHEVRON_DOWN_ICON;
    expandBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      bodyExpanded = !bodyExpanded;
      syncBodyCollapsible(false);
    });

    row.append(toggleBtn, expandBtn);

    const body = doc.createElement("div");
    body.id = bodyId;
    body.className = "chat-mcp-body";

    const inner = doc.createElement("div");
    inner.className = "chat-mcp-body-inner";

    const content = doc.createElement("div");
    content.className = "chat-mcp-body-content";

    inner.appendChild(content);
    body.appendChild(inner);
    accordion.append(row, body);
    container.appendChild(accordion);

    const collapsible = createCollapsibleController({
      container: accordion,
      trigger: expandBtn,
      body,
      initialExpanded: false
    });

    shell = {
      doc,
      accordion,
      toggleBtn,
      badge,
      expandBtn,
      content,
      collapsible
    };
    return shell;
  }

  function render(): void {
    const container = deps.container;
    if (!container || disposed) {
      return;
    }
    const doc = resolveNodeDocument(container);

    if (!shouldRenderSection()) {
      hasBodyContent = false;
      destroyShell();
      container.innerHTML = "";
      container.hidden = true;
      return;
    }
    container.hidden = false;
    const parts = ensureShell(container, doc);
    const selectedNames = getSelectedEnabledServers();
    const totalTools = getSelectedToolCount(selectedNames);
    const isActive = prefs.enabled && (!bridgeChecked || bridgeConnected) && (snapshot === null || selectedNames.length > 0);

    parts.toggleBtn.classList.toggle("is-active", isActive);
    parts.toggleBtn.setAttribute("aria-pressed", String(isActive));
    parts.badge.textContent = formatBadgeText(selectedNames, totalTools);

    const content = parts.content;
    const activeEl = doc.activeElement;
    let focusKey: { kind: "action" | "server"; value: string } | null = null;
    if (isHtmlElement(activeEl) && content.contains(activeEl)) {
      const action = activeEl.dataset.mcpMenuAction;
      if (action) {
        focusKey = { kind: "action", value: action };
      } else {
        const serverName = activeEl.closest<HTMLElement>("[data-mcp-server-name]")?.dataset.mcpServerName;
        if (serverName) {
          focusKey = { kind: "server", value: serverName };
        }
      }
    }
    const restoreFocus = (): void => {
      if (!focusKey) {
        return;
      }
      if (focusKey.kind === "action") {
        const match = Array.from(content.querySelectorAll<HTMLButtonElement>("[data-mcp-menu-action]"))
          .find((el) => el.dataset.mcpMenuAction === focusKey?.value);
        match?.focus({ preventScroll: true });
        return;
      }
      const match = Array.from(content.querySelectorAll<HTMLElement>("[data-mcp-server-name]"))
        .find((el) => el.dataset.mcpServerName === focusKey?.value)
        ?.querySelector<HTMLInputElement>(".chat-mcp-server-checkbox");
      match?.focus({ preventScroll: true });
    };
    content.innerHTML = "";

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
      if (loading) {
        retryBtn.setAttribute("aria-busy", "true");
      }
      retryBtn.addEventListener("click", () => {
        if (loading) return;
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
      content.appendChild(offline);
      hasBodyContent = true;
      syncBodyCollapsible(false);
      restoreFocus();
      return;
    }

    if (!bridgeConnected) {
      hasBodyContent = false;
      syncBodyCollapsible(false);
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
      content.appendChild(empty);
      hasBodyContent = true;
      syncBodyCollapsible(false);
      restoreFocus();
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

      const safeError = server.status === "error" && server.error ? sanitizeMcpError(server.error) : "";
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
      if (safeError) {
        row.title = safeError;
        countEl.title = safeError;
        countEl.setAttribute("aria-label", `异常：${safeError}`);
      }

      row.append(checkbox, dot, nameEl, countEl);
      list.appendChild(row);
      if (safeError) {
        const errorEl = doc.createElement("div");
        errorEl.className = "chat-mcp-hint-text";
        errorEl.setAttribute("role", "status");
        errorEl.dataset.mcpServerError = server.name;
        errorEl.textContent = `${server.name}：${safeError}`;
        list.appendChild(errorEl);
      }
    }
    content.appendChild(list);

    const footer = doc.createElement("div");
    footer.className = "chat-mcp-footer";

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "chat-mcp-mini-btn";
    refreshBtn.dataset.mcpMenuAction = "refresh";
    if (loading) {
      refreshBtn.setAttribute("aria-busy", "true");
    }
    refreshBtn.textContent = loading ? "刷新中…" : "刷新";
    refreshBtn.addEventListener("click", () => {
      if (loading) return;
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
    content.appendChild(footer);
    hasBodyContent = true;
    syncBodyCollapsible(false);
    restoreFocus();
  }

  async function refresh({ discoverTools = false }: { discoverTools?: boolean } = {}): Promise<void> {
    if (disposed) {
      return;
    }
    const gen = ++refreshGeneration;
    if (!bridgeEnabledLoaded) {
      const nextEnabled = await readBridgeEnabled();
      if (disposed || gen !== refreshGeneration) {
        return;
      }
      bridgeEnabledLoaded = true;
      bridgeEnabled = nextEnabled;
    }
    if (!bridgeEnabled) {
      resetBridgeConnection();
      render();
      return;
    }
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
    const [loaded, token, nextBridgeEnabled] = await Promise.all([
      loadChatMcpLocalPrefs(deps.storage),
      getStoredAgentBridgeToken(deps.storage ?? undefined),
      readBridgeEnabled()
    ]);
    if (disposed) {
      return;
    }
    bridgeEnabledLoaded = true;
    bridgeEnabled = nextBridgeEnabled;
    bridgePaired = Boolean(token);
    if (!bridgeEnabled) {
      resetBridgeConnection(true);
      persistGeneration += 1;
      committedPersistGeneration = persistGeneration;
      prefs = loaded;
      committedPrefs = clonePrefs(loaded);
      render();
      return;
    }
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
    if (ENABLE_AGENT_BRIDGE_STORAGE_KEY in changes) {
      const nextEnabled = changes[ENABLE_AGENT_BRIDGE_STORAGE_KEY]?.newValue === true;
      const prevEnabled = bridgeEnabled;
      bridgeEnabledLoaded = true;
      bridgeEnabled = nextEnabled;
      if (!nextEnabled) {
        resetBridgeConnection(true);
        render();
      } else if (!prevEnabled) {
        bridgeChecked = false;
        render();
        void refresh({ discoverTools: prefs.enabled });
      }
    }
    if (AGENT_BRIDGE_TOKEN_STORAGE_KEY in changes) {
      const hasValidToken = isValidAgentBridgeToken(changes[AGENT_BRIDGE_TOKEN_STORAGE_KEY]?.newValue);
      if (!hasValidToken) {
        const hadExternal = prefs.everConfiguredExternalMcp || Boolean(snapshot && snapshot.servers.length > 0);
        bridgePaired = false;
        resetBridgeConnection();
        if (prefs.everConfiguredExternalMcp || prefs.enabled) {
          void persistPrefs({ ...prefs, enabled: false, everConfiguredExternalMcp: false });
        } else {
          render();
        }
        if (hadExternal) deps.onRequestCloseMenu?.();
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
      if (bridgeEnabled && prefs.configRevision !== prevRevision && bridgeConnected) {
        void refresh({ discoverTools: prefs.enabled });
      }
    }
  }

  function getSelection(): ChatMcpSelection | null {
    if (!bridgeEnabled) {
      return null;
    }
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
      destroyShell();
    }
  };
}
