import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

function freshStorageStubs() {
  chrome.storage.sync.get = vi.fn(async () => ({}));
  chrome.storage.onChanged.addListener = vi.fn();
}

function storageChangeListener() {
  return vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)![0];
}

describe("shared/logging 调试门", () => {
  beforeEach(() => {
    resetModuleState();
    freshStorageStubs();
  });

  it("未注册时缺省关：logWarn/logError 不出声", async () => {
    const logging = await import("../../apps/extension/src/shared/logging.js");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(logging.shouldDebugLog()).toBe(false);
    logging.logWarn("[BILISCRIPT] quiet");
    logging.logError("[BILISCRIPT] quiet");
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("registerDebugGate 生效且后注册覆盖先注册", async () => {
    const logging = await import("../../apps/extension/src/shared/logging.js");
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    logging.registerDebugGate(() => true);
    logging.logInfo("[BILISCRIPT] loud");
    expect(infoSpy).toHaveBeenCalledTimes(1);
    logging.registerDebugGate(() => false);
    logging.logInfo("[BILISCRIPT] quiet again");
    expect(infoSpy).toHaveBeenCalledTimes(1);
    infoSpy.mockRestore();
  });

  it("门跨实例共享：常驻实例注册，懒加载区实例的 logWarn 也出声", async () => {
    const resident = await import("../../apps/extension/src/shared/logging.js");
    resident.registerDebugGate(() => true);
    vi.resetModules();
    const lazy = await import("../../apps/extension/src/shared/logging.js");
    expect(lazy).not.toBe(resident);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    lazy.logWarn("[BILISCRIPT] from lazy chunk");
    expect(warnSpy).toHaveBeenCalledWith("[BILISCRIPT] from lazy chunk");
    warnSpy.mockRestore();
  });
});

describe("shared/debug-log-gate 三宿主接线", () => {
  beforeEach(() => {
    resetModuleState();
    freshStorageStubs();
  });

  it("初始读 sync：enableDebugLogs=true 时门打开，logWarn 出声", async () => {
    chrome.storage.sync.get = vi.fn(async () => ({ enableDebugLogs: true }));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logWarn } = await import("../../apps/extension/src/shared/logging.js");
    const { registerDebugLogGate } = await import("../../apps/extension/src/shared/debug-log-gate.js");
    registerDebugLogGate();
    await vi.waitFor(() => {
      logWarn("[BILISCRIPT] from offscreen");
      expect(warnSpy).toHaveBeenCalledWith("[BILISCRIPT] from offscreen");
    });
    warnSpy.mockRestore();
  });

  it("onChanged 保活：sync+本键翻转开关，local/他键不翻转", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logWarn } = await import("../../apps/extension/src/shared/logging.js");
    const { registerDebugLogGate } = await import("../../apps/extension/src/shared/debug-log-gate.js");
    registerDebugLogGate();
    const listener = storageChangeListener();
    expect(listener).toBeTypeOf("function");

    listener({ enableDebugLogs: { newValue: true } }, "sync");
    logWarn("[BILISCRIPT] on");
    expect(warnSpy).toHaveBeenCalledWith("[BILISCRIPT] on");

    listener({ enableDebugLogs: { newValue: false } }, "local");
    logWarn("[BILISCRIPT] still on");
    expect(warnSpy).toHaveBeenCalledTimes(2);

    listener({ readerTheme: { newValue: "dark" } }, "sync");
    logWarn("[BILISCRIPT] key ignored");
    expect(warnSpy).toHaveBeenCalledTimes(3);

    listener({ enableDebugLogs: { newValue: false } }, "sync");
    logWarn("[BILISCRIPT] off");
    expect(warnSpy).toHaveBeenCalledTimes(3);
    warnSpy.mockRestore();
  });

  it("初始读失败维持关且不抛未处理拒绝", async () => {
    chrome.storage.sync.get = vi.fn(async () => {
      throw new Error("storage unavailable");
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logWarn } = await import("../../apps/extension/src/shared/logging.js");
    const { registerDebugLogGate } = await import("../../apps/extension/src/shared/debug-log-gate.js");
    registerDebugLogGate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    logWarn("[BILISCRIPT] quiet");
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
