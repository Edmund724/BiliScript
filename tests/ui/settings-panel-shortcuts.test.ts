import { beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";
import {
  openShortcutsSettings,
  renderReaderSettingsPanel
} from "../../apps/extension/src/ui/settings-panel.js";
import { state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import {
  isShortcutRecordingActive,
  resetCachedBrowserCommands,
  setCachedBrowserCommands,
  setShortcutRecordingActive
} from "../../apps/extension/src/shared/shortcuts.js";
import { resolveCommandPaletteItems } from "../../apps/extension/src/reader/command-palette.js";
import { ensureUiReady } from "../../apps/extension/src/ui/ui-renderer.js";

const mockReader = {
  toggleCommandPalette: vi.fn(),
  updateReaderPreferences: vi.fn(),
  renderReaderPanels: vi.fn(),
  triggerReaderOverviewGeneration: vi.fn(),
  toggleCurrentSubtitleLoop: vi.fn()
};

vi.mock("../../apps/extension/src/ui/reader-gate.js", () => ({
  withReader: (_label: string | null, fn: (reader: typeof mockReader) => void) => {
    fn(mockReader);
  }
}));

beforeEach(() => {
  resetSettingsPanelState();
  resetCachedBrowserCommands();
  setShortcutRecordingActive(false);
  mockReader.toggleCommandPalette.mockClear();
  mockReader.updateReaderPreferences.mockClear();
  mockReader.renderReaderPanels.mockClear();
  mockReader.triggerReaderOverviewGeneration.mockClear();
  mockReader.toggleCurrentSubtitleLoop.mockClear();
});

async function mountSettingsHost(overrides: Record<string, BusResponder> = {}): Promise<{
  host: HTMLElement;
  savedPayloads: Array<Record<string, unknown>>;
}> {
  const savedPayloads: Array<Record<string, unknown>> = [];
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </section>
    </div>
  `;
  installSettingsPanelBus({
    "save-settings": (message: unknown) => {
      const payload = ((message as { settings?: Record<string, unknown> })?.settings || {}) as Record<string, unknown>;
      savedPayloads.push(payload);
      return { ok: true };
    },
    "get-browser-commands": () => ({
      ok: true,
      commands: [
        { name: "toggle-reader", shortcut: "Alt+B" },
        { name: "generate-overview", shortcut: "" },
        { name: "toggle-player-subtitles", shortcut: "Alt+C" },
        { name: "open-general-chat", shortcut: "" }
      ]
    }),
    "open-browser-shortcuts": () => ({ ok: true }),
    ...overrides
  });
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  return { host, savedPayloads };
}

describe("设置页快捷键子页与录制交互", () => {
  it("渲染 4 项浏览器全局入口与 10 项可录制阅读器快捷键，支持同步、跳转、录制、冲突拦截、清空与重置", async () => {
    let browserCommands = [
      { name: "toggle-reader", shortcut: "Alt+B" },
      { name: "generate-overview", shortcut: "" },
      { name: "toggle-player-subtitles", shortcut: "Alt+C" },
      { name: "open-general-chat", shortcut: "" }
    ];
    let openBrowserShortcutsCount = 0;
    const { host, savedPayloads } = await mountSettingsHost({
      "get-browser-commands": () => ({ ok: true, commands: browserCommands }),
      "open-browser-shortcuts": () => {
        openBrowserShortcutsCount += 1;
        return openBrowserShortcutsCount === 1
          ? { ok: true }
          : { ok: false, manualGuide: "请在浏览器扩展快捷键页手动修改。" };
      }
    });
    const summary = host.querySelector<HTMLElement>("#shortcutsSettingsSummary")!;
    const status = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;
    const resetAllBtn = host.querySelector<HTMLButtonElement>("#shortcutsResetAllBtn")!;

    expect(summary.textContent?.trim()).toBe("");
    expect(resetAllBtn.hidden).toBe(true);
    expect(host.querySelector("#overviewShortcutHint")).toBeNull();

    await openShortcutsSettings();
    const subpage = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!;
    expect(subpage.hidden).toBe(false);
    expect(subpage.querySelectorAll("[data-browser-shortcut-btn]")).toHaveLength(4);
    expect(subpage.querySelectorAll("[data-shortcut-record]")).toHaveLength(10);

    const toggleReaderBtn = subpage.querySelector<HTMLButtonElement>('[data-browser-shortcut-btn="toggle-reader"]')!;
    const overviewBrowserBtn = subpage.querySelector<HTMLButtonElement>('[data-browser-shortcut-btn="generate-overview"]')!;
    const subtitleToggleBtn = subpage.querySelector<HTMLButtonElement>('[data-browser-shortcut-btn="toggle-player-subtitles"]')!;
    await vi.waitFor(() => expect(toggleReaderBtn.textContent).toBe("Alt+B"));
    expect(overviewBrowserBtn.textContent).toBe("未设置");
    expect(subtitleToggleBtn.textContent).toBe("Alt+C");

    subpage.querySelector<HTMLButtonElement>("[data-browser-shortcuts-open]")!.click();
    await vi.waitFor(() => expect(openBrowserShortcutsCount).toBe(1));

    browserCommands = [
      { name: "toggle-reader", shortcut: "Ctrl+Shift+B" },
      { name: "generate-overview", shortcut: "Alt+G" },
      { name: "toggle-player-subtitles", shortcut: "Alt+C" },
      { name: "open-general-chat", shortcut: "Alt+U" }
    ];
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(toggleReaderBtn.textContent).toBe("Ctrl+Shift+B"));
    expect(overviewBrowserBtn.textContent).toBe("Alt+G");

    subtitleToggleBtn.click();
    const guideSlot = subpage.querySelector<HTMLElement>("[data-browser-shortcuts-guide]")!;
    await vi.waitFor(() => expect(guideSlot.textContent).toContain("手动修改"));

    const loopBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-record="toggleSubtitleLoop"]')!;
    expect(loopBtn.textContent?.trim()).toContain("Alt");
    expect(loopBtn.textContent?.trim()).toContain("L");

    const openSettingsBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-record="openSettings"]')!;
    expect(openSettingsBtn.dataset.empty).toBe("1");
    expect(openSettingsBtn.textContent?.trim()).toBe("未设置");

    openSettingsBtn.click();
    expect(openSettingsBtn.getAttribute("aria-pressed")).toBe("true");
    expect(openSettingsBtn.dataset.recording).toBe("1");
    expect(isShortcutRecordingActive()).toBe(true);

    const openSettingsError = subpage.querySelector<HTMLElement>('[data-shortcut-error="openSettings"]')!;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "o", code: "KeyO", bubbles: true, cancelable: true }));
    expect(openSettingsError.textContent).toContain("Ctrl / Alt / ⌘");
    expect(openSettingsError.hidden).toBe(false);
    expect(openSettingsBtn.getAttribute("aria-invalid")).toBe("true");
    expect(status.textContent).toBe("");
    expect(isShortcutRecordingActive()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC", altKey: true, bubbles: true, cancelable: true }));
    expect(openSettingsError.textContent).toContain("开启或关闭播放器字幕");
    expect(isShortcutRecordingActive()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", code: "KeyL", altKey: true, bubbles: true, cancelable: true }));
    expect(openSettingsError.textContent).toContain("复读当前句");
    expect(status.textContent).toBe("");
    expect(isShortcutRecordingActive()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    expect(isShortcutRecordingActive()).toBe(false);
    expect(openSettingsError.textContent).toBe("");
    expect(openSettingsError.hidden).toBe(true);
    expect(openSettingsBtn.getAttribute("aria-invalid")).toBeNull();
    expect(subpage.hidden).toBe(false);
    expect(savedPayloads).toHaveLength(0);

    openSettingsBtn.click();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", code: "KeyS", altKey: true, shiftKey: true, bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(1));
    expect(savedPayloads[0]).toEqual({ shortcuts: { openSettings: "Alt+Shift+S" } });
    expect(summary.textContent?.trim()).toBe("已自定义 1 项");
    expect(resetAllBtn.hidden).toBe(false);
    expect(openSettingsBtn.querySelectorAll(".biliscript-shortcut-kbd").length).toBe(3);
    expect(openSettingsBtn.textContent).toBe("Alt+Shift+S");

    const loopClearBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-clear="toggleSubtitleLoop"]')!;
    expect(loopClearBtn.hidden).toBe(false);
    loopBtn.click();
    expect(loopClearBtn.hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(2));
    expect(savedPayloads[1]).toEqual({
      shortcuts: {
        toggleSubtitleLoop: "",
        openSettings: "Alt+Shift+S"
      }
    });
    expect(summary.textContent?.trim()).toBe("已自定义 2 项");

    const openSettingsClearBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-clear="openSettings"]')!;
    expect(openSettingsClearBtn.hidden).toBe(false);
    openSettingsClearBtn.click();
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(3));
    expect(savedPayloads[2]).toEqual({ shortcuts: { toggleSubtitleLoop: "" } });

    const loopResetBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-reset="toggleSubtitleLoop"]')!;
    expect(loopResetBtn.hidden).toBe(false);
    loopResetBtn.click();
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(4));
    expect(savedPayloads[3]).toEqual({ shortcuts: {} });
    expect(resetAllBtn.hidden).toBe(true);
    expect(summary.textContent?.trim()).toBe("");
  });

  it("单项恢复默认遇到冲突时拦截，全部恢复默认一键清空全部覆写", async () => {
    const { host, savedPayloads } = await mountSettingsHost({
      "get-settings": () => ({
        ok: true,
        settings: {
          shortcuts: {
            toggleSubtitleLoop: "Alt+S",
            openSettings: "Alt+L"
          }
        }
      })
    });
    const status = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;
    const resetAllBtn = host.querySelector<HTMLButtonElement>("#shortcutsResetAllBtn")!;
    await openShortcutsSettings();

    const subpage = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!;
    const loopResetBtn = subpage.querySelector<HTMLButtonElement>('[data-shortcut-reset="toggleSubtitleLoop"]')!;
    const loopError = subpage.querySelector<HTMLElement>('[data-shortcut-error="toggleSubtitleLoop"]')!;
    loopResetBtn.click();
    expect(loopError.textContent).toContain("打开或关闭设置");
    expect(loopError.hidden).toBe(false);
    expect(status.textContent).toBe("");
    expect(savedPayloads).toHaveLength(0);

    resetAllBtn.focus();
    resetAllBtn.click();
    await vi.waitFor(() => expect(savedPayloads).toHaveLength(1));
    expect(loopError.hidden).toBe(true);
    expect(savedPayloads[0]).toEqual({ shortcuts: {} });
    expect(resetAllBtn.hidden).toBe(true);
    expect(document.activeElement).toBe(subpage.querySelector('[data-shortcut-record="commandPalette"]'));
  });
});

describe("自定义快捷键执行与命令面板徽标同步", () => {
  it("阅读器响应自定义命令面板与主题快捷键，录制期间不误触发，命令面板同步展示浏览器全局键位", () => {
    ensureUiReady({ forceRecreate: true });
    transitionReaderShell("open");
    setCachedBrowserCommands([
      { name: "toggle-reader", shortcut: "Ctrl+Shift+B" },
      { name: "generate-overview", shortcut: "" }
    ]);
    state.patchSettings({
      shortcuts: {
        commandPalette: "Alt+P",
        toggleTheme: "Alt+T",
        copyNote: "Alt+Shift+C"
      }
    });

    const paletteItems = resolveCommandPaletteItems("");
    const copyCmd = paletteItems.find((item) => item.id === "note-copy");
    const themeCmd = paletteItems.find((item) => item.id === "toggle-theme");
    const loopCmd = paletteItems.find((item) => item.id === "subtitle-toggle-loop");
    const toggleReaderCmd = paletteItems.find((item) => item.id === "toggle-reader");
    const overviewCmd = paletteItems.find((item) => item.id === "overview-generate");
    expect(copyCmd?.kbd).toEqual(["Alt", "Shift", "C"]);
    expect(themeCmd?.kbd).toEqual(["Alt", "T"]);
    expect(loopCmd?.kbd).toEqual(["Alt", "L"]);
    expect(toggleReaderCmd?.kbd).toEqual(["Ctrl", "Shift", "B"]);
    expect(overviewCmd?.kbd).toBeUndefined();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", code: "KeyL", altKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.toggleCurrentSubtitleLoop).toHaveBeenCalledTimes(1);

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "l", code: "KeyL", altKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.toggleCurrentSubtitleLoop).toHaveBeenCalledTimes(1);
    input.remove();

    state.patchSettings({
      shortcuts: {
        ...state.settings.shortcuts,
        toggleSubtitleLoop: "Alt+Shift+L"
      }
    });
    const updatedLoopCmd = resolveCommandPaletteItems("").find((item) => item.id === "subtitle-toggle-loop");
    expect(updatedLoopCmd?.kbd).toEqual(["Alt", "Shift", "L"]);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.toggleCommandPalette).not.toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", altKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.toggleCommandPalette).toHaveBeenCalledTimes(1);

    setShortcutRecordingActive(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", altKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.updateReaderPreferences).not.toHaveBeenCalled();

    setShortcutRecordingActive(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", altKey: true, bubbles: true, cancelable: true }));
    expect(mockReader.updateReaderPreferences).toHaveBeenCalledTimes(1);
  });
});
