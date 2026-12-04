import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { mountPlayerChain } from "../helpers/reader-skeleton.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  permissionDeniedErrorMessage,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../../extension/core/host-permissions.js";
import { CHAT_PERMISSION_READY_TEXT } from "../../extension/chat/chat-runtime.js";
import { contentEventBus } from "../../extension/shared/content-event-bus.js";
import type { TestState } from "./reader-test-env.js";

const setupMock = vi.hoisted(() => ({
  openReaderAiSetup: vi.fn(async () => {}),
  openReaderTranscribeSettings: vi.fn(),
  renderReaderSettingsPanel: vi.fn()
}));
vi.mock("../../extension/ui/settings-panel.js", () => setupMock);

const { gatewayMock, gatewayCoreMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async (_count?: number) => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  }
}));
vi.mock("../../extension/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments,
  fetchHotCommentsWithLedger: async () => ({ comments: [], note: "无法获取视频 aid" })
}));
vi.mock("../../extension/bilibili/gateway-core.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));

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

interface FakePort {
  name: string;
  postMessage: ReturnType<typeof vi.fn<(message: unknown) => void>>;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
  onMessage: { addListener: (fn: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  __fire: (msg: unknown) => void;
}

let state: TestState;
let ids: typeof import("../../extension/reader/state.js").ids;
let uiRenderer: typeof import("../../extension/ui/ui-renderer.js");
let lazyChat: typeof import("../../extension/reader/lazy-chat-tab.js");
let chatState: typeof import("../../extension/chat/chat-state.js");
let settingsMode: typeof import("../../extension/reader/settings-mode.js");

const ports: FakePort[] = [];
let providersPayload: Array<Record<string, unknown>> = [];
let requestOriginsHandler: (msg: Record<string, unknown>) => Promise<unknown> | unknown;
let checkOriginHandler: (msg: Record<string, unknown>) => Promise<unknown> | unknown;
let runtimeRequestOriginsCalls: string[][] = [];
let runtimeCheckOriginCalls: string[] = [];
const storageChangedListeners = new Set<
  (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
>();

function fireStorageChanged(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  areaName = "sync"
): void {
  for (const listener of [...storageChangedListeners]) {
    listener(changes, areaName);
  }
}

function createFakePort(): FakePort {
  const messageListeners: Array<(msg: unknown) => void> = [];
  const port: FakePort = {
    name: "offscreen-chat",
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    __fire: (msg) => messageListeners.forEach((fn) => fn(msg))
  };
  ports.push(port);
  return port;
}

function stubChrome(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: {
      sendMessage: ReturnType<typeof vi.fn>;
      connect: ReturnType<typeof vi.fn>;
      lastError?: { message: string } | null;
    };
    permissions?: {
      contains?: unknown;
      request?: unknown;
      remove?: unknown;
    };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: ReturnType<typeof vi.fn> };
      onChanged: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    };
  };
  delete chromeStub.permissions;

  const baseSendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({ ok: true, providers: providersPayload }),
    "get-settings": () => ({ ok: true, settings: {} }),
    "subtitle-cache": () => ({ handled: false })
  });

  chromeStub.runtime.sendMessage = vi.fn((message: Record<string, unknown>, cb?: (resp: unknown) => void) => {
    if (message?.type === "request-provider-origins") {
      const baseUrls = Array.isArray(message.baseUrls) ? message.baseUrls.map(String) : [];
      runtimeRequestOriginsCalls.push(baseUrls);
      const finish = (outcome: unknown) => {
        chromeStub.runtime.lastError = null;
        cb?.(outcome);
      };
      const fail = (err: unknown) => {
        chromeStub.runtime.lastError = { message: err instanceof Error ? err.message : String(err) };
        cb?.(undefined);
        chromeStub.runtime.lastError = null;
      };
      try {
        const result = requestOriginsHandler(message);
        if (result && typeof (result as Promise<unknown>).then === "function") {
          void (result as Promise<unknown>).then(finish, fail);
        } else {
          finish(result);
        }
      } catch (err) {
        fail(err);
      }
      return;
    }
    if (message?.type === "check-provider-origin") {
      runtimeCheckOriginCalls.push(String(message.origin || ""));
      const finish = (outcome: unknown) => {
        chromeStub.runtime.lastError = null;
        cb?.(outcome);
      };
      const fail = (err: unknown) => {
        chromeStub.runtime.lastError = { message: err instanceof Error ? err.message : String(err) };
        cb?.(undefined);
        chromeStub.runtime.lastError = null;
      };
      try {
        const result = checkOriginHandler(message);
        if (result && typeof (result as Promise<unknown>).then === "function") {
          void (result as Promise<unknown>).then(finish, fail);
        } else {
          finish(result);
        }
      } catch (err) {
        fail(err);
      }
      return;
    }
    return baseSendMessage(message, cb);
  });

  chromeStub.runtime.connect = vi.fn(() => createFakePort());
  chromeStub.storage.local = createMemoryStorageArea();
  chromeStub.storage.sync.set = vi.fn(async () => {});
  storageChangedListeners.clear();
  chromeStub.storage.onChanged.addListener = vi.fn(
    (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => {
      storageChangedListeners.add(fn);
    }
  );
  chromeStub.storage.onChanged.removeListener = vi.fn(
    (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => {
      storageChangedListeners.delete(fn);
    }
  );
}

function seedReadyContext(overrides?: { bvid?: string; cid?: string }): void {
  state.clip.title = "权限闭环测试视频";
  state.clip.bvid = overrides?.bvid ?? "BV1chatperm01";
  state.clip.cid = overrides?.cid ?? "101";
  state.clip.aid = "7100";
  state.clip.subtitleFetchState = "ready";
  state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
}

async function loadAndActivateChat(): Promise<void> {
  setLocationUrl(READER_MODE_URL);
  state = (await import("../../extension/core/state.js")).state as TestState;
  ids = (await import("../../extension/reader/state.js")).ids;
  uiRenderer = await import("../../extension/ui/ui-renderer.js");
  lazyChat = await import("../../extension/reader/lazy-chat-tab.js");
  chatState = await import("../../extension/chat/chat-state.js");
  settingsMode = await import("../../extension/reader/settings-mode.js");
  uiRenderer.ensureUiReady({ forceRecreate: true });
  mountPlayerChain();
  seedReadyContext();
  const chat = await lazyChat.ensureReaderChatTab();
  await chat.ensureChatTabActivated();
}

function inputEl(): HTMLTextAreaElement {
  return document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
}

function messagesEl(): HTMLElement {
  return document.getElementById(ids.readingChatMessages) as HTMLElement;
}

function clickEl(el: Element | null): void {
  el?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setDocVisibility(doc: Document, visibilityState: "visible" | "hidden"): void {
  Object.defineProperty(doc, "visibilityState", {
    value: visibilityState,
    configurable: true
  });
  Object.defineProperty(doc, "hidden", {
    value: visibilityState === "hidden",
    configurable: true
  });
}

async function sendMessage(text: string): Promise<FakePort> {
  const beforeCount = ports.length;
  const input = inputEl();
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(ports.length).toBeGreaterThan(beforeCount);
    expect(ports.at(-1)!.postMessage).toHaveBeenCalledWith(expect.objectContaining({ action: "chat" }));
  });
  return ports.at(-1)!;
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  ports.length = 0;
  runtimeRequestOriginsCalls = [];
  runtimeCheckOriginCalls = [];
  providersPayload = [
    {
      id: "p1",
      name: "平台 A",
      model: "alpha-1",
      baseUrl: "https://api.alpha.example:8443/v1",
      enabled: true
    }
  ];
  requestOriginsHandler = async () => ({ ok: true });
  checkOriginHandler = async () => ({ granted: false, status: "denied" });
  stubChrome();
});

afterEach(async () => {
  if (lazyChat?.isReaderChatTabLoaded()) {
    const chat = await lazyChat.ensureReaderChatTab();
    chat.closeChatSession();
  }
});

describe("AI 对话尾轮未授权就地授权与重试闭环 (#92)", () => {
  it("尾轮未授权失败渲染单一「允许权限并重试」主按钮，零先行 await 同步申请，挂起禁用「等待授权…」，允许后原地重跑且零重复用户气泡", async () => {
    await loadAndActivateChat();

    const firstPort = await sendMessage("第一轮问题");
    firstPort.__fire({ type: "token", data: "第一轮回答" });
    firstPort.__fire({ type: "done" });
    await vi.waitFor(() => {
      expect(chatState.chatSessionState.chatHistory).toHaveLength(2);
    });
    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(1);

    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => pendingGrant.promise;

    const secondPort = await sendMessage("第二轮问题");
    secondPort.__fire({ type: "error", error: HOST_PERMISSION_HINT });

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });

    const tailMsg = messagesEl().querySelectorAll(".chat-msg-assistant")[1] as HTMLElement;
    const actionButtons = Array.from(tailMsg.querySelectorAll<HTMLButtonElement>(".chat-msg-actions button"));
    expect(actionButtons).toHaveLength(1);
    expect(actionButtons[0].dataset.action).toBe("grant-permission");
    expect(actionButtons[0].textContent).toBe("允许权限并重试");
    expect(actionButtons[0].disabled).toBe(false);
    expect(tailMsg.querySelector(".chat-msg-retry-btn")).toBeNull();
    expect(setupMock.openReaderAiSetup).not.toHaveBeenCalled();
    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(2);

    clickEl(actionButtons[0]);

    expect(runtimeRequestOriginsCalls).toEqual([["https://api.alpha.example/*"]]);
    const pendingBtn = tailMsg.querySelector<HTMLButtonElement>(".chat-msg-grant-permission-btn")!;
    expect(pendingBtn.disabled).toBe(true);
    expect(pendingBtn.textContent).toBe("等待授权…");

    clickEl(pendingBtn);
    expect(runtimeRequestOriginsCalls).toHaveLength(1);

    pendingGrant.resolve({ ok: true });

    await vi.waitFor(() => {
      expect(ports).toHaveLength(3);
      expect(ports[2].postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ action: "chat", prompt: "第二轮问题" })
      );
    });

    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(2);

    ports[2].__fire({ type: "token", data: "第二轮成功回答" });
    ports[2].__fire({ type: "done" });

    await vi.waitFor(() => {
      expect(chatState.chatSessionState.chatHistory).toHaveLength(4);
    });
    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(2);
    expect(chatState.chatSessionState.chatHistory.filter((m) => m.role === "user")).toHaveLength(2);
    expect(messagesEl().textContent).toContain("第二轮成功回答");
  });

  it("拒权后展示含具体被拒域名文案并恢复可点击态；授权通道断连退回普通「重试」；invalid-origin 与 ipc-error 不挂权限按钮", async () => {
    await loadAndActivateChat();

    requestOriginsHandler = async () => ({
      ok: false,
      error: permissionDeniedErrorMessage(["https://api.alpha.example/*"])
    });

    const p1 = await sendMessage("测试拒权");
    p1.__fire({ type: "error", error: HOST_PERMISSION_HINT });

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });

    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));

    await vi.waitFor(() => {
      const errorEl = messagesEl().querySelector(".chat-msg-error");
      expect(errorEl?.textContent).toContain("https://api.alpha.example/*");
      expect(errorEl?.textContent).toContain("操作已中止");
    });

    const recoveredBtn = messagesEl().querySelector<HTMLButtonElement>(".chat-msg-grant-permission-btn")!;
    expect(recoveredBtn.disabled).toBe(false);
    expect(recoveredBtn.textContent).toBe("允许权限并重试");

    requestOriginsHandler = async () => {
      throw new Error("Extension context invalidated.");
    };
    clickEl(recoveredBtn);

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toContain(HOST_IPC_ERROR_HINT);
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
      expect(messagesEl().querySelector(".chat-msg-retry-btn")).not.toBeNull();
    });

    clickEl(messagesEl().querySelector(".chat-msg-retry-btn"));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(2);
    });
    ports[1].__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    requestOriginsHandler = async (): Promise<ProviderOriginsProxyResult> => ({
      ok: false,
      error: HOST_IPC_ERROR_HINT
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toContain(HOST_IPC_ERROR_HINT);
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
      expect(messagesEl().querySelector(".chat-msg-retry-btn")).not.toBeNull();
    });

    clickEl(messagesEl().querySelector(".chat-msg-retry-btn"));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(3);
    });
    ports[2].__fire({ type: "error", error: HOST_INVALID_ORIGIN_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toContain(HOST_INVALID_ORIGIN_HINT);
    });
    expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
    expect(messagesEl().querySelector(".chat-msg-retry-btn")).not.toBeNull();

    clickEl(messagesEl().querySelector(".chat-msg-retry-btn"));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(4);
    });
    ports[3].__fire({ type: "error", error: HOST_IPC_ERROR_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toContain(HOST_IPC_ERROR_HINT);
    });
    expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
    expect(messagesEl().querySelector(".chat-msg-retry-btn")).not.toBeNull();
  });

  it("关闭设置面板复核已获权：零网络/模型请求发出，尾轮就地刷新为「权限已就绪，点击重试」与普通「重试」按钮，点击后原地重跑且零重复气泡", async () => {
    await loadAndActivateChat();

    const p1 = await sendMessage("总结这段内容");
    p1.__fire({ type: "error", error: HOST_PERMISSION_HINT });

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(1);
    const portCountBeforeSettingsClose = ports.length;

    checkOriginHandler = async () => ({ granted: true, status: "granted" });
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toBe(CHAT_PERMISSION_READY_TEXT);
    });

    const listCallsBeforeStorage = (
      window.chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>
    ).mock.calls.filter(([msg]) => (msg as { type?: string } | undefined)?.type === "ai-providers-list").length;
    fireStorageChanged({ aiProviders: { newValue: providersPayload } }, "sync");
    await vi.waitFor(() => {
      const listCallsAfter = (
        window.chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>
      ).mock.calls.filter(([msg]) => (msg as { type?: string } | undefined)?.type === "ai-providers-list").length;
      expect(listCallsAfter).toBeGreaterThan(listCallsBeforeStorage);
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toBe(CHAT_PERMISSION_READY_TEXT);
    expect(ports).toHaveLength(portCountBeforeSettingsClose);
    expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
    const retryButtons = Array.from(
      messagesEl().querySelectorAll<HTMLButtonElement>(".chat-msg-assistant .chat-msg-actions button")
    );
    expect(retryButtons).toHaveLength(1);
    expect(retryButtons[0].classList.contains("chat-msg-retry-btn")).toBe(true);
    expect(retryButtons[0].disabled).toBe(false);

    clickEl(retryButtons[0]);

    await vi.waitFor(() => {
      expect(ports).toHaveLength(portCountBeforeSettingsClose + 1);
      expect(ports.at(-1)!.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ action: "chat", prompt: "总结这段内容" })
      );
    });
    ports.at(-1)!.__fire({ type: "token", data: "已重试生成" });
    ports.at(-1)!.__fire({ type: "done" });

    await vi.waitFor(() => {
      expect(chatState.chatSessionState.chatHistory).toHaveLength(2);
    });
    expect(messagesEl().querySelectorAll(".chat-msg-user")).toHaveLength(1);
    expect(messagesEl().textContent).toContain("已重试生成");
  });

  it("切回标签页 visibilitychange 复核已获权：零自动请求，就地刷新为「权限已就绪，点击重试」；更换另一未授权平台则同步更新域名", async () => {
    await loadAndActivateChat();

    const p1 = await sendMessage("检查可见性复核");
    p1.__fire({ type: "error", error: HOST_PERMISSION_HINT });

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });

    providersPayload = [
      {
        id: "p1",
        name: "平台 A",
        model: "alpha-1",
        baseUrl: "https://api.beta.example/v1",
        enabled: true
      }
    ];
    checkOriginHandler = async () => ({ granted: false, status: "denied" });
    settingsMode.openReaderSettingsMode();
    settingsMode.closeReaderSettingsMode({ restoreFocus: false });

    await vi.waitFor(() => {
      expect(runtimeCheckOriginCalls).toContain("https://api.beta.example/*");
    });

    const portCountBeforeVisible = ports.length;
    checkOriginHandler = async () => ({ granted: true, status: "granted" });
    setDocVisibility(document, "visible");
    document.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-error")?.textContent).toBe(CHAT_PERMISSION_READY_TEXT);
    });
    expect(ports).toHaveLength(portCountBeforeVisible);
    expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).toBeNull();
    expect(messagesEl().querySelector(".chat-msg-retry-btn")).not.toBeNull();
  });

  it("挂起期间发送新消息、编辑重发、切换历史会话、切换视频或关闭视图：旧回执静默丢弃", async () => {
    await loadAndActivateChat();

    const dNewMsg = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => dNewMsg.promise;
    const p1 = await sendMessage("旧消息");
    p1.__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));

    const p2 = await sendMessage("新消息");
    dNewMsg.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ports).toHaveLength(2);
    p2.__fire({ type: "token", data: "新消息回复" });
    p2.__fire({ type: "done" });
    await vi.waitFor(() => {
      expect(chatState.chatSessionState.chatHistory).toHaveLength(2);
    });

    const dEdit = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => dEdit.promise;
    const pEditFail = await sendMessage("待放弃的尾轮");
    pEditFail.__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));
    const editBtn = messagesEl().querySelector<HTMLButtonElement>(".chat-msg-user .chat-msg-edit-btn")!;
    clickEl(editBtn);
    const editTextarea = messagesEl().querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    editTextarea.value = "编辑后的消息";
    editTextarea.dispatchEvent(new Event("input", { bubbles: true }));
    clickEl(messagesEl().querySelector(".chat-msg-edit-submit-btn"));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(4);
      expect(ports[3].postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ action: "chat", prompt: "编辑后的消息" })
      );
    });
    dEdit.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ports).toHaveLength(4);
    ports[3].__fire({ type: "token", data: "编辑后回复" });
    ports[3].__fire({ type: "done" });
    await vi.waitFor(() => {
      expect(chatState.chatSessionState.chatHistory).toHaveLength(2);
    });

    const dSwitchConv = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => dSwitchConv.promise;
    const pSwitchConv = await sendMessage("切会话前失败");
    pSwitchConv.__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));
    chatState.applyConversationIdentity({
      id: mustConversationId("conv-other"),
      meta: { id: mustConversationId("conv-other"), contextKey: "bilibili:BV1chatperm01:101" },
      history: []
    });
    dSwitchConv.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ports).toHaveLength(5);

    const dSwitchVideo = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => dSwitchVideo.promise;
    const pSwitchVideo = await sendMessage("切视频前失败");
    pSwitchVideo.__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));
    state.clip.bvid = "BV1othervideo2";
    state.clip.cid = "202";
    contentEventBus.emit("host:url-change", { url: "https://www.bilibili.com/video/BV1othervideo2/" });
    dSwitchVideo.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ports).toHaveLength(6);

    const chat = await lazyChat.ensureReaderChatTab();
    const dClose = createDeferred<ProviderOriginsProxyResult>();
    requestOriginsHandler = () => dClose.promise;
    seedReadyContext({ bvid: "BV1othervideo2", cid: "202" });
    const pClose = await sendMessage("关闭前失败");
    pClose.__fire({ type: "error", error: HOST_PERMISSION_HINT });
    await vi.waitFor(() => {
      expect(messagesEl().querySelector(".chat-msg-grant-permission-btn")).not.toBeNull();
    });
    clickEl(messagesEl().querySelector(".chat-msg-grant-permission-btn"));
    chat.closeChatSession();
    dClose.resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ports).toHaveLength(7);
  });
});

describe("独立窗口监听迁移、按需卸载、跳过并发与边界分支", () => {
  async function createRuntimeHarness() {
    const [chatStateMod, chatRuntimeMod] = await Promise.all([
      import("../../extension/chat/chat-state.js"),
      import("../../extension/chat/chat-runtime.js")
    ]);
    const openerDoc = document;
    const detachedDoc = document.implementation.createHTMLDocument("detached");
    let activeDoc: Document = openerDoc;
    let sessionClosed = false;
    const hostListeners = new Set<() => void>();
    const settingsClosedListeners = new Set<() => void>();
    const runtimePorts: FakePort[] = [];

    const messages = document.createElement("div");
    const input = document.createElement("textarea");
    document.body.append(messages, input);

    let currentProviderId = "p1";
    chatStateMod.applyProviderPrefs({
      providers: [
        { id: "p1", name: "平台 A", model: "m1", baseUrl: "https://api.alpha.example:8443/v1", enabled: true },
        { id: "p2", name: "平台 B", model: "m2", baseUrl: "https://api.beta.example/v1", enabled: true }
      ],
      aiPrefs: { aiSystemPrompt: "" },
      aiThinkingLevel: "default",
      webSearchEnabled: false
    });
    chatStateMod.applyContextToMain(
      { title: "测试", url: "https://www.bilibili.com/video/BV1test/", bvid: "BV1test", cid: "1" },
      "bilibili:BV1test:1"
    );

    const requestHostPermissions = vi.fn<(origins: string[]) => Promise<ProviderOriginsProxyResult>>(async () => ({
      ok: true
    }));
    const checkHostPermission = vi.fn<(origin: string) => Promise<HostPermissionResult>>(async () => ({
      granted: false,
      status: "denied"
    }));

    const runtime = chatRuntimeMod.createChatRuntime({
      messages,
      input,
      store: {
        isCurrent: () => true,
        persistCurrent: async () => {}
      },
      ui: {
        setStreamingUiState: () => {},
        messagesNotice: { show: () => {}, clear: () => {} },
        inputNotice: { show: () => {}, clear: () => {} },
        hideHistoryPopover: () => {},
        removeCenteredState: () => {},
        removeSuggestions: () => {},
        showSetupBlockedState: () => {},
        autosizeInput: () => {}
      },
      ensureCurrentContextForSend: async () => ({ pass: true }),
      getProviderId: () => currentProviderId,
      getSelectedModel: () => (currentProviderId === "p1" ? "m1" : "m2"),
      getTimestampNavDeps: () => ({
        contextUrl: "",
        isContextValid: () => true,
        notice: () => {},
        seek: () => null,
        getSubtitlePreview: () => null
      }),
      connectPort: () => {
        const port = createFakePort();
        runtimePorts.push(port);
        return port;
      },
      isSessionClosed: () => sessionClosed,
      requestHostPermissions,
      checkHostPermission,
      getActiveDocument: () => activeDoc,
      onActiveDocumentChange: (listener) => {
        hostListeners.add(listener);
        return () => {
          hostListeners.delete(listener);
        };
      },
      onSettingsClosed: (listener) => {
        settingsClosedListeners.add(listener);
        return () => {
          settingsClosedListeners.delete(listener);
        };
      }
    });

    return {
      runtime,
      messages,
      openerDoc,
      detachedDoc,
      runtimePorts,
      hostListeners,
      settingsClosedListeners,
      requestHostPermissions,
      checkHostPermission,
      setActiveDoc: (doc: Document) => {
        activeDoc = doc;
        for (const listener of [...hostListeners]) {
          listener();
        }
      },
      setProviderId: (id: string) => {
        currentProviderId = id;
      },
      setSessionClosed: (closed: boolean) => {
        sessionClosed = closed;
      },
      fireSettingsClosed: () => {
        for (const listener of [...settingsClosedListeners]) {
          listener();
        }
      }
    };
  }

  it("按需挂载监听、独立窗口切换时迁移卸载旧文档监听，切回可见复核获权后零泄漏", async () => {
    const h = await createRuntimeHarness();
    const openerAdd = vi.spyOn(h.openerDoc, "addEventListener");
    const openerRemove = vi.spyOn(h.openerDoc, "removeEventListener");
    const detachedAdd = vi.spyOn(h.detachedDoc, "addEventListener");
    const detachedRemove = vi.spyOn(h.detachedDoc, "removeEventListener");

    expect(openerAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(0);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    await h.runtime.sendTurn("问题 1");
    h.runtimePorts[0].__fire({ type: "error", error: HOST_PERMISSION_HINT });

    expect(openerAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(h.hostListeners.size).toBe(1);
    expect(h.settingsClosedListeners.size).toBe(1);

    h.setActiveDoc(h.detachedDoc);
    expect(openerRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(detachedAdd.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    h.checkHostPermission.mockResolvedValueOnce({ granted: true, status: "granted" });
    setDocVisibility(h.detachedDoc, "visible");
    h.detachedDoc.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => {
      expect(h.messages.querySelector(".chat-msg-error")?.textContent).toBe(CHAT_PERMISSION_READY_TEXT);
    });

    expect(h.runtimePorts).toHaveLength(1);
    expect(detachedRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    openerAdd.mockRestore();
    openerRemove.mockRestore();
    detachedAdd.mockRestore();
    detachedRemove.mockRestore();
  });

  it("授权挂起期间触发 visibilitychange/设置关闭跳过复核；复核仍未授权且域名未变时零 DOM 重绘；ipc-error/invalid-origin 退回普通重试", async () => {
    const h = await createRuntimeHarness();
    const pendingGrant = createDeferred<ProviderOriginsProxyResult>();
    h.requestHostPermissions.mockReturnValueOnce(pendingGrant.promise);

    await h.runtime.sendTurn("挂起跳过测试");
    h.runtimePorts[0].__fire({ type: "error", error: HOST_PERMISSION_HINT });

    clickEl(h.messages.querySelector(".chat-msg-grant-permission-btn"));
    setDocVisibility(h.openerDoc, "visible");
    h.openerDoc.dispatchEvent(new Event("visibilitychange"));
    await h.runtime.recheckPermission();
    expect(h.checkHostPermission).not.toHaveBeenCalled();

    pendingGrant.resolve({ ok: false });
    await vi.waitFor(() => {
      expect(h.messages.querySelector(".chat-msg-error")?.textContent).toContain("https://api.alpha.example/*");
    });

    const stableBtn = h.messages.querySelector<HTMLButtonElement>(".chat-msg-grant-permission-btn")!;
    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "denied" });
    h.fireSettingsClosed();
    await vi.waitFor(() => {
      expect(h.checkHostPermission).toHaveBeenCalledTimes(1);
    });
    expect(h.messages.querySelector(".chat-msg-grant-permission-btn")).toBe(stableBtn);

    h.checkHostPermission.mockResolvedValueOnce({ granted: false, status: "ipc-error" });
    h.fireSettingsClosed();
    await vi.waitFor(() => {
      expect(h.messages.querySelector(".chat-msg-error")?.textContent).toContain(HOST_IPC_ERROR_HINT);
    });
    expect(h.messages.querySelector(".chat-msg-grant-permission-btn")).toBeNull();
    expect(h.messages.querySelector(".chat-msg-retry-btn")).not.toBeNull();
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);
  });

  it("销毁视图（resetStreamState / invalidatePermissionRecovery）卸载全部监听", async () => {
    const h = await createRuntimeHarness();
    const openerRemove = vi.spyOn(h.openerDoc, "removeEventListener");

    await h.runtime.sendTurn("销毁清理");
    h.runtimePorts[0].__fire({ type: "error", error: HOST_PERMISSION_HINT });
    expect(h.hostListeners.size).toBe(1);
    expect(h.settingsClosedListeners.size).toBe(1);

    h.runtime.resetStreamState();
    expect(openerRemove.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);
    expect(h.hostListeners.size).toBe(0);
    expect(h.settingsClosedListeners.size).toBe(0);

    openerRemove.mockRestore();
  });
});

describe("静态手势同步链守卫（按钮点击到权限申请零先行 await）", () => {
  function stripComments(source: string): string {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
  }

  function readSource(relativePath: string): string {
    return stripComments(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8"));
  }

  it("message-actions.ts 按钮 click → onGrantPermission 与 chat-runtime.ts grantTailPermission → requestProviderOriginsViaBackground 之间零先行 await", () => {
    const actionsSource = readSource("../../extension/chat/render/message-actions.ts");
    const grantBlockStart = actionsSource.indexOf("if (resolved.onGrantPermission)");
    const clickListenerStart = actionsSource.indexOf('grantBtn.addEventListener("click"', grantBlockStart);
    const grantCallbackCall = actionsSource.indexOf("resolved.onGrantPermission?.()", clickListenerStart);
    expect(grantBlockStart).toBeGreaterThan(-1);
    expect(clickListenerStart).toBeGreaterThan(grantBlockStart);
    expect(grantCallbackCall).toBeGreaterThan(clickListenerStart);
    expect(
      actionsSource.slice(clickListenerStart, grantCallbackCall).match(/\basync\b|\bawait\b/g) || [],
      "尾轮授权按钮 click 监听器不得引入 async/await"
    ).toEqual([]);

    const runtimeSource = readSource("../../extension/chat/chat-runtime.ts");
    const fnStart = runtimeSource.indexOf("function grantTailPermission(");
    const reqCall = runtimeSource.indexOf("requestProviderOriginsViaBackground", fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(reqCall).toBeGreaterThan(fnStart);
    expect(
      runtimeSource.slice(Math.max(0, fnStart - 12), fnStart),
      "grantTailPermission 必须为同步函数（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(
      runtimeSource.slice(fnStart, reqCall).match(/\bawait\b/g) || [],
      "grantTailPermission 调用 requestProviderOriginsViaBackground 之前不得有 await"
    ).toEqual([]);
  });
});
