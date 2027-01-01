import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { readSearchHealth, recordSearchAttempt } from "../../apps/extension/src/search/search-health.js";
import {
  resetChangedSearchHealth,
  SEARCH_PROVIDER_ORDER_STORAGE,
  searchProviderStore
} from "../../apps/extension/src/search/search-provider-store.js";

let syncStorage: Record<string, unknown>;
let localStorage: Record<string, unknown>;

beforeEach(() => {
  resetModuleState();
  syncStorage = {};
  localStorage = {};
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    storage: {
      ...globalThis.chrome.storage,
      sync: {
        ...globalThis.chrome.storage.sync,
        get: vi.fn(async (keys) => {
          const out: Record<string, unknown> = {};
          const names = Array.isArray(keys) ? keys : [keys];
          for (const k of names) out[k] = syncStorage[k];
          return out;
        }),
        set: vi.fn(async (obj) => { Object.assign(syncStorage, obj); })
      },
      local: {
        ...globalThis.chrome.storage.local,
        get: vi.fn(async (keys) => {
          const out: Record<string, unknown> = {};
          const names = Array.isArray(keys) ? keys : [keys];
          for (const k of names) out[k] = localStorage[k];
          return out;
        }),
        set: vi.fn(async (obj) => { Object.assign(localStorage, obj); })
      }
    }
  });
});

describe("searchProviderStore", () => {
  it("换密钥或改地址只重置相关引擎的冷却，改显示名不重置", async () => {
    const exa = { id: "a", presetId: "exa", type: "exa", baseUrl: "https://api.exa.ai" };
    const tavily = { id: "b", presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com" };
    await searchProviderStore.saveProviders([exa, tavily]);
    const request = { ok: false, latencyMs: 1, failure: "auth" } as const;
    await recordSearchAttempt({ ...request, presetId: "exa" });
    await recordSearchAttempt({ ...request, presetId: "tavily" });
    await resetChangedSearchHealth({ searchProviderKeys: { oldValue: { a: "one" }, newValue: { a: "two" } } });
    expect(Object.keys(await readSearchHealth())).toEqual(["tavily"]);
    await resetChangedSearchHealth({
      searchProviders: { oldValue: [exa, tavily], newValue: [exa, { ...tavily, name: "备用" }] }
    });
    expect(Object.keys(await readSearchHealth())).toEqual(["tavily"]);
    await resetChangedSearchHealth({
      searchProviders: { oldValue: [exa, tavily], newValue: [exa, { ...tavily, baseUrl: "https://other.example" }] }
    });
    expect(await readSearchHealth()).toEqual({});
  });

  it("已保存的豆包搜索改用免 Key 平台后移除旧凭据，不恢复已淘汰的豆包配置；Keenable 保留可选 Key", async () => {
    await searchProviderStore.saveProviders([
      { id: "source", type: "volcengine", presetId: "volcengine", apiKey: crypto.randomUUID(), baseUrl: "https://open.feedcoopapi.com" },
      { id: "old", type: "doubao", presetId: "doubao", baseUrl: "https://open.feedcoopapi.com" }
    ]);
    expect(await searchProviderStore.loadProviders()).toMatchObject([{ id: "source", hasSavedKey: true }]);
    await searchProviderStore.saveProviders([
      { id: "source", type: "keenable", presetId: "keenable", baseUrl: "https://api.keenable.ai", apiKey: "keen-key" }
    ]);
    expect(await searchProviderStore.loadProviders()).toMatchObject([{ type: "keenable", hasSavedKey: true }]);
    expect((localStorage.searchProviderKeys as Record<string, string>).source).toBe("keen-key");
    await searchProviderStore.saveProviders([
      { id: "source", type: "you", presetId: "you", baseUrl: "https://api.you.com" }
    ]);
    expect(await searchProviderStore.loadProviders()).toMatchObject([{ type: "you", hasSavedKey: false }]);
    expect(localStorage.searchProviderKeys).toEqual({});
  });

  it("把原有搜索记录改为 MCP 时不保留原平台密钥", async () => {
    await searchProviderStore.saveProviders([
      { id: "lookup", type: "exa", presetId: "exa", apiKey: "previous", baseUrl: "https://api.exa.ai" }
    ]);
    await searchProviderStore.saveProviders([
      { id: "lookup", type: "mcp", presetId: "mcp", mcpServerName: "local", mcpToolName: "web_search" }
    ]);
    expect(await searchProviderStore.getKey("lookup")).toBe("");
  });

  it("MCP 搜索只保存服务和工具引用，忽略手填的外部地址、密钥和不完整的记录", async () => {
    const provider = {
      id: "m1", presetId: "mcp", type: "mcp", name: "Magpie",
      mcpServerName: "magpie", mcpToolName: "web_search"
    };
    await searchProviderStore.saveProviders([
      { ...provider, baseUrl: "https://ignored.example", apiKey: "unused" },
      { ...provider, id: "m2", mcpToolName: "" }
    ]);
    expect(await searchProviderStore.loadProviders()).toEqual([
      { ...provider, baseUrl: "", enabled: true, hasSavedKey: false }
    ]);
    expect(localStorage.searchProviderKeys).toEqual({});
  });

  it("列表存 sync 的 searchProviders，明文 Key 只存 local 的 searchProviderKeys", async () => {
    await searchProviderStore.saveProviders([
      { id: "search_1", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "tk_1" }
    ]);
    expect(syncStorage.searchProviders).toHaveLength(1);
    expect(JSON.stringify(syncStorage.searchProviders)).not.toContain("tk_1");
    expect((localStorage.searchProviderKeys as Record<string, string>).search_1).toBe("tk_1");
    const list = await searchProviderStore.loadProviders();
    expect(list).toEqual([
      { id: "search_1", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", enabled: true, hasSavedKey: true }
    ]);
  });

  it("保存时空 apiKey 沿用已存 Key 不清除", async () => {
    await searchProviderStore.saveProviders([
      { id: "search_1", presetId: "tavily", type: "tavily", name: "Tavily", baseUrl: "https://api.tavily.com", apiKey: "tk_1" }
    ]);
    await searchProviderStore.saveProviders([
      { id: "search_1", presetId: "tavily", type: "tavily", name: "Tavily", baseUrl: "https://api.tavily.com" }
    ]);
    const list = await searchProviderStore.loadProviders();
    expect(list[0].hasSavedKey).toBe(true);
  });

  it("未知 type 条目不入列表；删除清孤儿 Key", async () => {
    await searchProviderStore.saveProviders([
      { id: "a", presetId: "exa", type: "exa", name: "Exa", baseUrl: "https://api.exa.ai", apiKey: "ek_1" },
      { id: "bad", type: "serpapi", name: "坏条目", baseUrl: "https://x" }
    ]);
    expect((await searchProviderStore.loadProviders()).map((p) => p.id)).toEqual(["a"]);
    const rest = await searchProviderStore.deleteProvider("a");
    expect(rest).toEqual([]);
    expect(localStorage.searchProviderKeys).toEqual({});
  });

  it("searchProviderOrder 键字面量单源，且列表 CRUD 不碰该键", async () => {
    expect(SEARCH_PROVIDER_ORDER_STORAGE).toBe("searchProviderOrder");

    syncStorage[SEARCH_PROVIDER_ORDER_STORAGE] = ["search_1"];
    await searchProviderStore.saveProviders([
      { id: "search_1", presetId: "tavily", type: "tavily", name: "Tavily", baseUrl: "https://api.tavily.com" }
    ]);
    await searchProviderStore.deleteProvider("search_1");

    expect(syncStorage[SEARCH_PROVIDER_ORDER_STORAGE]).toEqual(["search_1"]);
  });
});
