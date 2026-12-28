import {
  createRuntimeAgentBridgeHostClient,
  type AgentBridgeHostClient
} from "../agent-bridge/host-client.js";
import type {
  AggregatedMcpTool,
  McpConfigSnapshot,
  McpServerConfigInput,
  McpServerHealthEntry,
  McpServerRuntimeStatus,
  RedactedMcpServerConfig
} from "../agent-bridge/host-protocol.js";
import {
  MAGPIE_MCP_URL,
  listMagpieAiSources,
  magpieModelUrl,
  readMagpieAiKey,
  syncMagpieMcpKeys
} from "../agent-bridge/magpie.js";
import { bumpChatMcpConfigRevision } from "../chat/mcp-prefs.js";
import { isTagElement, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  cancelFormShake,
  createFormErrorSlot,
  setControlInvalidState,
  shakeFormTarget,
  shakeFormTargets,
  type FormErrorSlotController
} from "@biliscript/reader/ui/form-error-feedback";
import { syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";
import { initCustomSelect, setCustomSelectState, setCustomSelectValue } from "@biliscript/reader/ui/custom-select";
import { activeById } from "@biliscript/reader/shared/active-host";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { confirmDialog, isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";

export interface AgentMcpSettingsElements {
  agentMcpSection: HTMLElement;
  agentMcpRefreshBtn: HTMLButtonElement;
  agentMcpImportJsonBtn: HTMLButtonElement;
  agentMcpAddBtn: HTMLButtonElement;
  agentMcpOfflineHint: HTMLElement;
  agentMcpEmpty: HTMLElement;
  agentMcpList: HTMLElement;
  agentMcpEditorHost: HTMLElement;
}

export interface AgentMcpSettingsOptions {
  hostClient?: AgentBridgeHostClient;
  localStorage?: StorageArea | null;
  onStatus: (text: string, isError?: boolean) => void;
  onConfigChanged?: (snapshot: McpConfigSnapshot) => void;
}

export interface AgentMcpSettingsController {
  setBridgeConnected(connected: boolean): void;
  refresh(options?: { probeHealth?: boolean }): Promise<void>;
  getSnapshot(): McpConfigSnapshot | null;
  hasUnsavedChanges(): boolean;
  discardUnsavedChanges(): void;
  dispose(): void;
}

type EditorState =
  | {
      kind: "server";
      mode: "create" | "edit";
      previousName?: string;
      name: string;
      transport: "stdio" | "http" | "sse";
      command: string;
      argsText: string;
      cwd: string;
      envText: string;
      url: string;
      headersText: string;
      magpieKey?: string;
      magpieProviderId?: string;
      enabled: boolean;
    }
  | {
      kind: "json";
      rawJson: string;
      mode: "merge" | "replace";
    };

export function formatKeyValueLines(
  record: Record<string, string> | undefined,
  separator: "=" | ": "
): string {
  if (!record) {
    return "";
  }
  return Object.entries(record)
    .map(([key, value]) => `${key}${separator}${value}`)
    .join("\n");
}

export function parseKeyValueLines(
  rawText: string,
  separator: "=" | ":",
  fieldLabel: string
): Record<string, string> | undefined {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(separator);
    if (idx <= 0) {
      throw new Error(`${fieldLabel} 格式无效，请使用每行「键${separator}值」格式`);
    }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key) {
      throw new Error(`${fieldLabel} 键名不能为空`);
    }
    out[key] = value;
  }
  return out;
}

export function parseArgsLines(rawText: string): string[] {
  return String(rawText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatRedactedMcpServersJson(snapshot: McpConfigSnapshot | null): string {
  const mcpServers = snapshot?.mcpServers ?? {};
  return JSON.stringify({ mcpServers }, null, 2);
}

function buildStatusLookup(
  statuses: readonly McpServerRuntimeStatus[],
  healthEntries: ReadonlyMap<string, McpServerHealthEntry>
): Map<string, { status: string; toolCount: number; error?: string }> {
  const map = new Map<string, { status: string; toolCount: number; error?: string }>();
  for (const item of statuses) {
    map.set(item.name, {
      status: item.status,
      toolCount: item.toolCount,
      ...(item.error ? { error: item.error } : {})
    });
  }
  for (const [name, entry] of healthEntries) {
    map.set(name, {
      status: entry.status,
      toolCount: entry.toolCount,
      ...(entry.error ? { error: entry.error } : {})
    });
  }
  return map;
}

function formatServerStatusLabel(
  server: RedactedMcpServerConfig,
  runtime?: { status: string; toolCount: number; error?: string }
): { dotState: string; text: string } {
  if (!server.enabled || runtime?.status === "disabled") {
    return { dotState: "disabled", text: "已停用" };
  }
  const status = runtime?.status || "idle";
  const toolCount = runtime?.toolCount ?? 0;
  if (status === "connected") {
    return {
      dotState: "connected",
      text: toolCount > 0 ? `已连接 · ${toolCount} 个工具` : "已连接 · 0 个工具"
    };
  }
  if (status === "error") {
    return {
      dotState: "error",
      text: runtime?.error ? `连接异常 · ${runtime.error}` : "连接异常"
    };
  }
  if (status === "connecting") {
    return { dotState: "idle", text: "连接中…" };
  }
  return {
    dotState: "idle",
    text: toolCount > 0 ? `待机 · ${toolCount} 个工具` : "待机"
  };
}

function resolveServerRowStatus(
  server: RedactedMcpServerConfig,
  pendingEnabled: boolean | undefined,
  runtime?: { status: string; toolCount: number; error?: string }
): { dotState: string; text: string } {
  if (pendingEnabled !== undefined) {
    return pendingEnabled
      ? { dotState: "idle", text: "启用中…" }
      : { dotState: "disabled", text: "停用中…" };
  }
  return formatServerStatusLabel(server, runtime);
}

function formatServerTargetSummary(server: RedactedMcpServerConfig): string {
  if (server.transport === "stdio") {
    const argsText = server.args.length > 0 ? ` ${server.args.join(" ")}` : "";
    return `${server.command}${argsText}`;
  }
  return server.url;
}

export function bindAgentMcpSettings(
  elements: AgentMcpSettingsElements,
  options: AgentMcpSettingsOptions
): AgentMcpSettingsController {
  const hostClient = options.hostClient ?? createRuntimeAgentBridgeHostClient();
  let disposed = false;
  let bridgeConnected = false;
  let busy = false;
  let busyTarget: { action: "refresh" | "inspect" | "delete" | "save-server" | "save-json"; serverName?: string } | null = null;
  let refreshGeneration = 0;
  let sessionGeneration = 0;
  let snapshotSeq = 0;
  let lastAppliedSnapshotSeq = 0;
  let snapshot: McpConfigSnapshot | null = null;
  let editor: EditorState | null = null;
  let editorBaseline: EditorState | null = null;
  let confirmingAction = false;
  const expandedServers = new Set<string>();
  const pendingToggles = new Map<string, boolean>();
  const toolsByServer = new Map<string, AggregatedMcpTool[]>();
  const healthByServer = new Map<string, McpServerHealthEntry>();
  const rowErrorSlots = new Map<string, FormErrorSlotController>();
  let editorErrorSlot: FormErrorSlotController | null = null;
  let mountedEditorKey: string | null = null;

  const EDITOR_ERROR_ID = "biliscript-agent-mcp-editor-error";

  function clearEditorErrorSlot(): void {
    editorErrorSlot?.destroy();
    editorErrorSlot = null;
    mountedEditorKey = null;
  }

  function clearAllRowErrorSlots(): void {
    for (const slot of rowErrorSlots.values()) {
      slot.destroy();
    }
    rowErrorSlots.clear();
  }

  function cloneEditorState(state: EditorState): EditorState {
    return { ...state };
  }

  function hasUnsavedChanges(): boolean {
    if (disposed || !editor || !editorBaseline) return false;
    if (editor.kind !== editorBaseline.kind) return true;
    if (editor.kind === "json" && editorBaseline.kind === "json") {
      return editor.rawJson !== editorBaseline.rawJson || editor.mode !== editorBaseline.mode;
    }
    if (editor.kind === "server" && editorBaseline.kind === "server") {
      return (
        editor.name !== editorBaseline.name ||
        editor.transport !== editorBaseline.transport ||
        editor.command !== editorBaseline.command ||
        editor.argsText !== editorBaseline.argsText ||
        editor.cwd !== editorBaseline.cwd ||
        editor.envText !== editorBaseline.envText ||
        editor.url !== editorBaseline.url ||
        editor.headersText !== editorBaseline.headersText ||
        editor.magpieKey !== editorBaseline.magpieKey ||
        editor.magpieProviderId !== editorBaseline.magpieProviderId ||
        editor.enabled !== editorBaseline.enabled
      );
    }
    return false;
  }

  function closeEditorImmediate(): void {
    editor = null;
    editorBaseline = null;
    render();
  }

  function resolveConfirmMountHost(): HTMLElement | undefined {
    const doc = resolveNodeDocument(elements.agentMcpList);
    return activeById(ids.readingView) ?? doc.getElementById(ids.readingView) ?? doc.body ?? undefined;
  }

  async function requestCloseEditor(): Promise<void> {
    if (disposed || busy || confirmingAction || isConfirmDialogOpen()) return;
    if (!hasUnsavedChanges()) {
      closeEditorImmediate();
      return;
    }
    confirmingAction = true;
    let confirmed = false;
    try {
      const mountHost = resolveConfirmMountHost();
      confirmed = await confirmDialog({
        title: "放弃未保存修改",
        message: "当前表单有未保存的修改，离开后将丢失。确定放弃吗？",
        confirmText: "放弃修改",
        cancelText: "继续编辑",
        danger: true,
        ...(mountHost ? { mountHost } : {})
      });
    } finally {
      confirmingAction = false;
    }
    if (confirmed && !disposed && !busy) {
      closeEditorImmediate();
    }
  }

  function computeEditorKey(state: EditorState | null): string | null {
    if (!state) return null;
    if (state.kind === "json") return "json";
    return `server:${state.mode}:${state.previousName ?? ""}:${state.transport}:${state.magpieKey !== undefined}`;
  }

  function syncButtonBusyAttr(button: HTMLButtonElement | null | undefined, isBusyTarget: boolean): void {
    if (!button) return;
    if (isBusyTarget) {
      button.setAttribute("aria-busy", "true");
    } else {
      button.removeAttribute("aria-busy");
    }
  }

  function syncEditorDisabledState(isBusy: boolean): void {
    elements.agentMcpEditorHost
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
        "input, textarea, select, button"
      )
      .forEach((control) => {
        if (isTagElement(control, "select") && control.dataset.customSelectInitialized === "1") {
          setCustomSelectState(control, { disabled: isBusy });
        } else {
          control.disabled = isBusy;
        }
      });
    syncButtonBusyAttr(
      elements.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-server"]'),
      isBusy && busyTarget?.action === "save-server"
    );
    syncButtonBusyAttr(
      elements.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-json"]'),
      isBusy && busyTarget?.action === "save-json"
    );
  }

  function clearEditorControlError(control: HTMLElement): void {
    setControlInvalidState(control, false, { describedById: EDITOR_ERROR_ID });
    if (editorErrorSlot?.isOpen()) {
      editorErrorSlot.clear();
    }
  }

  function setBusy(
    nextBusy: boolean,
    target: { action: "refresh" | "inspect" | "delete" | "save-server" | "save-json"; serverName?: string } | null = null
  ): void {
    busy = nextBusy;
    busyTarget = nextBusy ? target : null;
    render();
  }

  function mergeServerSnapshotEntry(
    base: McpConfigSnapshot,
    incoming: McpConfigSnapshot,
    serverName: string
  ): McpConfigSnapshot {
    const incomingServer = incoming.servers.find((item) => item.name === serverName);
    const nextServers = incomingServer
      ? base.servers.map((item) => (item.name === serverName ? incomingServer : item))
      : base.servers;
    const incomingStatus = incoming.statuses?.find((item) => item.name === serverName);
    const nextStatuses = base.statuses
      ? incomingStatus
        ? base.statuses.map((item) => (item.name === serverName ? incomingStatus : item))
        : base.statuses.filter((item) => item.name !== serverName)
      : incomingStatus
        ? [incomingStatus]
        : base.statuses;
    return {
      ...base,
      servers: nextServers,
      ...(nextStatuses ? { statuses: nextStatuses } : {})
    };
  }

  function hasMagpieServer(name?: string): boolean {
    return snapshot?.servers.some((server) =>
      (!name || name === server.name) && server.transport === "http" && magpieModelUrl(server.url)
    ) === true;
  }

  async function recordMagpieChange(
    next: McpConfigSnapshot,
    update?: Parameters<typeof syncMagpieMcpKeys>[2]
  ): Promise<boolean> {
    try {
      await syncMagpieMcpKeys(options.localStorage ?? chrome.storage.local, next, update);
      return true;
    } catch {
      if (!disposed) options.onStatus("已更新 MCP 服务，但无法更新本机 Magpie 密钥，请检查扩展存储空间后重试", true);
      return false;
    }
  }

  async function notifyConfigMutated(
    nextSnapshot: McpConfigSnapshot,
    optionsOverride?: { skipSnapshotAssign?: boolean }
  ): Promise<void> {
    if (!optionsOverride?.skipSnapshotAssign) {
      lastAppliedSnapshotSeq = ++snapshotSeq;
      snapshot = nextSnapshot;
    }
    const effectiveSnapshot = snapshot ?? nextSnapshot;
    await bumpChatMcpConfigRevision(options.localStorage, {
      everConfiguredExternalMcp: effectiveSnapshot.servers.length > 0
    }).catch(() => {});
    options.onConfigChanged?.(effectiveSnapshot);
  }

  function render(): void {
    if (disposed) {
      return;
    }
    const doc = resolveNodeDocument(elements.agentMcpList);
    const controlsDisabled = !bridgeConnected || busy;
    elements.agentMcpRefreshBtn.disabled = controlsDisabled;
    syncButtonBusyAttr(elements.agentMcpRefreshBtn, busy && busyTarget?.action === "refresh");
    elements.agentMcpImportJsonBtn.disabled = controlsDisabled || editor !== null;
    elements.agentMcpAddBtn.disabled = controlsDisabled || editor !== null;

    elements.agentMcpOfflineHint.hidden = bridgeConnected;
    if (!bridgeConnected) {
      elements.agentMcpEmpty.hidden = true;
      clearAllRowErrorSlots();
      elements.agentMcpList.innerHTML = "";
      clearEditorErrorSlot();
      elements.agentMcpEditorHost.hidden = true;
      elements.agentMcpEditorHost.innerHTML = "";
      return;
    }

    const servers = snapshot?.servers ?? [];
    const statusMap = buildStatusLookup(snapshot?.statuses ?? [], healthByServer);
    elements.agentMcpEmpty.hidden = servers.length > 0 || editor !== null;

    const existingRows = Array.from(
      elements.agentMcpList.children
    ).filter((node): node is HTMLElement =>
      node instanceof HTMLElement || (node.nodeType === 1 && (node as HTMLElement).classList?.contains("biliscript-agent-mcp-item"))
    );
    const canReuseRows =
      existingRows.length === servers.length &&
      servers.every((server, index) => existingRows[index]?.dataset.mcpServerName === server.name);

    if (canReuseRows) {
      servers.forEach((server, index) => {
        updateServerRow(doc, existingRows[index]!, server, statusMap.get(server.name));
      });
    } else {
      clearAllRowErrorSlots();
      elements.agentMcpList.innerHTML = "";
      for (const server of servers) {
        elements.agentMcpList.appendChild(buildServerRow(doc, server, statusMap.get(server.name)));
      }
    }

    const nextEditorKey = computeEditorKey(editor);
    if (!editor) {
      clearEditorErrorSlot();
      elements.agentMcpEditorHost.innerHTML = "";
      elements.agentMcpEditorHost.hidden = true;
    } else if (nextEditorKey === mountedEditorKey && elements.agentMcpEditorHost.firstElementChild) {
      elements.agentMcpEditorHost.hidden = false;
      syncEditorDisabledState(busy);
    } else {
      clearEditorErrorSlot();
      elements.agentMcpEditorHost.innerHTML = "";
      elements.agentMcpEditorHost.hidden = false;
      elements.agentMcpEditorHost.appendChild(
        editor.kind === "json" ? buildJsonEditor(doc, editor) : buildServerEditor(doc, editor)
      );
      mountedEditorKey = nextEditorKey;
    }
  }

  const rowServerMap = new WeakMap<HTMLElement, RedactedMcpServerConfig>();

  function fillToolsContainer(
    doc: Document,
    toolsWrap: HTMLElement,
    server: RedactedMcpServerConfig,
    effectiveEnabled: boolean,
    isExpanded: boolean
  ): void {
    toolsWrap.innerHTML = "";
    if (!isExpanded) {
      return;
    }
    const discovered = toolsByServer.get(server.name);
    if (!discovered || discovered.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "biliscript-agent-mcp-tools-empty";
      empty.textContent = effectiveEnabled ? "尚未发现工具" : "服务已停用";
      toolsWrap.appendChild(empty);
      return;
    }
    for (const tool of discovered) {
      const toolRow = doc.createElement("div");
      toolRow.className = "biliscript-agent-mcp-tool-row";

      const toolHead = doc.createElement("div");
      toolHead.className = "biliscript-agent-mcp-tool-head";

      const toolName = doc.createElement("span");
      toolName.className = "biliscript-agent-mcp-tool-name";
      toolName.textContent = tool.toolName;

      const badge = doc.createElement("span");
      badge.className = "biliscript-agent-mcp-tool-badge";
      const isReadOnly = tool.annotations?.readOnlyHint === true;
      badge.dataset.readonly = isReadOnly ? "true" : "false";
      badge.textContent = isReadOnly ? "只读" : "需审批";

      toolHead.append(toolName, badge);
      toolRow.appendChild(toolHead);

      if (tool.description) {
        const desc = doc.createElement("div");
        desc.className = "biliscript-agent-mcp-tool-desc";
        desc.textContent = tool.description;
        toolRow.appendChild(desc);
      }
      toolsWrap.appendChild(toolRow);
    }
  }

  function updateServerRow(
    doc: Document,
    item: HTMLElement,
    server: RedactedMcpServerConfig,
    runtime?: { status: string; toolCount: number; error?: string }
  ): void {
    rowServerMap.set(item, server);
    const pendingEnabled = pendingToggles.get(server.name);
    const effectiveEnabled = pendingEnabled ?? server.enabled;
    const rowBusy = busy || pendingEnabled !== undefined;
    const statusInfo = resolveServerRowStatus(server, pendingEnabled, runtime);
    const dot = item.querySelector<HTMLElement>(".biliscript-agent-mcp-dot");
    if (dot) dot.dataset.state = statusInfo.dotState;
    const badge = item.querySelector<HTMLElement>(".provider-row-badge");
    if (badge) badge.textContent = server.transport;
    const statusLine = item.querySelector<HTMLElement>(".biliscript-agent-mcp-meta");
    if (statusLine) {
      statusLine.textContent = statusInfo.text;
      statusLine.dataset.state = statusInfo.dotState;
    }
    const targetLine = item.querySelector<HTMLElement>(".biliscript-agent-mcp-target");
    if (targetLine) targetLine.textContent = formatServerTargetSummary(server);

    const toggleInput = item.querySelector<HTMLInputElement>('[data-mcp-action="toggle"]');
    if (toggleInput) {
      toggleInput.checked = effectiveEnabled;
      toggleInput.disabled = rowBusy;
      syncToggleSwitch(toggleInput);
    }
    const inspectBtn = item.querySelector<HTMLButtonElement>('[data-mcp-action="inspect"]');
    if (inspectBtn) {
      inspectBtn.disabled = rowBusy || !effectiveEnabled;
      syncButtonBusyAttr(inspectBtn, busy && busyTarget?.action === "inspect" && busyTarget.serverName === server.name);
    }

    const isExpanded = expandedServers.has(server.name);
    const expandBtn = item.querySelector<HTMLButtonElement>('[data-mcp-action="expand"]');
    if (expandBtn) {
      expandBtn.classList.toggle("is-expanded", isExpanded);
      expandBtn.disabled = rowBusy || !effectiveEnabled;
      expandBtn.setAttribute("aria-label", `${isExpanded ? "收起" : "展开"} ${server.name} 工具清单`);
      expandBtn.setAttribute("aria-expanded", String(isExpanded));
      expandBtn.setAttribute("title", isExpanded ? "收起工具清单" : "展开工具清单");
    }
    const editBtn = item.querySelector<HTMLButtonElement>('[data-mcp-action="edit"]');
    if (editBtn) editBtn.disabled = rowBusy;
    const deleteBtn = item.querySelector<HTMLButtonElement>('[data-mcp-action="delete"]');
    if (deleteBtn) {
      deleteBtn.disabled = rowBusy;
      syncButtonBusyAttr(deleteBtn, busy && busyTarget?.action === "delete" && busyTarget.serverName === server.name);
    }

    const collapse = item.querySelector<HTMLElement>(".biliscript-agent-mcp-tools-collapse");
    if (collapse) {
      collapse.classList.toggle("is-expanded", isExpanded);
      collapse.setAttribute("aria-hidden", String(!isExpanded));
    }
    const toolsWrap = item.querySelector<HTMLElement>(".biliscript-agent-mcp-tools");
    if (toolsWrap) {
      fillToolsContainer(doc, toolsWrap, server, effectiveEnabled, isExpanded);
    }
  }

  function buildServerRow(
    doc: Document,
    server: RedactedMcpServerConfig,
    runtime?: { status: string; toolCount: number; error?: string }
  ): HTMLElement {
    const item = doc.createElement("div");
    item.className = "biliscript-agent-mcp-item";
    item.dataset.mcpServerName = server.name;
    rowServerMap.set(item, server);

    const top = doc.createElement("div");
    top.className = "biliscript-agent-mcp-top";

    const info = doc.createElement("div");
    info.className = "biliscript-agent-mcp-info";

    const line = doc.createElement("div");
    line.className = "provider-row-line";

    const pendingEnabled = pendingToggles.get(server.name);
    const effectiveEnabled = pendingEnabled ?? server.enabled;
    const rowBusy = busy || pendingEnabled !== undefined;
    const statusInfo = resolveServerRowStatus(server, pendingEnabled, runtime);
    const dot = doc.createElement("span");
    dot.className = "provider-row-dot biliscript-agent-mcp-dot";
    dot.dataset.state = statusInfo.dotState;
    dot.setAttribute("aria-hidden", "true");

    const nameEl = doc.createElement("span");
    nameEl.className = "provider-row-name";
    nameEl.textContent = server.name;

    const transportBadge = doc.createElement("span");
    transportBadge.className = "provider-row-badge";
    transportBadge.textContent = server.transport;

    line.append(dot, nameEl, transportBadge);

    const statusLine = doc.createElement("div");
    statusLine.className = "biliscript-agent-mcp-meta";
    statusLine.textContent = statusInfo.text;
    statusLine.dataset.state = statusInfo.dotState;

    const targetLine = doc.createElement("div");
    targetLine.className = "biliscript-agent-mcp-target";
    targetLine.textContent = formatServerTargetSummary(server);

    info.append(line, statusLine, targetLine);

    const controls = doc.createElement("div");
    controls.className = "biliscript-agent-mcp-controls";

    const toggleLabel = doc.createElement("label");
    toggleLabel.className = "biliscript-toggle-switch";
    const toggleInput = doc.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.className = "biliscript-toggle-input";
    toggleInput.checked = effectiveEnabled;
    toggleInput.disabled = rowBusy;
    toggleInput.dataset.mcpAction = "toggle";
    toggleInput.setAttribute("aria-label", `启用 ${server.name}`);
    const toggleTrack = doc.createElement("span");
    toggleTrack.className = "biliscript-toggle-track";
    toggleTrack.setAttribute("aria-hidden", "true");
    const toggleThumb = doc.createElement("span");
    toggleThumb.className = "biliscript-toggle-thumb";
    toggleTrack.appendChild(toggleThumb);
    toggleLabel.append(toggleInput, toggleTrack);
    syncToggleSwitch(toggleInput);
    toggleInput.addEventListener("change", () => {
      void handleToggleServer(server.name, toggleInput.checked);
    });

    const inspectBtn = doc.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "biliscript-slash-skill-action-btn";
    inspectBtn.dataset.mcpAction = "inspect";
    inspectBtn.disabled = rowBusy || !effectiveEnabled;
    syncButtonBusyAttr(inspectBtn, busy && busyTarget?.action === "inspect" && busyTarget.serverName === server.name);
    inspectBtn.setAttribute("aria-label", `检测并查看 ${server.name} 工具`);
    inspectBtn.setAttribute("title", "检测状态与工具");
    inspectBtn.innerHTML = renderUiIcon("reset", { size: 15 });
    inspectBtn.addEventListener("click", () => {
      void handleInspectServer(server.name);
    });

    const isExpanded = expandedServers.has(server.name);
    const expandBtn = doc.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = `biliscript-slash-skill-action-btn biliscript-agent-mcp-expand${isExpanded ? " is-expanded" : ""}`;
    expandBtn.dataset.mcpAction = "expand";
    expandBtn.disabled = rowBusy || !effectiveEnabled;
    expandBtn.setAttribute("aria-label", `${isExpanded ? "收起" : "展开"} ${server.name} 工具清单`);
    expandBtn.setAttribute("aria-expanded", String(isExpanded));
    expandBtn.setAttribute("title", isExpanded ? "收起工具清单" : "展开工具清单");
    expandBtn.innerHTML = renderUiIcon("chevronDown", { size: 15 });
    expandBtn.addEventListener("click", () => {
      void handleToggleExpand(server.name);
    });

    const editBtn = doc.createElement("button");
    editBtn.type = "button";
    editBtn.className = "biliscript-slash-skill-action-btn";
    editBtn.dataset.mcpAction = "edit";
    editBtn.disabled = rowBusy;
    editBtn.setAttribute("aria-label", `编辑 ${server.name}`);
    editBtn.setAttribute("title", "编辑");
    editBtn.innerHTML = renderUiIcon("pencil", { size: 15 });
    editBtn.addEventListener("click", () => {
      openServerEditor(rowServerMap.get(item) ?? server);
    });

    const deleteBtn = doc.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "biliscript-slash-skill-action-btn is-danger";
    deleteBtn.dataset.mcpAction = "delete";
    deleteBtn.disabled = rowBusy;
    syncButtonBusyAttr(deleteBtn, busy && busyTarget?.action === "delete" && busyTarget.serverName === server.name);
    deleteBtn.setAttribute("aria-label", `删除 ${server.name}`);
    deleteBtn.setAttribute("title", "删除");
    deleteBtn.innerHTML = renderUiIcon("trash", { size: 15 });
    deleteBtn.addEventListener("click", () => {
      void handleDeleteServer(server.name);
    });

    controls.append(toggleLabel, inspectBtn, expandBtn, editBtn, deleteBtn);
    top.append(info, controls);
    item.appendChild(top);

    const rowErrorSlot = createFormErrorSlot(doc, {
      className: "biliscript-agent-mcp-row-error",
      role: "alert",
      ariaLive: "assertive"
    });
    rowErrorSlots.set(server.name, rowErrorSlot);
    item.appendChild(rowErrorSlot.slot);

    const collapse = doc.createElement("div");
    collapse.className = `biliscript-agent-mcp-tools-collapse${isExpanded ? " is-expanded" : ""}`;
    collapse.setAttribute("aria-hidden", String(!isExpanded));
    const inner = doc.createElement("div");
    inner.className = "biliscript-agent-mcp-tools-inner";
    const toolsWrap = doc.createElement("div");
    toolsWrap.className = "biliscript-agent-mcp-tools";
    fillToolsContainer(doc, toolsWrap, server, effectiveEnabled, isExpanded);
    inner.appendChild(toolsWrap);
    collapse.appendChild(inner);
    item.appendChild(collapse);

    return item;
  }

  function addMagpieFields(
    doc: Document,
    box: HTMLElement,
    urlInput: HTMLInputElement,
    state: Extract<EditorState, { kind: "server" }>
  ): void {
    const keyField = doc.createElement("label");
    keyField.className = "biliscript-slash-skill-field";
    const keyLabel = doc.createElement("span");
    keyLabel.className = "biliscript-slash-skill-field-label";
    keyLabel.textContent = "Magpie 网关密钥（可选）";
    const keyInput = doc.createElement("input");
    keyInput.type = "password";
    keyInput.autocomplete = "new-password";
    keyInput.className = "biliscript-set-input biliscript-agent-mcp-magpie-key";
    keyInput.placeholder = state.headersText ? "已保存，留空沿用" : "本机可留空";
    keyInput.addEventListener("input", () => {
      state.magpieKey = keyInput.value;
      clearEditorControlError(keyInput);
    });
    keyField.append(keyLabel, keyInput);
    box.appendChild(keyField);

    const source = doc.createElement("select");
    source.className = "biliscript-set-select biliscript-agent-mcp-magpie-source";
    source.setAttribute("aria-label", "Magpie 网关来源");
    const resetCredentials = (): void => {
      delete state.magpieProviderId;
      state.headersText = "";
      state.magpieKey = "";
      keyInput.value = "";
      keyInput.placeholder = "本机可留空";
      keyField.hidden = false;
    };
    urlInput.addEventListener("input", () => {
      resetCredentials();
      setCustomSelectValue(source, "");
    });
    void listMagpieAiSources().then((providers) => {
      if (disposed || editor !== state || !providers.length || !box.contains(keyField)) return;
      const manual = doc.createElement("option");
      manual.value = "";
      manual.textContent = "手动配置";
      source.appendChild(manual);
      for (const provider of providers) {
        const option = doc.createElement("option");
        option.value = provider.id;
        option.textContent = `复用 ${provider.name} 的地址${provider.hasKey ? "和密钥" : ""} · ${new URL(provider.url).host}`;
        source.appendChild(option);
      }
      source.addEventListener("change", () => {
        const provider = providers.find((row) => row.id === source.value);
        resetCredentials();
        if (!provider) return;
        if (provider.hasKey) {
          keyField.hidden = true;
          state.magpieProviderId = provider.id;
        }
        state.url = provider.url;
        urlInput.value = provider.url;
        clearEditorControlError(urlInput);
      });
      urlInput.parentElement?.before(source);
      initCustomSelect(source, "custom-select-wrapper");
      setCustomSelectState(source, { disabled: busy });
    }).catch(() => {});
  }

  function buildServerEditor(
    doc: Document,
    state: Extract<EditorState, { kind: "server" }>
  ): HTMLElement {
    const box = doc.createElement("div");
    box.className = "biliscript-slash-skill-editor biliscript-agent-mcp-editor";
    box.dataset.mcpEditor = state.mode;

    if (state.mode === "create" && state.magpieKey === undefined) {
      const preset = doc.createElement("button");
      preset.type = "button";
      preset.className = "biliscript-reading-mini-btn";
      preset.dataset.mcpAction = "use-magpie";
      preset.textContent = "使用 Magpie 搜索预设";
      preset.addEventListener("click", () => {
        let name = "magpie-web-search";
        const existing = new Set(snapshot?.servers.map((server) => server.name));
        for (let n = 2; existing.has(name); n += 1) name = `magpie-web-search-${n}`;
        state.name = state.name.trim() || name;
        state.transport = "http";
        state.url = MAGPIE_MCP_URL;
        state.magpieKey = "";
        state.headersText = "";
        render();
      });
      box.appendChild(preset);
    }

    const topGrid = doc.createElement("div");
    topGrid.className = "biliscript-slash-skill-editor-grid";

    const nameField = doc.createElement("label");
    nameField.className = "biliscript-slash-skill-field";
    const nameLabel = doc.createElement("span");
    nameLabel.className = "biliscript-slash-skill-field-label";
    nameLabel.textContent = "服务名称";
    const nameInput = doc.createElement("input");
    nameInput.type = "text";
    nameInput.className = "biliscript-set-input biliscript-agent-mcp-name-input";
    nameInput.placeholder = "例如：obsidian";
    nameInput.autocomplete = "off";
    nameInput.spellcheck = false;
    nameInput.value = state.name;
    nameInput.disabled = busy;
    nameInput.addEventListener("input", () => {
      state.name = nameInput.value;
      clearEditorControlError(nameInput);
    });
    nameField.append(nameLabel, nameInput);

    const transportField = doc.createElement("div");
    transportField.className = "biliscript-slash-skill-field";
    const transportLabel = doc.createElement("span");
    transportLabel.className = "biliscript-slash-skill-field-label";
    transportLabel.textContent = "传输协议";
    const transportSelect = doc.createElement("select");
    transportSelect.className = "biliscript-set-select biliscript-agent-mcp-transport-select";
    transportSelect.setAttribute("aria-label", "传输协议");
    transportSelect.disabled = busy;
    for (const [value, label] of [
      ["stdio", "stdio 本地进程"],
      ["http", "Streamable HTTP"],
      ["sse", "Legacy SSE"]
    ] as const) {
      const opt = doc.createElement("option");
      opt.value = value;
      opt.textContent = label;
      opt.selected = state.transport === value;
      transportSelect.appendChild(opt);
    }
    transportSelect.addEventListener("change", () => {
      const next = transportSelect.value;
      if (next === "stdio" || next === "http" || next === "sse") {
        state.transport = next;
        render();
      }
    });
    transportField.append(transportLabel, transportSelect);
    if (state.magpieKey === undefined) {
      initCustomSelect(transportSelect, "custom-select-wrapper");
      setCustomSelectState(transportSelect, { disabled: busy });
      topGrid.append(nameField, transportField);
      box.appendChild(topGrid);
    } else {
      box.appendChild(nameField);
    }

    if (state.transport === "stdio") {
      const cmdField = doc.createElement("label");
      cmdField.className = "biliscript-slash-skill-field";
      const cmdLabel = doc.createElement("span");
      cmdLabel.className = "biliscript-slash-skill-field-label";
      cmdLabel.textContent = "启动命令";
      const cmdInput = doc.createElement("input");
      cmdInput.type = "text";
      cmdInput.className = "biliscript-set-input biliscript-agent-mcp-cmd-input";
      cmdInput.placeholder = "例如：npx";
      cmdInput.autocomplete = "off";
      cmdInput.spellcheck = false;
      cmdInput.value = state.command;
      cmdInput.disabled = busy;
      cmdInput.addEventListener("input", () => {
        state.command = cmdInput.value;
        clearEditorControlError(cmdInput);
      });
      cmdField.append(cmdLabel, cmdInput);
      box.appendChild(cmdField);

      const argsField = doc.createElement("label");
      argsField.className = "biliscript-slash-skill-field";
      const argsLabel = doc.createElement("span");
      argsLabel.className = "biliscript-slash-skill-field-label";
      argsLabel.textContent = "参数（每行一项）";
      const argsInput = doc.createElement("textarea");
      argsInput.className = "biliscript-set-textarea biliscript-agent-mcp-mono-input";
      argsInput.rows = 3;
      argsInput.placeholder = "-y\n@modelcontextprotocol/server-filesystem\n/path/to/vault";
      argsInput.spellcheck = false;
      argsInput.value = state.argsText;
      argsInput.disabled = busy;
      argsInput.addEventListener("input", () => {
        state.argsText = argsInput.value;
      });
      argsField.append(argsLabel, argsInput);
      box.appendChild(argsField);

      const cwdField = doc.createElement("label");
      cwdField.className = "biliscript-slash-skill-field";
      const cwdLabel = doc.createElement("span");
      cwdLabel.className = "biliscript-slash-skill-field-label";
      cwdLabel.textContent = "工作目录（可选）";
      const cwdInput = doc.createElement("input");
      cwdInput.type = "text";
      cwdInput.className = "biliscript-set-input";
      cwdInput.autocomplete = "off";
      cwdInput.spellcheck = false;
      cwdInput.value = state.cwd;
      cwdInput.disabled = busy;
      cwdInput.addEventListener("input", () => {
        state.cwd = cwdInput.value;
      });
      cwdField.append(cwdLabel, cwdInput);
      box.appendChild(cwdField);

      const envField = doc.createElement("label");
      envField.className = "biliscript-slash-skill-field";
      const envLabel = doc.createElement("span");
      envLabel.className = "biliscript-slash-skill-field-label";
      envLabel.textContent = "环境变量（KEY=VALUE，已存密钥保持掩码不改写）";
      const envInput = doc.createElement("textarea");
      envInput.className = "biliscript-set-textarea biliscript-agent-mcp-mono-input biliscript-agent-mcp-env-input";
      envInput.rows = 3;
      envInput.placeholder = "NOTION_TOKEN=secret_xxx";
      envInput.spellcheck = false;
      envInput.value = state.envText;
      envInput.disabled = busy;
      envInput.addEventListener("input", () => {
        state.envText = envInput.value;
        clearEditorControlError(envInput);
      });
      envField.append(envLabel, envInput);
      box.appendChild(envField);
    } else {
      const urlField = doc.createElement("label");
      urlField.className = "biliscript-slash-skill-field";
      const urlLabel = doc.createElement("span");
      urlLabel.className = "biliscript-slash-skill-field-label";
      urlLabel.textContent = "服务地址";
      const urlInput = doc.createElement("input");
      urlInput.type = "text";
      urlInput.inputMode = "url";
      urlInput.className = "biliscript-set-input biliscript-agent-mcp-url-input";
      urlInput.placeholder = "http://127.0.0.1:3000/mcp";
      urlInput.autocomplete = "off";
      urlInput.spellcheck = false;
      urlInput.value = state.url;
      urlInput.disabled = busy;
      urlInput.addEventListener("input", () => {
        state.url = urlInput.value;
        clearEditorControlError(urlInput);
      });
      urlField.append(urlLabel, urlInput);
      box.appendChild(urlField);

      if (state.magpieKey !== undefined) {
        addMagpieFields(doc, box, urlInput, state);
      } else {
        const headersField = doc.createElement("label");
        headersField.className = "biliscript-slash-skill-field";
        const headersLabel = doc.createElement("span");
        headersLabel.className = "biliscript-slash-skill-field-label";
        headersLabel.textContent = "请求头（Header: Value，敏感头保持掩码不改写）";
        const headersInput = doc.createElement("textarea");
        headersInput.className = "biliscript-set-textarea biliscript-agent-mcp-mono-input biliscript-agent-mcp-headers-input";
        headersInput.rows = 3;
        headersInput.placeholder = "Authorization: Bearer xxx";
        headersInput.spellcheck = false;
        headersInput.value = state.headersText;
        headersInput.disabled = busy;
        headersInput.addEventListener("input", () => {
          state.headersText = headersInput.value;
          clearEditorControlError(headersInput);
        });
        headersField.append(headersLabel, headersInput);
        box.appendChild(headersField);
      }
    }

    const errorSlot = createFormErrorSlot(doc, {
      id: EDITOR_ERROR_ID,
      className: "biliscript-agent-mcp-editor-error",
      role: "alert",
      ariaLive: "assertive"
    });
    editorErrorSlot = errorSlot;
    box.appendChild(errorSlot.slot);

    const actions = doc.createElement("div");
    actions.className = "biliscript-slash-skill-editor-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "biliscript-reading-mini-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.disabled = busy;
    cancelBtn.addEventListener("click", () => {
      closeEditorImmediate();
    });

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "biliscript-reading-mini-btn is-primary";
    saveBtn.dataset.mcpAction = "save-server";
    saveBtn.textContent = "保存";
    saveBtn.disabled = busy;
    syncButtonBusyAttr(saveBtn, busy && busyTarget?.action === "save-server");
    saveBtn.addEventListener("click", () => {
      void handleSaveServer(state);
    });

    actions.append(cancelBtn, saveBtn);
    box.appendChild(actions);

    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          void requestCloseEditor();
        }
      }
    });

    return box;
  }

  function buildJsonEditor(
    doc: Document,
    state: Extract<EditorState, { kind: "json" }>
  ): HTMLElement {
    const box = doc.createElement("div");
    box.className = "biliscript-slash-skill-editor biliscript-agent-mcp-editor";
    box.dataset.mcpEditor = "json";

    const jsonField = doc.createElement("label");
    jsonField.className = "biliscript-slash-skill-field";
    const jsonLabel = doc.createElement("span");
    jsonLabel.className = "biliscript-slash-skill-field-label";
    jsonLabel.textContent = "标准 mcpServers JSON（落盘至宿主机本地，不同步云端）";
    const jsonInput = doc.createElement("textarea");
    jsonInput.className = "biliscript-set-textarea biliscript-agent-mcp-mono-input biliscript-agent-mcp-json-input";
    jsonInput.rows = 8;
    jsonInput.spellcheck = false;
    jsonInput.value = state.rawJson;
    jsonInput.disabled = busy;
    jsonInput.addEventListener("input", () => {
      state.rawJson = jsonInput.value;
      clearEditorControlError(jsonInput);
    });
    jsonField.append(jsonLabel, jsonInput);
    box.appendChild(jsonField);

    const errorSlot = createFormErrorSlot(doc, {
      id: EDITOR_ERROR_ID,
      className: "biliscript-agent-mcp-editor-error",
      role: "alert",
      ariaLive: "assertive"
    });
    editorErrorSlot = errorSlot;
    box.appendChild(errorSlot.slot);

    const footer = doc.createElement("div");
    footer.className = "biliscript-agent-mcp-json-footer";

    const modeSelect = doc.createElement("select");
    modeSelect.className = "biliscript-set-select biliscript-agent-mcp-json-mode";
    modeSelect.setAttribute("aria-label", "JSON 导入模式");
    modeSelect.disabled = busy;
    for (const [value, label] of [
      ["merge", "合并导入"],
      ["replace", "覆盖保存"]
    ] as const) {
      const opt = doc.createElement("option");
      opt.value = value;
      opt.textContent = label;
      opt.selected = state.mode === value;
      modeSelect.appendChild(opt);
    }
    modeSelect.addEventListener("change", () => {
      state.mode = modeSelect.value === "replace" ? "replace" : "merge";
    });

    const actions = doc.createElement("div");
    actions.className = "biliscript-slash-skill-editor-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "biliscript-reading-mini-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.disabled = busy;
    cancelBtn.addEventListener("click", () => {
      closeEditorImmediate();
    });

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "biliscript-reading-mini-btn is-primary";
    saveBtn.dataset.mcpAction = "save-json";
    saveBtn.textContent = "保存配置";
    saveBtn.disabled = busy;
    syncButtonBusyAttr(saveBtn, busy && busyTarget?.action === "save-json");
    saveBtn.addEventListener("click", () => {
      void handleSaveJson(state);
    });

    actions.append(cancelBtn, saveBtn);
    footer.append(modeSelect, actions);
    initCustomSelect(modeSelect, "custom-select-wrapper");
    setCustomSelectState(modeSelect, { disabled: busy });
    box.appendChild(footer);

    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          void requestCloseEditor();
        }
      }
    });

    return box;
  }

  function openServerEditor(existing?: RedactedMcpServerConfig): void {
    if (busy || !bridgeConnected) {
      return;
    }
    if (!existing) {
      editor = {
        kind: "server",
        mode: "create",
        name: "",
        transport: "stdio",
        command: "",
        argsText: "",
        cwd: "",
        envText: "",
        url: "",
        headersText: "",
        enabled: true
      };
    } else if (existing.transport === "stdio") {
      editor = {
        kind: "server",
        mode: "edit",
        previousName: existing.name,
        name: existing.name,
        transport: "stdio",
        command: existing.command,
        argsText: existing.args.join("\n"),
        cwd: existing.cwd || "",
        envText: formatKeyValueLines(existing.env, "="),
        url: "",
        headersText: "",
        enabled: existing.enabled
      };
    } else {
      editor = {
        kind: "server",
        mode: "edit",
        previousName: existing.name,
        name: existing.name,
        transport: existing.transport,
        command: "",
        argsText: "",
        cwd: "",
        envText: "",
        url: existing.url,
        headersText: formatKeyValueLines(existing.headers, ": "),
        ...(existing.transport === "http" && magpieModelUrl(existing.url) &&
          Object.keys(existing.headers ?? {}).every((key) => key.toLowerCase() === "authorization")
          ? { magpieKey: "" }
          : {}),
        enabled: existing.enabled
      };
    }
    editorBaseline = cloneEditorState(editor);
    render();
    elements.agentMcpEditorHost
      .querySelector<HTMLInputElement>(".biliscript-agent-mcp-name-input")
      ?.focus({ preventScroll: true });
  }

  function openJsonEditor(): void {
    if (busy || !bridgeConnected) {
      return;
    }
    editor = {
      kind: "json",
      rawJson: formatRedactedMcpServersJson(snapshot),
      mode: "replace"
    };
    editorBaseline = cloneEditorState(editor);
    render();
    elements.agentMcpEditorHost
      .querySelector<HTMLTextAreaElement>(".biliscript-agent-mcp-json-input")
      ?.focus({ preventScroll: true });
  }

  async function refresh({ probeHealth = false }: { probeHealth?: boolean } = {}): Promise<void> {
    if (disposed || !bridgeConnected) {
      render();
      return;
    }
    const gen = ++refreshGeneration;
    const reqSeq = ++snapshotSeq;
    setBusy(true, { action: "refresh" });
    try {
      const nextSnapshot = await hostClient.getMcpConfig();
      if (disposed || gen !== refreshGeneration) {
        return;
      }
      if (reqSeq >= lastAppliedSnapshotSeq) {
        lastAppliedSnapshotSeq = reqSeq;
        snapshot = nextSnapshot;
      }
      if (probeHealth && nextSnapshot.servers.length > 0) {
        const health = await hostClient.checkMcpHealth();
        if (disposed || gen !== refreshGeneration) {
          return;
        }
        healthByServer.clear();
        for (const entry of health.servers) {
          healthByServer.set(entry.name, entry);
        }
      }
    } catch (error) {
      if (!disposed && gen === refreshGeneration) {
        options.onStatus(readErrorMessage(error, "读取外部 MCP 配置失败"), true);
      }
    } finally {
      if (!disposed && gen === refreshGeneration) {
        setBusy(false);
      }
    }
  }

  async function handleToggleServer(name: string, enabled: boolean): Promise<void> {
    if (busy || !bridgeConnected || pendingToggles.has(name)) {
      render();
      return;
    }
    const gen = sessionGeneration;
    const reqSeq = ++snapshotSeq;
    pendingToggles.set(name, enabled);
    render();
    try {
      const nextSnapshot = await hostClient.toggleMcpServer(name, enabled);
      if (disposed || gen !== sessionGeneration) return;
      if (reqSeq >= lastAppliedSnapshotSeq) {
        lastAppliedSnapshotSeq = reqSeq;
        snapshot = nextSnapshot;
      } else if (snapshot) {
        snapshot = mergeServerSnapshotEntry(snapshot, nextSnapshot, name);
      }
      pendingToggles.delete(name);
      healthByServer.delete(name);
      if (!enabled) {
        toolsByServer.delete(name);
        expandedServers.delete(name);
      }
      render();
      await notifyConfigMutated(snapshot ?? nextSnapshot, { skipSnapshotAssign: true });
      if (disposed || gen !== sessionGeneration) return;
      options.onStatus(enabled ? `已启用 MCP 服务 ${name}` : `已停用 MCP 服务 ${name}`);
    } catch (error) {
      if (!disposed && gen === sessionGeneration) {
        pendingToggles.delete(name);
        render();
        options.onStatus(readErrorMessage(error, "切换 MCP 服务状态失败"), true);
      }
    } finally {
      if (!disposed && gen === sessionGeneration && pendingToggles.has(name)) {
        pendingToggles.delete(name);
        render();
      }
    }
  }

  async function handleInspectServer(name: string): Promise<void> {
    if (busy || !bridgeConnected || pendingToggles.has(name)) {
      return;
    }
    rowErrorSlots.get(name)?.clear();
    let inspectError: string | null = null;
    setBusy(true, { action: "inspect", serverName: name });
    try {
      const [health, listed] = await Promise.all([
        hostClient.checkMcpHealth({ name }),
        hostClient.listMcpTools({ serverNames: [name] })
      ]);
      if (disposed) return;
      for (const entry of health.servers) {
        healthByServer.set(entry.name, entry);
      }
      toolsByServer.set(
        name,
        (listed.tools ?? []).filter((tool) => tool.serverName === name)
      );
      expandedServers.add(name);
      const entry = health.servers.find((item) => item.name === name);
      if (entry?.healthy) {
        options.onStatus(`${name} 已连接，发现 ${entry.toolCount} 个工具`);
      } else {
        inspectError = entry?.error || `${name} 连接失败`;
        options.onStatus(inspectError, true);
      }
    } catch (error) {
      if (!disposed) {
        inspectError = readErrorMessage(error, `检测 ${name} 失败`);
        options.onStatus(inspectError, true);
      }
    } finally {
      if (!disposed) {
        setBusy(false);
        if (inspectError) {
          rowErrorSlots.get(name)?.show(inspectError, { isError: true });
          const row = Array.from(elements.agentMcpList.children).find(
            (node): node is HTMLElement =>
              node instanceof HTMLElement && node.dataset.mcpServerName === name
          );
          shakeFormTarget(row?.querySelector<HTMLButtonElement>('[data-mcp-action="inspect"]'));
        }
      }
    }
  }

  async function handleToggleExpand(name: string): Promise<void> {
    if (busy || !bridgeConnected || pendingToggles.has(name)) {
      return;
    }
    if (expandedServers.has(name)) {
      expandedServers.delete(name);
      render();
      return;
    }
    expandedServers.add(name);
    if (!toolsByServer.has(name)) {
      await handleInspectServer(name);
      return;
    }
    render();
  }

  async function handleDeleteServer(name: string): Promise<void> {
    if (busy || !bridgeConnected || pendingToggles.has(name) || confirmingAction || isConfirmDialogOpen()) {
      return;
    }
    confirmingAction = true;
    let confirmed = false;
    try {
      const mountHost = resolveConfirmMountHost();
      confirmed = await confirmDialog({
        title: "删除外部 MCP 服务",
        message: `确定要永久删除外部 MCP 服务「${name}」吗？将同时移除该服务的宿主机配置与环境变量/请求头凭据，删除后需重新配置。`,
        confirmText: "删除",
        danger: true,
        ...(mountHost ? { mountHost } : {})
      });
    } finally {
      confirmingAction = false;
    }
    if (!confirmed || disposed || busy || !bridgeConnected || pendingToggles.has(name)) {
      return;
    }
    setBusy(true, { action: "delete", serverName: name });
    try {
      const nextSnapshot = await hostClient.deleteMcpServer(name);
      const recorded = !hasMagpieServer(name) || await recordMagpieChange(nextSnapshot);
      if (disposed) return;
      healthByServer.delete(name);
      toolsByServer.delete(name);
      expandedServers.delete(name);
      if (editor?.kind === "server" && editor.previousName === name) {
        editor = null;
        editorBaseline = null;
      }
      await notifyConfigMutated(nextSnapshot);
      if (recorded) options.onStatus(`已删除 MCP 服务 ${name}`);
    } catch (error) {
      if (!disposed) {
        options.onStatus(readErrorMessage(error, `删除 ${name} 失败`), true);
      }
    } finally {
      if (!disposed) {
        setBusy(false);
      }
    }
  }

  async function handleSaveServer(state: Extract<EditorState, { kind: "server" }>): Promise<void> {
    if (busy || !bridgeConnected) {
      return;
    }
    const nameInput = elements.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-name-input");
    const cmdInput = elements.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-cmd-input");
    const envInput = elements.agentMcpEditorHost.querySelector<HTMLTextAreaElement>(".biliscript-agent-mcp-env-input");
    const urlInput = elements.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-url-input");
    const headersInput = elements.agentMcpEditorHost.querySelector<HTMLTextAreaElement>(
      ".biliscript-agent-mcp-headers-input"
    );
    for (const control of [nameInput, cmdInput, envInput, urlInput, headersInput]) {
      setControlInvalidState(control, false, { describedById: EDITOR_ERROR_ID });
    }

    const issues: Array<{ control: HTMLElement | null; message: string }> = [];
    const name = state.name.trim();
    if (!name) {
      issues.push({ control: nameInput, message: "服务名称不能为空" });
    }

    let config: McpServerConfigInput | null = null;
    if (state.transport === "stdio") {
      const command = state.command.trim();
      if (!command) {
        issues.push({ control: cmdInput, message: "stdio 服务必须填写启动命令" });
      }
      let env: Record<string, string> | undefined;
      try {
        env = parseKeyValueLines(state.envText, "=", "环境变量");
      } catch (error) {
        issues.push({ control: envInput, message: readErrorMessage(error, "环境变量格式无效") });
      }
      if (issues.length === 0) {
        const args = parseArgsLines(state.argsText);
        const cwd = state.cwd.trim();
        config = {
          transport: "stdio",
          command,
          ...(args.length > 0 ? { args } : {}),
          ...(cwd ? { cwd } : {}),
          ...(env ? { env } : {}),
          enabled: state.enabled
        };
      }
    } else {
      const url = state.url.trim();
      if (!url) {
        issues.push({ control: urlInput, message: "HTTP / SSE 服务必须填写服务地址" });
      } else if (state.magpieKey !== undefined && !magpieModelUrl(url)) {
        issues.push({ control: urlInput, message: "请填写以 /mcp/magpie/web-search 结尾的 Magpie 搜索服务地址" });
      }
      let headers: Record<string, string> | undefined;
      try {
        headers = parseKeyValueLines(state.headersText, ":", "请求头");
      } catch (error) {
        issues.push({ control: headersInput, message: readErrorMessage(error, "请求头格式无效") });
      }
      if (issues.length === 0) {
        config = {
          transport: state.transport,
          url,
          ...(headers ? { headers } : {}),
          enabled: state.enabled
        };
      }
    }

    const firstIssue = issues[0];
    if (firstIssue || !config) {
      const message = firstIssue?.message || "配置格式无效";
      for (const issue of issues) {
        setControlInvalidState(issue.control, true, { describedById: EDITOR_ERROR_ID });
      }
      editorErrorSlot?.show(message, { isError: true });
      options.onStatus(message, true);
      shakeFormTargets(issues.map((issue) => issue.control));
      firstIssue?.control?.focus();
      return;
    }

    editorErrorSlot?.clear();
    let saveError: string | null = null;
    setBusy(true, { action: "save-server" });
    try {
      if (state.magpieKey !== undefined && "url" in config) {
        const key = state.magpieProviderId
          ? await readMagpieAiKey(state.magpieProviderId, config.url)
          : state.magpieKey.trim();
        if (key) config.headers = { Authorization: `Bearer ${key}` };
      }
      const nextSnapshot = await hostClient.upsertMcpServer({
        name,
        config,
        ...(state.previousName && state.previousName !== name ? { previousName: state.previousName } : {})
      });
      let recorded = true;
      if (state.magpieKey !== undefined || hasMagpieServer(state.previousName ?? name)) {
        const key = state.magpieKey?.trim() ?? "";
        recorded = await recordMagpieChange(nextSnapshot, {
          name,
          ...(state.previousName ? { previousName: state.previousName } : {}),
          ...(key || !state.headersText || state.magpieKey === undefined ? { key } : {})
        });
      }
      if (disposed) return;
      if (state.previousName) {
        healthByServer.delete(state.previousName);
        toolsByServer.delete(state.previousName);
      }
      healthByServer.delete(name);
      toolsByServer.delete(name);
      editor = null;
      editorBaseline = null;
      await notifyConfigMutated(nextSnapshot);
      if (recorded) options.onStatus(`已保存 MCP 服务 ${name}`);
    } catch (error) {
      if (!disposed) {
        saveError = readErrorMessage(error, "保存 MCP 服务失败");
        options.onStatus(saveError, true);
      }
    } finally {
      if (!disposed) {
        setBusy(false);
        if (saveError) {
          editorErrorSlot?.show(saveError, { isError: true });
          shakeFormTarget(
            elements.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-server"]')
          );
        }
      }
    }
  }

  async function handleSaveJson(state: Extract<EditorState, { kind: "json" }>): Promise<void> {
    if (busy || !bridgeConnected) {
      return;
    }
    const jsonInput = elements.agentMcpEditorHost.querySelector<HTMLTextAreaElement>(".biliscript-agent-mcp-json-input");
    setControlInvalidState(jsonInput, false, { describedById: EDITOR_ERROR_ID });
    const rawJson = state.rawJson.trim();
    if (!rawJson) {
      setControlInvalidState(jsonInput, true, { describedById: EDITOR_ERROR_ID });
      editorErrorSlot?.show("配置 JSON 不能为空", { isError: true });
      options.onStatus("配置 JSON 不能为空", true);
      shakeFormTarget(jsonInput);
      jsonInput?.focus();
      return;
    }
    editorErrorSlot?.clear();
    let saveError: string | null = null;
    setBusy(true, { action: "save-json" });
    try {
      const nextSnapshot = await hostClient.importMcpConfig({
        rawJson,
        mode: state.mode
      });
      const recorded = !hasMagpieServer() || await recordMagpieChange(nextSnapshot, { rawJson });
      if (disposed) return;
      healthByServer.clear();
      toolsByServer.clear();
      editor = null;
      editorBaseline = null;
      await notifyConfigMutated(nextSnapshot);
      if (recorded) options.onStatus(
        state.mode === "replace"
          ? `已保存 ${nextSnapshot.servers.length} 个外部 MCP 服务`
          : `已合并导入，当前共 ${nextSnapshot.servers.length} 个外部 MCP 服务`
      );
    } catch (error) {
      if (!disposed) {
        saveError = readErrorMessage(error, "导入 mcpServers JSON 失败");
        options.onStatus(saveError, true);
      }
    } finally {
      if (!disposed) {
        setBusy(false);
        if (saveError) {
          setControlInvalidState(jsonInput, true, { describedById: EDITOR_ERROR_ID });
          editorErrorSlot?.show(saveError, { isError: true });
          shakeFormTarget(
            elements.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-json"]')
          );
        }
      }
    }
  }

  const onRefreshClick = () => {
    void refresh({ probeHealth: true });
  };
  const onImportJsonClick = () => {
    openJsonEditor();
  };
  const onAddClick = () => {
    openServerEditor();
  };

  elements.agentMcpRefreshBtn.addEventListener("click", onRefreshClick);
  elements.agentMcpImportJsonBtn.addEventListener("click", onImportJsonClick);
  elements.agentMcpAddBtn.addEventListener("click", onAddClick);
  render();

  return {
    setBridgeConnected(connected: boolean): void {
      if (disposed) return;
      const changed = bridgeConnected !== connected;
      bridgeConnected = connected;
      if (!connected) {
        sessionGeneration += 1;
        pendingToggles.clear();
        editor = null;
        editorBaseline = null;
        render();
        return;
      }
      if (changed || !snapshot) {
        void refresh();
      } else {
        render();
      }
    },
    refresh,
    getSnapshot: () => snapshot,
    hasUnsavedChanges,
    discardUnsavedChanges: () => {
      if (disposed || !editor) return;
      closeEditorImmediate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      refreshGeneration += 1;
      sessionGeneration += 1;
      pendingToggles.clear();
      elements.agentMcpSection
        .querySelectorAll<HTMLElement>('[data-biliscript-form-shaking="1"]')
        .forEach((el) => cancelFormShake(el));
      clearEditorErrorSlot();
      clearAllRowErrorSlots();
      elements.agentMcpRefreshBtn.removeEventListener("click", onRefreshClick);
      elements.agentMcpImportJsonBtn.removeEventListener("click", onImportJsonClick);
      elements.agentMcpAddBtn.removeEventListener("click", onAddClick);
    }
  };
}
