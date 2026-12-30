import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  normalizeLiveProvider,
  resolveActiveLiveProviderId,
  liveProviderStore,
  LIVE_PROVIDERS_STORAGE,
  LIVE_PROVIDER_KEYS_STORAGE
} from "../../apps/extension/src/live/live-provider-store.js";
import {
  resolveLiveModelsUrl,
  resolveLiveVoicesUrl,
  listLiveModels,
  listLiveVoices,
  testLiveConnection
} from "../../apps/extension/src/live/live-provider-probe.js";

function installStorageStub() {
  const sync: Record<string, unknown> = {};
  const local: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    runtime: { lastError: null },
    storage: {
      sync: {
        get: vi.fn(async (keys: unknown) => {
          const names = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys || {});
          const res: Record<string, unknown> = {};
          for (const k of names) {
            if (k in sync) res[k] = sync[k];
          }
          return res;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          Object.assign(sync, obj);
        })
      },
      local: {
        get: vi.fn(async (keys: unknown) => {
          const names = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys || {});
          const res: Record<string, unknown> = {};
          for (const k of names) {
            if (k in local) res[k] = local[k];
          }
          return res;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          Object.assign(local, obj);
        })
      }
    }
  });
  return { sync, local };
}

beforeEach(() => {
  resetModuleState();
  vi.unstubAllGlobals();
});

describe("normalizeLiveProvider", () => {
  it("normalizes a valid live provider with defaults", () => {
    const normalized = normalizeLiveProvider({
      id: "moss-1"
    });
    expect(normalized).toEqual({
      id: "moss-1",
      presetId: "moss-live",
      name: "MOSS Live",
      type: "moss-live",
      baseUrl: "https://api.moss.cn",
      model: "moss-live-1.0",
      enabled: true
    });
  });

  it("returns null for non-moss-live type or missing id", () => {
    expect(normalizeLiveProvider({ id: "p1", type: "openai" })).toBeNull();
    expect(normalizeLiveProvider({ type: "moss-live" })).toBeNull();
    expect(normalizeLiveProvider(null)).toBeNull();
  });

  it("keeps a trimmed voiceId and omits empty selections", () => {
    expect(normalizeLiveProvider({ id: "moss-1", voiceId: " voice-1 " })?.voiceId).toBe("voice-1");
    expect(normalizeLiveProvider({ id: "moss-1" })?.voiceId).toBeUndefined();
    expect(normalizeLiveProvider({ id: "moss-1", voiceId: "   " })?.voiceId).toBeUndefined();
  });

  it("migrates legacy official api.mosi.cn moss-live URLs to api.moss.cn without touching custom hosts", () => {
    expect(normalizeLiveProvider({ id: "m1", baseUrl: "https://api.mosi.cn" })?.baseUrl)
      .toBe("https://api.moss.cn");
    expect(normalizeLiveProvider({ id: "m2", baseUrl: "https://api.mosi.cn/v1/" })?.baseUrl)
      .toBe("https://api.moss.cn/v1");
    expect(normalizeLiveProvider({ id: "m3", baseUrl: "https://api.mosi.cn:8080" })?.baseUrl)
      .toBe("https://api.mosi.cn:8080");
    expect(normalizeLiveProvider({ id: "m4", baseUrl: "https://api.mosi.cn.evil.test" })?.baseUrl)
      .toBe("https://api.mosi.cn.evil.test");
  });
});

describe("resolveActiveLiveProviderId", () => {
  it("returns requested id when present in provider list", () => {
    const providers = [{ id: "p1" }, { id: "p2" }];
    expect(resolveActiveLiveProviderId(providers, "p2")).toBe("p2");
  });

  it("falls back to first provider when requested id is not found", () => {
    const providers = [{ id: "p1" }, { id: "p2" }];
    expect(resolveActiveLiveProviderId(providers, "p99")).toBe("p1");
    expect(resolveActiveLiveProviderId(providers, "")).toBe("p1");
  });

  it("returns empty string when list is empty", () => {
    expect(resolveActiveLiveProviderId([], "p1")).toBe("");
  });
});

describe("liveProviderStore CRUD and storage isolation", () => {
  it("saves provider list to sync and API key to local storage", async () => {
    const { sync, local } = installStorageStub();

    await liveProviderStore.saveProviders([
      {
        id: "moss-live-1",
        presetId: "moss-live",
        name: "MOSS Live",
        type: "moss-live",
        baseUrl: "https://api.moss.cn",
        model: "moss-live-1.0",
        enabled: true,
        apiKey: "sk-moss-secret-123"
      }
    ]);

    expect(sync[LIVE_PROVIDERS_STORAGE]).toBeDefined();
    const savedSyncList = sync[LIVE_PROVIDERS_STORAGE] as Array<{ id?: string; apiKey?: string }>;
    expect(savedSyncList).toHaveLength(1);
    expect(savedSyncList[0].id).toBe("moss-live-1");
    expect(savedSyncList[0].apiKey).toBeUndefined();

    expect(local[LIVE_PROVIDER_KEYS_STORAGE]).toBeDefined();
    const savedKeys = local[LIVE_PROVIDER_KEYS_STORAGE] as Record<string, string>;
    expect(savedKeys["moss-live-1"]).toBe("sk-moss-secret-123");

    const loaded = await liveProviderStore.loadProviders();
    expect(loaded[0].hasSavedKey).toBe(true);
  });

  it("deletes provider from sync list and removes its key from local storage", async () => {
    const { sync, local } = installStorageStub();

    await liveProviderStore.saveProviders([
      {
        id: "moss-1",
        presetId: "moss-live",
        name: "MOSS 1",
        type: "moss-live",
        baseUrl: "https://api.moss.cn",
        model: "moss-live-1.0",
        enabled: true,
        apiKey: "sk-1"
      },
      {
        id: "moss-2",
        presetId: "moss-live",
        name: "MOSS 2",
        type: "moss-live",
        baseUrl: "https://api.moss.cn",
        model: "moss-live-1.0",
        enabled: true,
        apiKey: "sk-2"
      }
    ]);

    await liveProviderStore.deleteProvider("moss-1");

    const syncList = sync[LIVE_PROVIDERS_STORAGE] as Array<{ id?: string }>;
    expect(syncList.map((p) => p.id)).toEqual(["moss-2"]);

    const keys = local[LIVE_PROVIDER_KEYS_STORAGE] as Record<string, string>;
    expect(keys["moss-1"]).toBeUndefined();
    expect(keys["moss-2"]).toBe("sk-2");
  });
});

describe("resolveLiveVoicesUrl & listLiveVoices", () => {
  it("normalizes baseUrl into the /v1/audio/voices endpoint", () => {
    expect(resolveLiveVoicesUrl("https://api.moss.cn")).toBe("https://api.moss.cn/v1/audio/voices");
    expect(resolveLiveVoicesUrl("https://api.moss.cn/v1")).toBe("https://api.moss.cn/v1/audio/voices");
    expect(resolveLiveVoicesUrl("https://api.moss.cn/v1/realtime")).toBe("https://api.moss.cn/v1/audio/voices");
    expect(resolveLiveVoicesUrl("https://api.moss.cn/v1/audio/voices")).toBe("https://api.moss.cn/v1/audio/voices");
    expect(resolveLiveVoicesUrl("")).toBe("");
  });

  it("pages through the voice library and falls back to id for empty names", async () => {
    installStorageStub();
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const sendMessage = vi.fn((rawMsg: unknown, cb?: (r: unknown) => void) => {
      const msg = rawMsg as { type?: string; url?: string; headers?: Record<string, string> } | null;
      if (msg?.type !== "provider-http" || !msg.url) return;
      requests.push({ url: msg.url, headers: msg.headers ?? {} });
      if (!msg.url.includes("after=")) {
        cb?.({
          ok: true,
          status: 200,
          body: JSON.stringify({
            data: [
              { id: "voice-1", name: "Alice" },
              { id: "voice-2", name: "  " }
            ],
            has_more: true,
            next_cursor: "cursor-2"
          })
        });
        return;
      }
      cb?.({
        ok: true,
        status: 200,
        body: JSON.stringify({
          data: [
            { id: "voice-3", name: "Bob" },
            { id: "voice-1", name: "Alice" }
          ],
          has_more: false
        })
      });
    });
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: { ...globalThis.chrome.runtime, sendMessage }
    });

    const result = await listLiveVoices({ baseUrl: "https://api.moss.cn", apiKey: "sk-moss" });

    expect(result).toEqual({
      ok: true,
      voices: [
        { id: "voice-1", name: "Alice" },
        { id: "voice-2", name: "voice-2" },
        { id: "voice-3", name: "Bob" }
      ]
    });
    expect(requests[0].url).toContain("limit=150");
    expect(requests[0].url).not.toContain("after=");
    expect(requests[1].url).toContain("after=cursor-2");
    expect(requests[0].headers.authorization).toBe("Bearer sk-moss");
  });

  it("reports a missing key without issuing a request", async () => {
    installStorageStub();
    const sendMessage = vi.fn();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: { ...globalThis.chrome.runtime, sendMessage }
    });
    const result = await listLiveVoices({ baseUrl: "https://api.moss.cn" });
    expect(result).toEqual({ ok: false, error: "请先填写 API Key" });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("resolveLiveModelsUrl, listLiveModels & testLiveConnection", () => {
  it("normalizes baseUrl into /v1/models HTTP endpoint", () => {
    expect(resolveLiveModelsUrl("https://api.moss.cn")).toBe("https://api.moss.cn/v1/models");
    expect(resolveLiveModelsUrl("https://api.moss.cn/v1")).toBe("https://api.moss.cn/v1/models");
    expect(resolveLiveModelsUrl("https://api.moss.cn/v1/realtime")).toBe("https://api.moss.cn/v1/models");
  });

  it("fetches /v1/models via background proxy and guarantees moss-live-1.0 in list", async () => {
    installStorageStub();
    const sendMessage = vi.fn((rawMsg: unknown, cb?: (r: unknown) => void) => {
      const msg = rawMsg as { type?: string } | null;
      if (msg?.type === "provider-http") {
        cb?.({
          ok: true,
          status: 200,
          body: JSON.stringify({ data: [{ id: "moss-tts-2.0" }] })
        });
      }
    });
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: { ...globalThis.chrome.runtime, sendMessage }
    });

    const listRes = await listLiveModels({
      baseUrl: "https://api.moss.cn",
      apiKey: "sk-moss-test"
    });
    expect(listRes).toEqual({
      ok: true,
      models: ["moss-live-1.0", "moss-tts-2.0"]
    });

    const testRes = await testLiveConnection({
      baseUrl: "https://api.moss.cn",
      model: "moss-live-1.0",
      apiKey: "sk-moss-test"
    });
    expect(testRes).toEqual({ ok: true });
  });
});
