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
  CONFIG_BACKUP_SCHEMA_VERSION,
  type BiliScriptConfigBackupV1
} from "../../extension/core/config-backup.js";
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
