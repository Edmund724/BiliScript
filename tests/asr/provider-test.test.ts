import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

const probeClient = vi.hoisted(() => ({
  probeAsrProviderViaOffscreen: vi.fn(
    async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })
  )
}));

vi.mock("../../apps/extension/src/asr/offscreen-bridge.page.js", () => probeClient);

let fetchMock: ReturnType<typeof vi.fn>;
let localStorage: Record<string, unknown>;

async function loadModule() {
  return import("../../apps/extension/src/asr/provider-test.js");
}

beforeEach(() => {
  vi.resetModules();
  resetModuleState();
  localStorage = {};
  probeClient.probeAsrProviderViaOffscreen.mockClear();
  probeClient.probeAsrProviderViaOffscreen.mockResolvedValue({ ok: true });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    permissions: {
      contains: vi.fn(async () => true)
    },
    storage: {
      ...globalThis.chrome.storage,
      sync: {
        ...globalThis.chrome.storage.sync,
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {})
      },
      local: {
        ...globalThis.chrome.storage.local,
        get: vi.fn(async (keys) => {
          const names = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of names) {
            const key = String(k);
            out[key] = localStorage[key];
          }
          return out;
        }),
        set: vi.fn(async (obj) => { Object.assign(localStorage, obj); }),
        remove: vi.fn(async (keys) => {
          const names = Array.isArray(keys) ? keys : [keys];
          for (const k of names) {
            delete localStorage[String(k)];
          }
        })
      }
    }
  });
});

function baseProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    presetId: "custom",
    name: "P1",
    type: "openai-transcriptions",
    baseUrl: "https://example.com/v1",
    model: "m",
    ...overrides
  };
}

describe("testAsrConnection 输入预检（不发请求、不连端口）", () => {
  it("非法入参或非法 type 的 provider：回可读错误，探针客户端零调用", async () => {
    const { testAsrConnection } = await loadModule();
    expect((await testAsrConnection({ id: "p1", type: "random-type", baseUrl: "x", model: "y" })).ok).toBe(false);
    expect((await testAsrConnection({ baseUrl: "x", model: "y" })).ok).toBe(false);
    expect((await testAsrConnection(null)).ok).toBe(false);
    expect(probeClient.probeAsrProviderViaOffscreen).not.toHaveBeenCalled();
  });

  it("baseUrl / 模型名缺失：各自的本地文案，不连端口", async () => {
    const { testAsrConnection } = await loadModule();
    expect(await testAsrConnection(baseProvider({ baseUrl: "", apiKey: "sk-1" }))).toEqual({
      ok: false,
      error: "请填写 baseUrl"
    });
    expect(await testAsrConnection(baseProvider({ model: "", apiKey: "sk-1" }))).toEqual({
      ok: false,
      error: "请填写模型名"
    });
    expect(probeClient.probeAsrProviderViaOffscreen).not.toHaveBeenCalled();
  });
});

describe("testAsrConnection 委派：草稿入参原样交给 offscreen 真链路", () => {
  it("页面侧不发任何请求（请求构造归 offscreen 的真适配器）", async () => {
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection(baseProvider({ apiKey: "sk-1" }));
    expect(resp).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("已存平台：按 id 代查已存 Key 一并送进探针任务", async () => {
    localStorage.asrProviderKeys = { p1: "stored-key-1" };
    const { testAsrConnection } = await loadModule();
    await testAsrConnection(baseProvider());
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "stored-key-1" })
    );
  });

  it("新增平台（无 id、Key 随参携带）：直接归一化并携带表单 Key", async () => {
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      name: "SiliconFlow 硅基流动（免费）",
      type: "openai-transcriptions",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "XingChenAGI/XingChenASR-V3.2",
      apiKey: "sk-1"
    });
    expect(resp.ok).toBe(true);
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "custom",
      type: "openai-transcriptions",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "XingChenAGI/XingChenASR-V3.2",
      apiKey: "sk-1",
      language: "auto"
    });
  });

  it("未保存的本地无密钥 Whisper 探针（无 id 且无 apiKey）：正常放行并空串传参", async () => {
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:8080/v1/",
      model: "whisper-1",
      apiKey: ""
    });
    expect(resp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "custom",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "whisper-1",
      apiKey: "",
      language: "auto"
    });
  });

  it("语言档位取全局设置 asrLanguage（探针与实际转写验同一条语言链路）", async () => {
    vi.mocked(globalThis.chrome.storage.sync.get).mockResolvedValue({ asrLanguage: "en" });
    const { testAsrConnection } = await loadModule();
    await testAsrConnection(baseProvider({ apiKey: "sk-1" }));
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith(
      expect.objectContaining({ language: "en" })
    );
  });

  it("探针失败：文案原样透传，不二次改写", async () => {
    probeClient.probeAsrProviderViaOffscreen.mockResolvedValue({
      ok: false,
      error: 'HTTP 401: {"code":30014,"message":"Token is invalid."}'
    });
    const { testAsrConnection } = await loadModule();
    expect(await testAsrConnection(baseProvider({ apiKey: "bad" }))).toEqual({
      ok: false,
      error: 'HTTP 401: {"code":30014,"message":"Token is invalid."}'
    });
  });

  it("DeepSeek ASR：无须模型名，复用 AI 平台官方 DeepSeek Key 发起探针", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        sendMessage: vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
          const reply =
            msg.type === "ai-providers-list"
              ? {
                  ok: true,
                  providers: [
                    {
                      id: "p_ds",
                      presetId: "deepseek",
                      name: "DeepSeek",
                      baseUrl: "https://api.deepseek.com/anthropic",
                      protocol: "anthropic",
                      enabled: true,
                      hasSavedKey: true
                    }
                  ]
                }
              : msg.type === "get-ai-provider-key"
                ? { ok: true, apiKey: "sk-ds-shared" }
                : { ok: false };
          cb?.(reply);
          return Promise.resolve(reply);
        })
      }
    });
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      presetId: "deepseek-asr",
      type: "deepseek-asr",
      baseUrl: "https://api.deepseek.com/v1",
      model: ""
    });
    expect(resp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "deepseek-asr",
      type: "deepseek-asr",
      baseUrl: "https://api.deepseek.com/v1",
      model: "",
      apiKey: "sk-ds-shared",
      language: "auto"
    });
  });

  it("腾讯云 ASR：局部修改单个凭证字段时与已存 SecretId/SecretKey 合并后探针", async () => {
    localStorage.asrProviderKeys = {
      asr_tx: JSON.stringify({ secretId: "old-id", secretKey: "old-key" })
    };
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      id: "asr_tx",
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "16k_zh",
      secretId: "new-id",
      secretKey: ""
    });
    expect(resp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "16k_zh",
      apiKey: JSON.stringify({ secretId: "new-id", secretKey: "old-key" }),
      language: "auto"
    });

    await testAsrConnection({
      id: "asr_tx",
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "16k_zh",
      appId: " 1250000001 "
    });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "16k_zh",
      apiKey: JSON.stringify({ secretId: "old-id", secretKey: "old-key", appId: "1250000001" }),
      language: "auto"
    });
  });

  it("腾讯云 ASR：model 为 auto 或留空时归一化为 auto 并放行连接测试", async () => {
    const { testAsrConnection } = await loadModule();
    const autoResp = await testAsrConnection({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      secretId: "id-auto",
      secretKey: "key-auto"
    });
    expect(autoResp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      apiKey: JSON.stringify({ secretId: "id-auto", secretKey: "key-auto" }),
      language: "auto"
    });

    const emptyModelResp = await testAsrConnection({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "",
      secretId: "id-empty",
      secretKey: "key-empty"
    });
    expect(emptyModelResp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      apiKey: JSON.stringify({ secretId: "id-empty", secretKey: "key-empty" }),
      language: "auto"
    });
  });

  it("腾讯云 ASR 连接测试会先清除极速版按月耗尽缓存，非腾讯云平台不触碰该缓存", async () => {
    const { TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE } = await import(
      "../../apps/extension/src/asr/tencent-flash-quota.js"
    );
    localStorage[TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE] = "2026-12";
    const { testAsrConnection } = await loadModule();

    await testAsrConnection(baseProvider({ apiKey: "sk-1" }));
    expect(localStorage[TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]).toBe("2026-12");

    await testAsrConnection({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      secretId: "id-clear",
      secretKey: "key-clear",
      appId: "1250000001"
    });
    expect(localStorage[TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]).toBeUndefined();
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      apiKey: JSON.stringify({ secretId: "id-clear", secretKey: "key-clear", appId: "1250000001" }),
      language: "auto"
    });
  });

  it("DeepSeek ASR 缺少官方 AI Key 时直接返回可读状态文案，不连探针端口", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        sendMessage: vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
          const reply = { ok: true, providers: [] };
          cb?.(reply);
          return Promise.resolve(reply);
        })
      }
    });
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      presetId: "deepseek-asr",
      type: "deepseek-asr",
      baseUrl: "https://api.deepseek.com/v1",
      model: ""
    });
    expect(resp).toEqual({ ok: false, error: "尚未配置官方 DeepSeek AI Key" });
    expect(probeClient.probeAsrProviderViaOffscreen).not.toHaveBeenCalled();
  });

  it("Magpie ASR 连接测试复用 AI 平台网关地址与可选 Key，缺失时使用默认地址免 Key", async () => {
    let providers: Array<Record<string, unknown>> = [
      {
        id: "p_magpie",
        presetId: "magpie",
        name: "Magpie",
        baseUrl: "http://127.0.0.1:4100/v1",
        enabled: true,
        hasSavedKey: true
      }
    ];
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        sendMessage: vi.fn((msg: Record<string, unknown>, cb?: (resp: unknown) => void) => {
          const reply =
            msg.type === "ai-providers-list"
              ? { ok: true, providers }
              : msg.type === "get-ai-provider-key" && msg.providerId === "p_magpie"
                ? { ok: true, apiKey: "gateway-key" }
                : { ok: false };
          cb?.(reply);
          return Promise.resolve(reply);
        })
      }
    });
    const { testAsrConnection } = await loadModule();
    const linked = await testAsrConnection({
      presetId: "magpie",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:3425/v1",
      model: "workbuddy/workbuddy-transcribe"
    });
    expect(linked).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "magpie",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:4100/v1",
      model: "workbuddy/workbuddy-transcribe",
      apiKey: "gateway-key",
      language: "auto"
    });

    providers = [];
    const fallback = await testAsrConnection({
      presetId: "magpie",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:3425/v1",
      model: "workbuddy/workbuddy-transcribe"
    });
    expect(fallback).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenLastCalledWith({
      presetId: "magpie",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:3425/v1",
      model: "workbuddy/workbuddy-transcribe",
      apiKey: "",
      language: "auto"
    });
  });
});

describe("testAsrConnection 流式测试连接", () => {
  it("自定义流式端点：透传流式字段与独立语言，不要求批量模型", async () => {
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      streaming: true,
      presetId: "custom-streaming",
      type: "custom-streaming",
      baseUrl: "",
      model: "",
      streamingUrl: "ws://localhost:8080/asr",
      streamingModel: "",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json",
      apiKey: ""
    });
    expect(resp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "custom-streaming",
      type: "custom-streaming",
      baseUrl: "",
      model: "",
      apiKey: "",
      language: "en",
      streaming: true,
      streamingUrl: "ws://localhost:8080/asr",
      streamingModel: "",
      streamingLanguage: "en",
      streamingProtocol: "pcm-json"
    });
  });

  it("腾讯流式测试连接合并已存凭据并透传流式引擎", async () => {
    localStorage.asrProviderKeys = {
      asr_tx: JSON.stringify({ secretId: "old-id", secretKey: "old-key", appId: "1250000000" })
    };
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      id: "asr_tx",
      streaming: true,
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
      streamingModel: "16k_zh",
      streamingLanguage: "zh",
      streamingProtocol: "tencent-realtime"
    });
    expect(resp).toEqual({ ok: true });
    expect(probeClient.probeAsrProviderViaOffscreen).toHaveBeenCalledWith({
      presetId: "tencent-asr",
      type: "tencent-asr",
      baseUrl: "https://asr.tencentcloudapi.com",
      model: "auto",
      apiKey: JSON.stringify({ secretId: "old-id", secretKey: "old-key", appId: "1250000000" }),
      language: "zh",
      streaming: true,
      streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
      streamingModel: "16k_zh",
      streamingLanguage: "zh",
      streamingProtocol: "tencent-realtime"
    });
  });

  it("非流式平台拒绝流式测试连接，不连探针端口", async () => {
    const { testAsrConnection } = await loadModule();
    const resp = await testAsrConnection({
      streaming: true,
      presetId: "custom",
      type: "openai-transcriptions",
      baseUrl: "https://example.com/v1",
      model: "whisper-1",
      apiKey: "sk-1"
    });
    expect(resp).toEqual({ ok: false, error: "该平台不支持流式测试连接" });
    expect(probeClient.probeAsrProviderViaOffscreen).not.toHaveBeenCalled();
  });
});
