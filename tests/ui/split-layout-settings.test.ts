import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { closeScriptHost, openScriptHost } from "../../apps/extension/src/reader/script-host.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { setLocationUrl } from "../setup.js";

type SentMessage = { type: string; settings?: Record<string, unknown>; [key: string]: unknown };
type StorageChangedListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: chrome.storage.AreaName
) => void;

function setViewport(width: number, height = 1080): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  Object.defineProperty(document.documentElement, "clientWidth", {
    value: width,
    configurable: true
  });
}

function mockFirefoxExtensionRuntime(): void {
  vi.spyOn(chrome.runtime, "getURL").mockImplementation((path) => `moz-extension://test/${path}`);
}

async function mountPanel(initialSettings: Record<string, unknown> = {}): Promise<{
  host: HTMLElement;
  sent: SentMessage[];
}> {
  const bus = installSettingsPanelBus<SentMessage>({
    "get-settings": () => ({ ok: true, settings: initialSettings })
  });
  document.body.innerHTML =
    '<div id="biliscript-reading-view" class="open"><div id="biliscript-reading-settings-host"></div></div>';
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host");
  if (!host) {
    throw new Error("missing settings host");
  }
  return { host, sent: bus.sent };
}

function requireElement<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) {
    throw new Error(`missing element: ${selector}`);
  }
  return el;
}

async function triggerResetPreferences(host: HTMLElement): Promise<void> {
  const resetBtn = requireElement<HTMLButtonElement>(host, "#biliscriptSettingsResetBtn");
  resetBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  const confirmBtn = await waitForFast(() => {
    const node = document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm");
    if (!node) {
      throw new Error("confirm dialog not mounted");
    }
    return node;
  });
  confirmBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function expectOverlayControlsDisabled(host: HTMLElement, disabled: boolean): void {
  expect(requireElement<HTMLInputElement>(host, "#biliSidePanelReduceMargins").disabled).toBe(!disabled);
  const detachToggle = requireElement<HTMLInputElement>(host, "#showReaderDetachButton");
  const detachRow = detachToggle.closest<HTMLElement>(".biliscript-toggle-row");
  const detachedModeSegmented = requireElement<HTMLElement>(host, "#detachedWindowMode");
  const detachedModeRow = detachedModeSegmented.closest<HTMLElement>(".biliscript-set-row");
  const detachedModeButtons = detachedModeSegmented.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
  const overlayHint = requireElement<HTMLElement>(host, "#sidePanelOverlayOnlyHint");
  const autoOpenHint = requireElement<HTMLElement>(host, "#autoOpenReaderSidePanelHint");

  expect(detachToggle.disabled).toBe(disabled);
  expect(detachRow?.classList.contains("is-disabled")).toBe(disabled);
  expect(detachRow?.title).toBe(disabled ? "仅在页内覆盖模式生效" : "");

  expect(detachedModeButtons.length).toBe(2);
  expect(Array.from(detachedModeButtons).every((btn) => btn.disabled === disabled)).toBe(true);
  expect(detachedModeSegmented.getAttribute("aria-disabled")).toBe(String(disabled));
  expect(detachedModeRow?.classList.contains("is-disabled")).toBe(disabled);
  expect(detachedModeRow?.title).toBe(disabled ? "仅在页内覆盖模式生效" : "");

  expect(overlayHint.hidden).toBe(!disabled);
  expect(autoOpenHint.hidden).toBe(!disabled);
}

beforeEach(() => {
  resetSettingsPanelState();
  setLocationUrl("https://www.bilibili.com/video/BV1xx411c7mD/");
  setViewport(1920, 1080);
});

afterEach(() => {
  closeScriptHost();
  transitionReaderShell("closed");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Chromium 浏览器侧边栏模式设置与关联控件联动", () => {
  it("展示升级后的浏览器侧边栏文案，承接 readerSplitLayout，切换与外部同步时联动置灰页内独立窗口控件并展示自动展开提示", async () => {
    const listeners: StorageChangedListener[] = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });

    const { host, sent } = await mountPanel({ readerSplitLayout: false });

    const appearanceSubpage = requireElement<HTMLElement>(host, "#biliscriptSettingsSubpageAppearance");
    const toggle = requireElement<HTMLInputElement>(appearanceSubpage, "#readerSplitLayout");
    const toggleRow = toggle.closest<HTMLElement>(".biliscript-toggle-row");

    expect(toggleRow?.hidden).toBe(false);
    expect(toggleRow?.querySelector(".biliscript-toggle-text")?.textContent).toBe("浏览器侧边栏模式");
    expect(toggle.checked).toBe(false);
    expect(document.documentElement.getAttribute("data-biliscript-split-layout")).toBe(null);
    expectOverlayControlsDisabled(host, false);

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" && message.settings?.readerSplitLayout === true
        )
      ).toBe(true);
    });
    expect(document.documentElement.getAttribute("data-biliscript-split-layout")).toBe(null);
    expectOverlayControlsDisabled(host, true);
    const hint = requireElement<HTMLElement>(host, "#autoOpenReaderSidePanelHint").textContent;
    expect(hint).toContain("新标签页需点击或快捷键唤起");
    expect(hint).toContain("同页换片自动保持");

    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" && message.settings?.readerSplitLayout === false
        )
      ).toBe(true);
    });
    expectOverlayControlsDisabled(host, false);

    listeners.forEach((listener) => {
      listener({ readerSplitLayout: { oldValue: false, newValue: true } }, "sync");
    });
    expect(toggle.checked).toBe(true);
    expectOverlayControlsDisabled(host, true);
  });

  it("点击「恢复默认偏好」将 Chromium 的 readerSplitLayout 重置为 false 且恢复独立窗口控件可用", async () => {
    const initial = { readerSplitLayout: true, biliSidePanelReduceMargins: false, showVideoPageReaderButton: false };
    const { host, sent } = await mountPanel(initial);
    state.patchSettings(initial);
    transitionReaderShell("open");
    openScriptHost();

    expectOverlayControlsDisabled(host, true);
    await triggerResetPreferences(host);

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" &&
            message.settings?.readerSplitLayout === false &&
            message.settings?.biliSidePanelReduceMargins === true &&
            message.settings?.showVideoPageReaderButton === true
        )
      ).toBe(true);
    });
    expect(document.documentElement.getAttribute("data-biliscript-split-layout")).toBe(null);
  });
});

describe("Firefox 浏览器侧边栏设置", () => {
  it("启用 Firefox 侧栏时保存偏好并保留当前浮层", async () => {
    mockFirefoxExtensionRuntime();
    vi.stubGlobal("chrome", {
      ...chrome,
      runtime: {
        ...chrome.runtime,
        getManifest: () => ({ version: "0.0.0", sidebar_action: { default_panel: "side-panel.html" } })
      }
    });
    const { host, sent } = await mountPanel({ readerSplitLayout: false });
    const toggle = requireElement<HTMLInputElement>(host, "#readerSplitLayout");
    expect(toggle.closest<HTMLElement>(".biliscript-toggle-row")?.hidden).toBe(false);
    toggle.click();
    await waitForFast(() => {
      expect(sent).toContainEqual(expect.objectContaining({
        type: "save-settings",
        settings: { readerSplitLayout: true }
      }));
    });
    expect(sent.some(message => message.type === "side-panel-open-request")).toBe(false);
  });
});

describe("Firefox 清单未声明侧栏时保护原有偏好", () => {
  it("隐藏侧边栏开关，即使同步存储 readerSplitLayout 为 true 也不置灰页内独立窗口控件且不展示侧边栏提示", async () => {
    const listeners: StorageChangedListener[] = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });
    mockFirefoxExtensionRuntime();

    const { host } = await mountPanel({ readerSplitLayout: true });

    const toggle = requireElement<HTMLInputElement>(host, "#readerSplitLayout");
    const toggleRow = toggle.closest<HTMLElement>(".biliscript-toggle-row");
    expect(toggleRow?.hidden).toBe(true);
    expect(toggleRow?.getAttribute("aria-hidden")).toBe("true");
    expect(requireElement(host, "#biliSidePanelReduceMargins").closest<HTMLElement>(".biliscript-toggle-row")?.hidden).toBe(true);
    expectOverlayControlsDisabled(host, false);

    listeners.forEach((listener) => {
      listener({ readerSplitLayout: { oldValue: false, newValue: true } }, "sync");
    });
    expectOverlayControlsDisabled(host, false);
  });

  it("Firefox 修改其他设置与点击「恢复默认偏好」时均不发送或覆写 readerSplitLayout 原值", async () => {
    mockFirefoxExtensionRuntime();

    const { host, sent } = await mountPanel({
      readerSplitLayout: true,
      autoOpenReader: false,
      showVideoPageReaderButton: true
    });
    state.patchSettings({
      readerSplitLayout: true,
      autoOpenReader: false,
      showVideoPageReaderButton: true
    });

    const videoPageBtnToggle = requireElement<HTMLInputElement>(host, "#showVideoPageReaderButton");
    expect(videoPageBtnToggle.closest<HTMLElement>(".biliscript-toggle-row")?.hidden).toBe(false);
    expect(videoPageBtnToggle.checked).toBe(true);

    videoPageBtnToggle.checked = false;
    videoPageBtnToggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" &&
            message.settings?.showVideoPageReaderButton === false &&
            !Object.prototype.hasOwnProperty.call(message.settings, "readerSplitLayout")
        )
      ).toBe(true);
    });

    sent.length = 0;
    await triggerResetPreferences(host);

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" &&
            message.settings?.showVideoPageReaderButton === true &&
            !Object.hasOwn(message.settings, "biliSidePanelReduceMargins") &&
            !Object.prototype.hasOwnProperty.call(message.settings, "readerSplitLayout")
        )
      ).toBe(true);
    });
    expect(state.settings.readerSplitLayout).toBe(true);
  });
});

describe("「在视频页显示文摘按钮」设置开关（Chromium 与 Firefox 双端展示）", () => {
  it("Chromium 端在「播放器交互」默认开启、支持切换保存并响应外部同步变更", async () => {
    const listeners: StorageChangedListener[] = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });

    const { host, sent } = await mountPanel({ showVideoPageReaderButton: true });
    const toggle = requireElement<HTMLInputElement>(host, "#showVideoPageReaderButton");
    const row = toggle.closest<HTMLElement>(".biliscript-toggle-row");

    expect(row?.hidden).toBe(false);
    expect(row?.textContent?.trim()).toBe("文摘");
    expect(toggle.checked).toBe(true);

    row!.click();

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" && message.settings?.showVideoPageReaderButton === false
        )
      ).toBe(true);
    });

    listeners.forEach((listener) => {
      listener({ showVideoPageReaderButton: { oldValue: false, newValue: true } }, "sync");
    });
    expect(toggle.checked).toBe(true);
  });
});
