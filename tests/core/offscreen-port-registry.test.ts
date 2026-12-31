import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OFFSCREEN_PORT_ACK_FRAME,
  isOffscreenPortAckFrame,
  type OffscreenPortContext,
  type OffscreenPortDescriptor,
  type OffscreenPortRegistration
} from "../../apps/extension/src/core/offscreen-port-protocol.js";
import { createOffscreenPortRegistry } from "../../apps/extension/src/core/offscreen-port-registry.js";
import { createFakeChromePort, type FakeChromePort } from "../helpers/fake-chrome-port.js";

const RUNTIME_ID = "extension-under-test";

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`缺少测试目标：${label}`);
  }
  return value;
}

async function flushMicrotasks(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function makeSender(overrides: Partial<chrome.runtime.MessageSender> = {}): chrome.runtime.MessageSender {
  return { id: RUNTIME_ID, ...overrides };
}

function connectPort(
  registry: ReturnType<typeof createOffscreenPortRegistry>,
  name: string,
  sender: chrome.runtime.MessageSender | undefined = makeSender()
): FakeChromePort {
  const port = createFakeChromePort({
    name,
    ...(sender ? { sender } : {})
  });
  registry.handleConnect(port);
  return port;
}

beforeEach(() => {
  Object.assign(globalThis.chrome.runtime, { id: RUNTIME_ID });
});

describe("离屏端口注册表：握手顺序与门禁", () => {
  it("门禁通过后先回框架 ACK，再进入业务处理与请求级懒加载", async () => {
    const events: string[] = [];
    const loader = vi.fn(async () => {
      events.push("lazy");
      return "module";
    });
    const descriptor: OffscreenPortDescriptor<{ roomId: string }> = {
      name: "demo-port",
      policy: "idempotent",
      lifecycle: "light",
      gate: (sender) => ({ roomId: String(sender.url ?? "") }),
      handle(ctx) {
        events.push("handle");
        expect(ctx.gate.roomId).toBe("https://live.bilibili.com/42");
        void ctx.lazyLoad(loader).then((value) => {
          events.push(`loaded:${value ?? "none"}`);
        });
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });
    const port = createFakeChromePort({
      name: "demo-port",
      sender: makeSender({ url: "https://live.bilibili.com/42" })
    });
    const frames: unknown[] = [];
    port.postMessage.mockImplementation((message: unknown) => {
      frames.push(message);
      events.push(isOffscreenPortAckFrame(message) ? "ack" : "other");
    });

    registry.handleConnect(port);
    await flushMicrotasks();

    expect(events.slice(0, 2)).toEqual(["ack", "handle"]);
    expect(events).toContain("lazy");
    expect(events).toContain("loaded:module");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(frames[0]).toEqual(OFFSCREEN_PORT_ACK_FRAME);
    expect(port.disconnect).not.toHaveBeenCalled();
  });

  it("发送方扩展身份不匹配或缺失时断开，且不回 ACK、不执行门禁与处理", () => {
    const gate = vi.fn(() => ({ ok: true }));
    const handle = vi.fn();
    const descriptor: OffscreenPortDescriptor<{ ok: boolean }> = {
      name: "identity-port",
      policy: "idempotent",
      lifecycle: "light",
      gate,
      handle
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });

    const wrongId = connectPort(registry, "identity-port", makeSender({ id: "other-extension" }));
    const missingSender = createFakeChromePort({ name: "identity-port" });
    registry.handleConnect(missingSender);

    expect(wrongId.disconnect).toHaveBeenCalledTimes(1);
    expect(missingSender.disconnect).toHaveBeenCalledTimes(1);
    expect(wrongId.posted).toEqual([]);
    expect(missingSender.posted).toEqual([]);
    expect(gate).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it("未允许标签页连接的端口拒绝带 sender.tab 的连接，且不执行门禁", () => {
    const gate = vi.fn(() => ({ ok: true }));
    const handle = vi.fn();
    const descriptor: OffscreenPortDescriptor<{ ok: boolean }> = {
      name: "no-tab-port",
      policy: "stateful",
      lifecycle: "light",
      gate,
      handle
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });

    const port = connectPort(
      registry,
      "no-tab-port",
      makeSender({ tab: { id: 7 } as chrome.tabs.Tab, url: "https://www.bilibili.com/" })
    );

    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(port.posted).toEqual([]);
    expect(gate).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it("允许标签页连接的端口保留 sender.tab 并交给门禁解析来源参数", () => {
    const gate = vi.fn((sender: chrome.runtime.MessageSender) => ({
      tabId: sender.tab?.id ?? 0,
      url: sender.url ?? ""
    }));
    let parsed: { tabId: number; url: string } | undefined;
    const descriptor: OffscreenPortDescriptor<{ tabId: number; url: string }> = {
      name: "tab-port",
      policy: "idempotent",
      lifecycle: "light",
      acceptsTabs: true,
      gate,
      handle(ctx) {
        parsed = ctx.gate;
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });

    const port = connectPort(
      registry,
      "tab-port",
      makeSender({ tab: { id: 12 } as chrome.tabs.Tab, url: "https://www.bilibili.com/video/BV1" })
    );

    expect(port.disconnect).not.toHaveBeenCalled();
    expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(parsed).toEqual({ tabId: 12, url: "https://www.bilibili.com/video/BV1" });
  });

  it("门禁返回 null 拒绝连接：断开、无 ACK、无业务处理", () => {
    const handle = vi.fn();
    const descriptor: OffscreenPortDescriptor<{ value: string }> = {
      name: "gated-port",
      policy: "idempotent",
      lifecycle: "light",
      gate: () => null,
      handle
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });

    const port = connectPort(registry, "gated-port");

    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(port.posted).toEqual([]);
    expect(handle).not.toHaveBeenCalled();
  });

  it("门禁抛错时记录错误并断开，无 ACK 且不抛未捕获异常", () => {
    const handle = vi.fn();
    const onError = vi.fn();
    const descriptor: OffscreenPortDescriptor<{ value: string }> = {
      name: "gate-throws",
      policy: "idempotent",
      lifecycle: "light",
      gate: () => {
        throw new Error("bad url");
      },
      handle
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor], onError });

    const port = connectPort(registry, "gate-throws");

    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(port.posted).toEqual([]);
    expect(handle).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: "gate-throws", phase: "gate" }));
  });

  it("未注册端口安全断开，无 ACK", () => {
    const registry = createOffscreenPortRegistry({ descriptors: [] });
    const port = connectPort(registry, "unknown-port");

    expect(registry.hasPort("unknown-port")).toBe(false);
    expect(registry.portNames).toEqual([]);
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(port.posted).toEqual([]);
  });

  it("重复端口名在装配期报错", () => {
    const descriptor: OffscreenPortDescriptor = {
      name: "dup-port",
      policy: "idempotent",
      lifecycle: "light",
      handle() {}
    };
    expect(() =>
      createOffscreenPortRegistry({ descriptors: [descriptor, descriptor] })
    ).toThrow(/重复注册/);
  });
});

describe("离屏端口注册表：中止、清理与异常兜底", () => {
  it("断连时统一 abort，清理回调只执行一次，断连后 post 返回 false 且不写端口", () => {
    let captured: OffscreenPortContext | undefined;
    const descriptor: OffscreenPortDescriptor = {
      name: "cleanup-port",
      policy: "stateful",
      lifecycle: "light",
      handle(ctx) {
        captured = ctx;
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });
    const port = connectPort(registry, "cleanup-port");
    const ctx = must(captured, "ctx");
    const cleanup = vi.fn();
    ctx.onCleanup(cleanup);

    expect(ctx.signal.aborted).toBe(false);
    expect(ctx.isConnected()).toBe(true);
    expect(ctx.post({ action: "ping" })).toBe(true);
    expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME, { action: "ping" }]);

    port.emitDisconnect();
    expect(ctx.signal.aborted).toBe(true);
    expect(ctx.isConnected()).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(ctx.post({ action: "late" })).toBe(false);
    expect(port.posted).toHaveLength(2);

    port.emitDisconnect();
    ctx.close();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("onCleanup 返回的取消函数可撤销登记，清理执行后登记的立即执行", () => {
    let captured: OffscreenPortContext | undefined;
    const descriptor: OffscreenPortDescriptor = {
      name: "unregister-cleanup",
      policy: "idempotent",
      lifecycle: "light",
      handle(ctx) {
        captured = ctx;
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });
    const port = connectPort(registry, "unregister-cleanup");
    const ctx = must(captured, "ctx");
    const removed = vi.fn();
    const kept = vi.fn();
    const unregister = ctx.onCleanup(removed);
    unregister();
    ctx.onCleanup(kept);

    port.emitDisconnect();
    expect(removed).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);

    const late = vi.fn();
    ctx.onCleanup(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("同步异常与异步拒绝均记录错误、清理并断开，不产生未捕获拒绝", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const onError = vi.fn();
      const cleanupSync = vi.fn();
      const cleanupAsync = vi.fn();
      const registry = createOffscreenPortRegistry({
        descriptors: [
          {
            name: "sync-throw",
            policy: "idempotent",
            lifecycle: "light",
            handle(ctx) {
              ctx.onCleanup(cleanupSync);
              throw new Error("sync boom");
            }
          },
          {
            name: "async-reject",
            policy: "idempotent",
            lifecycle: "light",
            async handle(ctx) {
              ctx.onCleanup(cleanupAsync);
              await Promise.resolve();
              throw new Error("async boom");
            }
          }
        ],
        onError
      });

      const syncPort = connectPort(registry, "sync-throw");
      const asyncPort = connectPort(registry, "async-reject");
      await flushMicrotasks();

      expect(syncPort.disconnect).toHaveBeenCalledTimes(1);
      expect(syncPort.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
      expect(cleanupSync).toHaveBeenCalledTimes(1);
      expect(asyncPort.disconnect).toHaveBeenCalledTimes(1);
      expect(cleanupAsync).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: "sync-throw", phase: "handle" }));
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: "async-reject", phase: "handle" }));
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });

  it("onError 主动上报在业务处理内安全收尾并断开", () => {
    const onError = vi.fn();
    const cleanup = vi.fn();
    const descriptor: OffscreenPortDescriptor = {
      name: "manual-error",
      policy: "stateful",
      lifecycle: "light",
      handle(ctx) {
        ctx.onCleanup(cleanup);
        ctx.onError(new Error("business failure"));
        ctx.onError(new Error("duplicate failure"));
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor], onError });
    const port = connectPort(registry, "manual-error");

    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("postMessage 写入失败返回 false，ACK 写入失败时不进入业务处理", () => {
    const handle = vi.fn();
    const onError = vi.fn();
    const descriptor: OffscreenPortDescriptor = {
      name: "post-fails",
      policy: "idempotent",
      lifecycle: "light",
      handle(ctx) {
        handle(ctx.post({ action: "hello" }));
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor], onError });

    const ackPort = createFakeChromePort({ name: "post-fails", sender: makeSender() });
    ackPort.postMessage.mockImplementation(() => {
      throw new Error("port closing");
    });
    registry.handleConnect(ackPort);

    expect(ackPort.disconnect).toHaveBeenCalledTimes(1);
    expect(handle).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ phase: "ack" }));

    onError.mockClear();
    const businessPort = createFakeChromePort({ name: "post-fails", sender: makeSender() });
    businessPort.postMessage.mockImplementation((message: unknown) => {
      if (!isOffscreenPortAckFrame(message)) {
        throw new Error("closed");
      }
    });
    registry.handleConnect(businessPort);

    expect(handle).toHaveBeenCalledWith(false);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ phase: "post" }));
  });

  it("断连发生在懒加载期间时 lazyLoad 返回 undefined，且已 abort 后不再调用加载器", async () => {
    let captured: OffscreenPortContext | undefined;
    let resolveLoad: ((value: string) => void) | undefined;
    const loader = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
    );
    let pending: Promise<string | undefined> | undefined;
    const descriptor: OffscreenPortDescriptor = {
      name: "lazy-abort",
      policy: "idempotent",
      lifecycle: "light",
      handle(ctx) {
        captured = ctx;
        pending = ctx.lazyLoad(loader);
      }
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor] });
    const port = connectPort(registry, "lazy-abort");
    const ctx = must(captured, "ctx");
    const pendingLoad = must(pending, "pending load");
    expect(loader).toHaveBeenCalledTimes(1);

    port.emitDisconnect();
    must(resolveLoad, "resolve load")("late");
    await expect(pendingLoad).resolves.toBeUndefined();

    const secondLoader = vi.fn(async () => "never");
    await expect(ctx.lazyLoad(secondLoader)).resolves.toBeUndefined();
    expect(secondLoader).not.toHaveBeenCalled();
  });
});

describe("离屏端口注册表：生命周期钩子与元数据", () => {
  it("向注册钩子提供完整端口元数据与统一 signal，并执行返回的清理函数一次", () => {
    const registrations: OffscreenPortRegistration[] = [];
    const lifecycleCleanup = vi.fn();
    const descriptorCleanup = vi.fn();
    const lifecycle = vi.fn((registration: OffscreenPortRegistration) => {
      registrations.push(registration);
      return lifecycleCleanup;
    });
    const descriptor: OffscreenPortDescriptor = {
      name: "meta-port",
      policy: "idempotent",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true,
      features: ["live-caption", "firefox-keepalive"],
      onRegistered: () => descriptorCleanup,
      handle() {}
    };
    const registry = createOffscreenPortRegistry({ descriptors: [descriptor], lifecycle });
    const sender = makeSender({ url: "https://live.bilibili.com/100" });
    const port = connectPort(registry, "meta-port", sender);

    expect(lifecycle).toHaveBeenCalledTimes(1);
    const registration = must(registrations[0], "registration");
    expect(registration.name).toBe("meta-port");
    expect(registration.policy).toBe("idempotent");
    expect(registration.lifecycle).toBe("asr");
    expect(registration.keepalive).toBe(true);
    expect(registration.acceptsTabs).toBe(true);
    expect(registration.features).toEqual(["live-caption", "firefox-keepalive"]);
    expect(registration.port).toBe(port);
    expect(registration.sender).toBe(sender);
    expect(registration.signal.aborted).toBe(false);

    port.emitDisconnect();
    expect(lifecycleCleanup).toHaveBeenCalledTimes(1);
    expect(descriptorCleanup).toHaveBeenCalledTimes(1);
    expect(registration.signal.aborted).toBe(true);

    port.emitDisconnect();
    expect(lifecycleCleanup).toHaveBeenCalledTimes(1);
  });

  it("生命周期钩子缺省时元数据使用安全默认值", () => {
    const registrations: OffscreenPortRegistration[] = [];
    const descriptor: OffscreenPortDescriptor = {
      name: "defaults-port",
      policy: "stateful",
      lifecycle: "light",
      handle() {}
    };
    const registry = createOffscreenPortRegistry({
      descriptors: [descriptor],
      lifecycle: (registration) => {
        registrations.push(registration);
      }
    });
    connectPort(registry, "defaults-port");

    const registration = must(registrations[0], "registration");
    expect(registration.keepalive).toBe(false);
    expect(registration.acceptsTabs).toBe(false);
    expect(registration.features).toEqual([]);
  });
});
