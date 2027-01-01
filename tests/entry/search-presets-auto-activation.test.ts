import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { resetModuleState } from "../setup.js";
import { SEARCH_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { SMART_SEARCH_ACTIVE_ID } from "@biliscript/core/settings/search-mode";
import { planSearchPresetsAutoActivation } from "@biliscript/core/search/search-presets-auto-activation";

const KEYLESS_PRESETS = SEARCH_PROVIDER_PRESETS.filter((preset) => preset.access === "keyless");

const EXPECTED_KEYLESS_RECORDS = KEYLESS_PRESETS.map((preset) => ({
  id: `search_${preset.id}`,
  presetId: preset.id,
  name: preset.name,
  type: preset.type,
  baseUrl: preset.baseUrl,
  enabled: true
}));

describe("planSearchPresetsAutoActivation 决策", () => {
  it("未置位：补齐 keyless 记录 + 写智能哨兵 + 置 flag（§10 第 84 行）", () => {
    const decision = planSearchPresetsAutoActivation({}, []);

    expect(decision.providersToAdd).toEqual(EXPECTED_KEYLESS_RECORDS);
    expect(decision.activeSearchProviderId).toBe(SMART_SEARCH_ACTIVE_ID);
    expect(decision.shouldWriteFlag).toBe(true);
  });

  it("已有同 presetId 记录（含生成式 id）→ 不重建、不返回改写（判据是 presetId 而非 id）", () => {
    const decision = planSearchPresetsAutoActivation({}, [{ id: "my-firecrawl", presetId: "firecrawl" }]);

    expect(decision.providersToAdd.map((record) => record.id)).toEqual([
      "search_keenable",
      "search_tavily"
    ]);
  });

  it("已有链首指向存在记录 → 不重排不改写（决策不携带 activeSearchProviderId）", () => {
    const decision = planSearchPresetsAutoActivation({ activeSearchProviderId: "my-firecrawl" }, [
      { id: "my-firecrawl", presetId: "firecrawl" }
    ]);

    expect(decision.activeSearchProviderId).toBeUndefined();
    expect(decision.shouldWriteFlag).toBe(true);
  });

  it("链首为空或悬空（指向不存在的记录）→ 写智能哨兵（不再写 search_firecrawl）", () => {
    for (const activeId of ["", "  ", "search_brave"]) {
      const decision = planSearchPresetsAutoActivation({ activeSearchProviderId: activeId }, [
        { id: "tavily-picked", presetId: "tavily" }
      ]);

      expect(decision.activeSearchProviderId).toBe(SMART_SEARCH_ACTIVE_ID);
    }
  });

  it("链首已是智能哨兵 → 不重写（哨兵不算悬空，§6.8）", () => {
    const decision = planSearchPresetsAutoActivation({ activeSearchProviderId: SMART_SEARCH_ACTIVE_ID }, [
      { id: "tavily-picked", presetId: "tavily" }
    ]);

    expect(decision.activeSearchProviderId).toBeUndefined();
    expect(decision.shouldWriteFlag).toBe(true);
  });

  it("flag 已置位 → 整体跳过：不加记录、不动链首、不重写 flag", () => {
    const decision = planSearchPresetsAutoActivation(
      { searchPresetsAutoActivated: true, activeSearchProviderId: "" },
      []
    );

    expect(decision).toEqual({ providersToAdd: [], shouldWriteFlag: false });
  });
});

let syncFixture: Record<string, unknown>;
let localFixture: Record<string, unknown>;
let syncSetMock: Mock;
let localSetMock: Mock;
let failProviderWrite: boolean;

function readFixture(fixture: Record<string, unknown>, keys: unknown): Record<string, unknown> {
  const requested = (
    Array.isArray(keys) ? keys : keys && typeof keys === "object" ? Object.keys(keys) : [keys]
  ) as string[];
  const out: Record<string, unknown> = {};
  for (const key of requested) {
    if (key in fixture) out[key] = fixture[key];
  }
  return out;
}

function stubBackgroundStorage() {
  syncFixture = {};
  localFixture = {};
  failProviderWrite = false;
  syncSetMock = vi.fn(async (obj: Record<string, unknown>) => {
    if (failProviderWrite && "searchProviders" in obj) {
      throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
    }
    Object.assign(syncFixture, obj);
  });
  localSetMock = vi.fn(async (obj: Record<string, unknown>) => {
    Object.assign(localFixture, obj);
  });
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome?.runtime,
      lastError: null,
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: vi.fn((_message, callback) => {
        callback?.({ ok: true });
        return undefined;
      }),
      getManifest: vi.fn(() => ({ version: "2.0.0" })),
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn() }
    },
    tabs: { ...globalThis.chrome?.tabs, onUpdated: { addListener: vi.fn() } },
    storage: {
      ...globalThis.chrome?.storage,
      sync: {
        ...globalThis.chrome?.storage?.sync,
        get: vi.fn(async (keys: unknown) => readFixture(syncFixture, keys)),
        set: syncSetMock
      },
      local: {
        ...globalThis.chrome?.storage?.local,
        get: vi.fn(async (keys: unknown) => readFixture(localFixture, keys)),
        set: localSetMock
      }
    }
  });
}

async function importOnInstalledListener(): Promise<() => Promise<void>> {
  await import("../../apps/extension/src/entry/background.js");
  return vi.mocked(chrome.runtime.onInstalled.addListener).mock.calls[0][0] as unknown as () => Promise<void>;
}

function syncWriterPayloads(): Array<Record<string, unknown>> {
  return syncSetMock.mock.calls.map((call) => call[0] as Record<string, unknown>);
}

beforeEach(() => {
  resetModuleState();
  stubBackgroundStorage();
});

describe("onInstalled 免 Key 预设自动激活接线", () => {
  it("首次安装：补齐 keyless 记录 + 写智能哨兵，flag 最后写，且不写任何 Key", async () => {
    const onInstalled = await importOnInstalledListener();

    await onInstalled();

    expect(syncFixture.searchProviders).toEqual(EXPECTED_KEYLESS_RECORDS);
    expect(syncFixture.activeSearchProviderId).toBe(SMART_SEARCH_ACTIVE_ID);
    expect(syncFixture.searchPresetsAutoActivated).toBe(true);
    expect(localFixture.searchProviderKeys).toEqual({});

    const payloads = syncWriterPayloads();
    const providerWriteIndex = payloads.findIndex((obj) => "searchProviders" in obj);
    const activeWriteIndex = payloads.findIndex((obj) => Object.keys(obj).join(",") === "activeSearchProviderId");
    const flagWriteIndex = payloads.findIndex((obj) => Object.keys(obj).join(",") === "searchPresetsAutoActivated");
    expect(providerWriteIndex).toBeGreaterThan(-1);
    expect(activeWriteIndex).toBeGreaterThan(providerWriteIndex);
    expect(flagWriteIndex).toBeGreaterThan(activeWriteIndex);
    expect(flagWriteIndex).toBe(payloads.length - 1);
  });

  it("已有链首指向存在记录 → 不重排不改写；补齐不新增同 presetId 记录", async () => {
    syncFixture.activeSearchProviderId = "tavily-picked";
    syncFixture.searchProviders = [
      { id: "tavily-picked", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", enabled: true }
    ];
    const onInstalled = await importOnInstalledListener();

    await onInstalled();

    expect(syncFixture.activeSearchProviderId).toBe("tavily-picked");
    const records = syncFixture.searchProviders as Array<Record<string, unknown>>;
    expect(records.filter((record) => record.presetId === "tavily")).toEqual([
      { id: "tavily-picked", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com", enabled: true }
    ]);
    expect(records.map((record) => record.id)).toEqual([
      "tavily-picked",
      "search_keenable",
      "search_firecrawl"
    ]);
  });

  it("flag 最后写：记录写入失败 → flag 不写；下一次 onInstalled 重试整段", async () => {
    const onInstalled = await importOnInstalledListener();
    failProviderWrite = true;

    await onInstalled();

    expect(syncFixture.searchProviders).toBeUndefined();
    expect(syncFixture.searchPresetsAutoActivated).not.toBe(true);

    failProviderWrite = false;
    await onInstalled();

    expect(syncFixture.searchProviders).toEqual(EXPECTED_KEYLESS_RECORDS);
    expect(syncFixture.searchPresetsAutoActivated).toBe(true);
  });

  it("flag 置位后（用户删光记录）→ 不再自动激活：不加记录、不动链首", async () => {
    syncFixture.searchPresetsAutoActivated = true;
    syncFixture.activeSearchProviderId = "";
    const onInstalled = await importOnInstalledListener();

    await onInstalled();

    expect(syncFixture.searchProviders).toBeUndefined();
    expect(syncFixture.activeSearchProviderId).toBe("");
  });
});
