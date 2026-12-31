import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT
} from "../../apps/extension/src/core/host-permissions.js";
import { isRetryableNetworkError } from "@biliscript/core/shared/error-helpers";
import { OFFSCREEN_PORT_ACK_FRAME } from "../../apps/extension/src/core/offscreen-port-protocol.js";

type Reply = { ok: boolean; status?: number; chunk?: string; done?: boolean; error?: string; accepted?: boolean };

interface FakePort {
  name: string;
  posted: unknown[];
  disconnectMock: Mock;
  send: (message: unknown) => void;
  fireDisconnect: () => void;
}

let fetchMock: Mock;
let connected: { name?: string }[];
let ensureCalls: number;
let sentRuntimeMessages: unknown[];
let permissionGranted: boolean;
let lastPort: FakePort | null;
let autoAck: boolean;

async function loadModule() {
  return import("../../apps/extension/src/core/provider-http-offscreen.js");
}

function makeBody(chunks: Array<string | Uint8Array>) {
  const encoder = new TextEncoder();
  const parts = chunks.map((part) => (typeof part === "string" ? encoder.encode(part) : part));
  let index = 0;
  return {
    getReader: () => ({
      read: async () =>
        index < parts.length ? { value: parts[index++], done: false } : { value: undefined, done: true }
    })
  };
}

function makeFakePort(name: string): FakePort {
  const messageListeners = new Set<(message: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const port: FakePort = {
    name,
    posted: [],
    disconnectMock: vi.fn(),
    send: (message: unknown) => [...messageListeners].forEach((fn) => fn(message)),
    fireDisconnect: () => [...disconnectListeners].forEach((fn) => fn())
  };
  return Object.assign(port, {
    onMessage: {
      addListener: (fn: (message: unknown) => void) => messageListeners.add(fn),
      removeListener: (fn: (message: unknown) => void) => messageListeners.delete(fn)
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.add(fn),
      removeListener: (fn: () => void) => disconnectListeners.delete(fn)
    },
    postMessage: vi.fn((message: unknown) => {
      port.posted.push(message);
    }),
    disconnect: port.disconnectMock
  });
}

async function flushAsync(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

function rejectionOf(pending: Promise<unknown>): Promise<Error> {
  return pending.then(
    () => new Error("预期失败但成功了"),
    (error: unknown) => error as Error
  );
}

function stubChrome(overrides: Record<string, unknown> = {}) {
  const previous = globalThis.chrome;
  vi.stubGlobal("chrome", {
    ...previous,
    runtime: {
      ...(previous as { runtime?: object } | undefined)?.runtime,
      sendMessage: vi.fn((message: unknown, callback?: (response?: unknown) => void) => {
        sentRuntimeMessages.push(message);
        if ((message as { type?: string })?.type === "ensure-offscreen") {
          ensureCalls += 1;
        }
        if ((message as { type?: string })?.type === "check-provider-origin") {
          const reply = { granted: permissionGranted, status: permissionGranted ? "granted" : "denied" };
          callback?.(reply);
          return Promise.resolve(reply);
        }
        const reply = permissionGranted
          ? { ok: true, ensured: true, granted: true }
          : { ok: false, granted: false, status: "denied" };
        callback?.(reply);
        return Promise.resolve(reply);
      }),
      connect: vi.fn((info: { name?: string }) => {
        connected.push(info);
        const port = makeFakePort(String(info?.name || ""));
        lastPort = port;
        queueMicrotask(() => {
          if (autoAck) {
            port.send(OFFSCREEN_PORT_ACK_FRAME);
          }
        });
        return port;
      })
    },
    ...overrides
  });
}

beforeEach(() => {
  resetModuleState();
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, body: makeBody(["pong"]) }));
  vi.stubGlobal("fetch", fetchMock);
  connected = [];
  ensureCalls = 0;
  sentRuntimeMessages = [];
  permissionGranted = true;
  lastPort = null;
  autoAck = true;
  stubChrome();
});

describe("offscreenProviderHttp（content 侧）", () => {
  it("仅向后台发送一次归一域名完成验权与离屏准备，再连流式端口", async () => {
    const { offscreenProviderHttp, PROVIDER_HTTP_OFFSCREEN_PORT_NAME } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com:8443/v1/messages?model=m", method: "POST" });
    await vi.waitFor(() => expect(connected).toHaveLength(1));
    lastPort!.send({ ok: true, status: 200 });
    lastPort!.send({ ok: true, status: 200, done: true });
    await pending;

    expect(ensureCalls).toBe(1);
    expect(sentRuntimeMessages).toEqual([
      { type: "ensure-offscreen", origin: "https://api.example.com/*" }
    ]);
    expect(connected[0]).toEqual({ name: PROVIDER_HTTP_OFFSCREEN_PORT_NAME });
  });

  it("出向载荷 = provider-http 端口消息（url/method/headers/body 原样，头键小写）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "sk-1", "anthropic-version": "2023-06-01" },
      body: '{"model":"claude","stream":true}'
    });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200, done: true });
    await pending;

    expect(lastPort!.posted[0]).toEqual({
      action: "provider-http",
      url: "https://api.example.com/v1/messages",
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "sk-1",
        "anthropic-version": "2023-06-01"
      },
      body: '{"model":"claude","stream":true}'
    });
  });

  it("首条回吐（响应头）即落定：status/ok 正确、text() 得完整拼接（非流式调用方行为不变）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;

    lastPort!.send({ ok: true, status: 200, chunk: "po" });
    lastPort!.send({ ok: true, status: 200, chunk: "ng" });
    lastPort!.send({ ok: true, status: 200, done: true });

    expect(resp.status).toBe(200);
    expect(resp.ok).toBe(true);
    expect(await resp.text()).toBe("pong");
  });

  it("非 2xx 也合成响应（HTTP 语义交给 completion 链）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 500 });
    const resp = await pending;

    expect(resp.status).toBe(500);
    expect(resp.ok).toBe(false);
  });

  it("readable body 按分片增量到达（不等 done 收束）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    const reader = resp.stream[Symbol.asyncIterator]();
    const decoder = new TextDecoder();

    lastPort!.send({ ok: true, status: 200, chunk: "甲" });
    expect(decoder.decode((await reader.next()).value)).toBe("甲");
    lastPort!.send({ ok: true, status: 200, chunk: "乙" });
    expect(decoder.decode((await reader.next()).value)).toBe("乙");

    lastPort!.send({ ok: true, status: 200, done: true });
    expect((await reader.next()).done).toBe(true);
  });

  it("流途中 ok:false → 读流抛原始文案（截断不得静默当成功）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    const reader = resp.stream[Symbol.asyncIterator]();

    lastPort!.send({ ok: true, status: 200, chunk: "半句" });
    expect(new TextDecoder().decode((await reader.next()).value)).toBe("半句");
    lastPort!.send({ ok: false, error: "network error" });

    await expect(reader.next()).rejects.toThrow("network error");
  });

  it("首条回吐 ok:false → 抛原始文案", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: false, error: HOST_INVALID_ORIGIN_HINT });

    await expect(pending).rejects.toThrow(HOST_INVALID_ORIGIN_HINT);
  });

  it("done 后断开端口（offscreen 侧不留悬挂监听）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    lastPort!.send({ ok: true, status: 200, done: true });
    await resp.text();

    expect(lastPort!.disconnectMock).toHaveBeenCalledTimes(1);
  });

  it("signal 已中止 → 同步以 AbortError 拒绝，不发 ensure/预检/connect", async () => {
    const { offscreenProviderHttp } = await loadModule();
    const controller = new AbortController();
    controller.abort();

    await expect(
      offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
        method: "POST",
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(ensureCalls).toBe(0);
    expect(sentRuntimeMessages).toHaveLength(0);
    expect(connected).toHaveLength(0);
  });

  it("后台拒绝授权时抛可操作提示，不连端口", async () => {
    const { offscreenProviderHttp } = await loadModule();
    permissionGranted = false;

    await expect(
      offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" })
    ).rejects.toThrow(HOST_PERMISSION_HINT);

    expect(connected).toHaveLength(0);
    expect(sentRuntimeMessages).toEqual([
      { type: "ensure-offscreen", origin: "https://api.example.com/*" }
    ]);
  });

  it("非法或缺失 URL → 直接拒绝，不发 check-provider-origin / ensure-offscreen / 不连端口", async () => {
    const { offscreenProviderHttp } = await loadModule();

    await expect(
      offscreenProviderHttp.request({ url: "chrome-extension://x/y", method: "POST" })
    ).rejects.toThrow(HOST_INVALID_ORIGIN_HINT);

    expect(ensureCalls).toBe(0);
    expect(connected).toHaveLength(0);
    expect(sentRuntimeMessages).toEqual([]);
  });

  it.each([{ ok: false }, { ok: true, ensured: true }])("后台回包 %j 缺少权限结果时提示刷新，不连端口", async (reply) => {
    const { offscreenProviderHttp } = await loadModule();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        sendMessage: vi.fn((_message: unknown, callback?: (resp?: unknown) => void) => {
          callback?.(reply);
          return Promise.resolve(reply);
        })
      }
    });

    await expect(
      offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" })
    ).rejects.toThrow(HOST_IPC_ERROR_HINT);

    expect(connected).toHaveLength(0);
  });

  it("首个端口在确认前断开后若权限被撤销，重试时不再建立连接", async () => {
    autoAck = false;
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    permissionGranted = false;
    lastPort!.fireDisconnect();
    await expect(pending).rejects.toThrow(HOST_PERMISSION_HINT);
    expect(connected).toHaveLength(1);
  });

  it("等待中中止 → AbortError 且断开端口（offscreen 侧据此 abort 在飞请求）", async () => {
    const { offscreenProviderHttp } = await loadModule();
    const controller = new AbortController();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
      method: "POST",
      signal: controller.signal
    });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(lastPort!.disconnectMock).toHaveBeenCalledTimes(1);
  });

  it("流进行中中止 → 断开端口且读流立即抛错（offscreen 据此撤在飞请求）", async () => {
    const { offscreenProviderHttp } = await loadModule();
    const controller = new AbortController();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
      method: "POST",
      signal: controller.signal
    });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    const reader = resp.stream[Symbol.asyncIterator]();

    controller.abort();

    expect(lastPort!.disconnectMock).toHaveBeenCalledTimes(1);
    await expect(reader.next()).rejects.toThrow("请求已中止");
  });

  it("活性确认前断连 → 重新 ensure 并重连一次（文档异常回收时自愈）", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      await flushAsync();
      lastPort!.fireDisconnect();

      await flushAsync();
      expect(connected).toHaveLength(2);
      expect(ensureCalls).toBe(2);

      lastPort!.send(OFFSCREEN_PORT_ACK_FRAME);
      lastPort!.send({ ok: true, accepted: true });
      lastPort!.send({ ok: true, status: 200 });
      lastPort!.send({ ok: true, status: 200, chunk: "ok" });
      lastPort!.send({ ok: true, status: 200, done: true });
      expect(await (await pending).text()).toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("两次都在活性确认前断开 → 抛出连接器可读错误", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      const settled = rejectionOf(pending);
      await flushAsync();
      lastPort!.fireDisconnect();

      await flushAsync();
      expect(connected).toHaveLength(2);
      lastPort!.fireDisconnect();

      const error = await settled;
      expect(error.message).toContain("在活性确认前断开");
      expect(error.message).toContain("已重试 1 次");
    } finally {
      vi.useRealTimers();
    }
  });

  it("活性确认后响应头前断连 → 不再重连，报「代发通道已断开」", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort!.posted).toHaveLength(1));
    lastPort!.fireDisconnect();

    const error = await rejectionOf(pending);
    expect(error.message).toContain("代发通道已断开");
    expect(connected).toHaveLength(1);
    expect(ensureCalls).toBe(1);
  });

  it("流进行中断连 → 读流抛错（截断不得静默当成功）", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    const reader = resp.stream[Symbol.asyncIterator]();

    lastPort!.send({ ok: true, status: 200, chunk: "半句" });
    expect(new TextDecoder().decode((await reader.next()).value)).toBe("半句");
    lastPort!.fireDisconnect();

    await expect(reader.next()).rejects.toThrow("代发通道已断开");
    expect(() => lastPort!.send({ ok: true, status: 200, chunk: "迟到" })).not.toThrow();
  });

  it("未中止的 signal 不干扰正常回包（落定即摘监听）", async () => {
    const { offscreenProviderHttp } = await loadModule();
    const controller = new AbortController();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
      method: "POST",
      signal: controller.signal
    });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    lastPort!.send({ ok: true, status: 200, chunk: "pong" });
    lastPort!.send({ ok: true, status: 200, done: true });

    expect(await resp.text()).toBe("pong");
    controller.abort();
  });

  it("收到接管确认 → 通道判活，确认超时不再触发重连；确认本身不是响应头", async () => {
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      await flushAsync();
      expect(connected).toHaveLength(1);

      lastPort!.send({ ok: true, accepted: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(connected).toHaveLength(1);

      lastPort!.send({ ok: true, status: 200 });
      const resp = await pending;
      lastPort!.send({ ok: true, status: 200, chunk: "ok" });
      lastPort!.send({ ok: true, status: 200, done: true });
      expect(resp.status).toBe(200);
      expect(await resp.text()).toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("框架 ACK 先被连接器消费，不当作业务响应；随后 accepted 与响应头正常处理", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      let resolved = false;
      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      void pending.then(() => { resolved = true; });
      await flushAsync();
      lastPort!.send(OFFSCREEN_PORT_ACK_FRAME);
      await flushAsync();
      expect(lastPort!.posted).toHaveLength(1);
      expect(resolved).toBe(false);

      lastPort!.send({ ok: true, accepted: true });
      await flushAsync();
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(connected).toHaveLength(1);

      lastPort!.send({ ok: true, status: 200 });
      const resp = await pending;
      lastPort!.send({ ok: true, status: 200, chunk: "pong" });
      lastPort!.send({ ok: true, status: 200, done: true });
      expect(await resp.text()).toBe("pong");
    } finally {
      vi.useRealTimers();
    }
  });

  it("端口未被接管（无 ack、不断连）→ 确认超时后无盲等直接重连一次，第二次被接管即成功", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      await flushAsync();
      const stray = lastPort!;

      await vi.advanceTimersByTimeAsync(2000);
      expect(stray.disconnectMock).toHaveBeenCalledTimes(1);

      await flushAsync();
      expect(connected).toHaveLength(2);

      lastPort!.send(OFFSCREEN_PORT_ACK_FRAME);
      lastPort!.send({ ok: true, accepted: true });
      lastPort!.send({ ok: true, status: 200 });
      lastPort!.send({ ok: true, status: 200, chunk: "ok" });
      lastPort!.send({ ok: true, status: 200, done: true });
      expect(await (await pending).text()).toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("两次都没被接管 → 以可读错误拒绝（不再无限挂起），两个端口都断开", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages", method: "POST" });
      const settled = rejectionOf(pending);
      await flushAsync();
      const first = lastPort!;

      await vi.advanceTimersByTimeAsync(2000);
      await flushAsync();
      expect(connected).toHaveLength(2);
      const second = lastPort!;

      await vi.advanceTimersByTimeAsync(2000);
      const error = await settled;
      expect(error.message).toContain("活性确认超时");
      expect(error.message).toContain("已重试 1 次");
      expect(first.disconnectMock).toHaveBeenCalled();
      expect(second.disconnectMock).toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5000);
      expect(connected).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("重连阶段 ensure 等待期间中止 → AbortError，不再发起第二次连接", async () => {
    autoAck = false;
    vi.useFakeTimers();
    try {
      let resolveSecondEnsure!: () => void;
      let ensureAttempt = 0;
      stubChrome({
        runtime: {
          ...globalThis.chrome.runtime,
          sendMessage: vi.fn((message: unknown, callback?: (response?: unknown) => void) => {
            sentRuntimeMessages.push(message);
            const type = (message as { type?: string })?.type;
            if (type === "ensure-offscreen") {
              ensureCalls += 1;
              ensureAttempt += 1;
              if (ensureAttempt === 2) {
                resolveSecondEnsure = () => callback?.({ ok: true, ensured: true, granted: true });
                return undefined;
              }
            }
            callback?.({ ok: true, ensured: true, granted: true });
            return undefined;
          })
        }
      });

      const { offscreenProviderHttp } = await loadModule();
      const controller = new AbortController();

      const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/messages",
        method: "POST",
        signal: controller.signal
      });
      const settled = rejectionOf(pending);
      await flushAsync();

      await vi.advanceTimersByTimeAsync(2000);
      await flushAsync();
      controller.abort();
      resolveSecondEnsure();

      expect((await settled).name).toBe("AbortError");
      expect(connected).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("宿主 ReadableStream 构造抛 Firefox Xray 权限错时仍正常流式读取与 text() 消费", async () => {
    const prevReadableStream = globalThis.ReadableStream;
    const readableStreamStub = vi.fn(() => {
      throw new Error('Permission denied to access property "autoAllocateChunkSize"');
    });
    vi.stubGlobal("ReadableStream", readableStreamStub);
    try {
      const { offscreenProviderHttp } = await loadModule();

      const pendingStream = offscreenProviderHttp.request({ url: "https://api.example.com/v1/chat/completions", method: "POST" });
      await vi.waitFor(() => expect(lastPort).toBeTruthy());
      lastPort!.send({ ok: true, status: 200 });
      const streamResp = await pendingStream;
      const reader = streamResp.stream[Symbol.asyncIterator]();
      const decoder = new TextDecoder();

      lastPort!.send({ ok: true, status: 200, chunk: "data: a\n\n" });
      expect(decoder.decode((await reader.next()).value)).toBe("data: a\n\n");
      lastPort!.send({ ok: true, status: 200, done: true });
      expect((await reader.next()).done).toBe(true);

      const pendingText = offscreenProviderHttp.request({ url: "https://api.example.com/v1/chat/completions", method: "POST" });
      await vi.waitFor(() => expect(connected).toHaveLength(2));
      lastPort!.send({ ok: true, status: 200 });
      const textResp = await pendingText;
      lastPort!.send({ ok: true, status: 200, chunk: "完整" });
      lastPort!.send({ ok: true, status: 200, chunk: "摘要" });
      lastPort!.send({ ok: true, status: 200, done: true });
      expect(await textResp.text()).toBe("完整摘要");

      expect(readableStreamStub).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("ReadableStream", prevReadableStream);
    }
  });

  it("消费端 resp.cancel() 释放端口并终止后续读取", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pending = offscreenProviderHttp.request({ url: "https://api.example.com/v1/chat/completions", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const resp = await pending;
    const reader = resp.stream[Symbol.asyncIterator]();

    await resp.cancel();

    expect(lastPort!.disconnectMock).toHaveBeenCalledTimes(1);
    expect(await reader.next()).toEqual({ value: undefined, done: true });
  });

  it("支持 json() 解析且流中途报错拒绝未读缓冲而非吐出截断数据", async () => {
    const { offscreenProviderHttp } = await loadModule();

    const pendingJson = offscreenProviderHttp.request({ url: "https://api.example.com/v1/chat/completions", method: "POST" });
    await vi.waitFor(() => expect(lastPort).toBeTruthy());
    lastPort!.send({ ok: true, status: 200 });
    const jsonResp = await pendingJson;
    lastPort!.send({ ok: true, status: 200, chunk: '{"ok":' });
    lastPort!.send({ ok: true, status: 200, chunk: "true}" });
    lastPort!.send({ ok: true, status: 200, done: true });
    expect(await jsonResp.json()).toEqual({ ok: true });

    const pendingErr = offscreenProviderHttp.request({ url: "https://api.example.com/v1/chat/completions", method: "POST" });
    await vi.waitFor(() => expect(connected).toHaveLength(2));
    lastPort!.send({ ok: true, status: 200 });
    const errResp = await pendingErr;
    lastPort!.send({ ok: true, status: 200, chunk: "未消费的半截数据" });
    lastPort!.send({ ok: false, error: "truncated" });

    await expect(errResp.text()).rejects.toThrow("truncated");
  });
});

describe("attachProviderHttpPort（offscreen 侧）", () => {
  it("出向 fetch 原样 + 按「响应头 → 分片 → done」序回吐", async () => {
    fetchMock.mockResolvedValue({ status: 401, body: makeBody(['{"error":"bad key"}']) });
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({
      action: "provider-http",
      url: "https://api-inference.modelscope.cn/v1/messages",
      method: "POST",
      headers: { "x-api-key": "sk-1", "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: '{"model":"m","stream":true}'
    });

    await vi.waitFor(() => expect(port.posted).toHaveLength(4));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: true, status: 401 },
      { ok: true, status: 401, chunk: '{"error":"bad key"}' },
      { ok: true, status: 401, done: true }
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api-inference.modelscope.cn/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"model":"m","stream":true}');
    expect(init.headers["x-api-key"]).toBe("sk-1");
  });

  it("多字节字符跨 body 分片不破损（TextDecoder stream 模式，不得吐替换字符）", async () => {
    const bytes = new TextEncoder().encode("概览");
    fetchMock.mockResolvedValue({ status: 200, body: makeBody([bytes.slice(0, 1), bytes.slice(1, 3), bytes.slice(3)]) });
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted.at(-1)).toEqual({ ok: true, status: 200, done: true }));
    const chunks = (port.posted as Reply[]).map((message) => message.chunk ?? "");
    expect(chunks.join("")).toBe("概览");
    expect(chunks.join("")).not.toContain("\uFFFD");
  });

  it("resp.body 为 null（如 204）→ 只回响应头与 done", async () => {
    fetchMock.mockResolvedValue({ status: 204, body: null });
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(3));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: true, status: 204 },
      { ok: true, status: 204, done: true }
    ]);
  });

  it("URL 非法（空 / 非 http(s)）→ 先回接管确认再报错，不发 fetch（确认是派发活性，不是请求成败）", async () => {
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "chrome-extension://x/y", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(2));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: false, error: HOST_INVALID_ORIGIN_HINT }
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offscreen 侧二次权限校验未授权 → 先回接管确认再返回未授权错误，不发 fetch", async () => {
    permissionGranted = false;
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(2));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: false, error: HOST_PERMISSION_HINT }
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sentRuntimeMessages).toContainEqual({
      type: "check-provider-origin",
      origin: "https://api.example.com/*"
    });
  });

  it("offscreen 侧二次权限校验遭遇 IPC 异常 → 先回接管确认再返回后台连接中断提示，不发 fetch", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        sendMessage: vi.fn(async () => {
          throw new Error("Could not establish connection");
        })
      }
    });
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(2));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: false, error: HOST_IPC_ERROR_HINT }
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetch 抛错 → { ok:false, error }（文案经 completion 包装成「网络错误：…」）", async () => {
    fetchMock.mockRejectedValue(new Error("Failed to fetch"));
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(2));
    expect(port.posted[0]).toEqual({ ok: true, accepted: true });
    expect(port.posted[1]).toEqual({ ok: false, error: "Failed to fetch" });
  });

  it("读流中途失败（响应头已发）→ 补一条 { ok:false, error }，content 侧据此 error 掉读流", async () => {
    fetchMock.mockResolvedValue({
      status: 200,
      body: {
        getReader: () => {
          let reads = 0;
          return {
            read: async () => {
              reads += 1;
              if (reads === 1) {
                return { value: new TextEncoder().encode("半"), done: false };
              }
              throw new Error("network error");
            }
          };
        }
      }
    });
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });

    await vi.waitFor(() => expect(port.posted).toHaveLength(4));
    expect(port.posted).toEqual([
      { ok: true, accepted: true },
      { ok: true, status: 200 },
      { ok: true, status: 200, chunk: "半" },
      { ok: false, error: "network error" }
    ]);
  });

  it("非 provider-http 动作 → 不 fetch 也不回执", async () => {
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "chat" });
    port.send(null);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(port.posted).toHaveLength(0);
  });

  it("端口断连 → abort 在飞 fetch（挂起的请求不留在 offscreen）", async () => {
    let seenSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          seenSignal = init.signal!;
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    const { attachProviderHttpPort } = await loadModule();
    const port = makeFakePort("provider-http-offscreen");

    attachProviderHttpPort(port as unknown as chrome.runtime.Port);
    port.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(seenSignal).toBeTruthy());
    expect(seenSignal!.aborted).toBe(false);

    port.fireDisconnect();

    expect(seenSignal!.aborted).toBe(true);
  });

  it("流式读取空闲超时 → abort 在飞请求、cancel reader 并回发可重试超时错误", async () => {
    vi.useFakeTimers();
    try {
      let seenSignal: AbortSignal | undefined;
      const cancelMock = vi.fn().mockResolvedValue(undefined);
      fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
        seenSignal = init.signal!;
        return {
          status: 200,
          body: {
            getReader: () => ({
              read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}),
              cancel: cancelMock
            })
          }
        };
      });
      const { attachProviderHttpPort, DEFAULT_STREAM_IDLE_TIMEOUT_MS } = await loadModule();
      const port = makeFakePort("provider-http-offscreen");

      attachProviderHttpPort(port as unknown as chrome.runtime.Port);
      port.send({ action: "provider-http", url: "https://api.example.com/v1/chat/completions", method: "POST" });
      await flushAsync();

      expect(seenSignal?.aborted).toBe(false);
      expect(port.posted).toEqual([
        { ok: true, accepted: true },
        { ok: true, status: 200 }
      ]);

      await vi.advanceTimersByTimeAsync(DEFAULT_STREAM_IDLE_TIMEOUT_MS - 1);
      expect(seenSignal?.aborted).toBe(false);
      expect(port.posted).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1);
      await flushAsync();

      expect(seenSignal?.aborted).toBe(true);
      expect(cancelMock).toHaveBeenCalledTimes(1);
      const failureReply = port.posted[2] as Reply;
      expect(failureReply.ok).toBe(false);
      expect(failureReply.error).toContain("timeout");
      expect(isRetryableNetworkError(new Error(failureReply.error))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("流式持续收到分片时重置空闲计时，总耗时超过单次空闲阈值不误超时", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (result: ReadableStreamReadResult<Uint8Array>) => void;
      let resolveSecond!: (result: ReadableStreamReadResult<Uint8Array>) => void;
      let resolveEnd!: (result: ReadableStreamReadResult<Uint8Array>) => void;
      const readMock = vi
        .fn<() => Promise<ReadableStreamReadResult<Uint8Array>>>()
        .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveEnd = resolve; }));

      fetchMock.mockResolvedValue({
        status: 200,
        body: { getReader: () => ({ read: readMock, cancel: vi.fn() }) }
      });
      const { attachProviderHttpPort } = await loadModule();
      const port = makeFakePort("provider-http-offscreen");

      attachProviderHttpPort(port as unknown as chrome.runtime.Port, { streamIdleTimeoutMs: 1000 });
      port.send({ action: "provider-http", url: "https://api.example.com/v1/chat/completions", method: "POST" });
      await flushAsync();

      await vi.advanceTimersByTimeAsync(800);
      resolveFirst({ value: new TextEncoder().encode("A"), done: false });
      await flushAsync();

      await vi.advanceTimersByTimeAsync(800);
      resolveSecond({ value: new TextEncoder().encode("B"), done: false });
      await flushAsync();

      await vi.advanceTimersByTimeAsync(800);
      resolveEnd({ value: undefined, done: true });
      await flushAsync();

      expect(port.posted).toEqual([
        { ok: true, accepted: true },
        { ok: true, status: 200 },
        { ok: true, status: 200, chunk: "A" },
        { ok: true, status: 200, chunk: "B" },
        { ok: true, status: 200, done: true }
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("流式读取中端口断连 → abort fetch、cancel reader 并记录止损耗时观测", async () => {
    const { registerDebugGate } = await import("@biliscript/core/shared/logging");
    registerDebugGate(() => true);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      let seenSignal: AbortSignal | undefined;
      const cancelMock = vi.fn().mockResolvedValue(undefined);
      fetchMock.mockImplementation(async (_url: unknown, init: RequestInit) => {
        seenSignal = init.signal!;
        return {
          status: 200,
          body: {
            getReader: () => ({
              read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}),
              cancel: cancelMock
            })
          }
        };
      });
      const { attachProviderHttpPort } = await loadModule();
      const port = makeFakePort("provider-http-offscreen");

      attachProviderHttpPort(port as unknown as chrome.runtime.Port);
      port.send({
        action: "provider-http",
        url: "https://api.example.com/v1/chat/completions?key=secret-key",
        method: "POST",
        headers: { authorization: "Bearer sk-offscreen" }
      });
      await vi.waitFor(() => expect(seenSignal).toBeDefined());

      port.fireDisconnect();

      await vi.waitFor(() => expect(cancelMock).toHaveBeenCalledTimes(1));
      expect(seenSignal?.aborted).toBe(true);
      await vi.waitFor(() =>
        expect(infoSpy).toHaveBeenCalledWith(
          "[BILISCRIPT] cancel stop-loss",
          expect.objectContaining({
            channel: "provider-http-offscreen",
            reason: "port-disconnect",
            cancelRequestedAt: expect.any(Number),
            upstreamEndedAt: expect.any(Number),
            stopLatencyMs: expect.any(Number)
          })
        )
      );
      const logged = infoSpy.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(logged.upstreamEndedAt).toBeGreaterThanOrEqual(logged.cancelRequestedAt as number);
      expect(JSON.stringify(logged)).not.toContain("secret-key");
      expect(JSON.stringify(logged)).not.toContain("sk-offscreen");
    } finally {
      registerDebugGate(() => false);
      infoSpy.mockRestore();
    }
  });
});
