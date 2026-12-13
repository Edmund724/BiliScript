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

vi.mock("../../apps/extension/src/ai/active-provider.js", () => ({
  resolveActiveProvider: mocks.resolveActiveProvider
}));

vi.mock("../../apps/extension/src/ai/completion.js", () => ({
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
    const { clipState, state, transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { ensureReaderOverviewSource } = await import("../../apps/extension/src/reader/live-overview-source.js");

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

  it("runVideoBackendTask 全片概览在面板关闭且超限时走宿主轻 DOM 成本护栏：取消不扣费，确认放行", async () => {
    const { clipState, state, transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { runVideoBackendTask } = await import("../../apps/extension/src/live/video-backend-task.js");

    state.setSettings({
      ...state.settings,
      enableCostGuard: true,
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "flyme"
    });
    transitionReaderShell("closed");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1longtask01");
    clipState.setCid("201");
    clipState.setTitle("超长后台概览测试视频");
    clipState.setVideoDuration(7200);
    clipState.setSubtitleBody(makeSubtitleBody(250_000));

    const cancelOnError = vi.fn();
    const cancelOnSpoken = vi.fn();
    const cancelTask = runVideoBackendTask({
      taskId: "live-ov-cancel",
      objective: "总结全片核心内容",
      scope: "full",
      signal: new AbortController().signal,
      onSilentProgress: vi.fn(),
      onSpokenResult: cancelOnSpoken,
      onError: cancelOnError
    });

    await vi.waitFor(
      () => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      },
      { timeout: 5000 }
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await expect(cancelTask).resolves.toBeNull();
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(cancelOnSpoken).not.toHaveBeenCalled();
    expect(cancelOnError).toHaveBeenCalledWith(expect.stringContaining("取消"));
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();

    const confirmOnSpoken = vi.fn();
    const confirmTask = runVideoBackendTask({
      taskId: "live-ov-confirm",
      objective: "总结全片核心内容",
      scope: "full",
      signal: new AbortController().signal,
      onSilentProgress: vi.fn(),
      onSpokenResult: confirmOnSpoken,
      onError: vi.fn()
    });

    await vi.waitFor(
      () => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      },
      { timeout: 5000 }
    );
    const confirmBtn = document.querySelector<HTMLButtonElement>("#biliscript-host-confirm-portal .confirm-dialog-confirm")!;
    confirmBtn.click();
    const result = await confirmTask;
    expect(result?.source).toBe("overview");
    expect(mocks.chatCompletion).toHaveBeenCalled();
    expect(confirmOnSpoken).toHaveBeenCalledTimes(1);
    expect(state.reader.readingViewOpen).toBe(false);
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
  });

  it("runVideoBackendTask 文本模型任务输入达到 200k token 阈值时触发成本护栏，取消后不调用 chatCompletion", async () => {
    const { clipState, state, transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { runVideoBackendTask } = await import("../../apps/extension/src/live/video-backend-task.js");

    state.setSettings({
      ...state.settings,
      enableCostGuard: true,
      readerTheme: "light",
      readerThemeUserSet: true,
      readerPalette: "flyme"
    });
    transitionReaderShell("closed");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1longtext01");
    clipState.setCid("202");
    clipState.setTitle("超长文本检索视频");
    clipState.setVideoDuration(7200);
    clipState.setSubtitleBody(makeSubtitleBody(220_000));

    const onError = vi.fn();
    const onSpoken = vi.fn();
    const task = runVideoBackendTask({
      taskId: "live-query-cancel",
      objective: "查找视频中关于性能调优的细节",
      scope: "query",
      signal: new AbortController().signal,
      onSilentProgress: vi.fn(),
      onSpokenResult: onSpoken,
      onError
    });

    await vi.waitFor(
      () => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      },
      { timeout: 5000 }
    );
    const portal = document.getElementById("biliscript-host-confirm-portal")!;
    expect(portal.querySelector(".confirm-dialog-message")?.textContent).toContain("token");

    portal.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await expect(task).resolves.toBeNull();
    expect(mocks.chatCompletion).not.toHaveBeenCalled();
    expect(onSpoken).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("取消"));
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
  });
});
