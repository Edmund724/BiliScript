import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { resetModuleState } from "../setup.js";
import { installSendMessageHost } from "../helpers/chrome-runtime-host.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT
} from "../../apps/extension/src/core/host-permissions.js";

type ProxyResponse = { ok: boolean; status?: number; body?: string; error?: string };
type ProxyResponder = (message: unknown) => ProxyResponse | undefined;

let fetchMock: Mock;
let sent: unknown[];
let responder: ProxyResponder;

async function loadModule() {
  return import("../../apps/extension/src/core/provider-http.js");
}

function installProxyBus(next?: ProxyResponder) {
  responder = next || (() => ({ ok: true, status: 200, body: "" }));
  const host = installSendMessageHost({
    "provider-http": (message: unknown) => responder(message),
    "provider-http-cancel": () => ({ ok: true, cancelled: true })
  });
  sent = host.sent;
}

function stubChrome(overrides = {}) {
  const previous = globalThis.chrome;
  vi.stubGlobal("chrome", { ...previous, ...overrides });
  installProxyBus();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetModuleState();
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => "pong" }));
  vi.stubGlobal("fetch", fetchMock);
  stubChrome({ permissions: { contains: vi.fn(async () => true) } });
});

describe("handleProviderHttpRequest（SW 侧代发）", () => {
  it("URL 非法（空 / 非 http(s)）→ 拒绝，不发 fetch", async () => {
    const { handleProviderHttpRequest } = await loadModule();

    expect(await handleProviderHttpRequest({ url: "" })).toEqual({ ok: false, error: HOST_INVALID_ORIGIN_HINT });
    expect(await handleProviderHttpRequest({ url: "chrome-extension://x/y" })).toEqual({
      ok: false,
      error: HOST_INVALID_ORIGIN_HINT
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("域名未授权 → 可操作提示，不发 fetch", async () => {
    stubChrome({ permissions: { contains: vi.fn(async () => false) } });
    const { handleProviderHttpRequest } = await loadModule();

    const resp = await handleProviderHttpRequest({
      url: "https://token.sensenova.cn/v1/chat/completions",
      method: "POST"
    });

    expect(resp).toEqual({ ok: false, error: HOST_PERMISSION_HINT });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("权限查询 API 抛错（ipc-error）→ 返回后台连接中断提示，不发 fetch", async () => {
    stubChrome({
      permissions: {
        contains: vi.fn(async () => {
          throw new Error("permissions API disconnected");
        })
      }
    });
    const { handleProviderHttpRequest } = await loadModule();

    const resp = await handleProviderHttpRequest({
      url: "https://api.example.com/v1/chat/completions",
      method: "POST"
    });

    expect(resp).toEqual({ ok: false, error: HOST_IPC_ERROR_HINT });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("代发成功 → 透传 status 与响应体文本（探针据此判 response.ok）", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => '{"error":"bad key"}' });
    const { handleProviderHttpRequest } = await loadModule();

    const resp = await handleProviderHttpRequest({
      url: "https://api.example.com/v1/chat/completions",
      method: "POST",
      headers: { accept: "application/json", authorization: "Bearer sk-1" },
      body: '{"model":"gpt"}'
    });

    expect(resp).toEqual({ ok: true, status: 401, body: '{"error":"bad key"}' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"model":"gpt"}');
    expect(init.headers.authorization).toBe("Bearer sk-1");
  });

  it("限流时仅向调用端透传 Retry-After 响应头", async () => {
    fetchMock.mockResolvedValue(new Response("busy", {
      status: 429, headers: { "Retry-After": "42", "X-Request-ID": "internal" }
    }));
    const { handleProviderHttpRequest } = await loadModule();
    await expect(handleProviderHttpRequest({ url: "https://api.example.com/search" })).resolves.toEqual({
      ok: true, status: 429, retryAfter: "42", body: "busy"
    });
  });

  it("网络错误 → { ok:false, error }（文案经探针包装成「无法连接：…」）", async () => {
    fetchMock.mockRejectedValue(new Error("Failed to fetch"));
    const { handleProviderHttpRequest } = await loadModule();

    const resp = await handleProviderHttpRequest({ url: "https://api.example.com/v1/models" });

    expect(resp).toEqual({ ok: false, error: "Failed to fetch" });
  });

  it("超过 15s → 可操作超时文案", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { handleProviderHttpRequest } = await loadModule();

    const pending = handleProviderHttpRequest({ url: "https://api.example.com/v1/models" });
    await vi.advanceTimersByTimeAsync(15000);

    expect(await pending).toEqual({ ok: false, error: "请求超时，请检查 baseUrl 或稍后重试" });
  });

  it("头已到、正文挂住 → 正文读取仍在 15s 档位内，到点回可操作超时文案", async () => {
    vi.useFakeTimers();
    const textMock = vi.fn(() => new Promise<string>(() => {}));
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: textMock });
    const { handleProviderHttpRequest } = await loadModule();

    let settled = false;
    const pending = handleProviderHttpRequest({ url: "https://api.example.com/v1/models" });
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    await vi.advanceTimersByTimeAsync(14999);
    expect(textMock).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, error: "请求超时，请检查 baseUrl 或稍后重试" });
  });

  it("超时到点 → abort 在飞请求（signal.aborted === true），且不再读正文", async () => {
    vi.useFakeTimers();
    const textMock = vi.fn(() => new Promise<string>(() => {}));
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: textMock });
    const { handleProviderHttpRequest } = await loadModule();

    const pending = handleProviderHttpRequest({ url: "https://api.example.com/v1/models" });
    await vi.advanceTimersByTimeAsync(14999);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({ ok: false, error: "请求超时，请检查 baseUrl 或稍后重试" });
    expect(init.signal.aborted).toBe(true);
    expect(textMock).toHaveBeenCalledTimes(1);
  });

  it("显式取消（cancelProviderHttpRequest）→ 立即 abort 在飞 fetch 并记录止损耗时观测", async () => {
    const { registerDebugGate } = await import("@biliscript/core/shared/logging");
    registerDebugGate(() => true);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    let seenSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          seenSignal = init.signal!;
          init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        })
    );
    const { cancelProviderHttpRequest, handleProviderHttpRequest } = await loadModule();

    const pending = handleProviderHttpRequest({
      requestId: "phttp-stop-1",
      url: "https://api.example.com/v1/chat/completions?key=secret-token",
      method: "POST",
      headers: { authorization: "Bearer sk-secret" }
    });
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    expect(seenSignal?.aborted).toBe(false);

    expect(cancelProviderHttpRequest("phttp-stop-1")).toBe(true);
    expect(cancelProviderHttpRequest("unknown-id")).toBe(false);

    const resp = await pending;
    expect(seenSignal?.aborted).toBe(true);
    expect(resp.ok).toBe(false);
    expect(infoSpy).toHaveBeenCalledWith(
      "[BILISCRIPT] cancel stop-loss",
      expect.objectContaining({
        channel: "provider-http-bg",
        requestId: "phttp-stop-1",
        cancelRequestedAt: expect.any(Number),
        upstreamEndedAt: expect.any(Number),
        stopLatencyMs: expect.any(Number)
      })
    );
    const logged = infoSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(logged.upstreamEndedAt).toBeGreaterThanOrEqual(logged.cancelRequestedAt as number);
    expect(JSON.stringify(logged)).not.toContain("secret-token");
    expect(JSON.stringify(logged)).not.toContain("sk-secret");
  });

  it("权限预检挂起期间取消 → 预检落定后不发 fetch", async () => {
    let resolvePerm!: (granted: boolean) => void;
    stubChrome({
      permissions: {
        contains: vi.fn(() => new Promise<boolean>((resolve) => { resolvePerm = resolve; }))
      }
    });
    const { cancelProviderHttpRequest, handleProviderHttpRequest } = await loadModule();

    const pending = handleProviderHttpRequest({
      requestId: "phttp-perm-1",
      url: "https://api.example.com/v1/chat/completions",
      method: "POST"
    });
    await vi.waitFor(() => expect(resolvePerm).toBeDefined());

    expect(cancelProviderHttpRequest("phttp-perm-1")).toBe(true);
    resolvePerm(true);

    const resp = await pending;
    expect(resp.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("响应头已到、正文读取中取消 → 立即取消 body 并结束等待，不等 15s 超时", async () => {
    const bodyCancel = vi.fn(async () => {});
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      body: { cancel: bodyCancel },
      text: vi.fn(() => new Promise<string>(() => {}))
    });
    const { cancelProviderHttpRequest, handleProviderHttpRequest } = await loadModule();

    const pending = handleProviderHttpRequest({
      requestId: "phttp-body-1",
      url: "https://api.example.com/v1/chat/completions",
      method: "POST"
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    expect(cancelProviderHttpRequest("phttp-body-1")).toBe(true);
    const resp = await pending;
    expect(resp.ok).toBe(false);
    expect(bodyCancel).toHaveBeenCalledTimes(1);
  });
});

describe("providerFetchViaBackground（content 侧 fetch 兼容实现）", () => {
  it("出向载荷 = provider-http 消息（url/method/headers/body 原样过通道）", async () => {
    const { providerFetchViaBackground } = await loadModule();

    await providerFetchViaBackground("https://api.example.com/v1/chat/completions", {
      method: "POST",
      headers: { Accept: "application/json", Authorization: "Bearer sk-1" },
      body: '{"model":"gpt"}'
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: "provider-http",
      url: "https://api.example.com/v1/chat/completions",
      method: "POST",
      headers: { accept: "application/json", authorization: "Bearer sk-1" },
      body: '{"model":"gpt"}'
    });
  });

  it("合成标准 Response：status/ok/text/json 与 SW 回包一致", async () => {
    installProxyBus(() => ({ ok: true, status: 200, body: '{"choices":[{"message":{"content":"hi"}}]}' }));
    const { providerFetchViaBackground } = await loadModule();

    const resp = await providerFetchViaBackground("https://api.example.com/v1/chat/completions", { method: "POST" });

    expect(resp.status).toBe(200);
    expect(resp.ok).toBe(true);
    expect(await resp.text()).toContain('"content":"hi"');
  });

  it("非 2xx 也合成响应（探针按 response.ok 自己的语义报 HTTP 错误）", async () => {
    installProxyBus(() => ({ ok: true, status: 500, body: "boom" }));
    const { providerFetchViaBackground } = await loadModule();

    const resp = await providerFetchViaBackground("https://api.example.com/v1/chat/completions", { method: "POST" });

    expect(resp.status).toBe(500);
    expect(resp.ok).toBe(false);
  });

  it("通道 ok:false（未授权 / 网络错误 / 超时）→ 抛出原始文案，交给 completion 包装", async () => {
    installProxyBus(() => ({ ok: false, error: "该平台域名未授权，请在保存时允许权限" }));
    const { providerFetchViaBackground } = await loadModule();

    await expect(providerFetchViaBackground("https://api.example.com/v1/models")).rejects.toThrow(
      "该平台域名未授权，请在保存时允许权限"
    );
  });

  it("init.signal 已中止 → 同步以 AbortError 拒绝，不发消息", async () => {
    const { providerFetchViaBackground } = await loadModule();
    const controller = new AbortController();
    controller.abort();

    await expect(
      providerFetchViaBackground("https://api.example.com/v1/chat/completions", {
        method: "POST",
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toHaveLength(0);
  });

  it("等待中中止 → 立即以 AbortError 拒绝，并携带相同 requestId 通知 SW 取消在飞请求", async () => {
    installProxyBus(() => undefined);
    const { providerFetchViaBackground } = await loadModule();
    const controller = new AbortController();

    const pending = providerFetchViaBackground("https://api.example.com/v1/chat/completions", {
      method: "POST",
      signal: controller.signal
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toHaveLength(2);
    const req = sent[0] as { type: string; requestId?: string };
    const cancel = sent[1] as { type: string; requestId?: string };
    expect(req.type).toBe("provider-http");
    expect(typeof req.requestId).toBe("string");
    expect(req.requestId!.length).toBeGreaterThan(0);
    expect(cancel).toEqual({ type: "provider-http-cancel", requestId: req.requestId });
  });

  it("未中止的 signal 不干扰正常回包（落定后摘监听，不再发取消消息）", async () => {
    const { providerFetchViaBackground } = await loadModule();
    const controller = new AbortController();

    const resp = await providerFetchViaBackground("https://api.example.com/v1/models", {
      signal: controller.signal
    });

    expect(resp.ok).toBe(true);
    controller.abort();
    expect(sent.filter((item) => (item as { type?: string }).type === "provider-http-cancel")).toHaveLength(0);
  });
});
