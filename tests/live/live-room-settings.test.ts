// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { closeLiveRoomSettings, openLiveRoomSettings } from "../../apps/extension/src/live/live-room-settings.js";

const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
const originalFullscreenElement = Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenElement");

const liveProviders = [
  { id: "live_moss", presetId: "moss-live", type: "moss-live", name: "MOSS", baseUrl: "https://api.mosi.cn", hasSavedKey: true },
  { id: "live_gemini", presetId: "gemini-live", type: "gemini-live", name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com" }
];

let aiProviders: Array<Record<string, unknown>> = [];
let aiProviderKeys: Record<string, string> = {};

function installDialogMethods() {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    })
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    })
  });
}

function createDeps() {
  return {
    getState: vi.fn(() => "connected" as const),
    reconnect: vi.fn(async () => true)
  };
}

beforeAll(async () => {
  await import("../../apps/extension/src/ui/provider-editor.js");
});

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  aiProviders = [];
  aiProviderKeys = {};
  installDialogMethods();
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((rawMessage: unknown, callback?: (response: unknown) => void) => {
    const message = rawMessage as {
      type?: string;
      providerId?: string;
      providers?: Array<Record<string, unknown>>;
    } | null;
    const type = message?.type;
    if (type === "live-providers-list") callback?.({ ok: true, providers: liveProviders });
    else if (type === "ai-providers-list") callback?.({ ok: true, providers: aiProviders });
    else if (type === "get-ai-provider-key") callback?.({ ok: true, apiKey: aiProviderKeys[String(message?.providerId || "")] || "" });
    else if (type === "ai-providers-save") {
      const saved = (message?.providers ?? []).map((provider) => {
        const id = String(provider.id || "");
        const apiKey = String(provider.apiKey || "");
        if (apiKey) aiProviderKeys[id] = apiKey;
        const { apiKey: _apiKey, ...withoutKey } = provider;
        return { ...withoutKey, hasSavedKey: Boolean(apiKey || aiProviderKeys[id]) };
      });
      aiProviders = saved;
      callback?.({ ok: true, providers: saved });
    }
    else if (type?.endsWith("-providers-list")) callback?.({ ok: true, providers: [] });
    else callback?.({ ok: true });
    return undefined;
  });
});

afterEach(() => {
  closeLiveRoomSettings();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  Reflect.deleteProperty(document, "fullscreenElement");
  if (originalFullscreenElement) {
    Object.defineProperty(Document.prototype, "fullscreenElement", originalFullscreenElement);
  } else {
    Reflect.deleteProperty(Document.prototype, "fullscreenElement");
  }
  if (originalShowModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShowModal);
  } else {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  }
  if (originalClose) {
    Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
  } else {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
});

describe("直播间伴看设置", () => {
  it("只渲染伴看平台，挂全屏宿主并在关闭后恢复触发点焦点", async () => {
    const host = document.createElement("div");
    const fullscreenHost = document.createElement("div");
    const trigger = document.createElement("button");
    host.appendChild(trigger);
    document.body.append(host, fullscreenHost);
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: fullscreenHost });
    await chrome.storage.sync.set({ activeLiveProviderId: "live_moss" });
    trigger.focus();
    const deps = createDeps();

    await openLiveRoomSettings("live", () => host, deps);

    const dialog = fullscreenHost.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    expect(dialog?.open).toBe(true);
    expect(dialog?.parentElement).toBe(fullscreenHost);
    expect(dialog?.querySelectorAll(".live-provider-row")).toHaveLength(2);
    expect(dialog?.querySelector(".biliscript-settings-nav")).toBeNull();
    expect(dialog?.querySelector("#biliscript-reading-chat")).toBeNull();
    expect(dialog?.querySelector("#biliscript-reading-tab-overview")).toBeNull();
    expect(deps.reconnect).not.toHaveBeenCalled();

    closeLiveRoomSettings();
    expect(fullscreenHost.querySelector(".biliscript-live-room-settings")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("激活平台落盘后保留旧连接，提供显式重连", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_moss" });
    const deps = createDeps();
    await openLiveRoomSettings("live", () => host, deps);
    const storageListener = vi.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)?.[0] as (
      changes: Record<string, { newValue: unknown }>,
      areaName: string
    ) => void;

    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    storageListener({ activeLiveProviderId: { newValue: "live_gemini" } }, "sync");
    await Promise.resolve();

    const reconnectBar = host.querySelector<HTMLElement>(".biliscript-live-room-settings-reconnect");
    expect(reconnectBar?.hidden).toBe(false);
    expect(reconnectBar?.textContent).toContain("当前连接保持不变");
    expect(deps.reconnect).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-reconnect-btn")?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.reconnect).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".biliscript-live-room-settings")).toBeNull();
  });

  it("编辑器挂在弹层内，Esc 只关闭编辑器", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_moss" });
    const deps = createDeps();
    await openLiveRoomSettings("live", () => host, deps);

    host.querySelector<HTMLButtonElement>(".live-provider-row .provider-row-edit")?.click();
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    const view = dialog?.querySelector<HTMLElement>("#biliscript-reading-view");
    await vi.waitFor(() => {
      expect(view?.querySelector(".provider-editor-dialog")).not.toBeNull();
    });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(view?.querySelector(".provider-editor-dialog")).toBeNull();
    expect(dialog?.open).toBe(true);

    dialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(host.querySelector(".biliscript-live-room-settings")).toBeNull();
  });

  it("添加平台保存成功后出现重连动作", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_moss" });
    const deps = createDeps();
    await openLiveRoomSettings("live", () => host, deps);
    host.querySelector<HTMLButtonElement>("#addLiveProviderBtn")?.click();
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => {
      expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull();
    });
    const keyInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey");
    if (!keyInput) throw new Error("缺少 API Key 输入框");
    keyInput.value = "sk-live-new";
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));
    dialog?.querySelector<HTMLButtonElement>(".provider-editor-save")?.click();

    await vi.waitFor(() => {
      const saveCall = vi.mocked(chrome.runtime.sendMessage).mock.calls.find(([message]) => {
        return (message as { type?: string }).type === "live-providers-save";
      });
      expect(saveCall).toBeDefined();
      expect((saveCall?.[0] as { providers?: Array<{ apiKey?: string }> }).providers?.at(-1)?.apiKey).toBe("sk-live-new");
      expect(dialog?.querySelector<HTMLElement>(".biliscript-live-room-settings-reconnect")?.hidden).toBe(false);
    });
    expect(dialog?.querySelector(".provider-editor-dialog")).toBeNull();
    expect(deps.reconnect).not.toHaveBeenCalled();
  });

  it("Gemini 凭据入口直接打开官方 Gemini AI 平台编辑器", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    await openLiveRoomSettings("gemini-key", () => host, createDeps());
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => {
      expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull();
    });
    expect(dialog?.querySelector<HTMLSelectElement>(".provider-editor-preset")?.value).toBe("gemini");
    expect(dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey")).not.toBeNull();
  });

  it("取消 Gemini 配置后保留缺 Key 原因和再次配置入口", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    await openLiveRoomSettings("gemini-key", () => host, createDeps());
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull());

    dialog?.querySelector<HTMLButtonElement>(".provider-editor-cancel")?.click();

    const credential = dialog?.querySelector<HTMLElement>(".biliscript-live-room-gemini-credential");
    expect(credential?.hidden).toBe(false);
    expect(credential?.textContent).toContain("尚未配置官方 Gemini AI Key");
    expect(dialog?.querySelector(".provider-editor-dialog")).toBeNull();
    expect(dialog?.open).toBe(true);

    credential?.querySelector<HTMLButtonElement>(".biliscript-live-room-gemini-configure-btn")?.click();
    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull());
    expect(dialog?.querySelector<HTMLSelectElement>(".provider-editor-preset")?.value).toBe("gemini");
  });

  it("识别 hasSavedKey 元数据仍在但实际 Key 已失效的引用", async () => {
    aiProviders = [{
      id: "ai_gemini",
      presetId: "gemini",
      name: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      hasSavedKey: true
    }];
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    await openLiveRoomSettings("gemini-key", () => host, createDeps());
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull());

    dialog?.querySelector<HTMLButtonElement>(".provider-editor-cancel")?.click();

    const credential = dialog?.querySelector<HTMLElement>(".biliscript-live-room-gemini-credential");
    expect(credential?.hidden).toBe(false);
    expect(credential?.textContent).toContain("官方 Gemini AI Key 缺失或引用已失效");
    expect(dialog?.querySelector(".live-provider-row[data-provider-id='live_gemini']")?.textContent).toContain(
      "官方 Gemini AI Key 缺失或引用已失效"
    );
  });

  it("Gemini Key 保存失败时保留草稿且不泄露到状态文案", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    await openLiveRoomSettings("gemini-key", () => host, createDeps());
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull());
    const keyInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey");
    if (!keyInput) throw new Error("缺少 API Key 输入框");
    keyInput.value = "AIza-draft-secret";
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((rawMessage: unknown, callback?: (response: unknown) => void) => {
      const message = rawMessage as { type?: string } | null;
      if (message?.type === "ai-providers-save") {
        callback?.({ ok: false, error: "存储不可用" });
        return undefined;
      }
      if (message?.type === "ai-providers-list") callback?.({ ok: true, providers: aiProviders });
      else if (message?.type === "get-ai-provider-key") callback?.({ ok: true, apiKey: "" });
      else callback?.({ ok: true, providers: liveProviders });
      return undefined;
    });

    dialog?.querySelector<HTMLButtonElement>(".provider-editor-save")?.click();

    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-status")?.textContent).toContain("存储不可用"));
    expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull();
    expect(keyInput.value).toBe("AIza-draft-secret");
    expect(dialog?.querySelector(".provider-editor-status")?.textContent).not.toContain("AIza-draft-secret");
    expect(dialog?.querySelector(".biliscript-live-room-settings-status")?.textContent).not.toContain("AIza-draft-secret");
  });

  it("Gemini Key 保存后刷新凭据状态并可重新连接", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_gemini" });
    const deps = createDeps();
    await openLiveRoomSettings("gemini-key", () => host, deps);
    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings");
    await vi.waitFor(() => expect(dialog?.querySelector(".provider-editor-dialog")).not.toBeNull());
    const keyInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey");
    if (!keyInput) throw new Error("缺少 API Key 输入框");
    keyInput.value = "AIza-saved-secret";
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));

    dialog?.querySelector<HTMLButtonElement>(".provider-editor-save")?.click();

    await vi.waitFor(() => {
      expect(dialog?.querySelector(".provider-editor-dialog")).toBeNull();
      expect(dialog?.querySelector<HTMLElement>(".biliscript-live-room-gemini-credential")?.hidden).toBe(true);
      expect(dialog?.querySelector(".live-provider-row[data-provider-id='live_gemini']")?.textContent).toContain(
        "已复用 AI 平台 Key"
      );
      expect(dialog?.querySelector<HTMLElement>(".biliscript-live-room-settings-reconnect")?.hidden).toBe(false);
    });
    expect(dialog?.textContent).not.toContain("AIza-saved-secret");
    expect(deps.reconnect).not.toHaveBeenCalled();

    let resolveReconnect!: (started: boolean) => void;
    deps.reconnect = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveReconnect = resolve;
        })
    );
    const reconnectBtn = dialog?.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-reconnect-btn");
    reconnectBtn?.click();
    expect(reconnectBtn?.disabled).toBe(true);
    expect(reconnectBtn?.getAttribute("aria-busy")).toBe("true");
    resolveReconnect(true);
    await vi.waitFor(() => expect(deps.reconnect).toHaveBeenCalledTimes(1));
    expect(host.querySelector(".biliscript-live-room-settings")).toBeNull();
  });

  it("关闭后丢弃迟到的平台加载，不保留重连动作", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    let resolveProviders!: (response: unknown) => void;
    const providersResponse = new Promise<unknown>((resolve) => {
      resolveProviders = resolve;
    });
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((rawMessage: unknown, callback?: (response: unknown) => void) => {
      const message = rawMessage as { type?: string } | null;
      if (message?.type === "live-providers-list") {
        void providersResponse.then(callback);
        return undefined;
      }
      callback?.({ ok: true, providers: [] });
      return undefined;
    });
    const deps = createDeps();

    const opening = openLiveRoomSettings("live", () => host, deps);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(host.querySelector(".biliscript-live-room-settings")).not.toBeNull();
    closeLiveRoomSettings();
    resolveProviders?.({ ok: true, providers: liveProviders });
    await opening;

    expect(host.querySelector(".biliscript-live-room-settings")).toBeNull();
    expect(deps.reconnect).not.toHaveBeenCalled();
  });

  it("挂载阅读令牌与设置样式、设深色主题、首帧隐藏空态并在样式就绪后才 showModal", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    document.head.innerHTML = "";
    const showModalSpy = HTMLDialogElement.prototype.showModal as unknown as ReturnType<typeof vi.fn>;
    showModalSpy.mockClear();

    const requestedFiles: string[] = [];
    const pendingInserts: Array<() => void> = [];
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(
      (rawMessage: unknown, callback?: (response: unknown) => void) => {
        const message = rawMessage as { type?: string; files?: string[] } | undefined;
        if (message?.type === "content-style-insert" && Array.isArray(message.files)) {
          requestedFiles.push(...message.files);
          pendingInserts.push(() => callback?.({ ok: true }));
          return undefined;
        }
        if (message?.type === "live-providers-list") {
          callback?.({ ok: true, providers: liveProviders });
          return undefined;
        }
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
    );

    const opening = openLiveRoomSettings("live", () => host, createDeps());

    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings")!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector<HTMLElement>("#biliscript-reading-view")?.dataset.theme).toBe("dark");
    expect(dialog.querySelector<HTMLElement>("#liveProvidersEmpty")?.hidden).toBe(true);
    expect(showModalSpy).not.toHaveBeenCalled();

    expect(pendingInserts).toHaveLength(1);
    pendingInserts.shift()?.();
    await vi.waitFor(() => expect(pendingInserts).toHaveLength(1));
    expect(showModalSpy).not.toHaveBeenCalled();

    pendingInserts.shift()?.();
    await opening;

    expect(requestedFiles).toEqual([
      "entry/styles/tokens-primitive.css",
      "entry/styles/reader.css",
      "entry/styles/reader-gate.css",
      "entry/styles/reader-settings-shell.css",
      "entry/styles/reader-settings-rows.css",
      "entry/styles/reader-settings-providers.css"
    ]);
    expect(document.head.querySelectorAll("link")).toHaveLength(0);
    expect(showModalSpy).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector<HTMLElement>("#liveProvidersEmpty")?.hidden).toBe(true);
  });

  it("等待样式就绪期间关闭弹窗则取消 showModal", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    document.head.innerHTML = "";
    const showModalSpy = HTMLDialogElement.prototype.showModal as unknown as ReturnType<typeof vi.fn>;
    showModalSpy.mockClear();

    const pendingInserts: Array<() => void> = [];
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(
      (rawMessage: unknown, callback?: (response: unknown) => void) => {
        const message = rawMessage as { type?: string } | undefined;
        if (message?.type === "content-style-insert") {
          pendingInserts.push(() => callback?.({ ok: true }));
          return undefined;
        }
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
    );

    const opening = openLiveRoomSettings("live", () => host, createDeps());
    expect(showModalSpy).not.toHaveBeenCalled();
    closeLiveRoomSettings();

    expect(pendingInserts).toHaveLength(1);
    pendingInserts.shift()?.();
    await vi.waitFor(() => expect(pendingInserts).toHaveLength(1));
    pendingInserts.shift()?.();
    await opening;

    expect(showModalSpy).not.toHaveBeenCalled();
    expect(host.querySelector(".biliscript-live-room-settings")).toBeNull();
  });

  it("吸顶无框顶栏同步滚动状态、关闭清理并兼容深色伴看内嵌平台编辑器滚动态", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await chrome.storage.sync.set({ activeLiveProviderId: "live_moss" });

    await openLiveRoomSettings("live", () => host, createDeps());

    const dialog = host.querySelector<HTMLDialogElement>(".biliscript-live-room-settings")!;
    const settingsPanel = dialog.querySelector<HTMLElement>("#biliscript-reading-settings-panel")!;
    const settingsHost = dialog.querySelector<HTMLElement>("#biliscript-reading-settings-host")!;
    const navBar = settingsHost.querySelector<HTMLElement>(".biliscript-live-room-settings-nav-bar")!;
    const title = navBar.querySelector<HTMLElement>(".biliscript-live-room-settings-title")!;
    const closeBtn = navBar.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-close")!;

    expect(navBar.classList.contains("biliscript-subpage-nav-bar")).toBe(true);
    expect(navBar.classList.contains("biliscript-subpage-nav-bar--close-only")).toBe(true);
    expect(title.textContent).toBe("伴看平台与密钥");
    expect(closeBtn.classList.contains("biliscript-subpage-nav-btn")).toBe(true);
    expect(closeBtn.querySelector("svg")).not.toBeNull();
    expect(settingsPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(settingsPanel.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);

    Object.defineProperty(settingsPanel, "scrollTop", { configurable: true, writable: true, value: 48 });
    settingsPanel.dispatchEvent(new Event("scroll"));
    expect(settingsPanel.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(settingsPanel.getAttribute("data-biliscript-settings-scrolled")).toBe("1");

    dialog.querySelector<HTMLButtonElement>(".live-provider-row .provider-row-edit")?.click();
    await vi.waitFor(() => {
      expect(dialog.querySelector(".provider-editor-dialog")).not.toBeNull();
    });
    const editorHead = dialog.querySelector<HTMLElement>(".provider-editor-head")!;
    const editorBody = dialog.querySelector<HTMLElement>(".provider-editor-body")!;
    Object.defineProperty(editorBody, "scrollTop", { configurable: true, writable: true, value: 32 });
    editorBody.dispatchEvent(new Event("scroll"));
    expect(editorHead.getAttribute("data-biliscript-scrolled")).toBe("1");

    closeLiveRoomSettings();
    expect(settingsPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(settingsPanel.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    settingsPanel.scrollTop = 96;
    settingsPanel.dispatchEvent(new Event("scroll"));
    expect(settingsPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);
  });
});
