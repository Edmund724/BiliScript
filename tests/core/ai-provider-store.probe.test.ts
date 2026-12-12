import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installSendMessageHost } from "../helpers/chrome-runtime-host.js";

type ProxyRequest = {
  type: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};
type ProxyResponse = { ok: boolean; status?: number; body?: string; error?: string };
type ProxyResponder = (message: unknown) => ProxyResponse | undefined;

let sent: ProxyRequest[];
let responder: ProxyResponder;

async function loadModule() {
  return import("../../apps/extension/src/ai/provider-test.js");
}

function installProxyBus(next?: ProxyResponder) {
  responder = next || (() => ({ ok: true, status: 200, body: "" }));
  const host = installSendMessageHost<ProxyRequest>({ "provider-http": (message: unknown) => responder(message) });
  sent = host.sent;
}

function lastRequest() {
  return sent[sent.length - 1];
}

function stubChrome(overrides = {}) {
  const previous = globalThis.chrome;
  vi.stubGlobal("chrome", { ...previous, ...overrides });
  installProxyBus(responder);
}

beforeEach(() => {
  resetModuleState();
  installProxyBus();
  stubChrome({ permissions: { contains: vi.fn(async () => true) } });
});

describe("testAiConnection 输入预检", () => {
  it("缺 baseUrl / 缺模型名 → { ok:false, error } 且不发代发请求", async () => {
    const { testAiConnection } = await loadModule();

    const noBaseUrl = await testAiConnection({ baseUrl: "", apiKey: "sk", model: "m" });
    expect(noBaseUrl).toEqual({ ok: false, error: "请填写 baseUrl" });

    const noModel = await testAiConnection({ baseUrl: "https://x", apiKey: "sk", model: "  " });
    expect(noModel).toEqual({ ok: false, error: "请填写模型名" });

    expect(sent).toHaveLength(0);
  });

  it("baseUrl trim + 去尾斜杠后交给探针", async () => {
    const { testAiConnection } = await loadModule();

    const resp = await testAiConnection({ baseUrl: " https://api.example.com/v1// ", apiKey: "sk-1", model: "gpt" });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().url).toBe("https://api.example.com/v1/chat/completions");
  });
});

describe("probeAiChatCompletion { ok, error } 形状", () => {
  it("HTTP 200 即通过；请求发到 /chat/completions，负载 max_tokens:1 + ping，带 Accept 头", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-1",
      model: "gpt"
    });

    expect(resp).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    const request = lastRequest();
    expect(request.type).toBe("provider-http");
    expect(request.url).toBe("https://api.example.com/v1/chat/completions");
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body)).toEqual({
      model: "gpt",
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_tokens: 1
    });
    expect(request.headers).toEqual({
      accept: "application/json",
      "content-type": "application/json",
      authorization: "Bearer sk-1"
    });
  });

  it("OpenAI + reasoning 模型探针：缺省档不发关思考字段（2026-10-05 裁定），token 上限写 max_completion_tokens:1（reasoning 系不认 max_tokens）", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-1",
      model: "gpt-5.1"
    });

    expect(resp).toEqual({ ok: true });
    expect(JSON.parse(lastRequest().body)).toEqual({
      model: "gpt-5.1",
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_completion_tokens: 1
    });
  });

  it("无 apiKey 时不出 Authorization 头", async () => {
    const { probeAiChatCompletion } = await loadModule();

    await probeAiChatCompletion({ baseUrl: "https://x", apiKey: "", model: "m" });

    expect(lastRequest().headers.authorization).toBeUndefined();
  });

  it("非 2xx → { ok:false, error: 'HTTP <status>: [协议名] <detail>' }（错误体经 adapter 提取，截前 200 字符）", async () => {
    installProxyBus(() => ({ ok: true, status: 401, body: JSON.stringify({ error: { message: "bad key" } }) }));
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({ baseUrl: "https://x", apiKey: "sk", model: "m" });

    expect(resp).toEqual({ ok: false, error: "HTTP 401: [openai] bad key" });
    expect(sent).toHaveLength(1);
  });

  it("代发失败（网络层）→ { ok:false, error: '无法连接：<原始信息>' }（与 ASR 探针文案逐字一致）", async () => {
    installProxyBus(() => ({ ok: false, error: "network down" }));
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({ baseUrl: "https://x", apiKey: "sk", model: "m" });

    expect(resp).toEqual({ ok: false, error: "无法连接：network down" });
  });

  it("HTTP 400 命中 context-length 溢出文案 → 仍按 HTTP 错误包装（不丢状态码语义）", async () => {
    installProxyBus(() => ({ ok: true, status: 400, body: "context_length_exceeded" }));
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({ baseUrl: "https://x", apiKey: "sk", model: "m" });

    expect(resp).toEqual({
      ok: false,
      error: expect.stringContaining("HTTP 400")
    });
    expect(resp).toEqual({
      ok: false,
      error: expect.stringContaining("context_length_exceeded")
    });
  });

  it("接缝守卫（缺 model 直调探针）→ { ok:false, error: '模型未配置' }，不发代发请求", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({ baseUrl: "https://x", apiKey: "sk", model: "" });

    expect(resp).toEqual({ ok: false, error: "模型未配置" });
    expect(sent).toHaveLength(0);
  });
});

describe("testAiProviderConnection Key 代查", () => {
  const storageGet = () => vi.mocked(globalThis.chrome.storage.local.get);

  it("直输 Key 优先：已存 Key 不顶替直输值，Authorization 用重输值", async () => {
    storageGet().mockReset();
    storageGet().mockResolvedValue({ aiProviderKeys: { p1: "sk-saved" } });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-direct",
      model: "gpt"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().headers.authorization).toBe("Bearer sk-direct");
  });

  it("未重输 Key → 按 providerId 代查已存 Key", async () => {
    storageGet().mockReset();
    storageGet().mockResolvedValue({ aiProviderKeys: { p1: "sk-saved" } });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.example.com/v1",
      apiKey: "",
      model: "gpt"
    });

    expect(resp).toEqual({ ok: true });
    expect(storageGet()).toHaveBeenCalledWith(["aiProviderKeys"]);
    expect(lastRequest().headers.authorization).toBe("Bearer sk-saved");
  });

  it("未重输 Key 且无 providerId → 空 Key 探针（无 Authorization 头）", async () => {
    storageGet().mockReset();
    const { testAiProviderConnection } = await loadModule();

    await testAiProviderConnection({ providerId: "", baseUrl: "https://x", apiKey: "  ", model: "m" });

    expect(storageGet()).not.toHaveBeenCalled();
    expect(lastRequest().headers.authorization).toBeUndefined();
  });

  it("已存 Key 读取失败 → 容错按空 Key 继续探针（不吞探针结果）", async () => {
    storageGet().mockReset();
    storageGet().mockRejectedValue(new Error("storage down"));
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://x",
      apiKey: "",
      model: "m"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().headers.authorization).toBeUndefined();
  });
});

describe("testAiProviderConnection 无页面侧权限预检（未授权由 SW 代发通道拦下）", () => {
  it("SW 回 HOST_PERMISSION_HINT → 可操作文案原样透传（不冠「无法连接：」前缀），页面侧不读 chrome.permissions", async () => {
    installProxyBus(() => ({ ok: false, error: "该平台域名未授权，请在保存时允许权限" }));
    const contains = vi.fn(async () => false);
    stubChrome({ permissions: { contains } });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-1",
      model: "gpt"
    });

    expect(resp).toEqual({ ok: false, error: "该平台域名未授权，请在保存时允许权限" });
    expect(contains).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it("chrome.permissions.contains 恒 false 也不影响：探针结果不由页面侧权限决定（HTTP 401 原样返回）", async () => {
    installProxyBus(() => ({ ok: true, status: 401, body: JSON.stringify({ error: { message: "bad key" } }) }));
    stubChrome({ permissions: { contains: vi.fn(async () => false) } });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-1",
      model: "gpt"
    });

    expect(resp).toEqual({ ok: false, error: expect.stringContaining("HTTP 401") });
    expect(sent).toHaveLength(1);
  });
});

describe("testAiProviderConnection presetId 穿线", () => {
  function stubProviderStorage(list: unknown[]) {
    stubChrome({
      permissions: { contains: vi.fn(async () => true) },
      storage: {
        sync: { get: vi.fn(async () => ({ aiProviders: list })), set: vi.fn(async () => {}) },
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) }
      }
    });
  }

  it("记录的 presetId 随探针下发：反代 host 无规则也按预设平台身份解析（token 上限事实为可观察量）", async () => {
    stubProviderStorage([{
      id: "p1",
      presetId: "opencodego",
      name: "Opencode Go",
      baseUrl: "https://thinking-proxy.example.com/v1",
      model: "gpt-6-luna",
      requiresKey: true,
      enabled: true
    }]);
    const { testAiProviderConnection, probeAiChatCompletion } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://thinking-proxy.example.com/v1",
      model: "gpt-6-luna"
    });

    expect(resp).toEqual({ ok: true });
    expect(JSON.parse(lastRequest().body)).toEqual({
      model: "gpt-6-luna",
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      max_tokens: 1
    });

    const withoutThreading = await probeAiChatCompletion({
      baseUrl: "https://thinking-proxy.example.com/v1",
      apiKey: "sk-1",
      model: "gpt-6-luna"
    });
    expect(withoutThreading).toEqual({ ok: true });
    expect(JSON.parse(lastRequest().body)).toMatchObject({ max_completion_tokens: 1 });
  });

  it("旧记录无 presetId 字段 → normalize 落 custom → 回落 host 推断（与 01 行为一致）", async () => {
    stubProviderStorage([{
      id: "p1",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.1",
      requiresKey: true,
      enabled: true
    }]);
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-1",
      model: "gpt-5.1"
    });

    expect(resp).toEqual({ ok: true });
    expect(JSON.parse(lastRequest().body)).toMatchObject({ max_completion_tokens: 1 });
  });

  it("直传 presetId 优先于已存记录：新增平台（无 providerId）也带预设身份与平台头", async () => {
    stubProviderStorage([]);
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "sk-1",
      model: "glm-5.1",
      presetId: "opencodego"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().headers["x-opencode-session"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });

  it("直传 presetId 优先于已存记录：表单换了平台但还没保存（记录仍是 custom）", async () => {
    stubProviderStorage([{
      id: "p1",
      presetId: "custom",
      name: "自定义",
      baseUrl: "https://opencode.ai/zen/go/v1",
      model: "glm-5.1",
      requiresKey: true,
      enabled: true
    }]);
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "sk-1",
      model: "glm-5.1",
      presetId: "opencodego"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().headers["x-opencode-session"]).toBeTruthy();
  });
});

describe("探针协议调度（multi-protocol-ai）", () => {
  it("protocol:anthropic → 端点 <baseUrl>/v1/messages、x-api-key 鉴权、无 Authorization", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({
      baseUrl: "https://api.example.com",
      apiKey: "sk-ant",
      model: "claude-sonnet-4-5",
      protocol: "anthropic"
    });

    expect(resp).toEqual({ ok: true });
    const request = lastRequest();
    expect(request.url).toBe("https://api.example.com/v1/messages");
    expect(request.headers["x-api-key"]).toBe("sk-ant");
    expect(request.headers["anthropic-version"]).toBe("2023-06-01");
    expect(request.headers.authorization).toBeUndefined();
    expect(JSON.parse(request.body)).toMatchObject({ model: "claude-sonnet-4-5", max_tokens: 1 });
  });

  it("未知 protocol 值 → resolveAdapter 兜底 openai（/chat/completions，行为零变化）", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-1",
      model: "gpt",
      protocol: "unknown-proto"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().url).toBe("https://api.example.com/v1/chat/completions");
    expect(lastRequest().headers.authorization).toBe("Bearer sk-1");
  });

  it("缺 protocol（存量记录）→ openai：Authorization 仍由 adapter 提供（Bearer sk-1）", async () => {
    const { probeAiChatCompletion } = await loadModule();

    const resp = await probeAiChatCompletion({ baseUrl: "https://x/v1", apiKey: "sk-1", model: "gpt" });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().headers.authorization).toBe("Bearer sk-1");
  });

  it("testAiProviderConnection：未直传协议 → 按 providerId 代查已存记录的 protocol", async () => {
    stubChrome({
      permissions: { contains: vi.fn(async () => true) },
      storage: {
        sync: {
          get: vi.fn(async () => ({
            aiProviders: [{
              id: "p1",
              presetId: "custom",
              name: "Claude",
              baseUrl: "https://api.example.com",
              model: "claude-sonnet-4-5",
              requiresKey: true,
              enabled: true,
              protocol: "anthropic"
            }]
          })),
          set: vi.fn(async () => {})
        },
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) }
      }
    });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.example.com",
      apiKey: "sk-ant",
      model: "claude-sonnet-4-5"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().url).toBe("https://api.example.com/v1/messages");
  });

  it("testAiProviderConnection：直传协议优先于已存记录（表单改了协议未保存，探针按表单走）", async () => {
    stubChrome({
      permissions: { contains: vi.fn(async () => true) },
      storage: {
        sync: {
          get: vi.fn(async () => ({
            aiProviders: [{
              id: "p1",
              presetId: "custom",
              name: "旧记录",
              baseUrl: "https://api.example.com/v1",
              model: "gpt",
              requiresKey: true,
              enabled: true,
              protocol: "openai"
            }]
          })),
          set: vi.fn(async () => {})
        },
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) }
      }
    });
    const { testAiProviderConnection } = await loadModule();

    const resp = await testAiProviderConnection({
      providerId: "p1",
      baseUrl: "https://api.example.com",
      apiKey: "sk-1",
      model: "gpt",
      protocol: "anthropic"
    });

    expect(resp).toEqual({ ok: true });
    expect(lastRequest().url).toBe("https://api.example.com/v1/messages");
  });
});
