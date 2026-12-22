import { beforeEach, describe, expect, it, vi } from "vitest";
import { PRESETS } from "@biliscript/core/settings/presets";
import { resetModuleState } from "../setup.js";

const zhipuPreset = PRESETS.find((p) => p.id === "zhipu")!;
const deepseekPreset = PRESETS.find((p) => p.id === "deepseek")!;

const mocks = vi.hoisted(() => ({
  providerFetch: vi.fn(),
  loadKeys: vi.fn()
}));

vi.mock("../../apps/extension/src/core/provider-http.js", async () => ({
  backgroundProviderHttp: (await import("../../apps/extension/src/shared/browser-http-stream.js")).createBrowserHttpStreamPort({ fetchImpl: mocks.providerFetch })
}));

vi.mock("../../apps/extension/src/core/ai-provider-store.js", () => ({
  aiProviderStore: {
    loadKeys: mocks.loadKeys,
    resolveDraftApiKey: async (apiKey: string | null | undefined, providerId: string | null | undefined) => {
      const direct = String(apiKey || "").trim();
      if (direct) return direct;
      const id = String(providerId || "").trim();
      if (!id) return "";
      const keys = await mocks.loadKeys();
      return String(keys?.[id] || "").trim();
    }
  }
}));

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: vi.fn(async () => (typeof body === "string" ? body : JSON.stringify(body))),
    json: vi.fn(async () => {
      if (typeof body === "string") throw new SyntaxError("Unexpected token");
      return body;
    })
  };
}

async function loadModule() {
  return import("../../apps/extension/src/ai/provider-models.js");
}

beforeEach(() => {
  vi.resetModules();
  resetModuleState();
  vi.clearAllMocks();
});

describe("resolveAiModelListTarget 双协议端点回落与权限源集合", () => {
  it("双协议预设 + anthropic + 未手改预设地址 → 探测回落同平台 openai 端点，权限集合覆盖双源", async () => {
    const { resolveAiModelListTarget } = await loadModule();

    const target = resolveAiModelListTarget({
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      protocol: "anthropic",
      preset: zhipuPreset
    });

    expect(target).toEqual({
      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
      permissionBaseUrls: [
        "https://open.bigmodel.cn/api/anthropic",
        "https://open.bigmodel.cn/api/coding/paas/v4"
      ]
    });
  });

  it("双协议预设 + anthropic + 用户手改自建反代地址 → 不回落预设 openai 端点，权限集合仅含手改地址", async () => {
    const { resolveAiModelListTarget } = await loadModule();

    const target = resolveAiModelListTarget({
      baseUrl: "https://my-proxy.example.com/anthropic",
      protocol: "anthropic",
      preset: deepseekPreset
    });

    expect(target).toEqual({
      baseUrl: "https://my-proxy.example.com/anthropic",
      permissionBaseUrls: ["https://my-proxy.example.com/anthropic"]
    });
  });

  it("双协议预设 + openai 协议 → 原样使用当前地址，权限集合去重为单源", async () => {
    const { resolveAiModelListTarget } = await loadModule();

    const target = resolveAiModelListTarget({
      baseUrl: "https://api.deepseek.com/v1",
      protocol: "openai",
      preset: deepseekPreset
    });

    expect(target).toEqual({
      baseUrl: "https://api.deepseek.com/v1",
      permissionBaseUrls: ["https://api.deepseek.com/v1"]
    });
  });

  it("fetchProviderModels 传入双协议 preset + anthropic 预设地址 → 直接请求回落后的 openai 端点", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, { data: [{ id: "deepseek-chat" }] }));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({
      baseUrl: "https://api.deepseek.com/anthropic",
      apiKey: "sk-ds",
      protocol: "anthropic",
      preset: deepseekPreset
    });

    expect(resp).toEqual({ ok: true, models: ["deepseek-chat"] });
    const [url] = mocks.providerFetch.mock.calls[0] as [string];
    expect(url).toBe("https://api.deepseek.com/v1/models");
  });
});

describe("fetchProviderModels 的 Key 回落", () => {
  it("表单 apiKey 优先：直通 Bearer，不代查已存 Key", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, { data: [{ id: "gpt-4o" }] }));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-form",
      providerId: "p1"
    });

    expect(resp).toEqual({ ok: true, models: ["gpt-4o"] });
    expect(mocks.loadKeys).not.toHaveBeenCalled();
    const [url, init] = mocks.providerFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(init.headers.Authorization).toBe("Bearer sk-form");
  });

  it("空 apiKey 且带 providerId：按 providerId 代查已存 Key 后发请求", async () => {
    mocks.loadKeys.mockResolvedValue({ p1: "sk-stored" });
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, { data: [{ id: "m1" }] }));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "https://api.openai.com", providerId: "p1" });

    expect(resp).toEqual({ ok: true, models: ["m1"] });
    expect(mocks.loadKeys).toHaveBeenCalledTimes(1);
    const init = mocks.providerFetch.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers.Authorization).toBe("Bearer sk-stored");
  });

  it("空 apiKey 且无 providerId（新增平台）：裸 GET 不发 Authorization", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, { data: [{ id: "m1" }] }));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "https://api.openai.com" });

    expect(resp).toEqual({ ok: true, models: ["m1"] });
    expect(mocks.loadKeys).not.toHaveBeenCalled();
    const init = mocks.providerFetch.mock.calls[0][1] as { headers: Record<string, string> };
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("空 baseUrl：回可操作提示，不发请求也不代查 Key", async () => {
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "   ", apiKey: "sk-1", providerId: "p1" });

    expect(resp).toEqual({ ok: false, error: "请填写 baseUrl" });
    expect(mocks.providerFetch).not.toHaveBeenCalled();
    expect(mocks.loadKeys).not.toHaveBeenCalled();
  });
});

describe("fetchProviderModels 的协议分派", () => {
  it("protocol=gemini：走 /v1beta/models + x-goog-api-key，滤掉非 generateContent 条目", async () => {
    mocks.providerFetch.mockResolvedValue(
      jsonResponse(200, {
        models: [
          { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
          { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }
        ]
      })
    );
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({
      baseUrl: "https://generativelanguage.googleapis.com",
      apiKey: "gk-1",
      protocol: "gemini"
    });

    expect(resp).toEqual({ ok: true, models: ["gemini-2.5-pro", "gemini-2.5-flash"] });
    const [url, init] = mocks.providerFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(init.headers["x-goog-api-key"]).toBe("gk-1");
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("protocol=anthropic：复用 OpenAI 兼容 /v1/models + Bearer（Messages 无 models.list）", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, { data: [{ id: "claude-compatible" }] }));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({
      baseUrl: "https://api.example.com/anthropic",
      apiKey: "sk-ant",
      protocol: "anthropic"
    });

    expect(resp).toEqual({ ok: true, models: ["claude-compatible"] });
    const [url, init] = mocks.providerFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe("https://api.example.com/anthropic/v1/models");
    expect(init.headers.Authorization).toBe("Bearer sk-ant");
  });
});

function expectFailedModelFetch(resp: Awaited<ReturnType<Awaited<ReturnType<typeof loadModule>>["fetchProviderModels"]>>): string {
  expect(resp.ok).toBe(false);
  return resp.ok ? "" : resp.error;
}

describe("fetchProviderModels 的错误分流", () => {
  it("HTTP 错误：回 `HTTP <status>: <body 截断>`", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(401, "unauthorized"));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-1" });

    expect(resp).toEqual({ ok: false, error: "HTTP 401: unauthorized" });
  });

  it("HTTP 错误（JSON / HTML）：401/403/404/429 提炼摘要与错误说明，不吐裸 JSON/HTML 噪声", async () => {
    const { fetchProviderModels } = await loadModule();

    mocks.providerFetch.mockResolvedValueOnce(
      jsonResponse(401, JSON.stringify({ error: { message: "Incorrect API key provided" } }))
    );
    const r401Error = expectFailedModelFetch(
      await fetchProviderModels({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-bad" })
    );
    expect(r401Error).toContain("401");
    expect(r401Error).toContain("API Key 无效或未授权");
    expect(r401Error).toContain("Incorrect API key provided");
    expect(r401Error).not.toContain("{");

    mocks.providerFetch.mockResolvedValueOnce(
      jsonResponse(404, "<!doctype html><html><body><h1>404 Not Found</h1></body></html>")
    );
    const r404Error = expectFailedModelFetch(
      await fetchProviderModels({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-1" })
    );
    expect(r404Error).toContain("404");
    expect(r404Error).toContain("模型列表接口不存在");
    expect(r404Error).not.toContain("<html");

    mocks.providerFetch.mockResolvedValueOnce(
      jsonResponse(403, JSON.stringify({ error: { message: "Permission denied on model list" } }))
    );
    const rGemini403Error = expectFailedModelFetch(
      await fetchProviderModels({
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "gk-bad",
        protocol: "gemini"
      })
    );
    expect(rGemini403Error).toContain("403");
    expect(rGemini403Error).toContain("无权限访问该接口");
    expect(rGemini403Error).toContain("Permission denied on model list");
  });

  it("代发通道抛错（未授权提示 / 超时文案）：原样透传", async () => {
    mocks.providerFetch.mockRejectedValue(new Error("该平台域名未授权，请在保存时允许权限"));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-1" });

    expect(resp).toEqual({ ok: false, error: "该平台域名未授权，请在保存时允许权限" });
  });

  it("响应体 JSON 解析失败：回「无法解析模型列表」", async () => {
    mocks.providerFetch.mockResolvedValue(jsonResponse(200, "not-json"));
    const { fetchProviderModels } = await loadModule();

    const resp = await fetchProviderModels({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-1" });

    expect(resp).toEqual({ ok: false, error: "无法解析模型列表" });
  });
});
