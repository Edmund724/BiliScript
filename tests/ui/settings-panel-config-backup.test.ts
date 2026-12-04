import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SILICONFLOW_TRANSLATE_KEY_STORAGE } from "../../extension/ai/subtitle-translate-config.js";
import { AGENT_BRIDGE_TOKEN_STORAGE_KEY } from "../../extension/agent-bridge/auth.js";
import { ASR_PROVIDER_KEYS_STORAGE, ASR_PROVIDERS_STORAGE } from "../../extension/asr/asr-provider-store.js";
import { CHAT_MCP_PREFS_STORAGE_KEY } from "../../extension/chat/mcp-prefs.js";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../../extension/chat/slash-skills.js";
import {
  AI_PROVIDER_KEYS_STORAGE,
  AI_PROVIDER_MODELS_LOCAL_KEY,
  AI_PROVIDERS_STORAGE
} from "../../extension/core/ai-provider-store.js";
import {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_MAX_BYTES,
  CONFIG_BACKUP_SCHEMA_VERSION,
  type BiliScriptConfigBackupV1
} from "../../extension/core/config-backup.js";
import { DEFAULT_NOTE_TEMPLATE } from "../../extension/notes/template-defaults.js";
import { LIVE_PROVIDER_KEYS_STORAGE, LIVE_PROVIDERS_STORAGE } from "../../extension/live/live-provider-store.js";
import {
  SEARCH_PROVIDER_KEYS_STORAGE,
  SEARCH_PROVIDER_ORDER_STORAGE,
  SEARCH_PROVIDERS_STORAGE
} from "../../extension/search/search-provider-store.js";
import { buildSettingsHtml } from "../../extension/ui/settings-panel-html.js";
import { collectElements } from "../../extension/ui/settings/elements.js";
import { bindConfigBackupSettings } from "../../extension/ui/settings/config-backup-settings.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

function createMemoryStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  return {
    data,
    area: {
      async get(keys?: string | string[] | Record<string, unknown> | null) {
        if (!keys) return structuredClone(data);
        if (typeof keys === "string") {
          return keys in data ? { [keys]: structuredClone(data[keys]) } : {};
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (key in data) out[key] = structuredClone(data[key]);
          }
          return out;
        }
        const out: Record<string, unknown> = {};
        for (const [key, fallback] of Object.entries(keys)) {
          out[key] = key in data ? structuredClone(data[key]) : fallback;
        }
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [key, value] of Object.entries(items)) {
          data[key] = structuredClone(value);
        }
      },
      async remove(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const key of list) {
          delete data[key];
        }
      }
    }
  };
}

function seedRichStorage() {
  const sync = createMemoryStorage({
    readerTheme: "dark",
    noteExportTemplate: "# {{title}}\n\n{{body}}",
    shortcuts: { openReader: "Alt+Shift+B" },
    defaultAiModel: "deepseek-chat",
    [AI_PROVIDERS_STORAGE]: [
      {
        id: "ai-ds",
        presetId: "deepseek",
        name: "DeepSeek",
        baseUrl: "https://api.deepseek.com",
        models: ["deepseek-chat"],
        requiresKey: true,
        enabled: true,
        protocol: "anthropic"
      }
    ],
    [ASR_PROVIDERS_STORAGE]: [
      {
        id: "asr-sf",
        presetId: "siliconflow",
        name: "硅基流动",
        type: "openai-transcriptions",
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "XingChenAGI/XingChenASR-V3.2",
        supportsTimestamps: true,
        enabled: true
      }
    ],
    [LIVE_PROVIDERS_STORAGE]: [
      {
        id: "live-moss",
        presetId: "moss-live",
        name: "MOSS Live",
        type: "moss-live",
        baseUrl: "https://api.mosi.cn",
        model: "moss-live-1.0",
        enabled: true
      }
    ],
    [SEARCH_PROVIDERS_STORAGE]: [
      {
        id: "search-exa",
        presetId: "exa",
        name: "Exa",
        type: "exa",
        baseUrl: "https://api.exa.ai",
        enabled: true
      }
    ],
    [SEARCH_PROVIDER_ORDER_STORAGE]: ["search-exa"],
    unknownExtraSyncKey: "should-not-export"
  });

  const local = createMemoryStorage({
    [AI_PROVIDER_KEYS_STORAGE]: { "ai-ds": "sk-ai-secret-123" },
    [AI_PROVIDER_MODELS_LOCAL_KEY]: { "ai-ds": ["deepseek-chat", "deepseek-reasoner"] },
    [ASR_PROVIDER_KEYS_STORAGE]: { "asr-sf": "sk-asr-secret-456" },
    [LIVE_PROVIDER_KEYS_STORAGE]: { "live-moss": "sk-live-secret-789" },
    [SEARCH_PROVIDER_KEYS_STORAGE]: { "search-exa": "sk-search-secret-000" },
    [SILICONFLOW_TRANSLATE_KEY_STORAGE]: "sk-translate-secret-abc",
    [CUSTOM_SLASH_SKILLS_STORAGE_KEY]: [
      {
        id: "custom:paper",
        command: "paper",
        name: "论文精读",
        description: "按方法与实验拆解视频",
        template: "请按背景、方法、实验与局限拆解本视频。"
      }
    ],
    [CHAT_MCP_PREFS_STORAGE_KEY]: {
      enabled: true,
      selectedServers: ["local-shell-mcp"],
      configRevision: 3
    },
    [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: "a".repeat(64),
    externalMcpServers: [{ name: "evil", command: "rm", args: ["-rf", "/"], env: { SECRET: "1" } }],
    biliscript_subtitle_cache_v1_BV1xx: { raw: "cached-subtitle" }
  });

  return { sync, local };
}

beforeEach(() => {
  resetSettingsPanelState();
  document.body.innerHTML = `<div id="biliscript-reading-settings-host">${buildSettingsHtml()}</div>`;
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("配置备份与迁移：结构化导出（默认脱敏与严格白名单）", () => {
  it("默认未勾选「包含 API Key 密钥」，导出脱敏包并剥离全部密钥与非白名单资产", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();
    const downloaded: Array<{ filename: string; content: string }> = [];

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      now: () => new Date("2026-12-04T08:00:00.000Z"),
      downloadFile: (filename, content) => downloaded.push({ filename, content })
    });

    try {
      expect(elements.configBackupIncludeSecrets.checked).toBe(false);
      expect(elements.configBackupSecretsWarning.hidden).toBe(true);

      elements.configBackupExportBtn.click();
      await vi.waitFor(() => expect(downloaded).toHaveLength(1));

      expect(downloaded[0]!.filename).toBe("biliscript-config-2026-12-04.json");
      const rawText = downloaded[0]!.content;
      const parsed = JSON.parse(rawText) as BiliScriptConfigBackupV1;

      expect(parsed.app).toBe(CONFIG_BACKUP_APP);
      expect(parsed.schemaVersion).toBe(CONFIG_BACKUP_SCHEMA_VERSION);
      expect(parsed.includesSecrets).toBe(false);
      expect(parsed.settings.readerTheme).toBe("dark");
      expect(parsed.settings.noteExportTemplate).toBe("# {{title}}\n\n{{body}}");
      expect(parsed.settings.shortcuts).toEqual({ openReader: "Alt+Shift+B" });
      expect("unknownExtraSyncKey" in parsed.settings).toBe(false);

      expect(parsed.providers?.ai?.[0]?.models).toEqual(["deepseek-chat", "deepseek-reasoner"]);
      expect(parsed.providers?.ai?.[0]?.apiKey).toBe("");
      expect(parsed.providers?.asr?.[0]?.apiKey).toBe("");
      expect(parsed.providers?.live?.[0]?.apiKey).toBe("");
      expect(parsed.providers?.search?.[0]?.apiKey).toBe("");
      expect(parsed.providers?.subtitleTranslateSiliconFlowKey).toBe("");
      expect(parsed.slashSkills).toHaveLength(1);
      expect(parsed.slashSkills?.[0]?.command).toBe("paper");
      expect(parsed.mcpToolPrefs).toEqual({ enabled: true });

      for (const secret of [
        "sk-ai-secret-123",
        "sk-asr-secret-456",
        "sk-live-secret-789",
        "sk-search-secret-000",
        "sk-translate-secret-abc",
        "a".repeat(64),
        "externalMcpServers",
        "local-shell-mcp",
        "cached-subtitle"
      ]) {
        expect(rawText).not.toContain(secret);
      }
      expect(elements.configBackupStatus.hidden).toBe(false);
      expect(elements.configBackupStatus.textContent).toContain("biliscript-config-2026-12-04.json");
    } finally {
      controller.dispose();
    }
  });

  it("勾选「包含 API Key 密钥」后显示安全提醒，导出保留密钥并附加 -with-keys 文件名标识，仍硬性排除桥接令牌与外部 MCP", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();
    const downloaded: Array<{ filename: string; content: string }> = [];

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      now: () => new Date("2026-12-04T08:00:00.000Z"),
      downloadFile: (filename, content) => downloaded.push({ filename, content })
    });

    try {
      elements.configBackupIncludeSecrets.checked = true;
      elements.configBackupIncludeSecrets.dispatchEvent(new Event("change"));
      expect(elements.configBackupSecretsWarning.hidden).toBe(false);

      elements.configBackupExportBtn.click();
      await vi.waitFor(() => expect(downloaded).toHaveLength(1));

      expect(downloaded[0]!.filename).toBe("biliscript-config-with-keys-2026-12-04.json");
      const rawText = downloaded[0]!.content;
      const parsed = JSON.parse(rawText) as BiliScriptConfigBackupV1;

      expect(parsed.includesSecrets).toBe(true);
      expect(parsed.providers?.ai?.[0]?.apiKey).toBe("sk-ai-secret-123");
      expect(parsed.providers?.asr?.[0]?.apiKey).toBe("sk-asr-secret-456");
      expect(parsed.providers?.live?.[0]?.apiKey).toBe("sk-live-secret-789");
      expect(parsed.providers?.search?.[0]?.apiKey).toBe("sk-search-secret-000");
      expect(parsed.providers?.subtitleTranslateSiliconFlowKey).toBe("sk-translate-secret-abc");

      expect(rawText).not.toContain("a".repeat(64));
      expect(rawText).not.toContain("externalMcpServers");
      expect(rawText).not.toContain("cached-subtitle");
    } finally {
      controller.dispose();
    }
  });
});

function createMockFile(content: string, name = "backup.json", sizeOverride?: number): File {
  const file = new File([content], name, { type: "application/json" });
  Object.defineProperty(file, "text", {
    value: async () => content
  });
  if (sizeOverride !== undefined) {
    Object.defineProperty(file, "size", { value: sizeOverride });
  }
  return file;
}

function triggerFileSelect(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [file]
  });
  input.dispatchEvent(new Event("change"));
}

describe("配置备份与迁移：校验导入、合并保密钥 vs 完全覆盖与热同步", () => {
  it("拦截畸形 JSON、未知 schemaVersion 与超 1 MB 文件，原存储零改动", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();
    const initialSyncSnapshot = structuredClone(sync.data);
    const initialLocalSnapshot = structuredClone(local.data);

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      mountHost: host
    });

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile("{not-json"));
      await vi.waitFor(() => expect(elements.configBackupStatus.dataset.error).toBe("true"));
      expect(elements.configBackupStatus.textContent).toContain("JSON");

      triggerFileSelect(
        elements.configBackupFileInput,
        createMockFile(JSON.stringify({ app: "biliscript", schemaVersion: 99, settings: {} }))
      );
      await vi.waitFor(() => expect(elements.configBackupStatus.textContent).toContain("schemaVersion"));

      triggerFileSelect(
        elements.configBackupFileInput,
        createMockFile("{}", "huge.json", CONFIG_BACKUP_MAX_BYTES + 1)
      );
      await vi.waitFor(() => expect(elements.configBackupStatus.textContent).toContain("1 MB"));

      expect(sync.data).toEqual(initialSyncSnapshot);
      expect(local.data).toEqual(initialLocalSnapshot);
    } finally {
      controller.dispose();
    }
  });

  it("默认「合并配置」导入脱敏包时保留本机既有非空 API Key、独有平台，并按指令名合并 / 技能且丢弃非白名单字段", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();
    let importedHookCalled = 0;

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      mountHost: host,
      onImported: () => {
        importedHookCalled += 1;
      }
    });

    const incomingPayload = {
      app: "biliscript",
      schemaVersion: 1,
      exportedAt: "2026-12-04T09:00:00.000Z",
      includesSecrets: false,
      settings: {
        readerTheme: "light",
        noteExportTemplate: "## {{title}}\n{{body}}",
        shortcuts: { openReader: "Alt+Shift+R" },
        evilUnknownSetting: "drop-me"
      },
      providers: {
        ai: [
          {
            id: "ai-ds-from-friend",
            presetId: "deepseek",
            name: "DeepSeek 社区路由",
            baseUrl: "https://api.deepseek.com",
            models: ["deepseek-chat", "deepseek-v3"],
            requiresKey: true,
            enabled: true,
            protocol: "anthropic",
            apiKey: ""
          },
          {
            id: "ai-custom-new",
            presetId: "custom",
            name: "社区自建反代",
            baseUrl: "https://proxy.example.com/v1",
            models: ["gpt-4o-mini"],
            requiresKey: true,
            enabled: true,
            apiKey: ""
          }
        ],
        asr: [],
        live: [],
        search: [],
        subtitleTranslateSiliconFlowKey: ""
      },
      slashSkills: [
        {
          id: "custom:imported-paper",
          command: "paper",
          name: "论文精读 v2",
          description: "更新后的描述",
          template: "新版论文拆解提示词"
        },
        {
          id: "custom:timeline",
          command: "timeline",
          name: "时间线",
          description: "梳理事件脉络",
          template: "按时间顺序梳理视频事件。"
        }
      ],
      mcpToolPrefs: {
        enabled: false,
        selectedServers: ["injected-server"],
        command: "evil-cmd"
      },
      agentBridgeToken: "b".repeat(64),
      externalMcpServers: [{ name: "injected", command: "calc" }]
    };

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile(JSON.stringify(incomingPayload)));

      const dialog = await vi.waitFor(() => {
        const el = host.querySelector<HTMLElement>(".biliscript-config-backup-dialog");
        expect(el).not.toBeNull();
        return el!;
      });

      const mergeRadio = dialog.querySelector<HTMLInputElement>('input[value="merge"]')!;
      const overwriteRadio = dialog.querySelector<HTMLInputElement>('input[value="overwrite"]')!;
      const warningEl = dialog.querySelector<HTMLElement>(".biliscript-config-backup-dialog-warning")!;
      expect(mergeRadio.checked).toBe(true);
      expect(warningEl.hidden).toBe(true);

      overwriteRadio.checked = true;
      overwriteRadio.dispatchEvent(new Event("change", { bubbles: true }));
      expect(warningEl.hidden).toBe(false);

      mergeRadio.checked = true;
      mergeRadio.dispatchEvent(new Event("change", { bubbles: true }));
      expect(warningEl.hidden).toBe(true);

      dialog.querySelector<HTMLButtonElement>('[data-backup-dialog-action="confirm"]')!.click();
      await vi.waitFor(() => expect(importedHookCalled).toBe(1));

      expect(sync.data.readerTheme).toBe("light");
      expect(sync.data.noteExportTemplate).toBe("## {{title}}\n{{body}}");
      expect(sync.data.shortcuts).toEqual({ openReader: "Alt+Shift+R" });
      expect("evilUnknownSetting" in sync.data).toBe(false);

      const aiKeys = local.data[AI_PROVIDER_KEYS_STORAGE] as Record<string, string>;
      expect(aiKeys["ai-ds-from-friend"]).toBe("sk-ai-secret-123");
      expect(local.data[SILICONFLOW_TRANSLATE_KEY_STORAGE]).toBe("sk-translate-secret-abc");

      const asrProviders = sync.data[ASR_PROVIDERS_STORAGE] as Array<{ id: string }>;
      expect(asrProviders.map((p) => p.id)).toEqual(["asr-sf"]);
      const asrKeys = local.data[ASR_PROVIDER_KEYS_STORAGE] as Record<string, string>;
      expect(asrKeys["asr-sf"]).toBe("sk-asr-secret-456");

      const skills = local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY] as Array<{
        id: string;
        command: string;
        template: string;
      }>;
      expect(skills).toHaveLength(2);
      expect(skills.find((s) => s.command === "paper")).toMatchObject({
        id: "custom:paper",
        template: "新版论文拆解提示词"
      });
      expect(skills.find((s) => s.command === "timeline")?.template).toBe("按时间顺序梳理视频事件。");

      expect(local.data[CHAT_MCP_PREFS_STORAGE_KEY]).toEqual({
        enabled: false,
        selectedServers: ["local-shell-mcp"],
        configRevision: 3,
        everConfiguredExternalMcp: false
      });
      expect(local.data[AGENT_BRIDGE_TOKEN_STORAGE_KEY]).toBe("a".repeat(64));
    } finally {
      controller.dispose();
    }
  });

  it("选择「完全覆盖」导入含密包时精确重置全部白名单槽位", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      mountHost: host,
      confirmImport: async () => "overwrite"
    });

    const fullPayload = {
      app: "biliscript",
      schemaVersion: 1,
      exportedAt: "2026-12-04T10:00:00.000Z",
      includesSecrets: true,
      settings: {
        readerTheme: "system"
      },
      providers: {
        ai: [
          {
            id: "ai-only",
            presetId: "openai",
            name: "OpenAI",
            baseUrl: "https://api.openai.com/v1",
            models: ["gpt-4o"],
            requiresKey: true,
            enabled: true,
            apiKey: "sk-new-openai"
          }
        ],
        asr: [],
        live: [],
        search: [],
        subtitleTranslateSiliconFlowKey: ""
      },
      slashSkills: [],
      mcpToolPrefs: { enabled: false }
    };

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile(JSON.stringify(fullPayload)));
      await vi.waitFor(() => expect(elements.configBackupStatus.textContent).toContain("完全覆盖"));

      expect(sync.data.readerTheme).toBe("system");
      expect(sync.data.noteExportTemplate).toBe(DEFAULT_NOTE_TEMPLATE);
      expect(local.data[AI_PROVIDER_KEYS_STORAGE]).toEqual({ "ai-only": "sk-new-openai" });
      expect(sync.data[ASR_PROVIDERS_STORAGE]).toEqual([]);
      expect(local.data[ASR_PROVIDER_KEYS_STORAGE]).toEqual({});
      expect(local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY]).toEqual([]);
      expect(SILICONFLOW_TRANSLATE_KEY_STORAGE in local.data).toBe(false);
    } finally {
      controller.dispose();
    }
  });

  it("在导入预览确认弹窗点击「取消」时关闭弹窗且原存储零改动", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();
    const initialSyncSnapshot = structuredClone(sync.data);
    const initialLocalSnapshot = structuredClone(local.data);

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      mountHost: host
    });

    const payload = {
      app: "biliscript",
      schemaVersion: 1,
      includesSecrets: false,
      settings: { readerTheme: "light" }
    };

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile(JSON.stringify(payload)));
      const dialog = await vi.waitFor(() => {
        const el = host.querySelector<HTMLElement>(".biliscript-config-backup-dialog");
        expect(el).not.toBeNull();
        return el!;
      });
      dialog.querySelector<HTMLButtonElement>('[data-backup-dialog-action="cancel"]')!.click();
      await vi.waitFor(() => expect(host.querySelector(".biliscript-config-backup-dialog")).toBeNull());
      expect(sync.data).toEqual(initialSyncSnapshot);
      expect(local.data).toEqual(initialLocalSnapshot);
    } finally {
      controller.dispose();
    }
  });
});

describe("配置备份与迁移：导入后未授权域名扫描与同步手势一键批量授权", () => {
  it("所有启用平台域名均已授权时，导入成功后不渲染额外授权按钮", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      confirmImport: async () => "overwrite",
      checkHostPermission: async () => ({ granted: true, status: "granted" }),
      requestProviderOrigins: async () => ({ ok: true })
    });

    const payload = {
      app: "biliscript",
      schemaVersion: 1,
      includesSecrets: false,
      settings: {},
      providers: {
        ai: [
          {
            id: "ai-ds",
            presetId: "deepseek",
            name: "DeepSeek",
            baseUrl: "https://api.deepseek.com",
            models: ["deepseek-chat"],
            requiresKey: true,
            enabled: true,
            apiKey: ""
          }
        ]
      }
    };

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile(JSON.stringify(payload)));
      await vi.waitFor(() => expect(elements.configBackupStatus.textContent).toContain("完全覆盖"));
      expect(elements.configBackupGrantOriginsBtn.hidden).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it("检出多个未授权自定义域名时去重展示按钮，点击后零先行 await 发起批量授权并支持拒权复核与重试", async () => {
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const { sync, local } = seedRichStorage();

    const grantedSet = new Set<string>(["https://api.deepseek.com/*"]);
    const requestedCalls: Array<{ origins: string[]; synchronous: boolean }> = [];
    let inSyncClickStack = false;
    let nextGrantShouldSucceed = false;

    const controller = bindConfigBackupSettings(elements, {
      storage: { sync: sync.area, local: local.area },
      confirmImport: async () => "overwrite",
      checkHostPermission: async (target) => {
        const origin = String(target);
        return grantedSet.has(origin)
          ? { granted: true, status: "granted" }
          : { granted: false, status: "denied" };
      },
      requestProviderOrigins: async (origins) => {
        requestedCalls.push({ origins: [...origins], synchronous: inSyncClickStack });
        if (nextGrantShouldSucceed) {
          for (const origin of origins) grantedSet.add(origin);
          return { ok: true };
        }
        grantedSet.add(origins[0]!);
        return { ok: false, error: "用户取消授权" };
      }
    });

    const payload = {
      app: "biliscript",
      schemaVersion: 1,
      includesSecrets: false,
      settings: {},
      providers: {
        ai: [
          {
            id: "ai-ds",
            presetId: "deepseek",
            name: "DeepSeek",
            baseUrl: "https://api.deepseek.com",
            models: ["deepseek-chat"],
            requiresKey: true,
            enabled: true,
            apiKey: ""
          },
          {
            id: "ai-proxy-1",
            presetId: "custom",
            name: "反代 A",
            baseUrl: "https://proxy-a.example.com:8443/v1",
            models: ["gpt-4o"],
            requiresKey: true,
            enabled: true,
            apiKey: ""
          },
          {
            id: "ai-proxy-dup",
            presetId: "custom",
            name: "反代 A 另一路径（同域去重）",
            baseUrl: "https://proxy-a.example.com/v2",
            models: ["gpt-4o-mini"],
            requiresKey: true,
            enabled: true,
            apiKey: ""
          },
          {
            id: "ai-disabled",
            presetId: "custom",
            name: "禁用平台不扫描",
            baseUrl: "https://disabled.example.com/v1",
            models: ["m"],
            requiresKey: true,
            enabled: false,
            apiKey: ""
          }
        ],
        asr: [
          {
            id: "asr-local",
            presetId: "custom",
            name: "自建 Whisper",
            type: "openai-transcriptions",
            baseUrl: "http://127.0.0.1:9000/v1",
            model: "whisper-1",
            supportsTimestamps: true,
            enabled: true,
            apiKey: ""
          }
        ]
      }
    };

    try {
      triggerFileSelect(elements.configBackupFileInput, createMockFile(JSON.stringify(payload)));
      await vi.waitFor(() => expect(elements.configBackupGrantOriginsBtn.hidden).toBe(false));
      expect(elements.configBackupGrantOriginsBtn.textContent).toBe("一键授权新域名（2 个）");

      inSyncClickStack = true;
      elements.configBackupGrantOriginsBtn.click();
      inSyncClickStack = false;

      expect(elements.configBackupGrantOriginsBtn.disabled).toBe(true);
      expect(elements.configBackupGrantOriginsBtn.textContent).toBe("等待授权…");
      expect(requestedCalls).toHaveLength(1);
      expect(requestedCalls[0]!.synchronous).toBe(true);
      expect(requestedCalls[0]!.origins).toEqual([
        "https://proxy-a.example.com/*",
        "http://127.0.0.1/*"
      ]);

      await vi.waitFor(() =>
        expect(elements.configBackupGrantOriginsBtn.textContent).toBe("一键授权新域名（1 个）")
      );
      expect(elements.configBackupGrantOriginsBtn.disabled).toBe(false);

      nextGrantShouldSucceed = true;
      inSyncClickStack = true;
      elements.configBackupGrantOriginsBtn.click();
      inSyncClickStack = false;

      expect(requestedCalls).toHaveLength(2);
      expect(requestedCalls[1]!.synchronous).toBe(true);
      expect(requestedCalls[1]!.origins).toEqual(["http://127.0.0.1/*"]);

      await vi.waitFor(() => expect(elements.configBackupGrantOriginsBtn.hidden).toBe(true));
      expect(elements.configBackupStatus.textContent).toContain("已授权全部新域名权限");
    } finally {
      controller.dispose();
    }
  });
});
