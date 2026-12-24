import { beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_BRIDGE_TOKEN_STORAGE_KEY } from "../../apps/extension/src/agent-bridge/auth.js";
import type { AgentBridgeHostClient } from "../../apps/extension/src/agent-bridge/host-client.js";
import {
  MCP_SECRET_MASK,
  type McpConfigSnapshot,
  type McpServerToggleResult
} from "../../apps/extension/src/agent-bridge/host-protocol.js";
import { CHAT_MCP_PREFS_STORAGE_KEY } from "../../apps/extension/src/chat/mcp-prefs.js";
import { createChatMcpMenu, ENABLE_AGENT_BRIDGE_STORAGE_KEY } from "../../apps/extension/src/reader/chat/mcp-menu.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { bindAgentMcpSettings, type AgentMcpSettingsElements } from "../../apps/extension/src/ui/agent-mcp-settings.js";

function createMemoryStorage(): {
  storage: StorageArea;
  data: Record<string, unknown>;
  setSpy: ReturnType<typeof vi.fn>;
} {
  const data: Record<string, unknown> = {};
  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(data, items);
  });
  const storage: StorageArea = {
    get: vi.fn(async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      keys.forEach((key) => {
        if (key in data) {
          out[key] = data[key];
        }
      });
      return out;
    }),
    set: setSpy,
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((key) => delete data[key]);
    })
  };
  return { storage, data, setSpy };
}

function makeSnapshot(overrides: Partial<McpConfigSnapshot> = {}): McpConfigSnapshot {
  return {
    path: "/home/user/.biliscript/mcp-servers.json",
    exists: true,
    secretMask: MCP_SECRET_MASK,
    servers: [
      {
        name: "obsidian",
        transport: "stdio",
        enabled: true,
        command: "npx",
        args: ["-y", "obsidian-mcp"],
        env: { OBSIDIAN_API_KEY: MCP_SECRET_MASK },
        maskedEnvKeys: ["OBSIDIAN_API_KEY"],
        maskedHeaderKeys: []
      }
    ],
    mcpServers: {
      obsidian: {
        command: "npx",
        args: ["-y", "obsidian-mcp"],
        env: { OBSIDIAN_API_KEY: MCP_SECRET_MASK },
        enabled: true
      }
    },
    statuses: [
      {
        name: "obsidian",
        transport: "stdio",
        enabled: true,
        status: "connected" as const,
        toolCount: 4
      }
    ],
    ...overrides
  };
}

function mountSettingsDom(): AgentMcpSettingsElements {
  document.body.innerHTML = `
    <section id="agentMcpSection">
      <button id="agentMcpRefreshBtn" type="button">刷新</button>
      <button id="agentMcpImportJsonBtn" type="button">JSON 导入</button>
      <button id="agentMcpAddBtn" type="button">添加服务</button>
      <div id="agentMcpOfflineHint"></div>
      <div id="agentMcpEmpty" hidden></div>
      <div id="agentMcpList"></div>
      <div id="agentMcpEditorHost" hidden></div>
    </section>
  `;
  return {
    agentMcpSection: document.getElementById("agentMcpSection")!,
    agentMcpRefreshBtn: document.getElementById("agentMcpRefreshBtn") as HTMLButtonElement,
    agentMcpImportJsonBtn: document.getElementById("agentMcpImportJsonBtn") as HTMLButtonElement,
    agentMcpAddBtn: document.getElementById("agentMcpAddBtn") as HTMLButtonElement,
    agentMcpOfflineHint: document.getElementById("agentMcpOfflineHint")!,
    agentMcpEmpty: document.getElementById("agentMcpEmpty")!,
    agentMcpList: document.getElementById("agentMcpList")!,
    agentMcpEditorHost: document.getElementById("agentMcpEditorHost")!
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

describe("外部 MCP 设置管理面板与对话输入栏弹层", () => {
  const syncSetSpy = vi.fn(async () => {});

  beforeEach(() => {
    document.body.innerHTML = "";
    syncSetSpy.mockClear();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        sync: { set: syncSetSpy, get: vi.fn(async () => ({})) },
        local: { set: vi.fn(async () => {}), get: vi.fn(async () => ({})) }
      }
    };
  });

  it("设置页展示脱敏配置、支持启停/工具展开/JSON 导入，且严禁向 chrome.storage.sync 写凭据", async () => {
    const els = mountSettingsDom();
    const { storage, data } = createMemoryStorage();
    const initial = makeSnapshot();
    const toggled = makeSnapshot({
      servers: [{ ...initial.servers[0]!, enabled: false }],
      statuses: [{ ...initial.statuses[0]!, enabled: false, status: "disabled", toolCount: 0 }]
    });
    const imported = makeSnapshot({
      servers: [
        initial.servers[0]!,
        {
          name: "notion",
          transport: "http",
          enabled: true,
          url: "http://127.0.0.1:4100/mcp",
          headers: { Authorization: MCP_SECRET_MASK },
          maskedEnvKeys: [],
          maskedHeaderKeys: ["Authorization"]
        }
      ],
      statuses: [
        initial.statuses[0]!,
        { name: "notion", transport: "http", enabled: true, status: "idle", toolCount: 0 }
      ]
    });

    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => initial),
      importMcpConfig: vi.fn(async () => imported),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(async () => ({ ...toggled, server: toggled.servers[0]! })),
      checkMcpHealth: vi.fn(async () => ({
        servers: [
          {
            name: "obsidian",
            transport: "stdio",
            enabled: true,
            healthy: true,
            status: "connected" as const,
            toolCount: 2
          }
        ]
      })),
      listMcpTools: vi.fn(async () => ({
        tools: [
          {
            serverName: "obsidian",
            toolName: "read_note",
            qualifiedName: "mcp__obsidian__read_note",
            description: "读取笔记",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true }
          },
          {
            serverName: "obsidian",
            toolName: "write_note",
            qualifiedName: "mcp__obsidian__write_note",
            description: "写入笔记",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: false }
          }
        ],
        servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 2 }]
      })),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const statuses: string[] = [];
    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: storage,
      onStatus: (text) => statuses.push(text)
    });

    expect(els.agentMcpOfflineHint.hidden).toBe(false);
    expect(els.agentMcpImportJsonBtn.disabled).toBe(true);

    controller.setBridgeConnected(true);
    await flushMicrotasks();

    expect(els.agentMcpOfflineHint.hidden).toBe(true);
    expect(els.agentMcpList.textContent).toContain("obsidian");
    expect(els.agentMcpList.textContent).toContain("已连接 · 4 个工具");

    const expandBtn = els.agentMcpList.querySelector<HTMLButtonElement>('[data-mcp-action="expand"]')!;
    expandBtn.click();
    await flushMicrotasks();

    expect(els.agentMcpList.textContent).toContain("read_note");
    expect(els.agentMcpList.textContent).toContain("只读");
    expect(els.agentMcpList.textContent).toContain("write_note");
    expect(els.agentMcpList.textContent).toContain("需审批");

    els.agentMcpImportJsonBtn.click();
    const jsonTextarea = els.agentMcpEditorHost.querySelector<HTMLTextAreaElement>(".biliscript-agent-mcp-json-input")!;
    expect(jsonTextarea.value).toContain(MCP_SECRET_MASK);
    jsonTextarea.value = JSON.stringify({
      mcpServers: {
        notion: { type: "http", url: "http://127.0.0.1:4100/mcp", headers: { Authorization: "Bearer secret_live_123456" } }
      }
    });
    jsonTextarea.dispatchEvent(new Event("input"));
    els.agentMcpEditorHost.querySelector<HTMLButtonElement>('[data-mcp-action="save-json"]')!.click();
    await flushMicrotasks();

    expect(hostClient.importMcpConfig).toHaveBeenCalledTimes(1);
    expect(els.agentMcpList.textContent).toContain("notion");

    const toggleInput = els.agentMcpList.querySelector<HTMLInputElement>('[data-mcp-action="toggle"]')!;
    toggleInput.checked = false;
    toggleInput.dispatchEvent(new Event("change"));
    await flushMicrotasks();

    expect(hostClient.toggleMcpServer).toHaveBeenCalledWith("obsidian", false);
    expect(syncSetSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(data[CHAT_MCP_PREFS_STORAGE_KEY])).not.toContain("secret_live_123456");
    expect((data[CHAT_MCP_PREFS_STORAGE_KEY] as { configRevision: number }).configRevision).toBe(2);
    expect(statuses.length).toBeGreaterThan(0);

    controller.dispose();
  });

  it("MCP 编辑器中的传输协议与 JSON 导入模式均使用自定义下拉而非原生 select", async () => {
    const { storage } = createMemoryStorage();
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => makeSnapshot({ servers: [], statuses: [] })),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(async () => ({ tools: [], servers: [] })),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const resolveEditors = async (
      open: (els: AgentMcpSettingsElements, controller: ReturnType<typeof bindAgentMcpSettings>) => void
    ) => {
      document.body.innerHTML = "";
      const els = mountSettingsDom();
      const controller = bindAgentMcpSettings(els, {
        hostClient,
        localStorage: storage,
        onStatus: () => {}
      });
      controller.setBridgeConnected(true);
      await flushMicrotasks();
      open(els, controller);
      for (const select of els.agentMcpEditorHost.querySelectorAll<HTMLSelectElement>("select")) {
        const wrapper = select.closest<HTMLElement>(".custom-select-wrapper");
        expect(wrapper, `MCP 编辑器仍有未接管的原生 select（${select.className}）`).not.toBeNull();
        expect(select.dataset.customSelectInitialized).toBe("1");
        expect(select.style.display).toBe("none");
        expect(wrapper!.querySelector(".custom-select-trigger")).not.toBeNull();
      }
      controller.dispose();
    };

    await resolveEditors((els) => {
      els.agentMcpAddBtn.click();
      const selects = els.agentMcpEditorHost.querySelectorAll<HTMLSelectElement>("select");
      expect(selects).toHaveLength(1);
      const wrapper = selects[0]!.closest<HTMLElement>(".custom-select-wrapper")!;
      const trigger = wrapper.querySelector<HTMLButtonElement>(".custom-select-trigger")!;
      expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("stdio 本地进程");
      trigger.click();
      wrapper.querySelector<HTMLElement>('.custom-select-option[data-value="http"]')!.click();
      expect(selects[0]!.value).toBe("http");
      expect(
        els.agentMcpEditorHost
          .querySelector<HTMLSelectElement>(".biliscript-agent-mcp-transport-select")!
          .closest<HTMLElement>(".custom-select-wrapper")!
          .querySelector(".custom-select-value")?.textContent
      ).toBe("Streamable HTTP");
    });

    await resolveEditors((els) => {
      els.agentMcpImportJsonBtn.click();
      const selects = els.agentMcpEditorHost.querySelectorAll<HTMLSelectElement>("select");
      expect(selects).toHaveLength(1);
      const wrapper = selects[0]!.closest<HTMLElement>(".custom-select-wrapper")!;
      const trigger = wrapper.querySelector<HTMLButtonElement>(".custom-select-trigger")!;
      expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("覆盖保存");
      trigger.click();
      wrapper.querySelector<HTMLElement>('.custom-select-option[data-value="merge"]')!.click();
      expect(selects[0]!.value).toBe("merge");
      expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("合并导入");
    });
  });

  it("对话输入栏 MCP 弹层展示离线引导、服务勾选、工具数与超 12 工具网关提示", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { storage, data } = createMemoryStorage();
    const onOpenSettings = vi.fn();
    const onRequestCloseMenu = vi.fn();
    let currentServers: McpConfigSnapshot["servers"] = [
      {
        name: "obsidian",
        transport: "stdio",
        enabled: true,
        command: "npx",
        args: [],
        maskedEnvKeys: [],
        maskedHeaderKeys: []
      },
      {
        name: "github",
        transport: "http",
        enabled: true,
        url: "http://127.0.0.1:4200/mcp",
        maskedEnvKeys: [],
        maskedHeaderKeys: []
      }
    ];
    let connected = false;
    const validToken = "a".repeat(64);

    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () =>
        makeSnapshot({
          servers: currentServers,
          statuses: currentServers.map((s) => ({
            name: s.name,
            transport: s.transport,
            enabled: s.enabled,
            status: "connected" as const,
            toolCount: s.name === "obsidian" ? 5 : 10
          }))
        })
      ),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(async () => ({
        tools: [],
        servers: [
          { name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 5 },
          { name: "github", transport: "http", status: "connected" as const, toolCount: 10 }
        ]
      })),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const { storage: syncStorage, data: syncData } = createMemoryStorage();
    syncData[ENABLE_AGENT_BRIDGE_STORAGE_KEY] = true;
    const menu = createChatMcpMenu({
      container,
      storage,
      syncStorage,
      hostClient,
      checkBridgeStatus: async () => connected,
      onOpenSettings,
      onRequestCloseMenu
    });

    await menu.reloadPrefs();
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe("");
    expect(menu.getSelection()).toBeNull();

    data[AGENT_BRIDGE_TOKEN_STORAGE_KEY] = validToken;
    await menu.reloadPrefs();
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe("");

    connected = true;
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(false);
    expect(container.textContent).toContain("obsidian");
    expect(container.textContent).toContain("github");
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toMatchObject({
      everConfiguredExternalMcp: true
    });

    container.querySelector<HTMLButtonElement>('[data-mcp-menu-action="toggle-master"]')!.click();
    await flushMicrotasks();

    expect(menu.getSelection()).toEqual({
      enabled: true,
      serverNames: ["github", "obsidian"],
      revision: 0
    });
    expect(container.querySelector(".chat-mcp-summary-badge")?.textContent).toContain("15 工具");
    expect(container.querySelector(".chat-mcp-summary-badge")?.textContent).toContain("网关");

    const githubCheckbox = container.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="github"] .chat-mcp-server-checkbox'
    )!;
    githubCheckbox.checked = false;
    githubCheckbox.dispatchEvent(new Event("change"));
    await flushMicrotasks();

    expect(menu.getSelection()).toEqual({
      enabled: true,
      serverNames: ["obsidian"],
      revision: 0
    });
    expect(container.querySelector(".chat-mcp-summary-badge")?.textContent).toContain("5 工具");
    expect(container.querySelector(".chat-mcp-summary-badge")?.textContent).not.toContain("网关");
    expect(syncSetSpy).not.toHaveBeenCalled();
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toEqual({
      enabled: true,
      selectedServers: ["obsidian"],
      configRevision: 0,
      everConfiguredExternalMcp: true
    });

    connected = false;
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(false);
    expect(container.textContent).toContain("外部 MCP（未连接）");
    expect(menu.getSelection()).toBeNull();
    container.querySelector<HTMLButtonElement>('[data-mcp-menu-action="open-settings"]')!.click();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    connected = true;
    currentServers = [];
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe("");
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toMatchObject({
      enabled: false,
      everConfiguredExternalMcp: false
    });
    expect(onRequestCloseMenu).toHaveBeenCalledTimes(1);

    currentServers = [
      {
        name: "obsidian",
        transport: "stdio",
        enabled: true,
        command: "npx",
        args: [],
        maskedEnvKeys: [],
        maskedHeaderKeys: []
      }
    ];
    await menu.refresh({ discoverTools: true });
    expect(container.hidden).toBe(false);
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toMatchObject({
      everConfiguredExternalMcp: true
    });

    delete data[AGENT_BRIDGE_TOKEN_STORAGE_KEY];
    menu.applyStorageChanges({
      [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: { oldValue: validToken, newValue: undefined }
    });
    await flushMicrotasks();
    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe("");
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toMatchObject({
      enabled: false,
      everConfiguredExternalMcp: false
    });
    expect(onRequestCloseMenu).toHaveBeenCalledTimes(2);

    menu.dispose();
  });

  it("设置面板单行乐观启停无反向闪跳、行级防重入且不锁死其他服务操作", async () => {
    const els = mountSettingsDom();
    const { storage } = createMemoryStorage();
    const obsidianServer = {
      name: "obsidian",
      transport: "stdio" as const,
      enabled: true,
      command: "npx",
      args: ["-y", "obsidian-mcp"],
      maskedEnvKeys: [],
      maskedHeaderKeys: []
    };
    const githubServer = {
      name: "github",
      transport: "http" as const,
      enabled: false,
      url: "http://127.0.0.1:4200/mcp",
      maskedEnvKeys: [],
      maskedHeaderKeys: []
    };
    const initial = makeSnapshot({
      servers: [obsidianServer, githubServer],
      statuses: [
        { name: "obsidian", transport: "stdio", enabled: true, status: "connected", toolCount: 4 },
        { name: "github", transport: "http", enabled: false, status: "disabled", toolCount: 0 }
      ]
    });

    const deferredByName = new Map<
      string,
      {
        resolve: (value: McpServerToggleResult) => void;
        reject: (reason?: unknown) => void;
      }
    >();
    const toggleMcpServer = vi.fn(
      (name: string) =>
        new Promise<McpServerToggleResult>((resolve, reject) => {
          deferredByName.set(name, { resolve, reject });
        })
    );

    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => initial),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer,
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const statuses: Array<{ text: string; isError: boolean | undefined }> = [];
    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: storage,
      onStatus: (text, isError) => statuses.push({ text, isError })
    });

    controller.setBridgeConnected(true);
    await flushMicrotasks();

    const obsidianToggle = els.agentMcpList.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="obsidian"] [data-mcp-action="toggle"]'
    )!;
    const githubToggle = els.agentMcpList.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="github"] [data-mcp-action="toggle"]'
    )!;

    const checkedDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked")!;
    const obsidianCheckedWrites: boolean[] = [];
    Object.defineProperty(obsidianToggle, "checked", {
      configurable: true,
      get() {
        return checkedDescriptor.get!.call(this);
      },
      set(value: boolean) {
        obsidianCheckedWrites.push(Boolean(value));
        checkedDescriptor.set!.call(this, value);
      }
    });

    obsidianToggle.checked = false;
    obsidianToggle.dispatchEvent(new Event("change"));

    expect(obsidianToggle.checked).toBe(false);
    expect(obsidianToggle.disabled).toBe(true);
    expect(obsidianCheckedWrites.every((val) => val === false)).toBe(true);
    expect(toggleMcpServer).toHaveBeenCalledTimes(1);
    expect(toggleMcpServer).toHaveBeenCalledWith("obsidian", false);

    obsidianToggle.dispatchEvent(new Event("change"));
    expect(toggleMcpServer).toHaveBeenCalledTimes(1);

    expect(githubToggle.disabled).toBe(false);
    expect(els.agentMcpRefreshBtn.disabled).toBe(false);
    githubToggle.checked = true;
    githubToggle.dispatchEvent(new Event("change"));

    expect(githubToggle.checked).toBe(true);
    expect(githubToggle.disabled).toBe(true);
    expect(toggleMcpServer).toHaveBeenCalledTimes(2);
    expect(toggleMcpServer).toHaveBeenLastCalledWith("github", true);

    const afterObsidian = makeSnapshot({
      servers: [{ ...obsidianServer, enabled: false }, githubServer],
      statuses: [
        { name: "obsidian", transport: "stdio", enabled: false, status: "disabled", toolCount: 0 },
        { name: "github", transport: "http", enabled: false, status: "disabled", toolCount: 0 }
      ]
    });
    deferredByName.get("obsidian")!.resolve({ ...afterObsidian, server: afterObsidian.servers[0]! });
    await flushMicrotasks();

    expect(obsidianToggle.checked).toBe(false);
    expect(obsidianToggle.disabled).toBe(false);
    expect(obsidianCheckedWrites.every((val) => val === false)).toBe(true);
    expect(githubToggle.checked).toBe(true);
    expect(githubToggle.disabled).toBe(true);

    const afterGithub = makeSnapshot({
      servers: [{ ...obsidianServer, enabled: false }, { ...githubServer, enabled: true }],
      statuses: [
        { name: "obsidian", transport: "stdio", enabled: false, status: "disabled", toolCount: 0 },
        { name: "github", transport: "http", enabled: true, status: "connected", toolCount: 3 }
      ]
    });
    deferredByName.get("github")!.resolve({ ...afterGithub, server: afterGithub.servers[1]! });
    await flushMicrotasks();

    expect(githubToggle.checked).toBe(true);
    expect(githubToggle.disabled).toBe(false);
    expect(statuses).toContainEqual({ text: "已停用 MCP 服务 obsidian", isError: undefined });
    expect(statuses).toContainEqual({ text: "已启用 MCP 服务 github", isError: undefined });

    controller.dispose();
  });

  it.each([
    ["业务报错", "MCP 服务启动失败：命令不存在"],
    ["连接断开", "本地 Agent 连接已断开"],
    ["请求超时", "请求超时"]
  ])("设置面板单行启停遇到%s时精准回退该行开关并展示错误横幅", async (_label, errorMessage) => {
    const els = mountSettingsDom();
    const { storage } = createMemoryStorage();
    const initial = makeSnapshot({
      servers: [
        {
          name: "obsidian",
          transport: "stdio",
          enabled: true,
          command: "npx",
          args: [],
          maskedEnvKeys: [],
          maskedHeaderKeys: []
        },
        {
          name: "github",
          transport: "http",
          enabled: false,
          url: "http://127.0.0.1:4200/mcp",
          maskedEnvKeys: [],
          maskedHeaderKeys: []
        }
      ],
      statuses: [
        { name: "obsidian", transport: "stdio", enabled: true, status: "connected", toolCount: 4 },
        { name: "github", transport: "http", enabled: false, status: "disabled", toolCount: 0 }
      ]
    });

    let rejectToggle: ((reason?: unknown) => void) | null = null;
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => initial),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(
        () =>
          new Promise<McpServerToggleResult>((_resolve, reject) => {
            rejectToggle = reject;
          })
      ),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const statuses: Array<{ text: string; isError: boolean | undefined }> = [];
    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: storage,
      onStatus: (text, isError) => statuses.push({ text, isError })
    });

    controller.setBridgeConnected(true);
    await flushMicrotasks();

    const obsidianToggle = els.agentMcpList.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="obsidian"] [data-mcp-action="toggle"]'
    )!;
    const githubToggle = els.agentMcpList.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="github"] [data-mcp-action="toggle"]'
    )!;

    obsidianToggle.checked = false;
    obsidianToggle.dispatchEvent(new Event("change"));
    expect(obsidianToggle.checked).toBe(false);
    expect(obsidianToggle.disabled).toBe(true);
    expect(githubToggle.disabled).toBe(false);

    rejectToggle!(new Error(errorMessage));
    await flushMicrotasks();

    expect(obsidianToggle.checked).toBe(true);
    expect(obsidianToggle.disabled).toBe(false);
    expect(githubToggle.checked).toBe(false);
    expect(statuses).toContainEqual({ text: errorMessage, isError: true });

    controller.dispose();
  });

  it("对话输入栏外部 MCP 工具菜单在本地存储写入失败时回退内存与勾选态并给出非阻塞提示", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { storage, setSpy } = createMemoryStorage();
    const onNotice = vi.fn();

    const listMcpTools = vi.fn(async () => ({
      tools: [],
      servers: [
        { name: "obsidian", transport: "stdio" as const, status: "connected" as const, toolCount: 5 },
        { name: "github", transport: "http" as const, status: "connected" as const, toolCount: 3 }
      ]
    }));

    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () =>
        makeSnapshot({
          servers: [
            {
              name: "obsidian",
              transport: "stdio",
              enabled: true,
              command: "npx",
              args: [],
              maskedEnvKeys: [],
              maskedHeaderKeys: []
            },
            {
              name: "github",
              transport: "http",
              enabled: true,
              url: "http://127.0.0.1:4200/mcp",
              maskedEnvKeys: [],
              maskedHeaderKeys: []
            }
          ],
          statuses: [
            { name: "obsidian", transport: "stdio", enabled: true, status: "connected" as const, toolCount: 5 },
            { name: "github", transport: "http", enabled: true, status: "connected" as const, toolCount: 3 }
          ]
        })
      ),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools,
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const { storage: syncStorage, data: syncData } = createMemoryStorage();
    syncData[ENABLE_AGENT_BRIDGE_STORAGE_KEY] = true;
    const menu = createChatMcpMenu({
      container,
      storage,
      syncStorage,
      hostClient,
      checkBridgeStatus: async () => true,
      onOpenSettings: vi.fn(),
      onNotice
    });

    await menu.reloadPrefs();
    await menu.refresh({ discoverTools: false });
    listMcpTools.mockClear();

    setSpy.mockRejectedValueOnce(new Error("QuotaExceededError"));
    container.querySelector<HTMLButtonElement>('[data-mcp-menu-action="toggle-master"]')!.click();
    await flushMicrotasks();

    expect(menu.getPrefs().enabled).toBe(false);
    expect(menu.getSelection()).toBeNull();
    const masterBtn = container.querySelector<HTMLButtonElement>('[data-mcp-menu-action="toggle-master"]')!;
    expect(masterBtn.getAttribute("aria-pressed")).toBe("false");
    expect(masterBtn.classList.contains("is-active")).toBe(false);
    expect(container.querySelector(".chat-mcp-summary-badge")?.textContent).toBe("已关");
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenLastCalledWith(expect.stringContaining("QuotaExceededError"), 4000);
    expect(listMcpTools).not.toHaveBeenCalled();

    container.querySelector<HTMLButtonElement>('[data-mcp-menu-action="toggle-master"]')!.click();
    await flushMicrotasks();
    expect(menu.getSelection()?.serverNames).toEqual(["github", "obsidian"]);

    setSpy.mockRejectedValueOnce(new Error("Storage write failed"));
    const githubCheckbox = container.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="github"] .chat-mcp-server-checkbox'
    )!;
    githubCheckbox.checked = false;
    githubCheckbox.dispatchEvent(new Event("change"));
    await flushMicrotasks();

    expect(menu.getPrefs().enabled).toBe(true);
    expect(menu.getPrefs().selectedServers).toBeNull();
    expect(menu.getSelection()?.serverNames).toEqual(["github", "obsidian"]);
    const restoredCheckbox = container.querySelector<HTMLInputElement>(
      '[data-mcp-server-name="github"] .chat-mcp-server-checkbox'
    )!;
    expect(restoredCheckbox.checked).toBe(true);
    expect(onNotice).toHaveBeenCalledTimes(2);
    expect(onNotice).toHaveBeenLastCalledWith(expect.stringContaining("Storage write failed"), 4000);

    menu.dispose();
  });

  it("enableAgentBridge 关闭态停用菜单并返回空选区、保留本地勾选偏好、不请求列举，重新开启后自动恢复", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { storage, data, setSpy } = createMemoryStorage();
    const { storage: syncStorage, data: syncData } = createMemoryStorage();
    const validToken = "b".repeat(64);
    data[AGENT_BRIDGE_TOKEN_STORAGE_KEY] = validToken;
    data[CHAT_MCP_PREFS_STORAGE_KEY] = {
      enabled: true,
      selectedServers: ["obsidian"],
      configRevision: 2,
      everConfiguredExternalMcp: true
    };
    syncData[ENABLE_AGENT_BRIDGE_STORAGE_KEY] = false;

    const checkBridgeStatus = vi.fn(async () => true);
    const getMcpConfig = vi.fn(async () => makeSnapshot());
    const listMcpTools = vi.fn(async () => ({
      tools: [],
      servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 4 }]
    }));
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig,
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools,
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const menu = createChatMcpMenu({
      container,
      storage,
      syncStorage,
      hostClient,
      checkBridgeStatus,
      onOpenSettings: vi.fn()
    });

    await menu.reloadPrefs();
    expect(container.hidden).toBe(true);
    expect(menu.getSelection()).toBeNull();
    expect(setSpy).not.toHaveBeenCalled();
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toEqual({
      enabled: true,
      selectedServers: ["obsidian"],
      configRevision: 2,
      everConfiguredExternalMcp: true
    });

    await menu.refresh({ discoverTools: true });
    expect(checkBridgeStatus).not.toHaveBeenCalled();
    expect(getMcpConfig).not.toHaveBeenCalled();
    expect(listMcpTools).not.toHaveBeenCalled();
    expect(container.hidden).toBe(true);
    expect(menu.getSelection()).toBeNull();

    syncData[ENABLE_AGENT_BRIDGE_STORAGE_KEY] = true;
    menu.applyStorageChanges({
      [ENABLE_AGENT_BRIDGE_STORAGE_KEY]: { oldValue: false, newValue: true }
    });
    await flushMicrotasks();

    expect(checkBridgeStatus).toHaveBeenCalledTimes(1);
    expect(getMcpConfig).toHaveBeenCalledTimes(1);
    expect(listMcpTools).toHaveBeenCalledTimes(1);
    expect(container.hidden).toBe(false);
    expect(menu.getSelection()).toEqual({
      enabled: true,
      serverNames: ["obsidian"],
      revision: 2
    });

    syncData[ENABLE_AGENT_BRIDGE_STORAGE_KEY] = false;
    menu.applyStorageChanges({
      [ENABLE_AGENT_BRIDGE_STORAGE_KEY]: { oldValue: true, newValue: false }
    });
    await flushMicrotasks();

    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe("");
    expect(menu.getSelection()).toBeNull();
    expect(data[CHAT_MCP_PREFS_STORAGE_KEY]).toEqual({
      enabled: true,
      selectedServers: ["obsidian"],
      configRevision: 2,
      everConfiguredExternalMcp: true
    });

    menu.dispose();
  });

  it("删除外部 MCP 服务前弹出危险二次确认，取消不删除、确认才调用 deleteMcpServer", async () => {
    const els = mountSettingsDom();
    const { storage } = createMemoryStorage();
    const initial = makeSnapshot();
    const afterDelete = makeSnapshot({ servers: [], mcpServers: {}, statuses: [] });
    const deleteMcpServer = vi.fn(async (name: string) => ({ ...afterDelete, deleted: true, name }));
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => initial),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer,
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: storage,
      onStatus: () => {}
    });
    controller.setBridgeConnected(true);
    await flushMicrotasks();

    const deleteBtn = els.agentMcpList.querySelector<HTMLButtonElement>('[data-mcp-action="delete"]')!;
    deleteBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("obsidian");
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("宿主机配置");

    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await flushMicrotasks();
    expect(deleteMcpServer).not.toHaveBeenCalled();
    expect(els.agentMcpList.textContent).toContain("obsidian");

    deleteBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
    await vi.waitFor(() => {
      expect(deleteMcpServer).toHaveBeenCalledWith("obsidian");
    });

    controller.dispose();
  });

  it("MCP 表单与 JSON 编辑器脏态按 Esc 弹出未保存确认，无改动按 Esc 直接关闭", async () => {
    const els = mountSettingsDom();
    const { storage } = createMemoryStorage();
    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => makeSnapshot({ servers: [], mcpServers: {}, statuses: [] })),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const controller = bindAgentMcpSettings(els, {
      hostClient,
      localStorage: storage,
      onStatus: () => {}
    });
    controller.setBridgeConnected(true);
    await flushMicrotasks();

    els.agentMcpAddBtn.click();
    expect(controller.hasUnsavedChanges()).toBe(false);
    els.agentMcpEditorHost.firstElementChild!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    expect(els.agentMcpEditorHost.hidden).toBe(true);

    els.agentMcpAddBtn.click();
    const nameInput = els.agentMcpEditorHost.querySelector<HTMLInputElement>(".biliscript-agent-mcp-name-input")!;
    nameInput.value = "draft-mcp";
    nameInput.dispatchEvent(new Event("input"));
    expect(controller.hasUnsavedChanges()).toBe(true);

    els.agentMcpEditorHost.firstElementChild!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await flushMicrotasks();
    expect(els.agentMcpEditorHost.hidden).toBe(false);
    expect(controller.hasUnsavedChanges()).toBe(true);

    els.agentMcpEditorHost.firstElementChild!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
    await vi.waitFor(() => {
      expect(els.agentMcpEditorHost.hidden).toBe(true);
    });
    expect(controller.hasUnsavedChanges()).toBe(false);

    controller.dispose();
  });
});
