import { afterEach, describe, expect, it, vi } from "vitest";
import { createExtensionHttpStreamPort } from "../../apps/extension/src/host-adapters/http-stream-port.js";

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
});
