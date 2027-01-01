// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, setupEnvironment } from "../setup.js";

const PERMISSION_GRANT_HTML = readFileSync(
  join(process.cwd(), "apps", "extension", "public", "entry", "permission-grant.html"),
  "utf8"
);

type RuntimeListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | void;

function installMinimalBackgroundStub() {
  setupEnvironment();
  const requestMock = vi.fn(async () => true);
  const containsMock = vi.fn(async () => true);
  const removeMock = vi.fn(async () => true);
  const downloadMock = vi.fn(async () => 321);
  const onConnectListeners: Array<(port: unknown) => void> = [];

  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome.runtime,
      id: "ext-test-id",
      lastError: null,
      getURL: (path: string) => `moz-extension://ext-test-uuid/${path}`,
      onMessage: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn() },
      onConnect: { addListener: vi.fn((fn: (port: unknown) => void) => onConnectListeners.push(fn)) },
      onInstalled: { addListener: vi.fn() },
      getManifest: () => ({ version: "2.7.4", host_permissions: [] })
    },
    tabs: { ...globalThis.chrome.tabs, onUpdated: { addListener: vi.fn() } },
    storage: {
      ...globalThis.chrome.storage,
      sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
    },
    permissions: {
      request: requestMock,
      contains: containsMock,
      remove: removeMock
    },
    downloads: {
      download: downloadMock
    }
  });

  return { requestMock, containsMock, removeMock, downloadMock, onConnectListeners };
}

function sendToBackground(
  listener: RuntimeListener,
  message: unknown,
  sender: chrome.runtime.MessageSender = { url: "https://www.bilibili.com/video/BV1test000000", id: "ext-test-id" }
): Promise<unknown> {
  return new Promise((resolve) => {
    listener(message, sender, (resp) => resolve(resp));
  });
}

function installPermissionGrantDom(html: string): void {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.innerHTML = parsed.documentElement.innerHTML;
}

beforeEach(() => {
  resetModuleState();
  vi.unstubAllGlobals();
  vi.stubGlobal("matchMedia", (media: string) => Object.assign(new EventTarget(), { media, matches: false }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("entry/background host 权限消息族接线", () => {
  it("四条权限消息均派发至 createHostPermissionHandlers 工厂产物并贯通 chrome.permissions", async () => {
    const stub = installMinimalBackgroundStub();
    await import("../../apps/extension/src/entry/background.js");
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0] as RuntimeListener;

    expect(
      await sendToBackground(listener, {
        type: "request-provider-origins",
        baseUrls: ["http://localhost:11434/v1"]
      })
    ).toEqual({ ok: true });
    expect(stub.requestMock).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });

    expect(
      await sendToBackground(listener, {
        type: "check-provider-origin",
        origin: "http://localhost:11434/*"
      })
    ).toEqual({ granted: true, status: "granted" });
    expect(stub.containsMock).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });

    expect(
      await sendToBackground(listener, {
        type: "revoke-provider-origin",
        origin: "http://localhost:11434/v1"
      })
    ).toEqual({ origins: ["http://localhost/*"], revoked: true });
    expect(stub.removeMock).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });

    expect(
      await sendToBackground(
        listener,
        { type: "permission-grant-result", reqId: "missing", ok: true },
        { url: "https://www.bilibili.com/video/BV1test000000", id: "ext-test-id" }
      )
    ).toEqual({ ok: false, error: "拒绝非授权扩展页面的权限回包" });

    expect(
      await sendToBackground(listener, {
        type: "check-optional-permission",
        permission: "downloads"
      })
    ).toEqual({ ok: true, granted: true });
    expect(stub.containsMock).toHaveBeenCalledWith({ permissions: ["downloads"] });

    expect(
      await sendToBackground(listener, {
        type: "request-optional-permission",
        permission: "downloads"
      })
    ).toEqual({ ok: true });
    expect(stub.requestMock).toHaveBeenCalledWith({ permissions: ["downloads"] });

    expect(
      await sendToBackground(listener, {
        type: "download-note-artifact",
        markdown: "# 笔记正文",
        fileName: "测试笔记.md",
        subdir: "BiliScript-Notes"
      })
    ).toEqual({ ok: true, downloadId: 321 });
    expect(stub.downloadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "BiliScript-Notes/测试笔记.md",
        saveAs: false,
        conflictAction: "uniquify"
      })
    );
  });

  it("background onConnect 接管 permission-grant-keepalive 端口并在断开后移除监听", async () => {
    const stub = installMinimalBackgroundStub();
    await import("../../apps/extension/src/entry/background.js");
    const onConnect = stub.onConnectListeners[0];
    expect(typeof onConnect).toBe("function");

    const disconnectListeners = new Set<() => void>();
    const removeListener = vi.fn((fn: () => void) => disconnectListeners.delete(fn));
    const port = {
      name: "permission-grant-keepalive",
      sender: {
        id: "ext-test-id",
        url: "moz-extension://ext-test-uuid/entry/permission-grant.html?reqId=req-1"
      },
      disconnect: vi.fn(),
      onDisconnect: {
        addListener: vi.fn((fn: () => void) => disconnectListeners.add(fn)),
        removeListener
      }
    };

    onConnect(port);
    expect(port.disconnect).not.toHaveBeenCalled();
    expect(disconnectListeners.size).toBe(1);

    [...disconnectListeners].forEach((fn) => fn());
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(disconnectListeners.size).toBe(0);
  });

  it("background 入口拒绝非本扩展 sender.id 的消息与端口连接", async () => {
    const stub = installMinimalBackgroundStub();
    await import("../../apps/extension/src/entry/background.js");
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0] as RuntimeListener;
    const onConnect = stub.onConnectListeners[0];

    const wrongIdReply = vi.fn();
    expect(
      listener(
        { type: "check-provider-origin", origin: "https://api.openai.com/*" },
        { id: "foreign-ext-id", url: "https://www.bilibili.com/video/BV1test000000" },
        wrongIdReply
      )
    ).toBe(false);
    expect(wrongIdReply).toHaveBeenCalledWith({ ok: false, error: "拒绝来自非本扩展的消息" });
    expect(stub.containsMock).not.toHaveBeenCalled();

    const missingIdReply = vi.fn();
    expect(
      listener(
        { type: "check-provider-origin", origin: "https://api.openai.com/*" },
        { url: "https://www.bilibili.com/video/BV1test000000" },
        missingIdReply
      )
    ).toBe(false);
    expect(missingIdReply).toHaveBeenCalledWith({ ok: false, error: "拒绝来自非本扩展的消息" });
    expect(stub.containsMock).not.toHaveBeenCalled();

    const foreignPort = {
      name: "permission-grant-keepalive",
      sender: { id: "foreign-ext-id", url: "moz-extension://ext-test-uuid/entry/permission-grant.html?reqId=req-1" },
      disconnect: vi.fn(),
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() }
    };
    onConnect(foreignPort);
    expect(foreignPort.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("permission-grant.html / permission-grant.ts 扩展授权页", () => {
  it("以纯文本节点渲染域名（不解析 HTML 标签）且点击允许在同步手势内请求权限并关闭窗口", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const requestMock = vi.fn(async () => true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    const search = `?reqId=req-1&origins=${encodeURIComponent(
      JSON.stringify(["http://localhost:11434/v1", "https://api.example.com/<img src=x onerror=alert(1)>"])
    )}`;
    initPermissionGrantPage(search);

    const items = [...document.querySelectorAll("#permissionGrantOrigins li")];
    expect(items.map((el) => el.textContent)).toEqual([
      "http://localhost/*",
      "https://api.example.com/*"
    ]);
    expect(document.querySelectorAll("#permissionGrantOrigins img")).toHaveLength(0);

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    allowBtn.click();

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({
      origins: ["http://localhost/*", "https://api.example.com/*"]
    });
    expect(allowBtn.textContent).toBe("等待浏览器确认…");
    const statusEl = document.getElementById("permissionGrantStatus") as HTMLElement;
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toContain("请在浏览器弹出的权限提示中点击允许");

    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith(
      {
        type: "permission-grant-result",
        reqId: "req-1",
        ok: true,
        error: undefined
      },
      expect.any(Function)
    );
  });

  it("点击取消回传 ok: false 并关闭窗口", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const requestMock = vi.fn(async () => true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    const search = `?reqId=req-2&origins=${encodeURIComponent(JSON.stringify(["http://localhost/*"]))}`;
    initPermissionGrantPage(search);

    const cancelBtn = document.getElementById("permissionGrantCancelBtn") as HTMLButtonElement;
    cancelBtn.click();

    expect(requestMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "permission-grant-result",
        reqId: "req-2",
        ok: false
      }),
      expect.any(Function)
    );
  });

  it("包含品牌标识、favicon、授权原因说明，并跟随扩展 readerTheme / readerPalette 配色", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    expect(document.title).toContain("BiliScript");
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("../icons/icon32.png?v=2");
    expect(document.querySelector(".grant-brand-title")?.textContent).toContain("BiliScript");
    expect(document.querySelector(".grant-reason")?.textContent).toContain("自定义或本地域名");

    const syncStorage = {
      get: vi.fn(async function (this: unknown) {
        if (this !== syncStorage) {
          throw new TypeError("Illegal invocation");
        }
        return {
          readerTheme: "dark",
          readerThemeUserSet: true,
          readerPalette: "editorial"
        };
      })
    };
    vi.stubGlobal("chrome", {
      permissions: { request: vi.fn(async () => true) },
      runtime: { sendMessage: vi.fn(), lastError: null },
      storage: { sync: syncStorage }
    });

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    initPermissionGrantPage(`?reqId=req-3&origins=${encodeURIComponent(JSON.stringify(["http://localhost/*"]))}`);

    await vi.waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-palette")).toBe("editorial");
    });
    expect(document.documentElement.getAttribute("data-biliscript-onboarding")).toBe("1");
  });

  it("弹窗打开期间保持 permission-grant-keepalive 端口防 Event Page 休眠，结果回传后断开并关闭窗口", async () => {
    vi.useFakeTimers();
    installPermissionGrantDom(PERMISSION_GRANT_HTML);

    const events: string[] = [];
    const portDisconnect = vi.fn(() => {
      events.push("keepalive:disconnect");
    });
    const connectMock = vi.fn(() => {
      events.push("keepalive:connect");
      return {
        name: "permission-grant-keepalive",
        disconnect: portDisconnect,
        onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() }
      };
    });
    const requestMock = vi.fn(async () => true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      events.push("result:send");
      cb?.({ ok: true });
      return undefined;
    });

    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { connect: connectMock, sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {
      events.push("window:close");
    });

    const { initPermissionGrantPage, PERMISSION_GRANT_KEEPALIVE_PORT_NAME } = await import(
      "../../apps/extension/src/entry/permission-grant.js"
    );
    initPermissionGrantPage(`?reqId=req-keepalive&origins=${encodeURIComponent(JSON.stringify(["http://localhost/*"]))}`);

    expect(connectMock).toHaveBeenCalledWith({ name: PERMISSION_GRANT_KEEPALIVE_PORT_NAME });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(portDisconnect).not.toHaveBeenCalled();

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    allowBtn.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(portDisconnect).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      "keepalive:connect",
      "result:send",
      "keepalive:disconnect",
      "window:close"
    ]);
  });

  it("窗口未点击按钮直接关闭（pagehide）时主动断开 keepalive 端口且幂等", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const portDisconnect = vi.fn();
    const connectMock = vi.fn(() => ({
      name: "permission-grant-keepalive",
      disconnect: portDisconnect,
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() }
    }));

    vi.stubGlobal("chrome", {
      permissions: { request: vi.fn(async () => true) },
      runtime: { connect: connectMock, sendMessage: vi.fn(), lastError: null }
    });

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    initPermissionGrantPage(`?reqId=req-close&origins=${encodeURIComponent(JSON.stringify(["http://localhost/*"]))}`);

    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("beforeunload"));
    expect(portDisconnect).toHaveBeenCalledTimes(1);
  });

  it("授权页支持可选 downloads 权限展示、点击同步发起 chrome.permissions.request({ permissions }) 并回传结果", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const requestMock = vi.fn(async () => true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    const portDisconnect = vi.fn();
    const connectMock = vi.fn(() => ({
      name: "permission-grant-keepalive",
      disconnect: portDisconnect,
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() }
    }));

    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { connect: connectMock, sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    const search = `?reqId=req-dl&origins=${encodeURIComponent("[]")}&permissions=${encodeURIComponent(
      JSON.stringify(["downloads"])
    )}`;
    initPermissionGrantPage(search);

    expect(document.getElementById("permissionGrantTitle")?.textContent).toContain("扩展权限");
    expect(document.querySelector(".grant-reason")?.textContent).toContain("可选权限");
    const items = [...document.querySelectorAll("#permissionGrantOrigins li")];
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("downloads");

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    expect(allowBtn.disabled).toBe(false);
    allowBtn.click();

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({ permissions: ["downloads"] });

    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(portDisconnect).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith(
      {
        type: "permission-grant-result",
        reqId: "req-dl",
        ok: true,
        error: undefined
      },
      expect.any(Function)
    );
  });

  it("授权页支持 <all_urls> 截图按需授权说明、点击允许请求 <all_urls>，取消返回清晰中文错误", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const requestMock = vi.fn(async () => true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    const search = `?reqId=req-cap&origins=${encodeURIComponent(JSON.stringify(["<all_urls>"]))}`;
    initPermissionGrantPage(search);

    expect(document.title).toContain("截图权限授权");
    expect(document.getElementById("permissionGrantTitle")?.textContent).toContain("截图提问");
    const reasonText = document.querySelector(".grant-reason")?.textContent || "";
    expect(reasonText).toContain("截图提问");
    expect(reasonText).toContain("不会扫描或修改其他网站");
    const items = [...document.querySelectorAll("#permissionGrantOrigins li")];
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("<all_urls>");

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    expect(allowBtn.disabled).toBe(false);
    expect(allowBtn.textContent).toBe("允许截图");
    allowBtn.click();

    expect(requestMock).toHaveBeenCalledWith({ origins: ["<all_urls>"] });
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith(
      {
        type: "permission-grant-result",
        reqId: "req-cap",
        ok: true,
        error: undefined
      },
      expect.any(Function)
    );

    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    sendMessageMock.mockClear();
    closeSpy.mockClear();
    initPermissionGrantPage(`?reqId=req-cap-cancel&origins=${encodeURIComponent(JSON.stringify(["<all_urls>"]))}`);
    const cancelBtn = document.getElementById("permissionGrantCancelBtn") as HTMLButtonElement;
    cancelBtn.click();
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith(
      {
        type: "permission-grant-result",
        reqId: "req-cap-cancel",
        ok: false,
        error: "未授予页面截图权限，已取消截图提问"
      },
      expect.any(Function)
    );
  });

  it("授权页区分参数未就绪真禁用态与浏览器确认等待繁忙态", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    let resolveGrant!: (granted: boolean) => void;
    const requestMock = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGrant = resolve;
        })
    );
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    initPermissionGrantPage("");
    const unreadyAllowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    expect(unreadyAllowBtn.disabled).toBe(true);
    expect(unreadyAllowBtn.hasAttribute("aria-busy")).toBe(false);

    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    initPermissionGrantPage(`?reqId=req-busy&origins=${encodeURIComponent(JSON.stringify(["https://example.com/*"]))}`);
    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    const cancelBtn = document.getElementById("permissionGrantCancelBtn") as HTMLButtonElement;
    allowBtn.click();

    expect(allowBtn.disabled).toBe(true);
    expect(allowBtn.getAttribute("aria-busy")).toBe("true");
    expect(cancelBtn.disabled).toBe(false);
    expect(cancelBtn.hasAttribute("aria-busy")).toBe(false);

    resolveGrant(true);
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
  });

  it("等待浏览器确认期间点击取消立即结算关闭，并忽略晚到的授权回包", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    let resolveGrant!: (granted: boolean) => void;
    const requestMock = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGrant = resolve;
        })
    );
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage } = await import("../../apps/extension/src/entry/permission-grant.js");
    initPermissionGrantPage(`?reqId=req-cancel-race&origins=${encodeURIComponent(JSON.stringify(["https://example.com/*"]))}`);

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    const cancelBtn = document.getElementById("permissionGrantCancelBtn") as HTMLButtonElement;
    allowBtn.click();
    expect(cancelBtn.disabled).toBe(false);

    cancelBtn.click();
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "permission-grant-result", reqId: "req-cancel-race", ok: false }),
      expect.any(Function)
    );

    resolveGrant(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("权限被拒绝或调用失败时不关闭窗口，就地展示失败提示并恢复重试授权与取消", async () => {
    installPermissionGrantDom(PERMISSION_GRANT_HTML);
    const requestMock = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("permission dialog failed"))
      .mockResolvedValueOnce(true);
    const sendMessageMock = vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
      cb?.({ ok: true });
      return undefined;
    });
    vi.stubGlobal("chrome", {
      permissions: { request: requestMock },
      runtime: { sendMessage: sendMessageMock, lastError: null }
    });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});

    const { initPermissionGrantPage, PERMISSION_GRANT_RETRY_BUTTON_TEXT } = await import(
      "../../apps/extension/src/entry/permission-grant.js"
    );
    initPermissionGrantPage(`?reqId=req-retry&origins=${encodeURIComponent(JSON.stringify(["https://example.com/*"]))}`);

    const allowBtn = document.getElementById("permissionGrantAllowBtn") as HTMLButtonElement;
    const cancelBtn = document.getElementById("permissionGrantCancelBtn") as HTMLButtonElement;
    const statusEl = document.getElementById("permissionGrantStatus") as HTMLElement;

    allowBtn.click();
    await vi.waitFor(() => expect(allowBtn.disabled).toBe(false));
    expect(closeSpy).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(allowBtn.textContent).toBe(PERMISSION_GRANT_RETRY_BUTTON_TEXT);
    expect(allowBtn.hasAttribute("aria-busy")).toBe(false);
    expect(cancelBtn.disabled).toBe(false);
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.getAttribute("role")).toBe("alert");

    allowBtn.click();
    await vi.waitFor(() => expect(allowBtn.disabled).toBe(false));
    expect(closeSpy).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain("permission dialog failed");
    expect(allowBtn.textContent).toBe(PERMISSION_GRANT_RETRY_BUTTON_TEXT);
    expect(cancelBtn.disabled).toBe(false);

    allowBtn.click();
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(cancelBtn.disabled).toBe(true);
    expect(sendMessageMock).toHaveBeenCalledWith(
      { type: "permission-grant-result", reqId: "req-retry", ok: true, error: undefined },
      expect.any(Function)
    );
  });
});
