import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import { clickSegmentedOption, segmentedOptions, segmentedValue } from "../helpers/settings-segmented.js";
import type { TestState, ChromeRuntimeStub } from "./reader-test-env.js";

let state: TestState;
let transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
let presentation: typeof import("../../apps/extension/src/reader/presentation.js");
let lifecycle: typeof import("../../apps/extension/src/reader/index.js");
let initEssentials: typeof import("../../apps/extension/src/reader/init-essentials.js");
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let presenter: typeof import("../../apps/extension/src/reader/event-bus.js");
let chromeStub: ChromeRuntimeStub;

async function loadReaderModules() {
  setLocationUrl(READER_MODE_URL);
  const stateMod = await import("@biliscript/reader/state/page-state");
  state = stateMod.state as TestState;
  transitionReaderShell = stateMod.transitionReaderShell;
  presenter = await import("../../apps/extension/src/reader/event-bus.js");
  presentation = await import("../../apps/extension/src/reader/presentation.js");
  initEssentials = await import("../../apps/extension/src/reader/init-essentials.js");
  lifecycle = await import("../../apps/extension/src/reader/index.js");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  chromeStub = globalThis.chrome as unknown as ChromeRuntimeStub;
  presenter.registerContentCapabilities({
    async saveSettings(patch) {
      chromeStub.runtime.sendMessage(
        { type: "save-settings", settings: patch },
        () => {}
      );
    }
  });
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  await loadReaderModules();
  mountReaderSkeleton(ids);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("设置变更与 data-attribute", () => {
  it("hydrateReaderStateFromSettings：应用主题设置（明暗 + 色板两轴）", () => {
    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "editorial"
    });

    expect(state.reader.readingTheme).toBe("dark");
    expect(state.reader.readingPalette).toBe("editorial");
  });

  it("hydrateReaderStateFromSettings：色板缺失/非法时归一回落 flyme（两条水合分支同口径）", () => {
    presentation.hydrateReaderStateFromSettings({ readerPalette: "neon" });
    expect(state.reader.readingPalette).toBe("flyme");
    presentation.hydrateReaderStateFromSettings({});
    expect(state.reader.readingPalette).toBe("flyme");

    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: 1
    } as unknown as Partial<typeof state.settings>);
    expect(state.reader.readingPalette).toBe("flyme");
  });

  it("hydrateReaderStateFromSettings：未手动选过主题时按系统深浅定初始主题", () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    presentation.hydrateReaderStateFromSettings({ readerTheme: "light" });
    expect(state.reader.readingTheme).toBe("dark");

    window.matchMedia = vi.fn().mockReturnValue({ matches: false });
    presentation.hydrateReaderStateFromSettings({ readerTheme: "light" });
    expect(state.reader.readingTheme).toBe("light");

    window.matchMedia = original;
  });

  it("hydrateReaderStateFromSettings：手动选过主题则不再跟随系统偏好", () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    presentation.hydrateReaderStateFromSettings({
      readerTheme: "light",
      readerThemeUserSet: true
    });
    expect(state.reader.readingTheme).toBe("light");

    window.matchMedia = original;
  });

  it("applyReadingViewPresentation：在视图/html/body 三处写 theme data-attribute", () => {
    presentation.hydrateReaderStateFromSettings({
      readerTheme: "paper",
      readerThemeUserSet: true
    });
    presentation.applyReadingViewPresentation();

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    const htmlEl = document.documentElement;
    const bodyEl = document.body;

    expect(readingView.dataset.theme).toBe("light");
    expect(htmlEl.dataset.biliscriptReaderTheme).toBe("light");
    expect(bodyEl.dataset.biliscriptReaderTheme).toBe("light");
  });

  it("applyReadingViewPresentation：在视图/html/body 三处写 palette data-attribute", () => {
    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "editorial"
    });
    presentation.applyReadingViewPresentation();

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    const htmlEl = document.documentElement;
    const bodyEl = document.body;

    expect(readingView.dataset.palette).toBe("editorial");
    expect(htmlEl.dataset.biliscriptReaderPalette).toBe("editorial");
    expect(bodyEl.dataset.biliscriptReaderPalette).toBe("editorial");

    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "neon"
    } as unknown as Partial<typeof state.settings>);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.palette).toBe("flyme");
    expect(htmlEl.dataset.biliscriptReaderPalette).toBe("flyme");
    expect(bodyEl.dataset.biliscriptReaderPalette).toBe("flyme");
  });

  it("applyReadingViewPresentation：默认开启光晕不落 data-chat-input-glow=\"0\"，显式关停落 0", () => {
    state.setSettings({ ...(state.settings || {}), chatInputGlow: true } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    expect(readingView.dataset.chatInputGlow).toBeUndefined();

    state.setSettings({ ...(state.settings || {}), chatInputGlow: false } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.chatInputGlow).toBe("0");
  });

  it("applyReadingViewPresentation：减弱透明默认不落属性，显式开启落 data-biliscript-reduce-transparency=\"1\"", () => {
    state.setSettings({ ...(state.settings || {}), reduceTransparency: false } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    expect(readingView.dataset.biliscriptReduceTransparency).toBeUndefined();

    state.setSettings({ ...(state.settings || {}), reduceTransparency: true } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.biliscriptReduceTransparency).toBe("1");
  });

  it("applyReadingViewPresentation：按 readerContentWidth 写 data-biliscript-content-width", () => {
    state.setSettings({ ...(state.settings || {}), readerContentWidth: "fill" } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    expect(readingView.dataset.biliscriptContentWidth).toBe("fill");

    state.setSettings({ ...(state.settings || {}), readerContentWidth: "invalid" } as unknown as typeof state.settings);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.biliscriptContentWidth).toBe("standard");

    state.setSettings({ ...(state.settings || {}), readerContentWidth: "standard" } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.biliscriptContentWidth).toBe("standard");
  });

  it("applyReadingViewPresentation：按 readerTableDisplay 写 data-biliscript-table-display", () => {
    state.setSettings({ ...(state.settings || {}), readerTableDisplay: "wrap" } as typeof state.settings);
    presentation.applyReadingViewPresentation();
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    expect(readingView.dataset.biliscriptTableDisplay).toBe("wrap");

    state.setSettings({ ...(state.settings || {}), readerTableDisplay: "invalid" } as unknown as typeof state.settings);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.biliscriptTableDisplay).toBe("auto");
  });

  it("applyReadingViewPresentation：header 主题按钮图标/文案随主题刷新", () => {
    const themeButton = document.createElement("button");
    themeButton.id = ids.readingThemeSelect;
    document.body.appendChild(themeButton);

    presentation.hydrateReaderStateFromSettings({ readerTheme: "dark", readerThemeUserSet: true });
    presentation.applyReadingViewPresentation();
    expect(themeButton.title).toBe("主题：深色，点击切换浅色");
    expect(themeButton.getAttribute("aria-label")).toBe("主题：深色，点击切换浅色");
    expect(themeButton.dataset.themeMode).toBe("dark");
    expect(themeButton.dataset.nextThemeMode).toBe("light");
    const darkIconHtml = themeButton.innerHTML;

    presentation.hydrateReaderStateFromSettings({ readerTheme: "light", readerThemeUserSet: true });
    presentation.applyReadingViewPresentation();
    expect(themeButton.title).toBe("主题：浅色，点击切换深色");
    expect(themeButton.getAttribute("aria-label")).toBe("主题：浅色，点击切换深色");
    expect(themeButton.dataset.themeMode).toBe("light");
    expect(themeButton.dataset.nextThemeMode).toBe("dark");
    expect(themeButton.innerHTML).not.toBe(darkIconHtml);
  });

  it("updateReaderPreferences：仅持久化最小增量主题补丁，不回写无关陈旧配置", () => {
    state.patchSettings({
      defaultModel: "stale-provider",
      overviewSummaryMode: "deep",
      webSearchEnabled: false,
      aiSystemPrompt: "stale-prompt",
      subtitleTranslateGlossary: "stale->term",
      obsidianVaultName: "StaleVault",
      activeAsrProviderId: "stale-asr"
    });

    lifecycle.updateReaderPreferences({ readerTheme: "dark" }, { persist: true });

    expect(state.reader.readingTheme).toBe("dark");

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    expect(readingView.dataset.theme).toBe("dark");

    expect(chromeStub.runtime.sendMessage).toHaveBeenCalledWith(
      { type: "save-settings", settings: { readerTheme: "dark", readerThemeUserSet: true } },
      expect.any(Function)
    );
  });

  it("updateReaderPreferences：非法主题被归一化", () => {
    lifecycle.updateReaderPreferences(
      { readerTheme: "neon" },
      { persist: false }
    );

    expect(state.reader.readingTheme).toBe("light");
  });

  it("settings 变更监听：chrome.storage.onChanged 触发时刷新设置", async () => {
    initEssentials.bindSettingsWatcher();
    expect(state.ui.settingsWatcherBound).toBe(true);
    expect(chromeStub.storage.onChanged.addListener).toHaveBeenCalled();
  });

  it("header 主题按钮：点击按 跟随 -> 反色 -> 同色 -> 跟随 三态循环并保留原跟随模式", async () => {
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    const themeButton = document.createElement("button");
    themeButton.id = ids.readingThemeSelect;
    readingView.appendChild(themeButton);
    const closeBtn = document.createElement("button");
    closeBtn.id = ids.readingCloseBtn;
    readingView.appendChild(closeBtn);

    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.bindUiEvents();

    presentation.hydrateReaderStateFromSettings({ readerTheme: "bilibili" });
    presentation.applyReadingViewPresentation();
    expect(state.reader.readingTheme).toBe("light");
    expect(state.reader.readingThemeMode).toBe("bilibili");
    expect(themeButton.title).toBe("主题：跟随当前站点（浅色），点击切换深色");

    themeButton.click();
    await vi.waitFor(() => {
      expect(state.reader.readingThemeMode).toBe("dark");
    });
    expect(state.reader.readingTheme).toBe("dark");
    expect(themeButton.title).toBe("主题：深色，点击切换浅色");
    expect(themeButton.getAttribute("aria-label")).toBe("主题：深色，点击切换浅色");
    const darkIcon = themeButton.innerHTML;

    themeButton.click();
    await vi.waitFor(() => {
      expect(state.reader.readingThemeMode).toBe("light");
    });
    expect(state.reader.readingTheme).toBe("light");
    expect(themeButton.title).toBe("主题：浅色，点击切换跟随当前站点");
    expect(themeButton.getAttribute("aria-label")).toBe("主题：浅色，点击切换跟随当前站点");
    expect(themeButton.innerHTML).not.toBe(darkIcon);

    themeButton.click();
    await vi.waitFor(() => {
      expect(state.reader.readingThemeMode).toBe("bilibili");
    });
    expect(state.reader.readingTheme).toBe("light");
    expect(themeButton.title).toBe("主题：跟随当前站点（浅色），点击切换深色");

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    try {
      presentation.hydrateReaderStateFromSettings({ readerTheme: "system" });
      presentation.applyReadingViewPresentation();
      expect(state.reader.readingThemeMode).toBe("system");
      expect(state.reader.readingTheme).toBe("dark");
      expect(themeButton.title).toBe("主题：跟随系统（深色），点击切换浅色");

      themeButton.click();
      await vi.waitFor(() => expect(state.reader.readingThemeMode).toBe("light"));
      expect(themeButton.title).toBe("主题：浅色，点击切换深色");

      themeButton.click();
      await vi.waitFor(() => expect(state.reader.readingThemeMode).toBe("dark"));
      expect(themeButton.title).toBe("主题：深色，点击切换跟随系统");

      themeButton.click();
      await vi.waitFor(() => expect(state.reader.readingThemeMode).toBe("system"));
      expect(state.reader.readingTheme).toBe("dark");
      expect(themeButton.title).toBe("主题：跟随系统（深色），点击切换浅色");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("每次点击后回放存储变更，主题按钮仍能完成三态循环", async () => {
    const button = document.createElement("button");
    button.id = ids.readingThemeSelect;
    document.getElementById(ids.readingView)!.appendChild(button);
    const ui = await import("../../apps/extension/src/ui/ui-renderer.js");
    ui.bindUiEvents();
    presentation.hydrateReaderStateFromSettings({ readerTheme: "bilibili" });
    presentation.applyReadingViewPresentation();

    const clickAndHydrate = async (expected: string) => {
      button.click();
      await vi.waitFor(() => expect(state.settings.readerTheme).toBe(expected));
      presentation.hydrateReaderStateFromSettings({ ...state.settings });
      presentation.applyReadingViewPresentation();
      expect(state.reader.readingThemeMode).toBe(expected);
    };

    await clickAndHydrate("dark");
    await clickAndHydrate("light");
    expect(button.dataset.nextThemeMode).toBe("bilibili");
    await clickAndHydrate("bilibili");
    expect(button.dataset.nextThemeMode).toBe("dark");
  });

  it("命令面板的主题命令显示并执行返回跟随模式的操作", async () => {
    const { resolveCommandPaletteItems } = await import("../../apps/extension/src/reader/command-palette.js");
    presentation.hydrateReaderStateFromSettings({ readerTheme: "bilibili" });
    const themeCommand = () => resolveCommandPaletteItems("").find((item) => item.id === "toggle-theme");
    await themeCommand()?.run();
    expect(state.reader.readingThemeMode).toBe("dark");
    await themeCommand()?.run();
    expect(state.reader.readingThemeMode).toBe("light");
    expect(themeCommand()?.title).toContain("跟随当前站点");
    await themeCommand()?.run();
    expect(state.reader.readingThemeMode).toBe("bilibili");
  });

  it("header 主题按钮：切换明暗保持当前色板不变（色板与明暗正交）", async () => {
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    const themeButton = document.createElement("button");
    themeButton.id = ids.readingThemeSelect;
    readingView.appendChild(themeButton);
    const closeBtn = document.createElement("button");
    closeBtn.id = ids.readingCloseBtn;
    readingView.appendChild(closeBtn);

    presentation.hydrateReaderStateFromSettings({
      readerTheme: "light",
      readerThemeUserSet: true,
      readerPalette: "editorial"
    });
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.palette).toBe("editorial");

    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.bindUiEvents();

    themeButton.click();
    await vi.waitFor(() => {
      expect(state.reader.readingTheme).toBe("dark");
    });
    expect(readingView.dataset.palette).toBe("editorial");
    expect(document.documentElement.dataset.biliscriptReaderPalette).toBe("editorial");
    expect(document.body.dataset.biliscriptReaderPalette).toBe("editorial");
    expect(readingView.dataset.theme).toBe("dark");
  });

  it("settings 变更后：storage.onChanged 回调应用新主题", async () => {
    initEssentials.bindSettingsWatcher();
    const listener = chromeStub.storage.onChanged.addListener.mock.calls[0][0];

    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            readerTheme: "dark",
            readerThemeUserSet: true
          }
        });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    transitionReaderShell("open");

    listener(
      { readerTheme: { newValue: "dark" } },
      "sync"
    );
    await vi.waitFor(() => {
      expect(state.reader.readingTheme).toBe("dark");
    });

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    await vi.waitFor(() => {
      expect(readingView.dataset.theme).toBe("dark");
    });
  });

  it("settings 变更后：双语两键（表内 settings 档）同样被主 watcher 收敛", async () => {
    initEssentials.bindSettingsWatcher();
    const listener = chromeStub.storage.onChanged.addListener.mock.calls[0][0];

    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      if (message?.type === "get-settings") {
        callback?.({ ok: true, settings: { bilingualSubtitles: true, secondarySubtitleLang: "ja-JP" } });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    listener({ bilingualSubtitles: { oldValue: false, newValue: true } }, "sync");

    await vi.waitFor(() => {
      expect(state.settings.bilingualSubtitles).toBe(true);
      expect(state.settings.secondarySubtitleLang).toBe("ja-JP");
    });
  });

  it("settings 变更后：readerPalette 跨标签页修改同步到三处 palette 属性", async () => {
    initEssentials.bindSettingsWatcher();
    const listener = chromeStub.storage.onChanged.addListener.mock.calls[0][0];

    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            readerTheme: "light",
            readerThemeUserSet: true,
            readerPalette: "editorial"
          }
        });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    transitionReaderShell("open");

    listener({ readerPalette: { newValue: "editorial" } }, "sync");

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    await vi.waitFor(() => {
      expect(state.reader.readingPalette).toBe("editorial");
      expect(readingView.dataset.palette).toBe("editorial");
      expect(document.documentElement.dataset.biliscriptReaderPalette).toBe("editorial");
      expect(document.body.dataset.biliscriptReaderPalette).toBe("editorial");
    });
    expect(state.reader.readingTheme).toBe("light");
  });
});

describe("主题：只剩明暗一轴", () => {
  it("hydrateReaderStateFromSettings：明暗落位，退役三值制值收敛 light", () => {
    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true
    } as unknown as Partial<typeof state.settings>);
    expect(state.reader.readingTheme).toBe("dark");

    presentation.hydrateReaderStateFromSettings({
      readerTheme: "flyme",
      readerThemeUserSet: true
    } as unknown as Partial<typeof state.settings>);
    expect(state.reader.readingTheme).toBe("light");
  });

  it("applyReadingViewPresentation：只写 data-theme，三处都不落 family 属性", () => {
    const readingView = document.getElementById(ids.readingView) as HTMLElement;

    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.theme).toBeDefined();
    expect(readingView.dataset.family).toBeUndefined();
    expect(document.documentElement.dataset.biliscriptReaderFamily).toBeUndefined();
    expect(document.body.dataset.biliscriptReaderFamily).toBeUndefined();

    presentation.hydrateReaderStateFromSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerThemeFamily: "bilibili"
    } as unknown as Partial<typeof state.settings>);
    presentation.applyReadingViewPresentation();
    expect(readingView.dataset.theme).toBe("dark");
    expect(readingView.dataset.family).toBeUndefined();
    expect(document.documentElement.dataset.biliscriptReaderFamily).toBeUndefined();
    expect(document.body.dataset.biliscriptReaderFamily).toBeUndefined();
  });

  it("updateReaderPreferences：切换明暗时 readerTheme 落 state.settings", () => {
    state.setSettings({ ...state.settings, readerTheme: "light" });
    lifecycle.updateReaderPreferences({ readerTheme: "dark" }, { persist: false });
    expect(state.settings.readerTheme).toBe("dark");
  });

  it("设置抽屉：外观分区提供色板选择项，保存载荷落盘归一后的 readerPalette", async () => {
    transitionReaderShell("open");

    const sentTypes: string[] = [];
    let saveSettingsPayload: Record<string, unknown> | null = null;
    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      sentTypes.push(String(message?.type || ""));
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            readerTheme: "light",
            readerThemeUserSet: true,
            readerThemeFamily: "bilibili",
            readerPalette: "editorial"
          }
        });
        return undefined;
      }
      if (message?.type === "save-settings") {
        saveSettingsPayload = message.settings as Record<string, unknown>;
        callback?.({ ok: true });
        return undefined;
      }
      if (message?.type === "ai-presets-list" || message?.type === "asr-presets-list") {
        callback?.({ ok: false });
        return undefined;
      }
      if (
        message?.type === "ai-providers-list" ||
        message?.type === "asr-providers-list" ||
        message?.type === "search-providers-list"
      ) {
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    panel.renderReaderSettingsPanel();
    await vi.waitFor(() => {
      expect(sentTypes).toContain("search-providers-list");
    });

    const appearance = document.querySelector<HTMLElement>('.biliscript-set-group[data-settings-section="appearance"]');
    expect(appearance, "外观分区应存在").toBeTruthy();
    expect(appearance?.querySelector(".biliscript-set-h")?.textContent?.startsWith("外观")).toBe(true);
    const paletteSegmented = appearance!.querySelector<HTMLElement>("#readerPalette")!;
    expect(paletteSegmented).toBeTruthy();
    expect(segmentedOptions(appearance!, "readerPalette").map(([value]) => value)).toEqual([
      "flyme",
      "editorial"
    ]);
    await vi.waitFor(() => expect(segmentedValue(appearance!, "readerPalette")).toBe("editorial"));

    clickSegmentedOption(appearance!, "readerPalette", "flyme");
    expect(document.getElementById("biliscriptSettingsSaveBtn")).toBeNull();
    await vi.waitFor(() => {
      expect(saveSettingsPayload).not.toBeNull();
    });
    expect(saveSettingsPayload).toHaveProperty("readerPalette", "flyme");
    expect(document.getElementById("readerThemeFamily")).toBeNull();
    expect(saveSettingsPayload).not.toHaveProperty("readerThemeFamily");
  });

  it("外观深链：首次装载后切换外观分区并聚焦 AI 对话子组标题", async () => {
    transitionReaderShell("open");
    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      if (message?.type === "get-settings") {
        callback?.({ ok: true, settings: { readerPalette: "editorial" } });
        return undefined;
      }
      if (message?.type === "ai-presets-list" || message?.type === "asr-presets-list") {
        callback?.({ ok: false });
        return undefined;
      }
      if (message?.type?.endsWith("-providers-list")) {
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    await panel.openAppearanceSettings();

    const host = document.getElementById(ids.readingSettingsHost)!;
    await vi.waitFor(() => {
      expect(host.dataset.biliscriptSettingsRendered).toBe("1");
    });
    const appearanceSubpage = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const heading = host.querySelector<HTMLElement>("#chatPreferencesHeading")!;
    const subgroup = heading.closest("[data-settings-subgroup]")!;
    expect(appearanceSubpage.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("外观、朗读与播放器");
    expect(subgroup.getAttribute("data-settings-subgroup")).toBe("chat");
    expect(scrollSpy.mock.instances).toContain(subgroup);
    expect(document.activeElement).toBe(heading);
  });

  it("设置抽屉：色板存量值非法时装载归一回落 flyme", async () => {
    transitionReaderShell("open");

    const sentTypes: string[] = [];
    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      sentTypes.push(String(message?.type || ""));
      if (message?.type === "get-settings") {
        callback?.({ ok: true, settings: { readerPalette: "neon" } });
        return undefined;
      }
      if (message?.type === "ai-presets-list" || message?.type === "asr-presets-list") {
        callback?.({ ok: false });
        return undefined;
      }
      if (
        message?.type === "ai-providers-list" ||
        message?.type === "asr-providers-list" ||
        message?.type === "search-providers-list"
      ) {
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    panel.renderReaderSettingsPanel();
    await vi.waitFor(() => {
      expect(sentTypes).toContain("search-providers-list");
    });

    await vi.waitFor(() => {
      expect(segmentedValue(document, "readerPalette")).toBe("flyme");
    });
  });
  it("设置抽屉：文摘排版滑块与重置键渲染、滑动即时预览与重置恢复", async () => {
    transitionReaderShell("open");

    const sentMessages: Array<({ type?: string } & Record<string, unknown>) | undefined> = [];
    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      sentMessages.push(message);
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            readerFontSizeScale: 110,
            chatLineHeight: 180,
            chatParagraphSpacing: 16,
            speechVoiceVolume: 70
          }
        });
        return undefined;
      }
      if (
        message?.type === "ai-providers-list" ||
        message?.type === "asr-providers-list" ||
        message?.type === "search-providers-list"
      ) {
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    panel.renderReaderSettingsPanel();
    await vi.waitFor(() => {
      expect(sentMessages.map((m) => m?.type)).toContain("search-providers-list");
    });

    const fontSlider = document.getElementById("readerFontSizeScale") as HTMLInputElement;
    const fontBadge = document.getElementById("readerFontSizeScaleValue") as HTMLElement;
    const fontReset = document.getElementById("readerFontSizeScaleResetBtn") as HTMLButtonElement;

    const chatSubgroup = document.querySelector('[data-settings-subgroup="chat"]')!;
    expect(chatSubgroup.querySelector<HTMLInputElement>("#chatLineHeight")?.value).toBe("180");
    expect(chatSubgroup.querySelector<HTMLInputElement>("#chatParagraphSpacing")?.value).toBe("16");
    expect(chatSubgroup.querySelector<HTMLInputElement>("#speechVoiceVolume")?.value).toBe("70");
    expect(chatSubgroup.querySelector('label[for="speechVoiceVolume"]')?.textContent).toBe("朗读音量");

    expect(fontSlider).toBeTruthy();
    expect(fontSlider.value).toBe("110");
    expect(fontBadge.textContent).toBe("110%");
    expect(fontReset.disabled).toBe(false);

    fontSlider.value = "120";
    fontSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(fontBadge.textContent).toBe("120%");
    expect(document.getElementById("biliscript-reading-view")?.style.getPropertyValue("--biliscript-reader-font-scale")).toBe("1.2");

    fontReset.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(fontSlider.value).toBe("100");
    expect(fontSlider.style.getPropertyValue("--range-progress")).toBe("50%");
    expect(fontBadge.textContent).toBe("100%");
    expect(fontReset.disabled).toBe(true);
    expect(document.getElementById("biliscript-reading-view")?.style.getPropertyValue("--biliscript-reader-font-scale")).toBe("1");
    expect(sentMessages).toContainEqual({
      type: "save-settings",
      settings: { readerFontSizeScale: 100 }
    });

    expect(document.getElementById("customPanelWidth")).toBeNull();
    expect(document.getElementById("customPanelWidthContainer")).toBeNull();

    const searchSlider = document.getElementById("webSearchMaxToolCalls") as HTMLInputElement;
    const searchBadge = document.getElementById("webSearchMaxToolCallsValue") as HTMLElement;
    const searchReset = document.getElementById("webSearchMaxToolCallsResetBtn") as HTMLButtonElement;
    expect(searchSlider).toBeTruthy();
    expect(searchSlider.type).toBe("range");
    expect(searchSlider.min).toBe("1");
    expect(searchSlider.max).toBe("20");
    expect(searchSlider.value).toBe("5");
    expect(searchBadge.textContent).toBe("5");
    expect(searchReset.disabled).toBe(true);

    searchSlider.value = "12";
    searchSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(searchBadge.textContent).toBe("12");
    expect(searchReset.disabled).toBe(false);

    searchReset.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(searchSlider.value).toBe("5");
    expect(searchBadge.textContent).toBe("5");
    expect(searchReset.disabled).toBe(true);
    expect(sentMessages).toContainEqual({
      type: "save-settings",
      settings: { webSearchMaxToolCalls: 5 }
    });
  });

  it("hasReaderSettingsOverlayOpen 识别统一模态宿主标记 [data-panel-modal-host=1]", async () => {
    const { hasReaderSettingsOverlayOpen } = await import("../../apps/extension/src/reader/settings-mode.js");
    expect(hasReaderSettingsOverlayOpen()).toBe(false);

    const modalHost = document.createElement("div");
    modalHost.dataset.panelModalHost = "1";
    document.body.appendChild(modalHost);
    expect(hasReaderSettingsOverlayOpen()).toBe(true);

    modalHost.remove();
    expect(hasReaderSettingsOverlayOpen()).toBe(false);
  });

  it("设置抽屉：外观主题提供 4 档（跟随当前站点 / 跟随系统 / 浅色 / 深色）并随宿主 .dark 实时生效", async () => {
    transitionReaderShell("open");

    let savePayload: Record<string, unknown> | null = null;
    chromeStub.runtime.sendMessage.mockImplementation((message, callback) => {
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            readerTheme: "bilibili",
            readerThemeUserSet: false,
            readerPalette: "flyme"
          }
        });
        return undefined;
      }
      if (message?.type === "save-settings") {
        savePayload = message.settings as Record<string, unknown>;
        callback?.({ ok: true });
        return undefined;
      }
      if (message?.type?.endsWith("-providers-list")) {
        callback?.({ ok: true, providers: [] });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    const panel = await import("../../apps/extension/src/ui/settings-panel.js");
    panel.renderReaderSettingsPanel();
    const themeSelect = await vi.waitFor(() => {
      const el = document.querySelector<HTMLSelectElement>("#readerTheme");
      expect(el).toBeTruthy();
      return el!;
    });
    expect([...themeSelect.options].map((o) => o.value)).toEqual([
      "bilibili",
      "system",
      "light",
      "dark"
    ]);
    expect(themeSelect.value).toBe("bilibili");

    themeSelect.value = "dark";
    themeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    await vi.waitFor(() => {
      expect(savePayload).toEqual({ readerTheme: "dark", readerThemeUserSet: true });
    });
    expect(readingView.dataset.theme).toBe("dark");

    document.documentElement.classList.add("dark");
    themeSelect.value = "bilibili";
    themeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(readingView.dataset.theme).toBe("dark");

    document.documentElement.classList.remove("dark");
    presentation.syncReaderExternalTheme();
    expect(readingView.dataset.theme).toBe("light");
  });
});
