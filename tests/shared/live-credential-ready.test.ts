// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasReadyLiveCredential,
  readLiveCredentialReady,
  watchLiveCredentialReady
} from "../../apps/extension/src/shared/live-credential-ready.js";

describe("shared/live-credential-ready: 轻量实时伴看凭证就绪态判定", () => {
  beforeEach(async () => {
    await chrome.storage.sync.set({ liveProviders: [], aiProviders: [] });
    await chrome.storage.local.set({ liveProviderKeys: {}, aiProviderKeys: {} });
    vi.clearAllMocks();
  });

  it("全新空配置、未配置密钥或平台全部停用时返回 false", () => {
    expect(hasReadyLiveCredential({})).toBe(false);
    expect(hasReadyLiveCredential({ liveProviders: [], liveProviderKeys: {} })).toBe(false);
    expect(
      hasReadyLiveCredential({
        liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }],
        liveProviderKeys: {}
      })
    ).toBe(false);
    expect(
      hasReadyLiveCredential({
        liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }],
        liveProviderKeys: { "moss-1": "   " }
      })
    ).toBe(false);
    expect(
      hasReadyLiveCredential({
        liveProviders: [{ id: "moss-1", type: "moss-live", enabled: false }],
        liveProviderKeys: { "moss-1": "sk-moss-valid" }
      })
    ).toBe(false);
  });

  it("存在至少 1 个启用且持有非空密钥的 MOSS Live 平台时返回 true", () => {
    expect(
      hasReadyLiveCredential({
        liveProviders: [
          { id: "moss-off", type: "moss-live", enabled: false },
          { id: "moss-on", type: "moss-live", enabled: true }
        ],
        liveProviderKeys: {
          "moss-off": "sk-off",
          "moss-on": "sk-live-ok"
        }
      })
    ).toBe(true);
  });

  it("Gemini Live 依赖官方端点与已启用的官方 Gemini AI 平台非空密钥", () => {
    const geminiLive = [{ id: "gem-live", type: "gemini-live", presetId: "gemini-live", enabled: true }];
    const officialGeminiAi = [
      { id: "ai-gem", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true }
    ];

    expect(
      hasReadyLiveCredential({
        liveProviders: geminiLive,
        aiProviders: officialGeminiAi,
        aiProviderKeys: { "ai-gem": "AIza-valid" }
      })
    ).toBe(true);

    expect(
      hasReadyLiveCredential({
        liveProviders: geminiLive,
        aiProviders: [{ ...officialGeminiAi[0], baseUrl: "" }],
        aiProviderKeys: { "ai-gem": "AIza-valid" }
      })
    ).toBe(true);

    expect(
      hasReadyLiveCredential({
        liveProviders: geminiLive,
        aiProviders: officialGeminiAi,
        aiProviderKeys: { "ai-gem": "" }
      })
    ).toBe(false);

    expect(
      hasReadyLiveCredential({
        liveProviders: geminiLive,
        aiProviders: [{ ...officialGeminiAi[0], enabled: false }],
        aiProviderKeys: { "ai-gem": "AIza-valid" }
      })
    ).toBe(false);

    expect(
      hasReadyLiveCredential({
        liveProviders: geminiLive,
        aiProviders: [{ ...officialGeminiAi[0], baseUrl: "https://proxy.example.com" }],
        aiProviderKeys: { "ai-gem": "AIza-valid" }
      })
    ).toBe(false);

    expect(
      hasReadyLiveCredential({
        liveProviders: [{ ...geminiLive[0], baseUrl: "https://proxy.example.com" }],
        aiProviders: officialGeminiAi,
        aiProviderKeys: { "ai-gem": "AIza-valid" }
      })
    ).toBe(false);
  });

  it("readLiveCredentialReady 与 watchLiveCredentialReady 实时响应 sync/local 存储变更", async () => {
    expect(await readLiveCredentialReady()).toBe(false);

    const observed: boolean[] = [];
    const unsubscribe = watchLiveCredentialReady((ready) => {
      observed.push(ready);
    });
    await vi.waitFor(() => {
      expect(observed).toEqual([false]);
    });

    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string
    ) => void;

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "moss-1": "sk-moss-123" }
    });
    storageListener({ liveProviderKeys: { newValue: { "moss-1": "sk-moss-123" } } }, "local");
    await vi.waitFor(() => {
      expect(observed).toEqual([false, true]);
    });

    storageListener({ liveProviders: { newValue: [{ id: "moss-1", type: "moss-live", enabled: true }] } }, "sync");
    await Promise.resolve();
    await Promise.resolve();
    expect(observed).toEqual([false, true]);

    await chrome.storage.local.set({ liveProviderKeys: {} });
    storageListener({ liveProviderKeys: { newValue: {} } }, "local");
    await vi.waitFor(() => {
      expect(observed).toEqual([false, true, false]);
    });

    unsubscribe();
    await chrome.storage.local.set({ liveProviderKeys: { "moss-1": "sk-after-unsub" } });
    storageListener({ liveProviderKeys: { newValue: { "moss-1": "sk-after-unsub" } } }, "local");
    await Promise.resolve();
    await Promise.resolve();
    expect(observed).toEqual([false, true, false]);
  });
});
