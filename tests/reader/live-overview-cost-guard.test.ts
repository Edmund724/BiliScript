import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSubtitleBody, resetModuleState } from "../setup.js";

const mocks = vi.hoisted(() => ({
  resolveActiveProvider: vi.fn(async () => ({
    protocol: "openai",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test",
    model: "test-model"
  })),
  chatCompletion: vi.fn(async (input: { onEvent?: (chunk: { type: string; data?: string }) => void }) => {
    input.onEvent?.({
      type: "token",
      data: JSON.stringify({
        summary: "全片概览完成",
        windowSummary: "本段主线总结",
        nextStateCard: {
          rollingSummary: "主线概览",
          activeThreads: [],
          keyEntities: [],
          recentChapters: []
        },
        chapters: [{ from: 0, title: "开篇", summary: "主线概览" }],
        quotes: []
      })
    });
    return { done: true as const };
  })
}));

vi.mock("../../extension/ai/active-provider.js", () => ({
  resolveActiveProvider: mocks.resolveActiveProvider
}));

vi.mock("../../extension/ai/completion.js", () => ({
  chatCompletion: mocks.chatCompletion,
  runWithEmptyBodyRecovery: async <T>(opts: { runAttempt: (args: { maxTokens: number; thinkingLevel: "off" }) => Promise<T> }) =>
    opts.runAttempt({ maxTokens: 4096, thinkingLevel: "off" })
}));

describe("未展开文摘面板时伴看全片概览的轻 DOM 成本护栏闭环", () => {
  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
    mocks.chatCompletion.mockClear();
    mocks.resolveActiveProvider.mockClear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("enableCostGuard=true 且面板关闭时：伴看触发超长全片概览弹出宿主轻 DOM 确认框；取消中止不扣费，确认放行且全程不弹开面板", async () => {
    const { clipState, state, transitionReaderShell } = await import("../../extension/core/state.js");
    const { ensureReaderOverviewSource } = await import("../../extension/reader/live-overview-source.js");

    state.setSettings({
      ...state.settings,
      enableCostGuard: true,
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "flyme"
    });
    transitionReaderShell("closed");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1longcost01");
    clipState.setCid("101");
    clipState.setTitle("超长伴看测试视频");
    clipState.setVideoDuration(7200);
    clipState.setSubtitleBody(makeSubtitleBody(250_000));

    const cancelRun = ensureReaderOverviewSource({ forceRefresh: true });
    await vi.waitFor(
      () => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      },
      { timeout: 5000 }
    );

    const portalOnCancel = document.getElementById("biliscript-host-confirm-portal")!;
    expect(portalOnCancel.shadowRoot).toBeNull();
    expect(portalOnCancel.querySelector(".confirm-dialog-message")?.textContent).toContain("250,000 token");
    expect(state.reader.readingViewOpen).toBe(false);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const cancelledSnapshot = await cancelRun;
    expect(cancelledSnapshot?.phase).toBe("cancelled");
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(state.reader.readingViewOpen).toBe(false);
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();

    const confirmRun = ensureReaderOverviewSource({ forceRefresh: true });
    await vi.waitFor(
      () => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      },
      { timeout: 5000 }
    );

    const confirmBtn = document.querySelector<HTMLButtonElement>("#biliscript-host-confirm-portal .confirm-dialog-confirm")!;
    confirmBtn.click();
    const readySnapshot = await confirmRun;
    expect(readySnapshot?.phase).toBe("ready");
    expect(mocks.chatCompletion).toHaveBeenCalled();
    expect(state.reader.readingViewOpen).toBe(false);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
  });
});
