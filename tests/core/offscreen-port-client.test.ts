import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS,
  OffscreenPortAckError,
  OffscreenPortClientError,
  ensureOffscreenPort,
  openOffscreenPort,
  waitForOffscreenPortAck,
  type OffscreenPortConnection
} from "../../apps/extension/src/core/offscreen-port-client.js";
import {
  OFFSCREEN_PORT_ACK_FRAME,
  isOffscreenPortAckFrame
} from "../../apps/extension/src/core/offscreen-port-protocol.js";
import { getHostPermissionGateStatus } from "../../apps/extension/src/core/host-permissions.js";
import { createFakeChromePort, type FakeChromePort } from "../helpers/fake-chrome-port.js";

const RUNTIME_ID = "extension-client-test";

type SendMessageImpl = (message: unknown, callback?: (response?: unknown) => void) => unknown;

let ports: FakeChromePort[] = [];
let sentMessages: unknown[] = [];
let connectMock: Mock<(connectInfo: { name: string }) => chrome.runtime.Port>;
let sendMessageMock: Mock<SendMessageImpl>;
let sendMessageImpl: SendMessageImpl;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function must<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`缺少测试目标：${label}`);
  }
  return value;
}

async function flushAsync(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function defaultEnsureReply(message: unknown): unknown {
  if (isRecord(message) && message.type === "ensure-offscreen") {
    return message.origin === undefined
      ? { ok: true, ensured: true }
      : { ok: true, ensured: true, granted: true };
  }
  return { ok: true };
}

function installChrome(): void {
  ports = [];
  sentMessages = [];
  sendMessageImpl = (message, callback) => {
    const reply = defaultEnsureReply(message);
    callback?.(reply);
    return reply;
  };
  sendMessageMock = vi.fn((message: unknown, callback?: (response?: unknown) => void) => {
    sentMessages.push(message);
    return sendMessageImpl(message, callback);
  });
  connectMock = vi.fn((connectInfo: { name: string }) => {
    const port = createFakeChromePort({ name: connectInfo.name });
    ports.push(port);
    return port;
  });
  vi.stubGlobal("chrome", {
    runtime: {
      id: RUNTIME_ID,
      lastError: null,
      sendMessage: sendMessageMock,
      connect: connectMock
    }
  });
}

function rejectionOf(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    () => {
      throw new Error("预期失败但成功了");
    },
    (error: unknown) => error
  );
}

function replyAll(callbacks: Array<(response?: unknown) => void>, response: unknown): void {
  for (const callback of callbacks) {
    callback(response);
  }
}

async function openAndAck(
  options: Parameters<typeof openOffscreenPort>[0],
  portIndex = 0
): Promise<OffscreenPortConnection> {
  const pending = openOffscreenPort(options);
  await flushAsync();
  must(ports[portIndex], `port ${portIndex}`).emitMessage(OFFSCREEN_PORT_ACK_FRAME);
  return pending;
}

beforeEach(() => {
  installChrome();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("离屏端口客户端连接器：ensure 与基础连接", () => {
  it("ensure-offscreen 缺省不带 origin，带 origin 时原样透传", async () => {
    const first = openOffscreenPort({ name: "plain-port", policy: "idempotent" });
    await flushAsync();
    expect(sentMessages).toEqual([{ type: "ensure-offscreen" }]);
    must(ports[0], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const firstConnection = await first;
    expect(firstConnection.closed).toBe(false);

    const second = openOffscreenPort({
      name: "origin-port",
      policy: "stateful",
      ensure: { origin: "https://api.example.com/*" }
    });
    await flushAsync();
    expect(sentMessages[1]).toEqual({ type: "ensure-offscreen", origin: "https://api.example.com/*" });
    must(ports[1], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const secondConnection = await second;
    expect(secondConnection.name).toBe("origin-port");
  });

  it("ensure 为 false 时跳过 ensure-offscreen 直接建立长连接", async () => {
    const pending = openOffscreenPort({ name: "raw-port", policy: "idempotent", ensure: false });
    await flushAsync();
    expect(sentMessages).toEqual([]);
    expect(connectMock).toHaveBeenCalledWith({ name: "raw-port" });
    must(ports[0], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;
    expect(connection.name).toBe("raw-port");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ensure 权限预检失败抛出可读权限错误且不建立端口", async () => {
    sendMessageImpl = (_message, callback) => {
      callback?.({ ok: false, granted: false, status: "denied" });
    };
    const pending = rejectionOf(
      openOffscreenPort({
        name: "denied-port",
        policy: "idempotent",
        ensure: { origin: "https://api.example.com/*" }
      })
    );
    const error = await pending;
    expect(getHostPermissionGateStatus(error)).toBe("denied");
    expect(ports).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ensure 回复缺少 granted/ensured 时按 IPC 错误处理", async () => {
    sendMessageImpl = (message, callback) => {
      if (isRecord(message) && message.origin !== undefined) {
        callback?.({ ok: true, ensured: true });
        return;
      }
      callback?.({ ok: true, ensured: false });
    };
    const missingGranted = await rejectionOf(
      ensureOffscreenPort({ origin: "https://api.example.com/*" })
    );
    expect(getHostPermissionGateStatus(missingGranted)).toBe("ipc-error");
    const missingEnsured = await rejectionOf(ensureOffscreenPort());
    expect(getHostPermissionGateStatus(missingEnsured)).toBe("ipc-error");
  });

  it("payload 在 ACK 之后原样发送，不使用信封包装", async () => {
    const payload = { action: "provider-http", url: "https://api.example.com", method: "POST" };
    const pending = openOffscreenPort({
      name: "payload-port",
      policy: "idempotent",
      payload
    });
    await flushAsync();
    expect(must(ports[0], "port").posted).toEqual([]);
    must(ports[0], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;
    expect(must(ports[0], "port").posted).toEqual([payload]);
    expect(connection.postMessage({ action: "next" })).toBe(true);
    expect(must(ports[0], "port").posted[1]).toEqual({ action: "next" });
  });
});

describe("离屏端口客户端连接器：ACK 透明消费与多监听器", () => {
  it("ACK 帧被连接器消费，不暴露给业务回调与消息监听器", async () => {
    const callback = vi.fn();
    const pending = openOffscreenPort({
      name: "ack-filter",
      policy: "idempotent",
      onMessage: callback
    });
    await flushAsync();
    const port = must(ports[0], "port");
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;

    const listener = vi.fn();
    const unsubscribe = connection.onMessage(listener);
    const business = { action: "chunk", value: 1 };
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    port.emitMessage(business);

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(business);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(business);

    unsubscribe();
    port.emitMessage({ action: "chunk", value: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("多个消息监听器互不影响，单个监听器抛错不阻断后续监听器", async () => {
    const connection = await openAndAck({ name: "multi-listener", policy: "idempotent" });
    const received: string[] = [];
    const first = vi.fn(() => {
      throw new Error("listener boom");
    });
    const second = vi.fn((message: unknown) => {
      if (isRecord(message) && typeof message.tag === "string") {
        received.push(message.tag);
      }
    });
    connection.onMessage(first);
    connection.onMessage(second);

    must(ports[0], "port").emitMessage({ tag: "one" });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(received).toEqual(["one"]);
  });

  it("ACK 之前的业务帧被缓冲，确认后按原顺序交付", async () => {
    const callback = vi.fn();
    const pending = openOffscreenPort({
      name: "pre-ack-buffer",
      policy: "idempotent",
      onMessage: callback
    });
    await flushAsync();
    const port = must(ports[0], "port");
    port.emitMessage({ action: "first" });
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    await pending;
    port.emitMessage({ action: "second" });

    expect(callback.mock.calls).toEqual([[{ action: "first" }], [{ action: "second" }]]);
  });
});

describe("离屏端口客户端连接器：分策略 ACK 恢复", () => {
  it("幂等端口 ACK 超时后断开旧端口、重新 ensure 并重试一次成功", async () => {
    const options = {
      name: "retry-port",
      policy: "idempotent" as const,
      ensure: { origin: "https://api.example.com/*" },
      payload: { action: "request" }
    };
    const pending = openOffscreenPort(options);
    await flushAsync();
    expect(ports).toHaveLength(1);
    expect(sentMessages).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS - 1);
    expect(ports).toHaveLength(1);
    expect(must(ports[0], "port").disconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await flushAsync();
    expect(ports).toHaveLength(2);
    expect(sentMessages).toEqual([
      { type: "ensure-offscreen", origin: "https://api.example.com/*" },
      { type: "ensure-offscreen", origin: "https://api.example.com/*", recreate: true }
    ]);
    expect(must(ports[0], "port").disconnect).toHaveBeenCalledTimes(1);
    expect(must(ports[0], "port").posted).toEqual([]);

    must(ports[1], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;
    expect(connection.name).toBe("retry-port");
    expect(must(ports[1], "port").posted).toEqual([{ action: "request" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ensure 回调在幂等端口 ACK 超时重试时执行两次并最终成功", async () => {
    const ensure = vi.fn(async () => {});
    const pending = openOffscreenPort({
      name: "ensure-callback-retry",
      policy: "idempotent",
      ensure
    });
    await flushAsync();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenNthCalledWith(1, { attempt: 1, recreate: false });
    expect(ports).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS);
    await flushAsync();
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(ensure).toHaveBeenNthCalledWith(2, { attempt: 2, recreate: true });
    expect(ports).toHaveLength(2);
    expect(must(ports[0], "port").disconnect).toHaveBeenCalledTimes(1);

    must(ports[1], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;
    expect(connection.name).toBe("ensure-callback-retry");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("有状态端口 ACK 超时不重试，ensure 回调只执行一次", async () => {
    const ensure = vi.fn(async () => {});
    const pending = rejectionOf(
      openOffscreenPort({
        name: "ensure-callback-stateful",
        policy: "stateful",
        ensure
      })
    );
    await flushAsync();
    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS);
    const error = await pending;

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    expect((error as OffscreenPortClientError).reason).toBe("ack-timeout");
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ensure 回调抛错按原错误传播且不建立端口", async () => {
    const boom = new Error("ensure boom");
    const ensure = vi.fn(async () => {
      throw boom;
    });
    const error = await rejectionOf(
      openOffscreenPort({
        name: "ensure-callback-fail",
        policy: "idempotent",
        ensure
      })
    );

    expect(error).toBe(boom);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(connectMock).not.toHaveBeenCalled();
    expect(ports).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("幂等端口 ACK 超时两次后抛出可读错误并清理所有端口与计时器", async () => {
    const onDisconnect = vi.fn();
    const pending = rejectionOf(
      openOffscreenPort({
        name: "retry-exhausted",
        policy: "idempotent",
        ensure: false,
        payload: { action: "request" },
        onDisconnect
      })
    );
    await flushAsync();
    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS);
    await flushAsync();
    expect(ports).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS);
    const error = await pending;

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    const clientError = error as OffscreenPortClientError;
    expect(clientError.portName).toBe("retry-exhausted");
    expect(clientError.policy).toBe("idempotent");
    expect(clientError.reason).toBe("ack-timeout");
    expect(clientError.attempts).toBe(2);
    expect(clientError.retried).toBe(true);
    expect(clientError.message).toContain("retry-exhausted");
    expect(clientError.message).toContain("已重试 1 次");
    expect(must(ports[0], "port").disconnect).toHaveBeenCalledTimes(1);
    expect(must(ports[1], "port").disconnect).toHaveBeenCalledTimes(1);
    expect(must(ports[0], "port").posted).toEqual([]);
    expect(must(ports[1], "port").posted).toEqual([]);
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("幂等端口 ACK 前断连后重试一次成功", async () => {
    const pending = openOffscreenPort({ name: "retry-disconnect", policy: "idempotent" });
    await flushAsync();
    must(ports[0], "port").emitDisconnect();
    await flushAsync();

    expect(ports).toHaveLength(2);
    expect(sentMessages).toHaveLength(2);
    must(ports[1], "port").emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    const connection = await pending;
    expect(connection.name).toBe("retry-disconnect");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("幂等端口 ACK 前连续两次断连抛出可读错误", async () => {
    const pending = rejectionOf(
      openOffscreenPort({ name: "disconnect-exhausted", policy: "idempotent" })
    );
    await flushAsync();
    must(ports[0], "port").emitDisconnect();
    await flushAsync();
    must(ports[1], "port").emitDisconnect();
    const error = await pending;

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    const clientError = error as OffscreenPortClientError;
    expect(clientError.reason).toBe("disconnected-before-ack");
    expect(clientError.attempts).toBe(2);
    expect(clientError.retried).toBe(true);
    expect(clientError.message).toContain("在活性确认前断开");
    expect(clientError.message).toContain("已重试 1 次");
    expect(ports).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("有状态端口 ACK 超时只做活性确认，不静默重连", async () => {
    const onDisconnect = vi.fn();
    const pending = rejectionOf(
      openOffscreenPort({
        name: "stateful-timeout",
        policy: "stateful",
        onDisconnect
      })
    );
    await flushAsync();
    await vi.advanceTimersByTimeAsync(DEFAULT_OFFSCREEN_PORT_ACK_TIMEOUT_MS);
    const error = await pending;

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    const clientError = error as OffscreenPortClientError;
    expect(clientError.portName).toBe("stateful-timeout");
    expect(clientError.policy).toBe("stateful");
    expect(clientError.reason).toBe("ack-timeout");
    expect(clientError.attempts).toBe(1);
    expect(clientError.retried).toBe(false);
    expect(clientError.message).toContain("不自动重连");
    expect(ports).toHaveLength(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(sentMessages).toHaveLength(1);
    expect(must(ports[0], "port").disconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("有状态端口 ACK 前断连直接报可读错误，不重建连接", async () => {
    const pending = rejectionOf(
      openOffscreenPort({ name: "stateful-disconnect", policy: "stateful" })
    );
    await flushAsync();
    must(ports[0], "port").emitDisconnect();
    const error = await pending;

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    const clientError = error as OffscreenPortClientError;
    expect(clientError.reason).toBe("disconnected-before-ack");
    expect(clientError.policy).toBe("stateful");
    expect(clientError.attempts).toBe(1);
    expect(clientError.retried).toBe(false);
    expect(clientError.message).toContain("不自动重连");
    expect(ports).toHaveLength(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ACK 后的断连交给业务监听器，不自动重连", async () => {
    const onDisconnect = vi.fn();
    const onMessage = vi.fn();
    const connection = await openAndAck({
      name: "post-ack-disconnect",
      policy: "idempotent",
      onDisconnect,
      onMessage
    });
    const port = must(ports[0], "port");
    port.emitDisconnect();
    port.emitDisconnect();

    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledWith("port-disconnect");
    expect(connection.closed).toBe(true);
    expect(onMessage).not.toHaveBeenCalled();
    expect(ports).toHaveLength(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(sentMessages).toHaveLength(1);
    connection.close();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("连接建立失败按策略返回可读错误", async () => {
    connectMock.mockImplementation(() => {
      throw new Error("runtime unavailable");
    });
    const pending = openOffscreenPort({
      name: "connect-fail",
      policy: "stateful",
      ensure: false
    });
    const error = await rejectionOf(pending);

    expect(error).toBeInstanceOf(OffscreenPortClientError);
    const clientError = error as OffscreenPortClientError;
    expect(clientError.reason).toBe("connect-failed");
    expect(clientError.attempts).toBe(1);
    expect(clientError.message).toContain("建立连接失败");
    expect(clientError.message).toContain("不自动重连");
  });
});

describe("离屏端口客户端连接器：取消、关闭与清理", () => {
  it("ACK 等待期间 abort 拒绝 AbortError、断开端口且不重试", async () => {
    const controller = new AbortController();
    const onDisconnect = vi.fn();
    const pending = openOffscreenPort({
      name: "abort-ack",
      policy: "idempotent",
      signal: controller.signal,
      onDisconnect
    });
    await flushAsync();
    controller.abort();
    const error = await rejectionOf(pending);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
    expect(must(ports[0], "port").disconnect).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ensure 等待期间 abort 拒绝 AbortError 且不建立端口", async () => {
    const callbacks: Array<(response?: unknown) => void> = [];
    sendMessageImpl = (_message, callback) => {
      if (callback) {
        callbacks.push(callback);
      }
    };
    const controller = new AbortController();
    const pending = openOffscreenPort({
      name: "abort-ensure",
      policy: "idempotent",
      signal: controller.signal
    });
    await flushAsync();
    expect(sentMessages).toHaveLength(1);
    controller.abort();
    const error = await rejectionOf(pending);

    expect((error as Error).name).toBe("AbortError");
    replyAll(callbacks, { ok: true, ensured: true });
    await flushAsync();
    expect(ports).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("已 abort 的 signal 直接拒绝且不发送 ensure 或建立端口", async () => {
    const controller = new AbortController();
    controller.abort();
    const pending = openOffscreenPort({
      name: "pre-aborted",
      policy: "idempotent",
      signal: controller.signal
    });
    const error = await rejectionOf(pending);
    expect((error as Error).name).toBe("AbortError");
    expect(sentMessages).toEqual([]);
    expect(ports).toEqual([]);
  });

  it("ACK 后 abort 关闭连接、清理监听并只通知一次", async () => {
    const controller = new AbortController();
    const onDisconnect = vi.fn();
    const onMessage = vi.fn();
    const connection = await openAndAck({
      name: "abort-opened",
      policy: "idempotent",
      signal: controller.signal,
      onDisconnect,
      onMessage
    });
    const port = must(ports[0], "port");
    controller.abort();
    controller.abort();

    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledWith("aborted");
    expect(connection.closed).toBe(true);
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    port.emitMessage({ action: "late" });
    expect(onMessage).not.toHaveBeenCalled();
    connection.close();
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("主动 close 幂等清理监听、计时器并通知断连原因", async () => {
    const onDisconnect = vi.fn();
    const onMessage = vi.fn();
    const connection = await openAndAck({
      name: "close-port",
      policy: "idempotent",
      onDisconnect,
      onMessage
    });
    const port = must(ports[0], "port");
    const listener = vi.fn();
    const unsubscribe = connection.onMessage(listener);
    connection.close();
    connection.close();

    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledWith("closed");
    expect(connection.closed).toBe(true);
    expect(connection.postMessage({ action: "late" })).toBe(false);
    port.emitMessage({ action: "late" });
    expect(onMessage).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(port.posted).toEqual([]);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("close 后登记的断连监听立即收到最终原因，消息监听不再生效", async () => {
    const connection = await openAndAck({ name: "closed-listeners", policy: "idempotent" });
    connection.close();
    const lateDisconnect = vi.fn();
    const lateMessage = vi.fn();
    const unsubDisconnect = connection.onDisconnect(lateDisconnect);
    const unsubMessage = connection.onMessage(lateMessage);

    expect(lateDisconnect).toHaveBeenCalledTimes(1);
    expect(lateDisconnect).toHaveBeenCalledWith("closed");
    must(ports[0], "port").emitMessage({ action: "late" });
    expect(lateMessage).not.toHaveBeenCalled();
    unsubDisconnect();
    unsubMessage();
  });

  it("取消断连监听后不再收到通知", async () => {
    const onDisconnect = vi.fn();
    const connection = await openAndAck({ name: "unsub-disconnect", policy: "idempotent" });
    const unsubscribe = connection.onDisconnect(onDisconnect);
    unsubscribe();
    connection.close();
    expect(onDisconnect).not.toHaveBeenCalled();
  });
});

describe("waitForOffscreenPortAck 独立原语", () => {
  it("忽略业务帧并在 ACK 帧到达时落定，随后移除监听与计时器", async () => {
    const port = createFakeChromePort({ name: "wait-ack" });
    const pending = waitForOffscreenPortAck(port, { timeoutMs: 100 });
    port.emitMessage({ action: "business" });
    await flushAsync();
    expect(vi.getTimerCount()).toBe(1);
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    await expect(pending).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    port.emitDisconnect();
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    await flushAsync();
  });

  it("超时返回 timeout 原因的可读错误并清理监听", async () => {
    const port = createFakeChromePort({ name: "wait-timeout" });
    const pending = rejectionOf(waitForOffscreenPortAck(port, { timeoutMs: 50 }));
    await vi.advanceTimersByTimeAsync(50);
    const error = await pending;
    expect(error).toBeInstanceOf(OffscreenPortAckError);
    const ackError = error as OffscreenPortAckError;
    expect(ackError.kind).toBe("timeout");
    expect(ackError.message).toContain("wait-timeout");
    expect(vi.getTimerCount()).toBe(0);
    port.emitMessage(OFFSCREEN_PORT_ACK_FRAME);
    port.emitDisconnect();
  });

  it("断连返回 disconnected 原因错误，abort 返回 AbortError", async () => {
    const disconnectPort = createFakeChromePort({ name: "wait-disconnect" });
    const disconnectPending = waitForOffscreenPortAck(disconnectPort, { timeoutMs: 100 });
    disconnectPort.emitDisconnect();
    const disconnectError = await rejectionOf(disconnectPending);
    expect(disconnectError).toBeInstanceOf(OffscreenPortAckError);
    expect((disconnectError as OffscreenPortAckError).kind).toBe("disconnected");

    const controller = new AbortController();
    const abortPort = createFakeChromePort({ name: "wait-abort" });
    const abortPending = waitForOffscreenPortAck(abortPort, {
      timeoutMs: 100,
      signal: controller.signal
    });
    controller.abort();
    const abortError = await rejectionOf(abortPending);
    expect((abortError as Error).name).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("已 abort 的 signal 直接拒绝", async () => {
    const controller = new AbortController();
    controller.abort();
    const port = createFakeChromePort({ name: "wait-pre-aborted" });
    const error = await rejectionOf(waitForOffscreenPortAck(port, { signal: controller.signal }));
    expect((error as Error).name).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("isOffscreenPortAckFrame 类型守卫", () => {
  it("只承认 __offscreenAck 严格为 true 的对象帧", () => {
    expect(isOffscreenPortAckFrame(OFFSCREEN_PORT_ACK_FRAME)).toBe(true);
    expect(isOffscreenPortAckFrame({ __offscreenAck: true })).toBe(true);
    expect(isOffscreenPortAckFrame({ __offscreenAck: false })).toBe(false);
    expect(isOffscreenPortAckFrame({ __offscreenAck: 1 })).toBe(false);
    expect(isOffscreenPortAckFrame(null)).toBe(false);
    expect(isOffscreenPortAckFrame([{ __offscreenAck: true }])).toBe(false);
    expect(isOffscreenPortAckFrame("ack")).toBe(false);
  });
});
