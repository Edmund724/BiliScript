import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { state, transitionReaderShell } from "../../packages/reader/src/core/state.js";
import { SPLIT_ROOT_ATTR } from "../../apps/extension/src/reader/split-layout.js";
import { closeScriptHost, openScriptHost } from "../../apps/extension/src/reader/script-host.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { setLocationUrl } from "../setup.js";

type SentMessage = { type: string; settings?: Record<string, unknown>; [key: string]: unknown };

function setViewport(width: number, height = 1080): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  Object.defineProperty(document.documentElement, "clientWidth", {
    value: width,
    configurable: true
  });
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

beforeEach(() => {
  resetSettingsPanelState();
  setLocationUrl("https://www.bilibili.com/video/BV1xx411c7mD/");
  setViewport(1920, 1080);
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
});

afterEach(() => {
  closeScriptHost();
  transitionReaderShell("closed");
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
  vi.restoreAllMocks();
});

describe("readerSplitLayout 设置开关与实时生效", () => {
  it("在「外观与排版」中默认关闭，切换后保存至 sync、实时触发分栏并响应外部同步变更", async () => {
    const addListenerCalls: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void
    > = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      addListenerCalls.push(fn);
    });

    const { host, sent } = await mountPanel({ readerSplitLayout: false });
    transitionReaderShell("open");
    openScriptHost();

    const subpage = host.querySelector("#biliscriptSettingsSubpageAppearance");
    const toggle = subpage?.querySelector<HTMLInputElement>("#readerSplitLayout");
    expect(toggle).toBeTruthy();
    expect(toggle?.checked).toBe(false);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

    if (!toggle) {
      throw new Error("missing #readerSplitLayout");
    }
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
    await waitForFast(
      () => {
        expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
      },
      { timeout: 4000 }
    );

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
    await waitForFast(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    });

    for (const listener of addListenerCalls) {
      listener(
        {
          readerSplitLayout: { oldValue: false, newValue: true }
        },
        "sync"
      );
    }
    expect(toggle.checked).toBe(true);
  });

  it("点击「恢复默认偏好」将 readerSplitLayout 重置为 false 并立即释放当前页分栏挤压", async () => {
    const { host, sent } = await mountPanel({ readerSplitLayout: true });
    state.patchSettings({ readerSplitLayout: true });
    transitionReaderShell("open");
    openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");

    const resetBtn = host.querySelector("#biliscriptSettingsResetBtn");
    if (!resetBtn) {
      throw new Error("missing #biliscriptSettingsResetBtn");
    }
    resetBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    const confirmBtn = await waitForFast(() => {
      const node = document.querySelector(".confirm-dialog-confirm");
      if (!node) {
        throw new Error("confirm dialog not mounted");
      }
      return node;
    });
    confirmBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await waitForFast(() => {
      expect(
        sent.some(
          (message) =>
            message.type === "save-settings" && message.settings?.readerSplitLayout === false
        )
      ).toBe(true);
    });
    await waitForFast(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    });
  });
});
