import { describe, expect, it } from "vitest";
import {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_MAX_BYTES,
  CONFIG_BACKUP_SCHEMA_VERSION,
  ConfigBackupImportError,
  buildExportedProviderList,
  captureBackupAreaSnapshot,
  executeTransactionalBackupWrites,
  formatConfigBackupFilename,
  mergeProviderFamily,
  mergeSlashSkillsByCommand,
  overwriteProviderFamily,
  parseAndValidateConfigBackupCore,
  pickBackupAreaSnapshot,
  redactConfigBackup,
  serializeConfigBackup,
  type BackupStorageWriteStep,
  type ExportedBackupProvider
} from "@biliscript/core/settings/config-backup";
import type { StorageArea } from "@biliscript/core/shared/storage-area";

interface DemoProvider {
  id: string;
  presetId: string;
  baseUrl: string;
  protocol: string;
  name: string;
}

interface DemoSkill {
  id: string;
  command: string;
  prompt: string;
}

function createMemoryArea(
  initial: Record<string, unknown> = {},
  failOnSet = false
): { area: StorageArea; data: Record<string, unknown> } {
  const data: Record<string, unknown> = structuredClone(initial);
  const area: StorageArea = {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (Object.prototype.hasOwnProperty.call(data, key)) {
            out[key] = structuredClone(data[key]);
          }
        }
        return out;
      }
      if (typeof keys === "string") {
        return Object.prototype.hasOwnProperty.call(data, keys) ? { [keys]: structuredClone(data[keys]) } : {};
      }
      return structuredClone(data);
    },
    async set(items) {
      if (failOnSet) {
        throw new Error("QUOTA_BYTES_PER_ITEM exceeded");
      }
      for (const [key, value] of Object.entries(items)) {
        data[key] = structuredClone(value);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        delete data[key];
      }
    }
  };
  return { area, data };
}

const stripDemoKey = ({ apiKey: _apiKey, ...rest }: ExportedBackupProvider<DemoProvider>): DemoProvider => rest;

function normalizeDemoProvider(raw: unknown): DemoProvider | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id) return null;
  return {
    id,
    presetId: typeof obj.presetId === "string" ? obj.presetId : "custom",
    baseUrl: typeof obj.baseUrl === "string" ? obj.baseUrl : "",
    protocol: typeof obj.protocol === "string" ? obj.protocol : "openai",
    name: typeof obj.name === "string" ? obj.name : id
  };
}

function normalizeDemoSkills(raw: unknown): DemoSkill[] {
  if (!Array.isArray(raw)) return [];
  const out: DemoSkill[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id === "string" && typeof obj.command === "string") {
      out.push({
        id: obj.id,
        command: obj.command,
        prompt: typeof obj.prompt === "string" ? obj.prompt : ""
      });
    }
  }
  return out;
}

describe("config-backup core: pure schema, redaction, merge, and transactional rollback", () => {
  it("formats filenames, serializes, and redacts secrets without mutating input", () => {
    const fixedDate = new Date(2026, 4, 9);
    expect(formatConfigBackupFilename(false, fixedDate)).toBe("biliscript-config-2026-05-09.json");
    expect(formatConfigBackupFilename(true, fixedDate)).toBe("biliscript-config-with-keys-2026-05-09.json");

    const exported = buildExportedProviderList<DemoProvider>(
      [
        { id: "p1", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "OpenAI" },
        { id: "p2", presetId: "gemini-live", baseUrl: "https://generativelanguage.googleapis.com", protocol: "gemini", name: "Gemini" }
      ],
      normalizeDemoProvider,
      { p1: "sk-secret", p2: "sk-should-redact" },
      { includesSecrets: true, redactSecret: (p) => p.presetId === "gemini-live" }
    );
    expect(exported.map((p) => ({ id: p.id, apiKey: p.apiKey }))).toEqual([
      { id: "p1", apiKey: "sk-secret" },
      { id: "p2", apiKey: "" }
    ]);

    const backup = {
      app: CONFIG_BACKUP_APP,
      schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
      exportedAt: "2026-05-09T00:00:00.000Z",
      includesSecrets: true,
      settings: { readerTheme: "dark" as const },
      providers: {
        ai: exported,
        subtitleTranslateSiliconFlowKey: "sf-secret"
      }
    };

    const redacted = redactConfigBackup(backup);
    expect(redacted.includesSecrets).toBe(false);
    expect(redacted.providers?.ai?.[0]?.apiKey).toBe("");
    expect(redacted.providers?.subtitleTranslateSiliconFlowKey).toBe("");
    expect(backup.providers.ai[0]?.apiKey).toBe("sk-secret");
    expect(serializeConfigBackup(redacted).endsWith("\n")).toBe(true);
  });

  it("validates payload size, schema version, and deduplicates providers", () => {
    const codecs = {
      normalizeSettingsPatch: (raw: Record<string, unknown>) =>
        raw.readerTheme === "dark" ? { readerTheme: "dark" as const } : {},
      normalizeAiProvider: normalizeDemoProvider,
      normalizeAsrProvider: normalizeDemoProvider,
      normalizeLiveProvider: normalizeDemoProvider,
      shouldStripLiveKey: (p: DemoProvider) => p.presetId === "gemini-live",
      normalizeSearchProvider: normalizeDemoProvider,
      normalizeSlashSkills: normalizeDemoSkills
    };

    expect(parseAndValidateConfigBackupCore("x".repeat(CONFIG_BACKUP_MAX_BYTES + 1), codecs)).toEqual({
      ok: false,
      error: "配置文件超过 1 MB 上限，已取消导入"
    });
    expect(parseAndValidateConfigBackupCore("{bad json", codecs)).toEqual({
      ok: false,
      error: "文件不是有效的 JSON 格式"
    });
    expect(parseAndValidateConfigBackupCore(JSON.stringify({ app: "other", schemaVersion: 1 }), codecs)).toEqual({
      ok: false,
      error: "该文件不是 BiliScript 配置备份包"
    });
    expect(parseAndValidateConfigBackupCore(JSON.stringify({ app: "biliscript", schemaVersion: 2 }), codecs)).toEqual({
      ok: false,
      error: "不支持的配置备份版本（仅支持 schemaVersion: 1）"
    });

    const parsed = parseAndValidateConfigBackupCore(
      JSON.stringify({
        app: "biliscript",
        schemaVersion: 1,
        includesSecrets: true,
        settings: { readerTheme: "dark" },
        providers: {
          ai: [
            { id: "p1", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "First", apiKey: " sk-1 " },
            { id: "p1", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "Dup", apiKey: "sk-2" }
          ],
          live: [
            { id: "l1", presetId: "gemini-live", baseUrl: "https://generativelanguage.googleapis.com", protocol: "gemini", name: "GL", apiKey: "must-strip" }
          ]
        },
        slashSkills: [{ id: "s1", command: "/sum", prompt: "Summarize" }]
      }),
      codecs
    );

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.summary).toEqual({ providerCount: 2, slashSkillCount: 1, includesSecrets: true });
      expect(parsed.backup.providers?.ai).toHaveLength(1);
      expect(parsed.backup.providers?.ai?.[0]?.apiKey).toBe("sk-1");
      expect(parsed.backup.providers?.live?.[0]?.apiKey).toBe("");
    }
  });

  it("performs lossless provider merge preserving local keys on redacted import and supports overwrite", () => {
    const existing: DemoProvider[] = [
      { id: "local-openai", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "Local OpenAI" },
      { id: "local-custom", presetId: "custom", baseUrl: "https://my.proxy.example/v1/", protocol: "openai", name: "My Proxy" },
      { id: "local-only", presetId: "deepseek", baseUrl: "https://api.deepseek.com/v1", protocol: "openai", name: "DeepSeek" }
    ];
    const existingKeys = {
      "local-openai": "sk-local-openai",
      "local-custom": "sk-local-proxy",
      "local-only": "sk-local-deepseek"
    };

    const merged = mergeProviderFamily(
      existing,
      existingKeys,
      [
        { id: "imported-openai", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "Imported OpenAI", apiKey: "" },
        { id: "imported-proxy", presetId: "custom", baseUrl: "https://my.proxy.example/v1", protocol: "openai", name: "Updated Proxy", apiKey: "sk-new-proxy" }
      ],
      stripDemoKey
    );

    expect(merged.list.map((p) => p.id)).toEqual(["imported-openai", "imported-proxy", "local-only"]);
    expect(merged.keys).toEqual({
      "imported-openai": "sk-local-openai",
      "imported-proxy": "sk-new-proxy",
      "local-only": "sk-local-deepseek"
    });

    const overwritten = overwriteProviderFamily(
      [{ id: "only-one", presetId: "openai", baseUrl: "https://api.openai.com/v1", protocol: "openai", name: "Only", apiKey: "" }],
      stripDemoKey
    );
    expect(overwritten.list.map((p) => p.id)).toEqual(["only-one"]);
    expect(overwritten.keys).toEqual({});

    const mergedSkills = mergeSlashSkillsByCommand(
      [{ id: "old-id", command: "/sum", prompt: "old" }],
      [
        { id: "new-id", command: "/sum", prompt: "updated" },
        { id: "s2", command: "/quiz", prompt: "quiz" }
      ],
      (items) => items
    );
    expect(mergedSkills).toEqual([
      { id: "old-id", command: "/sum", prompt: "updated" },
      { id: "s2", command: "/quiz", prompt: "quiz" }
    ]);
  });

  it("rolls back committed local writes when a subsequent sync write fails", async () => {
    const localMem = createMemoryArea({ existingKey: "before" }, false);
    const syncMem = createMemoryArea({ readerTheme: "light" }, true);

    const localInit = captureBackupAreaSnapshot(localMem.data, ["existingKey", "addedKey"]);
    const syncInit = captureBackupAreaSnapshot(syncMem.data, ["readerTheme"]);

    const steps: BackupStorageWriteStep[] = [
      {
        areaName: "local",
        area: localMem.area,
        affectedKeys: ["existingKey", "addedKey"],
        snapshot: pickBackupAreaSnapshot(localInit, ["existingKey", "addedKey"]),
        apply: () => localMem.area.set({ existingKey: "after", addedKey: "new-val" })
      },
      {
        areaName: "sync",
        area: syncMem.area,
        affectedKeys: ["readerTheme"],
        snapshot: pickBackupAreaSnapshot(syncInit, ["readerTheme"]),
        apply: () => syncMem.area.set({ readerTheme: "dark" })
      }
    ];

    let caught: unknown = null;
    try {
      await executeTransactionalBackupWrites(steps);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigBackupImportError);
    if (caught instanceof ConfigBackupImportError) {
      expect(caught.failedArea).toBe("sync");
      expect(caught.rolledBack).toBe(true);
      expect(caught.rollbackSucceeded).toBe(true);
      expect(caught.message).toContain("同步存储单项超过 8 KB 配额上限");
    }
    expect(localMem.data).toEqual({ existingKey: "before" });
    expect(syncMem.data).toEqual({ readerTheme: "light" });
  });
});
