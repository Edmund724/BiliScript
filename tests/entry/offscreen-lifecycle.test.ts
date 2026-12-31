import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOffscreenLifetime,
  DEFAULT_HEAVY_IDLE_GRACE_MS,
  DEFAULT_KEEPALIVE_INTERVAL_MS,
  DEFAULT_LIGHT_IDLE_MS,
  DEFAULT_LIGHT_TAB_CHECK_DELAY_MS,
  DEFAULT_MEDIA_IDLE_GRACE_MS,
  shouldCloseAfterAsrTask,
  type LifetimePort,
  type OffscreenCloseRequest,
  type OffscreenLifetimeOptions
} from "../../apps/extension/src/entry/offscreen-lifecycle.js";

function makePort() {
  const disconnectListeners = new Set<() => void>();
  const port: LifetimePort = {
    onDisconnect: {
      addListener: (listener) => {
        disconnectListeners.add(listener);
      },
      removeListener: (listener) => {
        disconnectListeners.delete(listener);
      }
    }
  };
  return {
    port,
    fireDisconnect: () => {
      [...disconnectListeners].forEach((listener) => listener());
    },
    listenerCount: () => disconnectListeners.size
  };
}

function setup(overrides?: Partial<OffscreenLifetimeOptions>) {
  const closeSelf = vi.fn<(request: OffscreenCloseRequest) => void>();
  const lifetime = createOffscreenLifetime({
    closeSelf,
    ...overrides
  });
  return { closeSelf, lifetime };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("轻量回收：纯在线 ASR、对话与普通任务不触发 4 秒激进回收", () => {
  it("纯在线 ASR 端口终态后无支持标签页 1.5 秒关闭，闲置满 10 分钟才无条件回收", () => {
    const { closeSelf, lifetime } = setup();
    const asr = makePort();
    lifetime.trackPort(asr.port, { lifecycle: "asr", keepalive: true });

    lifetime.noteTaskTerminal(asr.port);
    expect(asr.listenerCount()).toBe(0);

    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS - 1);
    expect(closeSelf).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });

    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS - DEFAULT_HEAVY_IDLE_GRACE_MS);
    expect(closeSelf).toHaveBeenCalledTimes(2);
    expect(closeSelf).toHaveBeenLastCalledWith({ reason: "light-idle" });
  });

  it("轻量任务结束与端口断连均按同一轻量时间表回收", async () => {
    const { closeSelf, lifetime } = setup();
    await lifetime.withTask(async () => "ok");

    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });

    lifetime.dispose();
    const second = setup();
    const chat = makePort();
    lifetimeCheckLightChat(second, chat);
  });

  it("轻量长空闲宽限期内新连接进入立即取消计时器，保证刷视频期间零冷启动", () => {
    const { closeSelf, lifetime } = setup();
    const chat1 = makePort();
    lifetime.trackPort(chat1.port);
    chat1.fireDisconnect();

    vi.advanceTimersByTime(9 * 60_000);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });

    const chat2 = makePort();
    lifetime.trackPort(chat2.port);

    vi.advanceTimersByTime(5 * 60_000);
    expect(closeSelf).toHaveBeenCalledTimes(1);

    chat2.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS - 1);
    expect(closeSelf).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    expect(closeSelf).toHaveBeenCalledTimes(3);
    expect(closeSelf).toHaveBeenLastCalledWith({ reason: "light-idle" });
  });

  it("断连取消时序：ASR 端口先断连后 noteTaskTerminal 幂等且只走轻量回收", () => {
    const { closeSelf, lifetime } = setup();
    const asr = makePort();
    lifetime.trackPort(asr.port, { lifecycle: "asr", keepalive: true });

    asr.fireDisconnect();
    lifetime.noteTaskTerminal(asr.port);
    lifetime.noteTaskTerminal(asr.port);

    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });

    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS - DEFAULT_HEAVY_IDLE_GRACE_MS - DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(2);
    expect(closeSelf).toHaveBeenLastCalledWith({ reason: "light-idle" });
  });
});

function lifetimeCheckLightChat(
  { closeSelf, lifetime }: ReturnType<typeof setup>,
  chat: ReturnType<typeof makePort>
) {
  lifetime.trackPort(chat.port);
  chat.fireDisconnect();
  vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
  expect(closeSelf).toHaveBeenCalledTimes(1);
  expect(closeSelf).toHaveBeenLastCalledWith({
    reason: "no-bilibili-tabs",
    onlyIfNoBilibiliTabs: true
  });
  vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS - DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
  expect(closeSelf).toHaveBeenCalledTimes(2);
  expect(closeSelf).toHaveBeenLastCalledWith({ reason: "light-idle" });
  lifetime.dispose();
}

describe("活跃占用与重型资源驻留", () => {
  it("活跃端口、在飞任务与 setIdleHold 阻止关闭；全部归零后恢复轻量回收", async () => {
    const { closeSelf, lifetime } = setup();
    const chat = makePort();
    lifetime.trackPort(chat.port);

    lifetime.notifyAllBilibiliTabsClosed();
    expect(closeSelf).not.toHaveBeenCalled();

    chat.fireDisconnect();
    let resolveTask!: () => void;
    const task = lifetime.withTask(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        })
    );
    lifetime.notifyAllBilibiliTabsClosed();
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS * 2);
    expect(closeSelf).not.toHaveBeenCalled();

    resolveTask();
    await task;
    lifetime.setIdleHold(true);
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS * 2);
    expect(closeSelf).not.toHaveBeenCalled();

    lifetime.setIdleHold(false);
    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });
  });

  it("记录重型资源驻留后空闲按 4 秒短宽限回收，驻留标记在文档内保持", async () => {
    const { closeSelf, lifetime } = setup();
    let resolveTask!: () => void;
    const task = lifetime.withTask(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
      { keepalive: true }
    );
    lifetime.noteHeavyResourceLoaded("onnx");

    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS);
    expect(closeSelf).not.toHaveBeenCalled();

    resolveTask();
    await task;
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
    expect(closeSelf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({ reason: "asr-idle" });

    const chat = makePort();
    lifetime.trackPort(chat.port);
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS * 2);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    chat.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(closeSelf).toHaveBeenCalledTimes(2);
    expect(closeSelf).toHaveBeenLastCalledWith({ reason: "asr-idle" });
  });

  it("空闲时记录重型资源驻留立即启动短宽限倒计时", () => {
    const { closeSelf, lifetime } = setup();
    lifetime.noteHeavyResourceLoaded("ocr-worker");
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
    expect(closeSelf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenCalledWith({ reason: "asr-idle" });
  });

  it("重型任务抛错后仍释放活跃租约并按短宽限回收", async () => {
    const { closeSelf, lifetime } = setup();
    await expect(
      lifetime.withTask(
        async () => {
          lifetime.noteHeavyResourceLoaded("video-frames");
          throw new Error("frame capture timeout");
        },
        { keepalive: true }
      )
    ).rejects.toThrow("frame capture timeout");

    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenCalledWith({ reason: "asr-idle" });
  });

  it("heavy-media 生命周期端口断开走 45 秒媒体宽限且不置重型；后续轻量活动不继承", () => {
    const first = setup();
    const live = makePort();
    first.lifetime.trackPort(live.port, { lifecycle: "heavy-media", keepalive: false });
    live.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_MEDIA_IDLE_GRACE_MS - 1);
    expect(first.closeSelf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.closeSelf).toHaveBeenCalledTimes(1);
    expect(first.closeSelf).toHaveBeenCalledWith({ reason: "media-idle" });
    first.lifetime.dispose();

    const second = setup();
    const media = makePort();
    second.lifetime.trackPort(media.port, { lifecycle: "heavy-media" });
    media.fireDisconnect();
    vi.advanceTimersByTime(1_000);
    const chat = makePort();
    second.lifetime.trackPort(chat.port);
    vi.advanceTimersByTime(DEFAULT_MEDIA_IDLE_GRACE_MS);
    expect(second.closeSelf).not.toHaveBeenCalled();

    chat.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(second.closeSelf).toHaveBeenCalledTimes(1);
    expect(second.closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS - DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(second.closeSelf).toHaveBeenCalledTimes(2);
    expect(second.closeSelf).toHaveBeenLastCalledWith({ reason: "light-idle" });
  });

  it("重型驻留与 heavy-media 媒体宽限并存时短宽限优先，记录重型会取消 45 秒媒体计时", () => {
    const first = setup();
    const ocr = makePort();
    first.lifetime.trackPort(ocr.port, { lifecycle: "heavy-media", keepalive: true });
    first.lifetime.noteHeavyResourceLoaded("ocr");
    first.lifetime.notifyAllBilibiliTabsClosed();
    expect(first.closeSelf).not.toHaveBeenCalled();
    ocr.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
    expect(first.closeSelf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.closeSelf).toHaveBeenCalledTimes(1);
    expect(first.closeSelf).toHaveBeenCalledWith({ reason: "asr-idle" });
    first.lifetime.dispose();

    const second = setup();
    const media = makePort();
    second.lifetime.trackPort(media.port, { lifecycle: "heavy-media" });
    media.fireDisconnect();
    vi.advanceTimersByTime(10_000);
    second.lifetime.noteHeavyResourceLoaded("ocr-worker");
    vi.advanceTimersByTime(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
    expect(second.closeSelf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second.closeSelf).toHaveBeenCalledTimes(1);
    expect(second.closeSelf).toHaveBeenCalledWith({ reason: "asr-idle" });
    second.lifetime.dispose();
  });

  it("离线模型进度端口活跃期间禁止回收并持有 keepalive，断连后按轻量策略释放计数", () => {
    const notify = vi.fn(async () => {});
    const { closeSelf, lifetime } = setup({ keepalive: { enabled: true, notify } });
    const progress = makePort();
    lifetime.trackPort(progress.port, { lifecycle: "offline-model-progress", keepalive: true });

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS);
    expect(closeSelf).not.toHaveBeenCalled();

    const keepaliveCalls = notify.mock.calls.length;
    progress.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 3);
    expect(notify).toHaveBeenCalledTimes(keepaliveCalls);
    lifetime.dispose();
  });

  it("notifyAllBilibiliTabsClosed 在空闲时立即触发关站回收；有活跃端口或任务时忽略", async () => {
    const { closeSelf, lifetime } = setup();
    const chat = makePort();
    lifetime.trackPort(chat.port);

    lifetime.notifyAllBilibiliTabsClosed();
    expect(closeSelf).not.toHaveBeenCalled();

    chat.fireDisconnect();
    lifetime.notifyAllBilibiliTabsClosed();
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });

    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);

    let resolveTask!: () => void;
    const task = lifetime.withTask(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        })
    );
    lifetime.notifyAllBilibiliTabsClosed();
    expect(closeSelf).toHaveBeenCalledTimes(1);

    resolveTask();
    await task;
  });

  it("同一端口重复追踪不叠加占用，释放闭包重复调用安全", () => {
    const { closeSelf, lifetime } = setup();
    const port = makePort();
    const release1 = lifetime.trackPort(port.port);
    const release2 = lifetime.trackPort(port.port);
    expect(release1).toBe(release2);
    expect(port.listenerCount()).toBe(1);

    release1();
    release1();
    expect(port.listenerCount()).toBe(0);
    vi.advanceTimersByTime(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
    expect(closeSelf).toHaveBeenCalledTimes(1);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });
  });

  it("dispose 清理挂起计时器与端口监听后不再触发关闭", () => {
    const { closeSelf, lifetime } = setup();
    const asr = makePort();
    lifetime.trackPort(asr.port, { lifecycle: "asr", keepalive: true });
    lifetime.noteTaskTerminal(asr.port);
    lifetime.dispose();
    expect(asr.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    asr.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_LIGHT_IDLE_MS * 2);
    expect(closeSelf).not.toHaveBeenCalled();
  });
});

describe("单一 Firefox keepalive 计时器", () => {
  it("keepalive 未启用时不启动也不发送", () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: false, notify } });
    const releaseTask = lifetime.retainKeepalive();
    const port = makePort();
    const releasePort = lifetime.trackPort(port.port, { keepalive: true });

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 10);
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    releaseTask();
    releasePort();
    lifetime.dispose();
  });

  it("多端口与多任务共享一个 5 秒计时器，归零停止且可再次启动，重复释放安全", async () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: true, notify } });
    const p1 = makePort();
    const releasePort1 = lifetime.trackPort(p1.port, { lifecycle: "light", keepalive: true });
    const releaseManual1 = lifetime.retainKeepalive();
    let resolveTask!: () => void;
    const task = lifetime.withTask(
      () =>
        new Promise<void>((resolve) => {
          resolveTask = resolve;
        }),
      { keepalive: true }
    );
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS - 1);
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledTimes(1);

    const releaseManual2 = lifetime.retainKeepalive();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);

    releaseManual1();
    releaseManual1();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(3);

    releasePort1();
    releasePort1();
    p1.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(4);

    releaseManual2();
    releaseManual2();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(5);

    resolveTask();
    await task;
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(5);

    lifetime.dispose();
    expect(vi.getTimerCount()).toBe(0);

    const p2 = makePort();
    const releasePort2 = lifetime.trackPort(p2.port, { keepalive: true });
    expect(vi.getTimerCount()).toBe(0);
    releasePort2();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("重启后重新计时并在末个持有者释放时立即停止", () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: true, notify } });
    const first = lifetime.retainKeepalive();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    first();

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 3);
    expect(notify).toHaveBeenCalledTimes(1);

    const second = lifetime.retainKeepalive();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS - 1);
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledTimes(2);
    second();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 3);
    expect(notify).toHaveBeenCalledTimes(2);
    lifetime.dispose();
  });

  it("withTask 抛错或失败的 keepalive 租约在 finally 释放", async () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: true, notify } });
    let rejectTask!: (error: Error) => void;
    const task = lifetime.withTask(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectTask = reject;
        }),
      { keepalive: true }
    );

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    rejectTask(new Error("cancelled"));
    await expect(task).rejects.toThrow("cancelled");

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 3);
    expect(notify).toHaveBeenCalledTimes(1);
    lifetime.dispose();
  });

  it("ASR 端口终态与普通端口清理均释放 keepalive 计数", () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: true, notify } });
    const asr = makePort();
    lifetime.trackPort(asr.port, { lifecycle: "asr", keepalive: true });
    const live = makePort();
    const releaseLive = lifetime.trackPort(live.port, { lifecycle: "light", keepalive: true });

    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);

    lifetime.noteTaskTerminal(asr.port);
    lifetime.noteTaskTerminal(asr.port);
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);

    releaseLive();
    releaseLive();
    live.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 3);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    lifetime.dispose();
  });

  it("dispose 停止 keepalive、清理监听并忽略后续 retain", () => {
    const notify = vi.fn(async () => {});
    const { lifetime } = setup({ keepalive: { enabled: true, notify } });
    const port = makePort();
    lifetime.trackPort(port.port, { lifecycle: "light", keepalive: true });
    const releaseLate = lifetime.retainKeepalive();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);

    lifetime.dispose();
    expect(port.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    releaseLate();
    const releaseAfterDispose = lifetime.retainKeepalive();
    releaseAfterDispose();
    lifetime.noteHeavyResourceLoaded("onnx");
    lifetime.setIdleHold(true);
    lifetime.setIdleHold(false);
    port.fireDisconnect();
    vi.advanceTimersByTime(DEFAULT_KEEPALIVE_INTERVAL_MS * 5);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("判定叶 shouldCloseAfterAsrTask：计数异常保守保留", () => {
  it.each([NaN, undefined])("计数异常（%s）→ 保守保留文档", (bad) => {
    expect(shouldCloseAfterAsrTask(bad, 0)).toBe(false);
    expect(shouldCloseAfterAsrTask(0, bad)).toBe(false);
    expect(shouldCloseAfterAsrTask(bad, bad)).toBe(false);
  });
});
