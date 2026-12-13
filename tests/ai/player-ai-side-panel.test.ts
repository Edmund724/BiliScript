// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";

function makePlayerHostHtml(): string {
  return `
    <div id="bilibili-player">
      <div class="bpx-player-primary-area">
        <div class="bpx-player-container"></div>
      </div>
    </div>
    <video src="blob:test"></video>
  `;
}

beforeEach(() => {
  resetModuleState();
  vi.useFakeTimers();
  setLocationUrl(NORMAL_PAGE_URL);
  document.body.innerHTML = makePlayerHostHtml();
});

afterEach(async () => {
  const { stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
  stopPlayerAiQuickAction();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("player-ai 浏览器侧边栏同步手势直通（#220-B）", () => {
  it("侧边栏模式下点击播放器快捷按钮零前置异步同步发 side-panel-open-request（quick-action）且不调用 get-settings", async () => {
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { startPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");

    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      enablePlayerAiQuickAction: true,
      playerAiActionMode: "summary",
      playerAiQuickPrompt: "用三句话总结这期视频"
    });
    syncSidePanelModePreference(true);
    setSidePanelOpenForTab(true);

    startPlayerAiQuickAction();
    await vi.advanceTimersByTimeAsync(100);

    const button = document.getElementById("biliscript-player-ai-quick-action") as HTMLButtonElement;
    expect(button).not.toBeNull();

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockClear();

    button.click();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-open-request",
        intent: {
          action: "quick-action",
          readerUrl: NORMAL_PAGE_URL,
          chat: {
            mode: "summary",
            prompt: "用三句话总结这期视频",
            turnKind: "player-ai"
          }
        }
      },
      expect.any(Function)
    );
    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();

    button.click();
    expect(sendSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(350);
    button.click();
    expect(sendSpy).toHaveBeenCalledTimes(2);
  });

  it("动作模式为 overview 或 note 时同步携带对应 intent", async () => {
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { syncSidePanelModePreference } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { startPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");

    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      enablePlayerAiQuickAction: true,
      playerAiActionMode: "overview"
    });
    syncSidePanelModePreference(true);

    startPlayerAiQuickAction();
    await vi.advanceTimersByTimeAsync(100);

    const button = document.getElementById("biliscript-player-ai-quick-action") as HTMLButtonElement;
    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockClear();

    button.click();
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-open-request",
        intent: {
          action: "overview",
          readerUrl: NORMAL_PAGE_URL,
          manual: true
        }
      },
      expect.any(Function)
    );

    await vi.advanceTimersByTimeAsync(350);
    state.patchSettings({ playerAiActionMode: "note" });
    sendSpy.mockClear();

    button.click();
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-open-request",
        intent: {
          action: "quick-action",
          readerUrl: NORMAL_PAGE_URL,
          chat: {
            mode: "note",
            turnKind: "video-note"
          }
        }
      },
      expect.any(Function)
    );
  });
});
