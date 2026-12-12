import { afterEach, describe, expect, it, vi } from "vitest";
import { createExtensionHttpStreamPort } from "../../apps/extension/src/host-adapters/http-stream-port.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

async function collectChunks(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("host-adapters/http-stream-port", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("合并默认头与请求头、透传凭证与 referrer 并支持 json/text/bytes", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ ok: true, id: 7 }), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Trace-Id": "t-1" }
      });
    });

    const port = createExtensionHttpStreamPort({
      fetchImpl,
      defaultCredentials: "include",
      defaultHeaders: {
        Accept: "application/json",
        "X-App": "biliscript"
      },
      beforeRequest: (req) => ({
        ...req,
        headers: {
          ...(req.headers ?? {}),
          "X-Hook": "applied"
        }
      })
    });

    expect(port.supportsStreaming).toBe(true);

    const response = await port.request({
      url: "https://api.bilibili.com/x/web-interface/nav",
      method: "POST",
      headers: {
        accept: "text/plain",
        Authorization: "Bearer token"
      },
      body: new Uint8Array([1, 2, 3]),
      referrer: "https://www.bilibili.com/"
    });

    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(response.headers["x-trace-id"]).toBe("t-1");
    expect(await response.json()).toEqual({ ok: true, id: 7 });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("include");
    expect(calls[0]?.init?.referrer).toBe("https://www.bilibili.com/");
    expect(calls[0]?.init?.headers).toEqual({
      "X-App": "biliscript",
      accept: "text/plain",
      Authorization: "Bearer token",
      "X-Hook": "applied"
    });
  });

  it("按分块字节流读取响应并支持 cancel 中止流", async () => {
    const cancelSpy = vi.fn(async () => {});
    const encoder = new TextEncoder();
    const parts = [encoder.encode("chunk-1|"), encoder.encode("chunk-2")];
    let index = 0;

    const fakeResponse = {
      status: 200,
      ok: true,
      url: "https://example.com/stream",
      headers: new Headers({ "Content-Type": "text/event-stream" }),
      body: {
        getReader() {
          return {
            async read() {
              const value = parts[index];
              index += 1;
              if (value === undefined) {
                return { done: true, value: undefined };
              }
              return { done: false, value };
            },
            releaseLock() {}
          };
        },
        cancel: cancelSpy
      },
      text: async () => "chunk-1|chunk-2",
      json: async () => ({}),
      arrayBuffer: async () => encoder.encode("chunk-1|chunk-2").buffer
    };

    const fetchImpl: typeof fetch = vi.fn(async () => fakeResponse as unknown as Response);
    const port = createExtensionHttpStreamPort({ fetchImpl });

    const response = await port.request({ url: "https://example.com/stream" });
    const received = await collectChunks(response.stream);
    const mergedText = received.map((chunk) => new TextDecoder().decode(chunk)).join("");

    expect(mergedText).toBe("chunk-1|chunk-2");
    await response.cancel("done");
    expect(cancelSpy).toHaveBeenCalledWith("done");
  });

  it("在请求超时时中止底层 fetch 并抛出 TimeoutError", async () => {
    vi.useFakeTimers();

    const fetchImpl: typeof fetch = vi.fn(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              reject(new Error("aborted"));
            },
            { once: true }
          );
        })
    );

    const port = createExtensionHttpStreamPort({ fetchImpl });
    const pending = port.request({
      url: "https://example.com/slow",
      timeoutMs: 250
    });
    const assertion = expect(pending).rejects.toMatchObject({
      name: "TimeoutError",
      message: "请求超时（250ms）"
    });

    await vi.advanceTimersByTimeAsync(250);
    await assertion;
  });

  it("已中止的 AbortSignal 立即拒绝且不触发 fetch，空 URL 抛出校验错误", async () => {
    const fetchImpl = vi.fn();
    const port = createExtensionHttpStreamPort({
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    const controller = new AbortController();
    controller.abort(new Error("user-cancelled"));

    await expect(
      port.request({ url: "https://example.com/test", signal: controller.signal })
    ).rejects.toThrow("user-cancelled");

    await expect(port.request({ url: "   " })).rejects.toThrow("URL");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("真实 WHATWG ReadableStream 在 for await 循环体内调用 cancel 不抛 locked 错误且触发底层 cancel 回调", async () => {
    const encoder = new TextEncoder();
    const cancelReasons: unknown[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("chunk-1"));
        controller.enqueue(encoder.encode("chunk-2"));
      },
      cancel(reason) {
        cancelReasons.push(reason);
      }
    });

    const fetchImpl: typeof fetch = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        })
    );
    const port = createBrowserHttpStreamPort({ fetchImpl });
    const res = await port.request({ url: "https://example.com/live" });

    const received: string[] = [];
    for await (const chunk of res.stream) {
      received.push(new TextDecoder().decode(chunk));
      await expect(res.cancel("stop")).resolves.toBeUndefined();
    }

    expect(received).toEqual(["chunk-1"]);
    expect(cancelReasons).toEqual(["stop"]);
    expect(body.locked).toBe(false);
  });

  it("真实 WHATWG ReadableStream 在 for await 提前 break 退出时触发底层 cancel 并释放锁", async () => {
    const encoder = new TextEncoder();
    const onCancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("chunk-1"));
        controller.enqueue(encoder.encode("chunk-2"));
      },
      cancel(reason) {
        onCancel(reason);
      }
    });

    const fetchImpl: typeof fetch = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        })
    );
    const port = createBrowserHttpStreamPort({ fetchImpl });
    const res = await port.request({ url: "https://example.com/break" });

    const received: string[] = [];
    for await (const chunk of res.stream) {
      received.push(new TextDecoder().decode(chunk));
      break;
    }

    expect(received).toEqual(["chunk-1"]);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("响应头先返回但正文挂起超时时在 text() 与 bytes() 阶段均抛出 TimeoutError", async () => {
    vi.useFakeTimers();

    const textFetchImpl: typeof fetch = vi.fn(async (_input, init) => {
      const fakeResponse = {
        status: 200,
        ok: true,
        url: "https://example.com/slow-text",
        headers: new Headers({ "Content-Type": "text/plain" }),
        body: null,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                const abortErr = new Error("aborted");
                abortErr.name = "AbortError";
                reject(abortErr);
              },
              { once: true }
            );
          }),
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0)
      };
      return fakeResponse as unknown as Response;
    });

    const textPort = createExtensionHttpStreamPort({ fetchImpl: textFetchImpl });
    const textResponse = await textPort.request({
      url: "https://example.com/slow-text",
      timeoutMs: 300
    });
    const textPending = textResponse.text();
    const textAssertion = expect(textPending).rejects.toMatchObject({
      name: "TimeoutError",
      message: "请求超时（300ms）"
    });
    await vi.advanceTimersByTimeAsync(300);
    await textAssertion;
    expect(vi.getTimerCount()).toBe(0);

    const bytesFetchImpl: typeof fetch = vi.fn(async () => {
      const fakeResponse = {
        status: 200,
        ok: true,
        url: "https://example.com/slow-bytes",
        headers: new Headers({ "Content-Type": "application/octet-stream" }),
        body: null,
        text: async () => "",
        json: async () => ({}),
        arrayBuffer: () => new Promise<ArrayBuffer>(() => {})
      };
      return fakeResponse as unknown as Response;
    });

    const bytesPort = createExtensionHttpStreamPort({ fetchImpl: bytesFetchImpl });
    const bytesResponse = await bytesPort.request({
      url: "https://example.com/slow-bytes",
      timeoutMs: 400
    });
    const bytesPending = bytesResponse.bytes();
    const bytesAssertion = expect(bytesPending).rejects.toMatchObject({
      name: "TimeoutError",
      message: "请求超时（400ms）"
    });
    await vi.advanceTimersByTimeAsync(400);
    await bytesAssertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("正常读完正文或调用 cancel 后及时清理超时定时器无泄漏", async () => {
    vi.useFakeTimers();

    const fetchImpl: typeof fetch = vi.fn(
      async () =>
        new Response("hello-body", {
          status: 200,
          headers: { "Content-Type": "text/plain" }
        })
    );
    const port = createExtensionHttpStreamPort({ fetchImpl });

    const res1 = await port.request({
      url: "https://example.com/fast-1",
      timeoutMs: 1_000
    });
    expect(vi.getTimerCount()).toBe(1);
    expect(await res1.text()).toBe("hello-body");
    expect(vi.getTimerCount()).toBe(0);

    const res2 = await port.request({
      url: "https://example.com/fast-2",
      timeoutMs: 1_000
    });
    expect(vi.getTimerCount()).toBe(1);
    await res2.cancel("done");
    expect(vi.getTimerCount()).toBe(0);

    const headRes = await port.request({
      url: "https://example.com/head-probe",
      method: "HEAD",
      timeoutMs: 8_000
    });
    expect(headRes.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
