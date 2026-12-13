// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { DEFAULT_SETTINGS, type Settings } from "@biliscript/core/settings/defaults";

const ensureUiReadyMock = vi.fn(async () => {});
const enterReaderModeMock = vi.fn(async () => {});
const kickSubtitleFetchMock = vi.fn(async () => true);

vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: ensureUiReadyMock
}));

vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: vi.fn(async () => ({
    enterReaderMode: enterReaderModeMock
  }))
}));

vi.mock("../../apps/extension/src/ui/lazy-script-button.js", () => ({
  loadScriptButton: vi.fn(async () => ({}))
}));

vi.mock("../../apps/extension/src/subtitle/kick-subtitle-fetch.js", () => ({
  kickSubtitleFetch: kickSubtitleFetchMock
}));

async function flushMicrotasks(times = 25): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

function stubSettings(overrides: Partial<Settings>): void {
  vi.mocked(chrome.runtime.sendMessage).mockImplementation(((message: unknown, callback?: (resp: unknown) => void) => {
    const type = message && typeof message === "object" ? Reflect.get(message, "type") : undefined;
    if (type === "get-settings") {
      callback?.({ ok: true, settings: { ...DEFAULT_SETTINGS, ...overrides } });
      return undefined;
    }
    if (type === "side-panel-query-state") {
      callback?.({
        ok: true,
        enabled: Boolean(overrides.readerSplitLayout),
        open: false
      });
      return undefined;
    }
    callback?.({ ok: true });
    return undefined;
  }) as typeof chrome.runtime.sendMessage);
}

beforeEach(() => {
  resetModuleState();
  ensureUiReadyMock.mockClear();
  enterReaderModeMock.mockClear();
  kickSubtitleFetchMock.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("侧边栏模式冷启动无手势护栏与纯净地址栏（#220-B）", () => {
  it("侧边栏模式下 autoOpenReader: true 绝不弹出页内覆盖面板，且静默字幕预抓取正常运行", async () => {
    setLocationUrl(NORMAL_PAGE_URL);
    stubSettings({
      readerSplitLayout: true,
      autoOpenReader: true,
      enablePlayerAiQuickAction: false
    });

    await import("../../apps/extension/src/entry/content.js");
    await flushMicrotasks();

    expect(ensureUiReadyMock).not.toHaveBeenCalled();
    expect(enterReaderModeMock).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute("data-biliscript-reader-mode")).toBe(false);
    expect(kickSubtitleFetchMock).toHaveBeenCalled();
  });

  it("侧边栏模式下带 biliscript_reader=1 URL 绝不回退弹出页内覆盖面板，且保持字幕预抓取", async () => {
    setLocationUrl(READER_MODE_URL);
    stubSettings({
      readerSplitLayout: true,
      autoOpenReader: false,
      enablePlayerAiQuickAction: false
    });

    await import("../../apps/extension/src/entry/content.js");
    await flushMicrotasks();

    expect(ensureUiReadyMock).not.toHaveBeenCalled();
    expect(enterReaderModeMock).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute("data-biliscript-reader-mode")).toBe(false);
    expect(document.body.hasAttribute("data-biliscript-reader-mode")).toBe(false);
    expect(kickSubtitleFetchMock).toHaveBeenCalled();
  });

  it("侧边栏模式下 replaceReaderModeUrl 拒绝向地址栏写入 biliscript_reader=1", async () => {
    setLocationUrl(NORMAL_PAGE_URL);
    const { syncSidePanelModePreference } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { replaceReaderModeUrl } = await import(
      "../../apps/extension/src/bilibili/reader-url.js"
    );

    syncSidePanelModePreference(true);
    replaceReaderModeUrl(READER_MODE_URL);
    expect(location.href).toBe(NORMAL_PAGE_URL);

    syncSidePanelModePreference(false);
    replaceReaderModeUrl(READER_MODE_URL);
    expect(location.href).toBe(READER_MODE_URL);
  });
});
