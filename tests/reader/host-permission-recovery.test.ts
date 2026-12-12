// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createHostPermissionRecovery,
  type HostPermissionVisibilityDocument
} from "../../apps/extension/src/reader/host-permission-recovery.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  permissionDeniedErrorMessage,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../../apps/extension/src/core/host-permissions.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface MemoryVisibilityDoc extends HostPermissionVisibilityDocument {
  setVisibility(state: "visible" | "hidden"): void;
  dispatchVisibilityChange(): void;
  listenerCount(): number;
  setThrowOnRemove(shouldThrow: boolean): void;
}

function createMemoryVisibilityDoc(initial: "visible" | "hidden" = "visible"): MemoryVisibilityDoc {
  let visibilityState: "visible" | "hidden" = initial;
  let throwOnRemove = false;
  const listeners = new Set<EventListenerOrEventListenerObject>();
  return {
    get visibilityState() {
      return visibilityState;
    },
    get hidden() {
      return visibilityState === "hidden";
    },
    addEventListener(_type, listener) {
      if (listener) {
        listeners.add(listener);
      }
    },
    removeEventListener(_type, listener) {
      if (listener) {
        listeners.delete(listener);
      }
      if (throwOnRemove) {
        throw new Error("Dead object");
      }
    },
    dispatchEvent(event) {
      for (const listener of [...listeners]) {
        if (typeof listener === "function") {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      }
      return true;
    },
    setVisibility(next) {
      visibilityState = next;
    },
    dispatchVisibilityChange() {
      for (const listener of [...listeners]) {
        if (typeof listener === "function") {
          listener(new Event("visibilitychange"));
        } else {
          listener.handleEvent(new Event("visibilitychange"));
        }
      }
    },
    listenerCount() {
      return listeners.size;
    },
    setThrowOnRemove(shouldThrow) {
      throwOnRemove = shouldThrow;
    }
  };
}

interface TestToken {
  id: string;
}

function createHarness() {
  const openerDoc = createMemoryVisibilityDoc("visible");
  const detachedDoc = createMemoryVisibilityDoc("visible");
  let activeDoc: MemoryVisibilityDoc | null = openerDoc;
  const hostListeners = new Set<() => void>();
  const settingsClosedListeners = new Set<() => void>();

  let currentTokenId = "tok-1";
  let allowGrant = true;

  const resolveCurrentOrigin = vi.fn<
    (token: TestToken) => Promise<string | null | undefined> | string | null | undefined
  >(async () => "https://api.alpha.example/v1");
  const requestHostPermissions = vi.fn<(origins: string[]) => Promise<ProviderOriginsProxyResult>>(
    async () => ({ ok: true })
  );
  const checkHostPermission = vi.fn<(origin: string) => Promise<HostPermissionResult>>(
    async () => ({ granted: false, status: "denied" })
  );
  const onGrantStart = vi.fn();
  const onGranted = vi.fn();
  const onGrantDenied = vi.fn();
  const onOriginChanged = vi.fn();
  const onTerminalError = vi.fn();
  const onOriginUnresolved = vi.fn();

  const recovery = createHostPermissionRecovery<TestToken>({
    isCurrent: (token) => token.id === currentTokenId,
    canGrant: () => allowGrant,
    resolveCurrentOrigin,
    onGrantStart,
    onGranted,
    onGrantDenied,
    onOriginChanged,
    onTerminalError,
    onOriginUnresolved,
    requestHostPermissions,
    checkHostPermission,
    getActiveDocument: () => activeDoc,
    onActiveDocumentChange: (listener) => {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    onSettingsClosed: (listener) => {
      settingsClosedListeners.add(listener);
      return () => settingsClosedListeners.delete(listener);
    }
  });

  return {
    recovery,
    openerDoc,
    detachedDoc,
    hostListeners,
    settingsClosedListeners,
    resolveCurrentOrigin,
    requestHostPermissions,
    checkHostPermission,
    onGrantStart,
    onGranted,
    onGrantDenied,
    onOriginChanged,
    onTerminalError,
    onOriginUnresolved,
    setCurrentTokenId: (id: string) => {
      currentTokenId = id;
    },
    setAllowGrant: (next: boolean) => {
      allowGrant = next;
    },
    switchActiveDoc: (next: MemoryVisibilityDoc | null) => {
      activeDoc = next;
      for (const listener of [...hostListeners]) {
        listener();
      }
    },
    fireSettingsClosed: () => {
      for (const listener of [...settingsClosedListeners]) {
        listener();
      }
    }
  };
}

describe("createHostPermissionRecovery 核心状态机与内存 adapter 契约", () => {
  it("arm / getState / invalidate / dispose 管理规范化域名与生命周期", () => {
    const h = createHarness();
    expect(h.recovery.getState()).toEqual({
      armed: false,
      origin: "",
      granting: false,
      token: null
    });
    expect(h.openerDoc.listenerCount()).toBe(0);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    const token = { id: "tok-1" };
    h.recovery.arm("https://api.alpha.example:8443/v1", token);
    expect(h.recovery.getState()).toEqual({
      armed: true,
      origin: "https://api.alpha.example/*",
      granting: false,
      token
    });
    expect(h.openerDoc.listenerCount()).toBe(1);
    expect(h.hostListeners.size).toBe(1);
    expect(h.settingsClosedListeners.size).toBe(1);

    h.recovery.arm("not-a-valid-url", token);
    expect(h.recovery.getState().armed).toBe(false);
    expect(h.openerDoc.listenerCount()).toBe(0);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.recovery.dispose();
    expect(h.recovery.getState().armed).toBe(false);
    expect(h.openerDoc.listenerCount()).toBe(0);

    h.recovery.arm("https://api.alpha.example/v1", token);
    expect(h.recovery.getState().armed).toBe(false);
  });

  it("grant() 同步发起申请、切入 granting 防重入并暂停监听，允许后触发 onGranted 并彻底卸载监听", async () => {
    const h = createHarness();
    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    h.requestHostPermissions.mockReturnValueOnce(pendingGrant.promise);

    const token = { id: "tok-1" };
    h.recovery.arm("https://api.alpha.example/v1", token);

    h.setAllowGrant(false);
    h.recovery.grant();
    expect(h.requestHostPermissions).not.toHaveBeenCalled();
    expect(h.recovery.getState().granting).toBe(false);

    h.setAllowGrant(true);
    h.recovery.grant();
    expect(h.requestHostPermissions).toHaveBeenCalledTimes(1);
    expect(h.requestHostPermissions).toHaveBeenCalledWith(["https://api.alpha.example/*"]);
    expect(h.recovery.getState().granting).toBe(true);
    expect(h.onGrantStart).toHaveBeenCalledWith(token, "https://api.alpha.example/*");
    expect(h.openerDoc.listenerCount()).toBe(0);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    h.recovery.grant();
    expect(h.requestHostPermissions).toHaveBeenCalledTimes(1);

    h.openerDoc.dispatchVisibilityChange();
    await h.recovery.recheck();
    expect(h.checkHostPermission).not.toHaveBeenCalled();

    pendingGrant.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.onGranted).toHaveBeenCalledWith(token, { trigger: "grant" });
    expect(h.recovery.getState().armed).toBe(false);
    expect(h.openerDoc.listenerCount()).toBe(0);
  });

  it("grant() 处理拒权恢复重挂监听、返回 ipc-error 退化以及 Promise 断连退化", async () => {
    const h = createHarness();
    const token = { id: "tok-1" };
    h.recovery.arm("https://api.alpha.example/v1", token);

    h.requestHostPermissions.mockResolvedValueOnce({ ok: false });
    h.recovery.grant();
    await Promise.resolve();
    await Promise.resolve();

    expect(h.onGrantDenied).toHaveBeenCalledWith(token, {
      origin: "https://api.alpha.example/*",
      errorText: permissionDeniedErrorMessage(["https://api.alpha.example/*"])
    });
    expect(h.recovery.getState()).toEqual({
      armed: true,
      origin: "https://api.alpha.example/*",
      granting: false,
      token
    });
    expect(h.openerDoc.listenerCount()).toBe(1);
    expect(h.settingsClosedListeners.size).toBe(1);

    h.requestHostPermissions.mockResolvedValueOnce({ ok: false, error: HOST_IPC_ERROR_HINT });
    h.recovery.grant();
    await Promise.resolve();
    await Promise.resolve();

    expect(h.onTerminalError).toHaveBeenCalledWith(token, {
      status: "ipc-error",
      errorText: HOST_IPC_ERROR_HINT,
      trigger: "grant"
    });
    expect(h.recovery.getState().armed).toBe(false);
    expect(h.openerDoc.listenerCount()).toBe(0);

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.requestHostPermissions.mockRejectedValueOnce(new Error("Extension context invalidated."));
    h.recovery.grant();
    await Promise.resolve();
    await Promise.resolve();

    expect(h.onTerminalError).toHaveBeenCalledTimes(2);
    expect(h.onTerminalError).toHaveBeenLastCalledWith(token, {
      status: "ipc-error",
      errorText: HOST_IPC_ERROR_HINT,
      trigger: "grant"
    });
    expect(h.recovery.getState().armed).toBe(false);
  });

  it("grant() 挂起期间遭遇 invalidate、isCurrent 失效、重新 arm 或 dispose：迟到回执静默丢弃", async () => {
    const h1 = createHarness();
    const d1 = createDeferred<ProviderOriginsProxyResult>();
    h1.requestHostPermissions.mockReturnValueOnce(d1.promise);
    h1.recovery.arm("https://api.alpha.example/v1", { id: "tok-1" });
    h1.recovery.grant();
    h1.recovery.invalidate();
    d1.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h1.onGranted).not.toHaveBeenCalled();

    const h2 = createHarness();
    const d2 = createDeferred<ProviderOriginsProxyResult>();
    h2.requestHostPermissions.mockReturnValueOnce(d2.promise);
    h2.recovery.arm("https://api.alpha.example/v1", { id: "tok-1" });
    h2.recovery.grant();
    h2.setCurrentTokenId("tok-2");
    d2.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h2.onGranted).not.toHaveBeenCalled();

    const h3 = createHarness();
    const d3 = createDeferred<ProviderOriginsProxyResult>();
    h3.requestHostPermissions.mockReturnValueOnce(d3.promise);
    h3.recovery.arm("https://api.alpha.example/v1", { id: "tok-1" });
    h3.recovery.grant();
    h3.recovery.arm("https://api.beta.example/v1", { id: "tok-1" });
    d3.resolve({ ok: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(h3.onGrantDenied).not.toHaveBeenCalled();
    expect(h3.recovery.getState().origin).toBe("https://api.beta.example/*");
  });

  it("recheck() 覆盖四态分支（granted / denied 换域 / denied 同域静默 / ipc-error & invalid-origin）与无平台退化", async () => {
    const h = createHarness();
    const token = { id: "tok-1" };
    h.recovery.arm("https://api.alpha.example/v1", token);

    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "denied" });
    await h.recovery.recheck();
    expect(h.onOriginChanged).not.toHaveBeenCalled();
    expect(h.onGranted).not.toHaveBeenCalled();
    expect(h.onTerminalError).not.toHaveBeenCalled();

    h.resolveCurrentOrigin.mockResolvedValueOnce("https://api.beta.example/v1");
    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "denied" });
    await h.recovery.recheck();
    expect(h.onOriginChanged).toHaveBeenCalledWith(token, {
      origin: "https://api.beta.example/*",
      errorText: HOST_PERMISSION_HINT
    });
    expect(h.recovery.getState().origin).toBe("https://api.beta.example/*");

    h.resolveCurrentOrigin.mockResolvedValueOnce("https://api.beta.example/v1");
    h.checkHostPermission.mockResolvedValueOnce({ granted: true, status: "granted" });
    await h.recovery.recheck();
    expect(h.onGranted).toHaveBeenCalledWith(token, { trigger: "recheck" });
    expect(h.recovery.getState().armed).toBe(false);

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.resolveCurrentOrigin.mockResolvedValueOnce(null);
    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "invalid-origin" });
    await h.recovery.recheck();
    expect(h.checkHostPermission).toHaveBeenLastCalledWith("");
    expect(h.onTerminalError).toHaveBeenLastCalledWith(token, {
      status: "invalid-origin",
      errorText: HOST_INVALID_ORIGIN_HINT,
      trigger: "recheck"
    });

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.resolveCurrentOrigin.mockResolvedValueOnce("https://api.alpha.example/v1");
    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "ipc-error" });
    await h.recovery.recheck();
    expect(h.onTerminalError).toHaveBeenLastCalledWith(token, {
      status: "ipc-error",
      errorText: HOST_IPC_ERROR_HINT,
      trigger: "recheck"
    });

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.resolveCurrentOrigin.mockResolvedValueOnce(undefined);
    await h.recovery.recheck();
    expect(h.onOriginUnresolved).toHaveBeenCalledWith(token, undefined);
    expect(h.recovery.getState().armed).toBe(false);

    const resolveErr = new Error("未配置可用平台");
    h.recovery.arm("https://api.alpha.example/v1", token);
    h.resolveCurrentOrigin.mockRejectedValueOnce(resolveErr);
    await h.recovery.recheck();
    expect(h.onOriginUnresolved).toHaveBeenLastCalledWith(token, resolveErr);
    expect(h.recovery.getState().armed).toBe(false);
  });

  it("recheck() 挂起期间被 grant() 或 invalidate() 打断：迟到复核回执被静默丢弃", async () => {
    const h = createHarness();
    const token = { id: "tok-1" };
    h.recovery.arm("https://api.alpha.example/v1", token);

    const pendingCheck = createDeferred<HostPermissionResult>();
    h.checkHostPermission.mockReturnValueOnce(pendingCheck.promise);
    const recheckPromise = h.recovery.recheck();
    await Promise.resolve();

    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    h.requestHostPermissions.mockReturnValueOnce(pendingGrant.promise);
    h.recovery.grant();

    pendingCheck.resolve({ granted: true, status: "granted" });
    await recheckPromise;
    expect(h.onGranted).not.toHaveBeenCalled();

    pendingGrant.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.onGranted).toHaveBeenCalledWith(token, { trigger: "grant" });
  });

  it("跨文档迁移安全卸载旧文档监听（含 dead-object removeEventListener 容错），hidden 不触发复核，settingsClosed 触发复核", async () => {
    const h = createHarness();
    const token = { id: "tok-1" };
    h.openerDoc.setThrowOnRemove(true);
    h.recovery.arm("https://api.alpha.example/v1", token);
    expect(h.openerDoc.listenerCount()).toBe(1);

    expect(() => h.switchActiveDoc(h.detachedDoc)).not.toThrow();
    expect(h.openerDoc.listenerCount()).toBe(0);
    expect(h.detachedDoc.listenerCount()).toBe(1);

    h.detachedDoc.setVisibility("hidden");
    h.detachedDoc.dispatchVisibilityChange();
    await Promise.resolve();
    expect(h.checkHostPermission).not.toHaveBeenCalled();

    h.checkHostPermission.mockResolvedValueOnce({ granted: true, status: "granted" });
    h.detachedDoc.setVisibility("visible");
    h.detachedDoc.dispatchVisibilityChange();
    await vi.waitFor(() => {
      expect(h.onGranted).toHaveBeenCalledWith(token, { trigger: "recheck" });
    });
    expect(h.detachedDoc.listenerCount()).toBe(0);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    h.recovery.arm("https://api.alpha.example/v1", token);
    h.checkHostPermission.mockResolvedValueOnce({ granted: true, status: "granted" });
    h.fireSettingsClosed();
    await vi.waitFor(() => {
      expect(h.onGranted).toHaveBeenCalledTimes(2);
    });
    expect(h.detachedDoc.listenerCount()).toBe(0);
  });

  it("静态手势同步链守卫：grant() 为同步函数且调用 requestPermissions 前零 await", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../apps/extension/src/reader/host-permission-recovery.ts", import.meta.url)),
      "utf8"
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const fnStart = source.indexOf("function grant(");
    const reqCall = source.indexOf("requestPermissions([targetOrigin])", fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(reqCall).toBeGreaterThan(fnStart);
    expect(source.slice(Math.max(0, fnStart - 12), fnStart)).not.toMatch(/\basync\b/);
    expect(source.slice(fnStart, reqCall).match(/\bawait\b/g) || []).toEqual([]);
  });
});
