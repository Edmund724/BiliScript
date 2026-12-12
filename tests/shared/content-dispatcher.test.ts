import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

const SLOT_KEY = "__BILISCRIPT_CONTENT_SCRIPT_DISPATCHER__";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shared/messaging 页内分发原语", () => {
  beforeEach(() => {
    resetModuleState();
    delete (globalThis as Record<string, unknown>)[SLOT_KEY];
  });

  it("未注册时分发返回 false，globalThis 槽为空", async () => {
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/shared/messaging.js");
    expect(dispatchContentScriptMessage({ type: "reader-enter" }, () => {})).toBe(false);
    expect((globalThis as Record<string, unknown>)[SLOT_KEY]).toBeUndefined();
  });

  it("注册写入 globalThis 槽，分发经槽路由到分发主体", async () => {
    const { registerContentScriptDispatcher, dispatchContentScriptMessage } = await import(
      "../../apps/extension/src/shared/messaging.js"
    );
    const dispatcher = vi.fn(() => true);
    registerContentScriptDispatcher(dispatcher);
    expect((globalThis as Record<string, unknown>)[SLOT_KEY]).toBe(dispatcher);
    const sendResponse = vi.fn();
    const message = { type: "reader-enter" as const, readerUrl: "https://www.bilibili.com/video/BV1?biliscript_reader=1" };
    expect(dispatchContentScriptMessage(message, sendResponse)).toBe(true);
    expect(dispatcher).toHaveBeenCalledWith(message, sendResponse);
  });
});

describe("shared/messaging 空回包兜底与 offload 闭合", () => {
  it("sendRuntimeMessage 透传对象回包并对空值/原始值/数组回包兜底为 { ok: false }", async () => {
    const { sendRuntimeMessage, sendOffloadMessage } = await import("../../apps/extension/src/shared/messaging.js");
    const sendMessage = vi.fn((_msg: unknown, cb: (resp: unknown) => void) => {
      cb({ ok: true, ruleId: 9 });
    });
    vi.stubGlobal("chrome", { runtime: { lastError: null, sendMessage } });

    await expect(sendOffloadMessage({ type: "offload-task", taskType: "asr-decode-prepare" })).resolves.toEqual({
      ok: true,
      ruleId: 9
    });

    sendMessage.mockImplementationOnce((_msg: unknown, cb: (resp: unknown) => void) => cb(undefined));
    await expect(sendRuntimeMessage({ type: "get-settings" })).resolves.toEqual({ ok: false });

    sendMessage.mockImplementationOnce((_msg: unknown, cb: (resp: unknown) => void) => cb(null));
    await expect(sendRuntimeMessage({ type: "get-settings" })).resolves.toEqual({ ok: false });

    sendMessage.mockImplementationOnce((_msg: unknown, cb: (resp: unknown) => void) => cb("bad"));
    await expect(sendRuntimeMessage({ type: "get-settings" })).resolves.toEqual({ ok: false });

    sendMessage.mockImplementationOnce((_msg: unknown, cb: (resp: unknown) => void) => cb([]));
    await expect(sendRuntimeMessage({ type: "get-settings" })).resolves.toEqual({ ok: false });
  });

  it("sendRuntimeMessagePromise 透传对象回包并对空值/数组回包兜底为 { ok: false }", async () => {
    const { sendRuntimeMessagePromise } = await import("../../apps/extension/src/shared/messaging.js");
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, enabled: true })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([]);
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await expect(sendRuntimeMessagePromise({ type: "get-debug-log-gate" })).resolves.toEqual({
      ok: true,
      enabled: true
    });
    await expect(sendRuntimeMessagePromise({ type: "get-debug-log-gate" })).resolves.toEqual({ ok: false });
    await expect(sendRuntimeMessagePromise({ type: "get-debug-log-gate" })).resolves.toEqual({ ok: false });
    await expect(sendRuntimeMessagePromise({ type: "get-debug-log-gate" })).resolves.toEqual({ ok: false });
  });
});
