import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, setupEnvironment } from "../setup.js";
import { SMART_SEARCH_ACTIVE_ID } from "@biliscript/core/settings/search-mode";
import { AGENT_BRIDGE_TOKEN_STORAGE_KEY } from "../../apps/extension/src/agent-bridge/auth.js";
import { SELECTED_PROVIDER_KEY } from "@biliscript/core/shared/selected-provider";

const AI_PROVIDER = {
  id: "openai",
  presetId: "openai",
  name: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  models: ["gpt-4o"],
  requiresKey: true,
  enabled: true
};

const SEARCH_PROVIDER = {
  id: "tavily",
  presetId: "tavily",
  name: "Tavily",
  type: "tavily",
  baseUrl: "https://api.tavily.com",
  enabled: true
};

const ASR_PROVIDER = {
  id: "whisper",
  presetId: "local-whisper",
  name: "本地 Whisper",
  type: "openai-transcriptions",
  baseUrl: "http://localhost:9000/v1",
  model: "whisper-large-v3",
  supportsTimestamps: true,
  enabled: true
};

function stubStorage({
  syncFixture = {},
  localFixture = {}
}: { syncFixture?: Record<string, unknown>; localFixture?: Record<string, unknown> } = {}) {
  setupEnvironment();
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome.runtime,
      lastError: null,
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: vi.fn((_message, callback) => {
        callback?.({ ok: true });
        return undefined;
      }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      getManifest: () => ({ version: "9.9.9" })
    },
    tabs: { ...globalThis.chrome.tabs, onUpdated: { addListener: vi.fn() } },
    storage: {
      ...globalThis.chrome.storage,
      sync: {
        get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
          const requested = (
            Array.isArray(keys) ? keys : typeof keys === "object" && keys ? Object.keys(keys) : [keys]
          ) as string[];
          const out: Record<string, unknown> = {};
          for (const key of requested) {
            if (key in syncFixture) out[key] = syncFixture[key];
          }
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          Object.assign(syncFixture, obj);
        })
      },
      local: {
        get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
          const requested = (Array.isArray(keys) ? keys : [keys]) as string[];
          const out: Record<string, unknown> = {};
          for (const key of requested) {
            if (key in localFixture) out[key] = localFixture[key];
          }
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          Object.assign(localFixture, obj);
        })
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
    }
  });
  return { syncFixture, localFixture };
}

async function importBackground() {
  await import("../../apps/extension/src/entry/background.js");
  return vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0];
}

type BackgroundMessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | void;

type HandlerResponse = {
  ok?: boolean;
  apiKey?: string;
  settings?: Record<string, unknown>;
  providers?: unknown[];
  chain?: Array<{ provider: { id: string } } & Record<string, unknown>>;
} & Record<string, unknown>;

function callHandler(listener: BackgroundMessageListener, message: unknown): Promise<HandlerResponse | undefined> {
  return new Promise<HandlerResponse | undefined>((resolve) => {
    const sender: chrome.runtime.MessageSender = { url: "chrome-extension://test/entry/offscreen.html" };
    const resolved = listener(message, sender, (resp) => resolve(resp as HandlerResponse | undefined));
    setTimeout(() => resolve(undefined), 50);
    void sender;
    void resolved;
  });
}

function storageGetCalls() {
  return (
    vi.mocked(chrome.storage.sync.get).mock.calls.length +
    vi.mocked(chrome.storage.local.get).mock.calls.length
  );
}

function setPayloads(area: "sync" | "local"): Array<Record<string, unknown>> {
  const set = vi.mocked(chrome.storage[area].set);
  return set.mock.calls.map((call) => call[0]);
}

function setPayloadsFor(area: "sync" | "local", key: string): Array<Record<string, unknown>> {
  return setPayloads(area).filter((payload) => Object.prototype.hasOwnProperty.call(payload, key));
}

function writtenKeys(area: "sync" | "local"): string[] {
  return setPayloads(area).flatMap((payload) => Object.keys(payload));
}

beforeEach(() => {
  resetModuleState();
  vi.unstubAllGlobals();
});

describe("热路径命中：四个读 handler 二次调用 storage 读为 0", () => {
  async function assertSecondCallZeroReads(message: unknown, firstAssert: (response: HandlerResponse | undefined) => void) {
    const listener = await importBackground();
    const first = await callHandler(listener, message);
    firstAssert(first);

    vi.mocked(chrome.storage.sync.get).mockClear();
    vi.mocked(chrome.storage.local.get).mockClear();
    const second = await callHandler(listener, message);
    expect(second).toEqual(first);
    expect(storageGetCalls()).toBe(0);
  }

  it("resolve-ai-provider（缺省档：settings + ai 族快照）", async () => {
    stubStorage({
      syncFixture: { defaultModel: "openai", aiProviders: [AI_PROVIDER] },
      localFixture: { aiProviderKeys: { openai: "sk-test" } }
    });
    await assertSecondCallZeroReads({ type: "resolve-ai-provider" }, (response) => {
      expect(response).toEqual({
        ok: true,
        provider: { ...AI_PROVIDER, hasSavedKey: true },
        apiKey: "sk-test",
        model: "gpt-4o"
      });
    });
  });

  it("resolve-search-provider", async () => {
    stubStorage({
      syncFixture: {
        activeSearchProviderId: "tavily",
        webSearchMaxToolCalls: 5,
        searchProviders: [SEARCH_PROVIDER]
      },
      localFixture: { searchProviderKeys: { tavily: "tvly-key" } }
    });
    await assertSecondCallZeroReads({ type: "resolve-search-provider" }, (response) => {
      expect(response).toEqual({
        ok: true,
        chain: [
          {
            provider: {
              id: "tavily",
              presetId: "tavily",
              name: "Tavily",
              type: "tavily",
              baseUrl: "https://api.tavily.com",
              access: "keyless"
            },
            apiKey: "tvly-key"
          }
        ],
        maxToolCalls: 5
      });
    });
  });

  it("get-asr-runtime-config", async () => {
    stubStorage({
      syncFixture: {
        activeAsrProviderId: "whisper",
        asrLanguage: "auto",
        asrAutoFallback: true,
        asrProviders: [ASR_PROVIDER]
      },
      localFixture: { asrProviderKeys: { whisper: "sk-local" } }
    });
    await assertSecondCallZeroReads({ type: "get-asr-runtime-config" }, (response) => {
      expect(response).toEqual({
        ok: true,
        providers: [{ ...ASR_PROVIDER, hasSavedKey: true }],
        activeAsrProviderId: "whisper",
        activeKey: "sk-local",
        asrLanguage: "auto",
        asrAutoFallback: "always",
        asrSiliconFlowPreBillingDismissed: false,
        asrSiliconFlowPaidConfirmed: false,
        liveCaptionPlatformId: "local-sensevoice",
        liveCaptionCloudConfirmedProviderId: ""
      });
    });
  });

  it("get-settings", async () => {
    stubStorage({ syncFixture: { defaultModel: "openai", readerTheme: "dark" } });
    await assertSecondCallZeroReads({ type: "get-settings" }, (response) => {
      expect(response?.ok).toBe(true);
      expect(response?.settings?.defaultModel).toBe("openai");
      expect(response?.settings?.readerTheme).toBe("dark");
    });
  });
});

describe("写后读失效：写消息落盘后读 handler 拿新值", () => {
  it("resolve-ai-provider 优先读取本地已选模型并命中快照缓存", async () => {
    stubStorage({
      syncFixture: {
        defaultModel: "openai",
        aiProviders: [
          AI_PROVIDER,
          {
            ...AI_PROVIDER,
            id: "p2",
            presetId: "deepseek",
            name: "DeepSeek",
            baseUrl: "https://api.deepseek.com/v1",
            models: ["deepseek-v4-pro"]
          }
        ]
      },
      localFixture: {
        aiProviderKeys: { openai: "sk-openai", p2: "sk-p2" },
        [SELECTED_PROVIDER_KEY]: `p2${String.fromCharCode(1)}deepseek-v4-pro`
      }
    });
    const listener = await importBackground();

    const first = await callHandler(listener, { type: "resolve-ai-provider" });
    expect(first).toMatchObject({
      ok: true,
      provider: { id: "p2" },
      apiKey: "sk-p2",
      model: "deepseek-v4-pro"
    });

    vi.mocked(chrome.storage.sync.get).mockClear();
    vi.mocked(chrome.storage.local.get).mockClear();
    expect(await callHandler(listener, { type: "resolve-ai-provider" })).toEqual(first);
    expect(storageGetCalls()).toBe(0);
  });

  it("ai-providers-save 后 resolve-ai-provider 拿新列表 + 新 Key", async () => {
    stubStorage({
      syncFixture: { defaultModel: "openai", aiProviders: [AI_PROVIDER] },
      localFixture: { aiProviderKeys: { openai: "sk-old" } }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "resolve-ai-provider" });
    expect(before?.apiKey).toBe("sk-old");

    const saved = await callHandler(listener, {
      type: "ai-providers-save",
      providers: [{ ...AI_PROVIDER, apiKey: "sk-new" }]
    });
    expect(saved).toEqual({ ok: true, providers: [{ ...AI_PROVIDER, hasSavedKey: true }] });

    const after = await callHandler(listener, { type: "resolve-ai-provider" });
    expect(after?.ok).toBe(true);
    expect(after?.apiKey).toBe("sk-new");
  });

  it("ai-providers-delete 后 resolve-ai-provider 精确匹配落空", async () => {
    stubStorage({
      syncFixture: { defaultModel: "openai", aiProviders: [AI_PROVIDER] },
      localFixture: { aiProviderKeys: { openai: "sk-test" } }
    });
    const listener = await importBackground();

    const removed = await callHandler(listener, { type: "ai-providers-delete", providerId: "openai" });
    expect(removed).toEqual({ ok: true, providers: [] });

    const after = await callHandler(listener, { type: "resolve-ai-provider", providerId: "openai" });
    expect(after).toEqual({ ok: false, error: "未找到选中的平台" });
  });

  it("save-settings 后 get-settings 拿新值（payload 外键被白名单忽略）", async () => {
    stubStorage({ syncFixture: { defaultModel: "openai" } });
    const listener = await importBackground();

    const saved = await callHandler(listener, {
      type: "save-settings",
      settings: { defaultModel: "anthropic", strayKey: "ignored" }
    });
    expect(saved).toEqual({ ok: true });

    const after = await callHandler(listener, { type: "get-settings" });
    expect(after?.settings?.defaultModel).toBe("anthropic");
  });

  it("search-providers-save 后 resolve-search-provider 命中新激活平台", async () => {
    stubStorage({
      syncFixture: {
        activeSearchProviderId: "",
        webSearchMaxToolCalls: 3,
        searchProviders: []
      },
      localFixture: { searchProviderKeys: {} }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "resolve-search-provider" });
    expect(before).toEqual({ ok: true, maxToolCalls: 3 });

    const EXA = {
      ...SEARCH_PROVIDER,
      id: "exa",
      presetId: "exa",
      name: "Exa",
      type: "exa",
      baseUrl: "https://api.exa.ai"
    };
    await callHandler(listener, {
      type: "search-providers-save",
      providers: [SEARCH_PROVIDER, { ...EXA, apiKey: "exa-key" }]
    });

    const after = await callHandler(listener, { type: "resolve-search-provider" });
    expect(after).toEqual({
      ok: true,
      chain: [
        {
          provider: { id: "tavily", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", access: "keyless" },
          apiKey: ""
        },
        {
          provider: { id: "exa", presetId: "exa", name: "Exa", type: "exa", baseUrl: "https://api.exa.ai", access: "free-quota" },
          apiKey: "exa-key"
        }
      ],
      maxToolCalls: 3
    });
  });

  it("asr-providers-save 后 get-asr-runtime-config 拿新列表", async () => {
    stubStorage({
      syncFixture: { activeAsrProviderId: "", asrProviders: [] },
      localFixture: { asrProviderKeys: {} }
    });
    const listener = await importBackground();

    await callHandler(listener, {
      type: "asr-providers-save",
      providers: [{ ...ASR_PROVIDER, apiKey: "sk-local" }]
    });

    const after = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(after?.providers).toEqual([{ ...ASR_PROVIDER, hasSavedKey: true }]);
  });
});

describe("写入口收口：写点落盘后对应域快照失效（桩不触发 onChanged）", () => {
  it("asr-providers-delete 后 get-asr-runtime-config 拿空列表", async () => {
    stubStorage({
      syncFixture: { activeAsrProviderId: "whisper", asrProviders: [ASR_PROVIDER] },
      localFixture: { asrProviderKeys: { whisper: "sk-local" } }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(before?.providers).toEqual([{ ...ASR_PROVIDER, hasSavedKey: true }]);

    const removed = await callHandler(listener, { type: "asr-providers-delete", providerId: "whisper" });
    expect(removed).toEqual({ ok: true, providers: [] });

    const after = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(after?.providers).toEqual([]);
  });

  it("tencent-asr-flash-quota set/clear 与 asr-providers-save 凭证变更同步刷新 get-asr-runtime-config 快照", async () => {
    const TENCENT_PROVIDER = {
      id: "asr_tx",
      presetId: "tencent-asr",
      name: "腾讯云 ASR",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      supportsTimestamps: true,
      enabled: true
    };
    const initialCreds = JSON.stringify({
      secretId: "AKID_1",
      secretKey: "KEY_1",
      appId: "1250000001"
    });
    stubStorage({
      syncFixture: { activeAsrProviderId: "asr_tx", asrProviders: [TENCENT_PROVIDER] },
      localFixture: { asrProviderKeys: { asr_tx: initialCreds } }
    });
    const listener = await importBackground();

    const first = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(first?.ok).toBe(true);
    expect(first?.tencentFlashExhaustedMonth).toBeUndefined();

    const setRes = await callHandler(listener, {
      type: "tencent-asr-flash-quota",
      op: "set",
      month: "2026-12"
    });
    expect(setRes).toEqual({ ok: true });

    const afterSet = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(afterSet?.tencentFlashExhaustedMonth).toBe("2026-12");

    await callHandler(listener, {
      type: "asr-providers-save",
      providers: [
        {
          ...TENCENT_PROVIDER,
          apiKey: JSON.stringify({ secretId: "AKID_1", secretKey: "KEY_1", appId: "1300000002" })
        }
      ]
    });

    const afterCredChange = await callHandler(listener, { type: "get-asr-runtime-config" });
    expect(afterCredChange?.tencentFlashExhaustedMonth).toBeUndefined();
  });

  it("search-providers-delete 后 resolve-search-provider 不再含该记录（清掉热缓存）", async () => {
    stubStorage({
      syncFixture: {
        activeSearchProviderId: "",
        webSearchMaxToolCalls: 3,
        searchProviders: [SEARCH_PROVIDER]
      },
      localFixture: { searchProviderKeys: { tavily: "tvly-key" } }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "resolve-search-provider" });
    expect(before?.chain).toEqual([
      {
        provider: {
          id: "tavily",
          presetId: "tavily",
          name: "Tavily",
          type: "tavily",
          baseUrl: "https://api.tavily.com",
          access: "keyless"
        },
        apiKey: "tvly-key"
      }
    ]);

    const removed = await callHandler(listener, { type: "search-providers-delete", providerId: "tavily" });
    expect(removed).toEqual({ ok: true, providers: [] });

    const after = await callHandler(listener, { type: "resolve-search-provider" });
    expect(after).toEqual({ ok: true, maxToolCalls: 3 });
  });

  it("search-health record 后 resolve-search-provider 立刻消费新冷却图", async () => {
    stubStorage({
      syncFixture: { activeSearchProviderId: "", webSearchMaxToolCalls: 3, searchProviders: [SEARCH_PROVIDER] },
      localFixture: { searchProviderKeys: {} }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "resolve-search-provider" });
    expect(before?.chain).toHaveLength(1);

    for (let index = 0; index < 3; index += 1) {
      const recorded = await callHandler(listener, {
        type: "search-health",
        op: "record",
        presetId: "tavily",
        ok: false,
        latencyMs: 5
      });
      expect(recorded).toEqual({ ok: true });
    }

    const after = await callHandler(listener, { type: "resolve-search-provider" });
    expect(after).toEqual({ ok: true, chainEmptyReason: "cooldown", maxToolCalls: 3 });
  });

  it("onInstalled 迁移写点：自动激活整段跳过（flag 已置位）时 get-settings 仍拿迁移后的值", async () => {
    stubStorage({
      syncFixture: { enablePlayerAiQuickAction: false, searchPresetsAutoActivated: true }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "get-settings" });
    expect(before?.settings?.enablePlayerAiQuickAction).toBe(false);

    const onInstalled = vi.mocked(chrome.runtime.onInstalled.addListener).mock.calls[0][0] as unknown as () => Promise<void>;
    await onInstalled();

    const after = await callHandler(listener, { type: "get-settings" });
    expect(after?.settings?.enablePlayerAiQuickAction, "迁移写点必须清 settings 快照").toBe(true);
  });

  it("onInstalled 自动激活写 flag：autoActivate 自己刚暖过的 settings 快照必须被清", async () => {
    stubStorage({
      syncFixture: {
        activeSearchProviderId: "tavily-picked",
        searchProviders: [
          {
            id: "tavily-picked",
            presetId: "tavily",
            name: "Tavily",
            type: "tavily",
            baseUrl: "https://api.tavily.com",
            enabled: true
          }
        ]
      }
    });
    const listener = await importBackground();
    await callHandler(listener, { type: "get-settings" });

    const onInstalled = vi.mocked(chrome.runtime.onInstalled.addListener).mock.calls[0][0] as unknown as () => Promise<void>;
    await onInstalled();

    const after = await callHandler(listener, { type: "get-settings" });
    expect(after?.settings?.searchPresetsAutoActivated).toBe(true);
  });
});

describe("裸落盘写点：区由快照键面表决定（落区 + 写后读）", () => {
  const EXA = {
    ...SEARCH_PROVIDER,
    id: "exa",
    presetId: "exa",
    name: "Exa",
    type: "exa",
    baseUrl: "https://api.exa.ai"
  };

  it("search-providers-delete 的顺序剔除：searchProviderOrder 只落 sync 区，且写后读拿到剔除后的顺序", async () => {
    stubStorage({
      syncFixture: {
        activeSearchProviderId: "",
        webSearchMaxToolCalls: 3,
        searchProviders: [SEARCH_PROVIDER, EXA],
        searchProviderOrder: ["tavily", "exa"]
      },
      localFixture: { searchProviderKeys: { tavily: "tvly-key", exa: "exa-key" } }
    });
    const listener = await importBackground();

    const before = await callHandler(listener, { type: "resolve-search-provider" });
    expect(before?.chain?.map((entry) => entry.provider.id)).toEqual(["tavily", "exa"]);

    await callHandler(listener, { type: "search-providers-delete", providerId: "tavily" });

    expect(setPayloadsFor("sync", "searchProviderOrder")).toEqual([{ searchProviderOrder: ["exa"] }]);
    expect(writtenKeys("local")).not.toContain("searchProviderOrder");

    await callHandler(listener, {
      type: "search-providers-save",
      providers: [EXA, { ...SEARCH_PROVIDER, apiKey: "tvly-key" }]
    });
    const after = await callHandler(listener, { type: "resolve-search-provider" });
    expect(after?.chain?.map((entry) => entry.provider.id)).toEqual(["exa", "tavily"]);
  });

  it("onInstalled 迁移写点：settings 键全落 sync 区（迁移路径不碰 local）", async () => {
    stubStorage({
      syncFixture: { enablePlayerAiQuickAction: false, searchPresetsAutoActivated: true },
      localFixture: { biliscript_idb_v2_migration_done: { version: 2, completedAt: 1 } }
    });
    const listener = await importBackground();

    const onInstalled = vi.mocked(chrome.runtime.onInstalled.addListener).mock.calls[0][0] as unknown as () => Promise<void>;
    await onInstalled();

    expect(writtenKeys("sync")).toContain("enablePlayerAiQuickAction");
    expect(writtenKeys("sync")).toContain("aiBtnDefaultOnMigrated");
    expect(writtenKeys("local")).toEqual([]);

    const after = await callHandler(listener, { type: "get-settings" });
    expect(after?.settings?.enablePlayerAiQuickAction).toBe(true);
  });

  it("onInstalled 自动激活写点：链首与 flag 只落 sync 区，写后读拿到两个新值", async () => {
    stubStorage({ syncFixture: { activeSearchProviderId: "" } });
    const listener = await importBackground();

    const onInstalled = vi.mocked(chrome.runtime.onInstalled.addListener).mock.calls[0][0] as unknown as () => Promise<void>;
    await onInstalled();

    expect(setPayloadsFor("sync", "activeSearchProviderId")).toContainEqual({
      activeSearchProviderId: SMART_SEARCH_ACTIVE_ID
    });
    expect(setPayloadsFor("sync", "searchPresetsAutoActivated")).toContainEqual({
      searchPresetsAutoActivated: true
    });
    expect(writtenKeys("local")).not.toContain("activeSearchProviderId");
    expect(writtenKeys("local")).not.toContain("searchPresetsAutoActivated");

    const after = await callHandler(listener, { type: "get-settings" });
    expect(after?.settings?.activeSearchProviderId).toBe(SMART_SEARCH_ACTIVE_ID);
    expect(after?.settings?.searchPresetsAutoActivated).toBe(true);
  });

  it("静态守卫：background.ts 与 core/*-handlers.ts 不得裸调 chrome.storage.(sync|local).(set|remove) 绕过快照失效", () => {
    const findDirectStorageMutations = (
      files: Array<{ relPath: string; text: string }>
    ): string[] => {
      const violations: string[] = [];
      for (const { relPath, text } of files) {
        const lines = text.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (!/\bchrome\.storage\.(?:sync|local)\.(?:set|remove)\s*\(/.test(line)) return;
          if (
            relPath === "apps/extension/src/entry/background.ts" &&
            line.includes("SILICONFLOW_TRANSLATE_KEY_STORAGE")
          ) {
            return;
          }
          violations.push(`${relPath}:${idx + 1}: ${line.trim()}`);
        });
      }
      return violations;
    };

    const root = process.cwd();
    const coreDir = join(root, "apps", "extension", "src", "core");
    const handlerFiles = readdirSync(coreDir)
      .filter((name) => name.endsWith("-handlers.ts"))
      .sort()
      .map((name) => `apps/extension/src/core/${name}`);
    const scannedPaths = ["apps/extension/src/entry/background.ts", ...handlerFiles];
    expect(handlerFiles.length).toBeGreaterThan(0);

    const scannedFiles = scannedPaths.map((relPath) => ({
      relPath,
      text: readFileSync(join(root, relPath), "utf8")
    }));

    const errorMessage =
      "后台入口/处理器不得直接调用 chrome.storage.(sync|local).(set|remove) 绕过 settings-snapshot 失效，请改用 writeSnapshotKeys 或 invalidatingWrite";
    expect(findDirectStorageMutations(scannedFiles), errorMessage).toEqual([]);

    expect(
      findDirectStorageMutations([
        {
          relPath: "apps/extension/src/entry/background.ts",
          text: 'await chrome.storage.local.set({ [SILICONFLOW_TRANSLATE_KEY_STORAGE]: "k" });\nawait chrome.storage.sync.set({ defaultModel: "x" });'
        },
        {
          relPath: "apps/extension/src/core/provider-handlers.ts",
          text: 'await chrome.storage.local.remove("aiProviderKeys");'
        }
      ])
    ).toEqual([
      'apps/extension/src/entry/background.ts:2: await chrome.storage.sync.set({ defaultModel: "x" });',
      'apps/extension/src/core/provider-handlers.ts:1: await chrome.storage.local.remove("aiProviderKeys");'
    ]);
  });
});

describe("save-settings 去重连风暴与 enableAgentBridge 变更广播", () => {
  it("本地守护进程未启动时保存无关设置不触发桥接端口重连，且 enableAgentBridge 变更会广播通知", async () => {
    const wsCalls: string[] = [];
    class FakeWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 3;
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(url: string) {
        this.url = url;
        wsCalls.push(url);
        queueMicrotask(() => {
          this.onerror?.();
          this.onclose?.();
        });
      }
      send(): void {}
      close(): void {}
    }

    const storageListeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
    stubStorage({
      syncFixture: {
        enableAgentBridge: true,
        agentBridgeUrl: "ws://127.0.0.1:4390/ws",
        readerTheme: "light",
        readerFontSize: 15
      },
      localFixture: {
        [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: "c".repeat(64)
      }
    });
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      permissions: {
        contains: vi.fn(async () => true),
        onAdded: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() }
      },
      alarms: {
        create: vi.fn(),
        clear: vi.fn(async () => true),
        onAlarm: { addListener: vi.fn() }
      },
      storage: {
        ...globalThis.chrome.storage,
        onChanged: {
          addListener: vi.fn((fn: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void) => {
            storageListeners.push(fn);
          }),
          removeListener: vi.fn()
        }
      }
    });

    const flushMicrotasks = async (): Promise<void> => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };

    const listener = await importBackground();
    await vi.waitFor(() => expect(wsCalls.length).toBeGreaterThanOrEqual(1));
    const initialWsCount = wsCalls.length;

    await callHandler(listener, {
      type: "save-settings",
      settings: { readerFontSize: 18, readerTheme: "dark" }
    });
    await callHandler(listener, {
      type: "save-settings",
      settings: { readerLineHeight: 1.8 }
    });
    await flushMicrotasks();

    expect(wsCalls.length).toBe(initialWsCount);

    vi.mocked(chrome.runtime.sendMessage).mockClear();
    for (const onChanged of storageListeners) {
      onChanged(
        { enableAgentBridge: { oldValue: true, newValue: false } },
        "sync"
      );
    }
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: "agent-bridge-enabled-changed",
      enabled: false
    });
  });
});
