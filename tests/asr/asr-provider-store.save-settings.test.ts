import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { normalizeSettingsPatch } from "@biliscript/core/settings/schema";

let syncSetMock: ReturnType<typeof vi.fn>;

async function loadModule() {
  return import("../../apps/extension/src/core/settings-store.js");
}

function extractSetPayload() {
  expect(syncSetMock).toHaveBeenCalledTimes(1);
  return syncSetMock.mock.calls[0][0];
}

beforeEach(() => {
  vi.resetModules();
  resetModuleState();
  syncSetMock = vi.fn(async () => {});
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    storage: {
      ...globalThis.chrome.storage,
      sync: {
        ...globalThis.chrome.storage.sync,
        set: syncSetMock
      }
    }
  });
});

describe("saveSettings ASR 默认项部分保存", () => {
  it("只传 asrAutoFallback 时，payload 仅含该 key 且旧布尔 false 迁移为 on-demand", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({ asrAutoFallback: false });
    const payload = extractSetPayload();
    expect(payload).toEqual({ asrAutoFallback: "on-demand" });
    expect(payload).not.toHaveProperty("activeAsrProviderId");
  });

  it("只传 activeAsrProviderId 时，不覆盖其它 ASR 项", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({ activeAsrProviderId: "p1" });
    expect(extractSetPayload()).toEqual({ activeAsrProviderId: "p1" });
  });

  it("payload 里的 asrProviders 被白名单剔除（写回走 asr-providers-save）", async () => {
    const { saveSettings } = await loadModule();
    const input = {
      asrProviders: [
        { id: "p1", name: "P1", type: "openai-transcriptions", baseUrl: "https://x", model: "m", apiKey: "secret" }
      ]
    };
    const patch = normalizeSettingsPatch(input);
    expect(patch).toEqual({});
    expect(patch).not.toHaveProperty("asrProviders");
    await saveSettings(input);
    expect(syncSetMock).not.toHaveBeenCalled();
  });

  it("ASR 标量与 asrProviders 混合提交时，仅标量落盘", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({
      asrAutoFallback: "manual",
      asrProviders: [{ id: "p1", type: "openai-transcriptions", baseUrl: "https://x", model: "m" }]
    });
    expect(extractSetPayload()).toEqual({ asrAutoFallback: "manual" });
  });

  it("ASR 项与 AI 项混合部分保存，互不影响", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({ overviewSummaryMode: "deep", asrAutoFallback: "manual" });
    const payload = extractSetPayload();
    expect(payload).toEqual({ overviewSummaryMode: "deep", asrAutoFallback: "manual" });
    expect(payload).not.toHaveProperty("defaultModel");
  });

  it("asrAutoFallback 支持三档枚举与旧布尔迁移，非法值归一化为 on-demand", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({ asrAutoFallback: "no" });
    expect(extractSetPayload().asrAutoFallback).toBe("on-demand");
    await saveSettings({ asrAutoFallback: 0 });
    expect(syncSetMock).toHaveBeenLastCalledWith({ asrAutoFallback: "on-demand" });
    await saveSettings({ asrAutoFallback: true });
    expect(syncSetMock).toHaveBeenLastCalledWith({ asrAutoFallback: "always" });
    await saveSettings({ asrAutoFallback: false });
    expect(syncSetMock).toHaveBeenLastCalledWith({ asrAutoFallback: "on-demand" });
    await saveSettings({ asrAutoFallback: "manual" });
    expect(syncSetMock).toHaveBeenLastCalledWith({ asrAutoFallback: "manual" });
  });

  it("undefined 值的 ASR 项不写入 payload", async () => {
    const { saveSettings } = await loadModule();
    await saveSettings({ asrProviders: undefined, asrAutoFallback: "manual" });
    const payload = extractSetPayload();
    expect(payload).toEqual({ asrAutoFallback: "manual" });
    expect(payload).not.toHaveProperty("asrProviders");
  });
});

describe("getMergedSettings ASR 默认项", () => {
  it("空存储时回落为 ASR 标量默认值，快照不含 asrProviders", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome.storage,
        sync: { ...globalThis.chrome.storage.sync, get: vi.fn(async () => ({})) }
      }
    });
    const { getMergedSettings } = await loadModule();
    const s = await getMergedSettings();
    expect(s).not.toHaveProperty("asrProviders");
    expect(s.activeAsrProviderId).toBe("");
    expect(s.asrAutoFallback).toBe("on-demand");
    expect(s.asrLanguage).toBe("auto");
  });

  it("已显式保存 asrAutoFallback: true 的存量存储升级后迁移为 always，不强制写回", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome.storage,
        sync: {
          ...globalThis.chrome.storage.sync,
          get: vi.fn(async (defaults) => ({ ...defaults, asrAutoFallback: true }))
        }
      }
    });
    const { getMergedSettings } = await loadModule();
    const s = await getMergedSettings();
    expect(s.asrAutoFallback).toBe("always");
    expect(syncSetMock).not.toHaveBeenCalled();
  });

  it("存储遗留的 asrProviders 不进设置快照，旧布尔 false 迁移为 on-demand", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome.storage,
        sync: {
          ...globalThis.chrome.storage.sync,
          get: vi.fn(async (defaults) => {
            const stored: Record<string, unknown> = {
              asrProviders: [{ id: "p1", type: "openai-transcriptions", baseUrl: "https://x/", model: "m" }],
              activeAsrProviderId: " p1 ",
              asrAutoFallback: false,
              asrLanguage: "en"
            };
            const out: Record<string, unknown> = {};
            for (const key of Object.keys(defaults)) {
              out[key] = key in stored ? stored[key] : defaults[key];
            }
            return out;
          })
        }
      }
    });
    const { getMergedSettings } = await loadModule();
    const s = await getMergedSettings();
    expect(s).not.toHaveProperty("asrProviders");
    expect(s.activeAsrProviderId).toBe("p1");
    expect(s.asrAutoFallback).toBe("on-demand");
    expect(s.asrLanguage).toBe("en");
  });
});
