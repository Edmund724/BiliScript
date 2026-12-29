import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createBackgroundContentOrchestrator,
  type BackgroundContentOrchestratorDeps,
  type CommandSettingsSnapshot
} from "../../apps/extension/src/core/background-content-orchestration.js";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "@biliscript/core/settings/default-prompts";
import { sleep } from "@biliscript/core/shared/utils";
import {
  DUPLICATE_CLASSIC_INJECTION_SENTINEL,
  READER_OPEN_FAILED_FALLBACK_MESSAGE,
  READER_OPEN_FAILED_PERMISSION_MESSAGE,
  RECEIVING_END_MISSING_SENTINEL,
  formatReaderOpenFailureMessage
} from "@biliscript/core/shared/content-error-sentinels";

const TAB_ID = 7;
const EXPECTED_VERSION = "2.0.0";
const STALE_VERSION = "0.9.0";
const VIDEO_URL = "https://www.bilibili.com/video/BV1test000000/";
const READER_URL = "https://www.bilibili.com/video/BV1test000000/?biliscript_reader=1";

function makeHarness(overrides = {}) {
  const entryFeedback = {
    clearUnsupportedPageFeedback: vi.fn(async () => {}),
    applyUnsupportedPageFeedback: vi.fn(async () => {}),
    showUnsupportedPageToast: vi.fn(async () => {}),
    showTriggerFailureBadge: vi.fn(async () => {}),
    logWarnAlways: vi.fn()
  };
  const deps = {
    probeOnce: vi.fn(async () => EXPECTED_VERSION),
    injectAssets: vi.fn(async () => {}),
    reloadTab: vi.fn(async () => {}),
    waitForTabComplete: vi.fn(async () => true),
    sendMessageToTab: vi.fn<BackgroundContentOrchestratorDeps["sendMessageToTab"]>(async () => ({ ok: true })),
    canInject: vi.fn(() => true),
    expectedVersion: EXPECTED_VERSION,
    entryFeedback,
    getCommandSettings: vi.fn<() => Promise<CommandSettingsSnapshot | null>>(async () => ({})),
    getCommands: vi.fn(async () => [
      { name: "toggle-reader", shortcut: "Alt+B" },
      { name: "generate-overview", shortcut: "Alt+G" }
    ]),
    queryActiveTab: vi.fn(async () => ({ id: 12, url: VIDEO_URL })),
    logWarn: vi.fn(),
    ...overrides
  };
  return { deps, entryFeedback, orch: createBackgroundContentOrchestrator(deps) };
}

function makeSpyDelayHarness(overrides = {}) {
  return makeHarness({ delay: vi.fn((ms) => sleep(ms)), ...overrides });
}

const msSeq = (harness: { deps: BackgroundContentOrchestratorDeps }): number[] =>
  vi.mocked(harness.deps.delay!).mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ensureReaderContentReady", () => {
  it("probe 首发即命中期望版本：零等待、零注入、零 reload", async () => {
    const { orch, deps } = makeHarness();

    await expect(orch.ensureReaderContentReady(TAB_ID)).resolves.toBeUndefined();

    expect(deps.probeOnce).toHaveBeenCalledTimes(1);
    expect(deps.probeOnce).toHaveBeenCalledWith(TAB_ID);
    expect(deps.injectAssets).not.toHaveBeenCalled();
    expect(deps.reloadTab).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("canInject 为假（无 scripting / 无 tabId）：直接返回，零副作用", async () => {
    const { orch, deps } = makeHarness({ canInject: vi.fn(() => false) });

    await expect(orch.ensureReaderContentReady(0)).resolves.toBeUndefined();

    expect(deps.canInject).toHaveBeenCalledWith(0);
    expect(deps.probeOnce).not.toHaveBeenCalled();
    expect(deps.injectAssets).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("探针瞬时消息失败（Receiving end）：3 发内静默重试成功，不打 logWarn、不触发注入", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.probeOnce
      .mockRejectedValueOnce(new Error(RECEIVING_END_MISSING_SENTINEL))
      .mockRejectedValueOnce(new Error(RECEIVING_END_MISSING_SENTINEL))
      .mockResolvedValueOnce(EXPECTED_VERSION);

    const promise = orch.ensureReaderContentReady(TAB_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBeUndefined();

    expect(deps.probeOnce).toHaveBeenCalledTimes(3);
    expect(msSeq({ deps })).toEqual([100, 100]);
    expect(deps.injectAssets).not.toHaveBeenCalled();
    expect(deps.logWarn).not.toHaveBeenCalled();
  });

  it("探针非预期非终端异常：记录 logWarn 并允许重试恢复", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.probeOnce
      .mockRejectedValueOnce(new Error("executeScript failed"))
      .mockResolvedValueOnce(EXPECTED_VERSION);

    const promise = orch.ensureReaderContentReady(TAB_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBeUndefined();

    expect(deps.probeOnce).toHaveBeenCalledTimes(2);
    expect(deps.logWarn).toHaveBeenCalledTimes(1);
    expect(deps.logWarn).toHaveBeenCalledWith(
      "[BILISCRIPT] probeContentScriptVersion failed",
      expect.any(Error)
    );
  });

  it.each([
    "No tab with id: 7.",
    'Cannot access contents of url "https://www.bilibili.com/". Extension manifest must request permission.',
    "Frame with ID 0 is showing error page."
  ])("探针终端标签页错误（%s）：首轮快速失败透传，不重试", async (msg) => {
    const { orch, deps } = makeSpyDelayHarness();
    const terminalError = new Error(msg);
    deps.probeOnce.mockRejectedValue(terminalError);

    await expect(orch.probeContentScriptVersion(TAB_ID)).rejects.toBe(terminalError);
    expect(deps.probeOnce).toHaveBeenCalledTimes(1);
    expect(msSeq({ deps })).toEqual([]);
  });

  it("版本偏斜：注入后第 2 轮轮询成功（探针空版本按 3×100ms 内部重试）", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.probeOnce
      .mockResolvedValueOnce(STALE_VERSION)
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(EXPECTED_VERSION);

    const promise = orch.ensureReaderContentReady(TAB_ID);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(promise).resolves.toBeUndefined();

    expect(deps.injectAssets).toHaveBeenCalledTimes(1);
    expect(deps.reloadTab).not.toHaveBeenCalled();
    expect(deps.probeOnce).toHaveBeenCalledTimes(5);
    expect(msSeq({ deps })).toEqual([100, 100, 150]);
  });

  it("轮询耗尽 → 整页 reload → 等加载完 + 停顿 120ms → 二次注入轮询成功", async () => {
    let reloaded = false;
    const { orch, deps } = makeSpyDelayHarness({
      probeOnce: vi.fn(async () => (reloaded ? EXPECTED_VERSION : STALE_VERSION)),
      reloadTab: vi.fn(async () => {
        reloaded = true;
      })
    });

    const promise = orch.ensureReaderContentReady(TAB_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(promise).resolves.toBeUndefined();

    expect(deps.injectAssets).toHaveBeenCalledTimes(2);
    expect(deps.reloadTab).toHaveBeenCalledTimes(1);
    expect(deps.waitForTabComplete).toHaveBeenCalledWith(TAB_ID, { polls: 40 });
    expect(msSeq({ deps })).toEqual([150, 150, 150, 150, 120]);
    expect(deps.probeOnce).toHaveBeenCalledTimes(7);
  });

  it("二次轮询仍耗尽 → 最终失败（同步文案），reload 恰好一次", async () => {
    const { orch, deps } = makeSpyDelayHarness({
      probeOnce: vi.fn(async () => STALE_VERSION)
    });

    const promise = orch.ensureReaderContentReady(TAB_ID);
    const assertion = expect(promise).rejects.toThrow(
      "扩展脚本未能和当前页面同步，请刷新浏览器网页重试"
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;

    expect(deps.reloadTab).toHaveBeenCalledTimes(1);
    expect(deps.injectAssets).toHaveBeenCalledTimes(2);
    expect(msSeq({ deps })).toEqual([150, 150, 150, 150, 120, 150, 150, 150, 150]);
    expect(deps.probeOnce).toHaveBeenCalledTimes(11);
  });

  it("探针全程无版本：跳过 reload 直接最终失败", async () => {
    const { orch, deps } = makeHarness({
      probeOnce: vi.fn(async () => "")
    });

    const promise = orch.ensureReaderContentReady(TAB_ID);
    const assertion = expect(promise).rejects.toThrow(
      "扩展脚本未能和当前页面同步，请刷新浏览器网页重试"
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;

    expect(deps.injectAssets).toHaveBeenCalledTimes(1);
    expect(deps.reloadTab).not.toHaveBeenCalled();
    expect(deps.waitForTabComplete).not.toHaveBeenCalled();
    expect(deps.probeOnce).toHaveBeenCalledTimes(18);
  });

  it("reload 后页面未恢复：抛「页面未及时恢复」，无停顿、无二次注入", async () => {
    const { orch, deps } = makeSpyDelayHarness({
      probeOnce: vi.fn(async () => STALE_VERSION),
      waitForTabComplete: vi.fn(async () => false)
    });

    const promise = orch.ensureReaderContentReady(TAB_ID);
    const assertion = expect(promise).rejects.toThrow(
      "扩展更新后页面未及时恢复，请刷新浏览器网页重试"
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;

    expect(deps.reloadTab).toHaveBeenCalledTimes(1);
    expect(deps.waitForTabComplete).toHaveBeenCalledWith(TAB_ID, { polls: 40 });
    expect(deps.injectAssets).toHaveBeenCalledTimes(1);
    expect(msSeq({ deps })).toEqual([150, 150, 150, 150]);
  });

  it("注入报错命中 DEFAULT_SETTINGS 哨兵：视为已注入吞掉，继续轮询", async () => {
    const { orch, deps } = makeHarness();
    deps.probeOnce
      .mockResolvedValueOnce(STALE_VERSION)
      .mockResolvedValueOnce(EXPECTED_VERSION);
    deps.injectAssets.mockRejectedValueOnce(
      new Error(`Uncaught SyntaxError: ${DUPLICATE_CLASSIC_INJECTION_SENTINEL}`)
    );

    await expect(orch.ensureReaderContentReady(TAB_ID)).resolves.toBeUndefined();

    expect(deps.injectAssets).toHaveBeenCalledTimes(1);
  });

  it("注入报错非哨兵：原样上抛（错误对象同一性）", async () => {
    const { orch, deps } = makeHarness();
    const failure = new Error("Cannot access 'foo' before initialization");
    deps.probeOnce.mockResolvedValue(STALE_VERSION);
    deps.injectAssets.mockRejectedValue(failure);

    await expect(orch.ensureReaderContentReady(TAB_ID)).rejects.toBe(failure);
    expect(deps.reloadTab).not.toHaveBeenCalled();
  });

  it("probeContentScriptVersion：全程落空返回空串（3 发、间隔 100ms）", async () => {
    const { orch, deps } = makeSpyDelayHarness({
      probeOnce: vi.fn(async () => "")
    });

    const promise = orch.probeContentScriptVersion(TAB_ID);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBe("");

    expect(deps.probeOnce).toHaveBeenCalledTimes(3);
    expect(msSeq({ deps })).toEqual([100, 100]);
  });
});

describe("triggerReaderInTab", () => {
  it("mode=enter 首发即 ok：返回 true，消息契约正确，零兜底零延时", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL })
    ).resolves.toBe(true);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: READER_URL
    });
    expect(deps.probeOnce).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("mode=enter 带 chat 负载：单条 reader-enter 透传 chat", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.triggerReaderInTab({
        tabId: TAB_ID,
        mode: "enter",
        readerUrl: READER_URL,
        chat: { prompt: "总结" }
      })
    ).resolves.toBe(true);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: READER_URL,
      chat: { prompt: "总结" }
    });
  });

  it("mode=overview：单条 reader-enter 附带 overview.manual=true", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.triggerReaderInTab({ tabId: TAB_ID, mode: "overview", readerUrl: READER_URL })
    ).resolves.toBe(true);

    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: READER_URL,
      overview: { manual: true }
    });
  });

  it("mode=enter Receiving end 错误 → 兜底 ensureReaderContentReady → 下一轮成功", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.sendMessageToTab
      .mockRejectedValueOnce(new Error(RECEIVING_END_MISSING_SENTINEL))
      .mockResolvedValueOnce({ ok: true });

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(promise).resolves.toBe(true);

    expect(deps.canInject).toHaveBeenCalledWith(TAB_ID);
    expect(deps.probeOnce).toHaveBeenCalledTimes(1);
    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(2);
    expect(msSeq({ deps })).toEqual([300]);
  });

  it("ok:false（无异常）：不触发兜底，重试后成功；带明确 error 时不重试立即上抛", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.sendMessageToTab
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true });

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(promise).resolves.toBe(true);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(2);
    expect(deps.probeOnce).not.toHaveBeenCalled();
    expect(msSeq({ deps })).toEqual([300]);

    const rejectedHarness = makeSpyDelayHarness();
    rejectedHarness.deps.sendMessageToTab.mockResolvedValue({
      ok: false,
      error: "Missing host permission for tab"
    });
    await expect(
      rejectedHarness.orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL })
    ).rejects.toThrow("Missing host permission for tab");
    expect(rejectedHarness.deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(rejectedHarness.deps.probeOnce).not.toHaveBeenCalled();
    expect(msSeq({ deps: rejectedHarness.deps })).toEqual([]);
  });

  it("已知端口提前关闭错误：不触发兜底，静默重试 12 次耗尽 → false，不打 logWarn", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.sendMessageToTab.mockRejectedValue(
      new Error("The message port closed before a response was received.")
    );

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(promise).resolves.toBe(false);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(12);
    expect(deps.canInject).not.toHaveBeenCalled();
    expect(deps.probeOnce).not.toHaveBeenCalled();
    expect(deps.logWarn).not.toHaveBeenCalled();
    expect(msSeq({ deps })).toEqual(Array.from({ length: 11 }, () => 300));
  });

  it("非瞬时消息异常（如标签页不存在或权限错误）：记 logWarn 并立即透传，不重试也不触发兜底", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    const fatalError = new Error("No tab with id: 7.");
    deps.sendMessageToTab.mockRejectedValue(fatalError);

    await expect(
      orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL })
    ).rejects.toBe(fatalError);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(deps.canInject).not.toHaveBeenCalled();
    expect(deps.logWarn).toHaveBeenCalledWith("[BILISCRIPT] reader-enter message failed", fatalError);
    expect(msSeq({ deps })).toEqual([]);
  });

  it("Receiving end 且兜底 ensureReaderContentReady 抛同步错误：立即中止重试并透传给调用方", async () => {
    const { orch, deps } = makeHarness({
      probeOnce: vi.fn(async () => "")
    });
    deps.sendMessageToTab.mockRejectedValue(new Error(RECEIVING_END_MISSING_SENTINEL));

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "enter", readerUrl: READER_URL });
    const assertion = expect(promise).rejects.toThrow(
      "扩展脚本未能和当前页面同步，请刷新浏览器网页重试"
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(deps.canInject).toHaveBeenCalledTimes(1);
  });

  it("mode=toggle：Receiving end 兜底成功后下一轮 reader-toggle 返回 true，零 logWarn", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.sendMessageToTab
      .mockRejectedValueOnce(new Error(RECEIVING_END_MISSING_SENTINEL))
      .mockResolvedValueOnce({ ok: true });

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "toggle", readerUrl: READER_URL });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(promise).resolves.toBe(true);

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(2);
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-toggle",
      readerUrl: READER_URL
    });
    expect(deps.logWarn).not.toHaveBeenCalled();
  });

  it("mode=toggle：Receiving end 兜底抛终端错误时停止重试并透传；非瞬时异常记 logWarn 透传", async () => {
    const { orch, deps } = makeHarness({
      probeOnce: vi.fn(async () => STALE_VERSION),
      waitForTabComplete: vi.fn(async () => false)
    });
    deps.sendMessageToTab.mockRejectedValue(new Error(RECEIVING_END_MISSING_SENTINEL));

    const promise = orch.triggerReaderInTab({ tabId: TAB_ID, mode: "toggle", readerUrl: READER_URL });
    const assertion = expect(promise).rejects.toThrow(
      "扩展更新后页面未及时恢复，请刷新浏览器网页重试"
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(deps.reloadTab).toHaveBeenCalledTimes(1);

    const fatalHarness = makeSpyDelayHarness();
    const fatalError = new Error("Cannot access contents of url");
    fatalHarness.deps.sendMessageToTab.mockRejectedValue(fatalError);
    await expect(
      fatalHarness.orch.triggerReaderInTab({ tabId: TAB_ID, mode: "toggle", readerUrl: READER_URL })
    ).rejects.toBe(fatalError);
    expect(fatalHarness.deps.logWarn).toHaveBeenCalledWith(
      "[BILISCRIPT] reader-toggle message failed",
      fatalError
    );
  });
});

describe("triggerReaderEntryInTab", () => {
  it("受支持页 enter 触发成功：派发 reader-enter 并清理非支持页反馈", async () => {
    const { orch, deps, entryFeedback } = makeHarness();

    await expect(
      orch.triggerReaderEntryInTab({ mode: "enter", tabId: TAB_ID, url: VIDEO_URL })
    ).resolves.toBe("triggered");

    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: READER_URL
    });
    expect(entryFeedback.clearUnsupportedPageFeedback).toHaveBeenCalledWith(TAB_ID);
    expect(entryFeedback.showTriggerFailureBadge).not.toHaveBeenCalled();
  });

  it("受支持页 enter 触发失败：记录警告并展示失败徽标；toggle 失败只记警告不写工具栏徽标", async () => {
    const { orch, deps, entryFeedback } = makeHarness();
    const fatalError = new Error("Cannot access contents of url");
    deps.sendMessageToTab.mockRejectedValue(fatalError);

    await expect(
      orch.triggerReaderEntryInTab({ mode: "enter", tabId: TAB_ID, url: VIDEO_URL })
    ).resolves.toBe("trigger-failed");
    expect(entryFeedback.showTriggerFailureBadge).toHaveBeenCalledWith(TAB_ID, fatalError);
    expect(deps.logWarn).toHaveBeenCalledWith(
      "[BILISCRIPT] toolbar action click: reader-enter 触发失败",
      fatalError
    );

    entryFeedback.showTriggerFailureBadge.mockClear();
    await expect(
      orch.triggerReaderEntryInTab({ mode: "toggle", tabId: TAB_ID, url: VIDEO_URL })
    ).resolves.toBe("trigger-failed");
    expect(entryFeedback.showTriggerFailureBadge).not.toHaveBeenCalled();
    expect(deps.logWarn).toHaveBeenCalledWith(
      "[BILISCRIPT] toggle-reader command: reader-toggle 触发失败",
      fatalError
    );

    expect(formatReaderOpenFailureMessage(fatalError)).toBe(READER_OPEN_FAILED_PERMISSION_MESSAGE);
    expect(formatReaderOpenFailureMessage("Missing host permission for tab")).toBe(
      READER_OPEN_FAILED_PERMISSION_MESSAGE
    );
    expect(formatReaderOpenFailureMessage()).toBe(READER_OPEN_FAILED_FALLBACK_MESSAGE);
    expect(formatReaderOpenFailureMessage(new Error("enter failed"))).toBe("文摘面板打开失败：enter failed");
  });

  it("非支持页：写徽标反馈；命中可注入主站域时补发页内 toast，站外页不注入", async () => {
    const { orch, deps, entryFeedback } = makeHarness();

    await expect(
      orch.triggerReaderEntryInTab({ mode: "enter", tabId: TAB_ID, url: "https://www.bilibili.com/" })
    ).resolves.toBe("unsupported");
    expect(deps.sendMessageToTab).not.toHaveBeenCalled();
    expect(entryFeedback.applyUnsupportedPageFeedback).toHaveBeenCalledWith(TAB_ID);
    expect(entryFeedback.showUnsupportedPageToast).toHaveBeenCalledWith(TAB_ID);

    entryFeedback.showUnsupportedPageToast.mockClear();
    await expect(
      orch.triggerReaderEntryInTab({ mode: "toggle", tabId: TAB_ID, url: "https://example.com/" })
    ).resolves.toBe("unsupported");
    expect(entryFeedback.showUnsupportedPageToast).not.toHaveBeenCalled();
  });

  it("可注入非支持页 toast 失败时通过 logWarnAlways 记录并不上抛", async () => {
    const { orch, entryFeedback } = makeHarness();
    const injectError = new Error("script injection blocked");
    entryFeedback.showUnsupportedPageToast.mockRejectedValueOnce(injectError);

    await expect(
      orch.triggerReaderEntryInTab({ mode: "enter", tabId: TAB_ID, url: "https://www.bilibili.com/" })
    ).resolves.toBe("unsupported");
    expect(entryFeedback.logWarnAlways).toHaveBeenCalledWith(
      "[BILISCRIPT] unsupported-page toast injection failed",
      injectError
    );
  });
});

describe("handleCommand", () => {
  it("toggle-reader 在 B 站与 YouTube 视频页派发 reader-toggle，generate-overview 派发 overview.manual=true", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.handleCommand("toggle-reader", {
        id: 12,
        url: "https://www.bilibili.com/video/BV1cmd000001/?p=1&spm_id_from=333.1"
      })
    ).resolves.toBe("triggered");
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(12, {
      type: "reader-toggle",
      readerUrl: "https://www.bilibili.com/video/BV1cmd000001/?p=1&biliscript_reader=1"
    });

    await expect(
      orch.handleCommand("toggle-reader", {
        id: 13,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s"
      })
    ).resolves.toBe("triggered");
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(13, {
      type: "reader-toggle",
      readerUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&biliscript_reader=1"
    });

    await expect(
      orch.handleCommand("generate-overview", { id: 14, url: VIDEO_URL })
    ).resolves.toBe("triggered");
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(14, {
      type: "reader-enter",
      readerUrl: READER_URL,
      overview: { manual: true }
    });
  });

  it("未传 tab 或缺 url 时回退 queryActiveTab，未知命令直接忽略，非支持页走 unsupported 反馈", async () => {
    const { orch, deps, entryFeedback } = makeHarness();

    await expect(orch.handleCommand("toggle-reader")).resolves.toBe("triggered");
    expect(deps.queryActiveTab).toHaveBeenCalledTimes(1);
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(12, {
      type: "reader-toggle",
      readerUrl: READER_URL
    });

    deps.sendMessageToTab.mockClear();
    await expect(orch.handleCommand("other-command", { id: 12, url: VIDEO_URL })).resolves.toBe("ignored");
    expect(deps.sendMessageToTab).not.toHaveBeenCalled();

    await expect(
      orch.handleCommand("toggle-reader", { id: 15, url: "https://example.com/page" })
    ).resolves.toBe("unsupported");
    expect(deps.sendMessageToTab).not.toHaveBeenCalled();
    expect(entryFeedback.applyUnsupportedPageFeedback).toHaveBeenCalledWith(15);
  });

  it("清空快捷键或改绑后浏览器仍停留在旧默认键时忽略；浏览器绑定一致（含 Ctrl/Command 归一化为 Mod）时放行", async () => {
    const { orch, deps } = makeHarness();

    deps.getCommandSettings.mockResolvedValueOnce({ shortcuts: { toggleReader: "" } });
    await expect(orch.handleCommand("toggle-reader", { id: 16, url: VIDEO_URL })).resolves.toBe("ignored");
    expect(deps.sendMessageToTab).not.toHaveBeenCalled();

    deps.getCommandSettings.mockResolvedValueOnce({ shortcuts: { toggleReader: "Alt+S" } });
    await expect(orch.handleCommand("toggle-reader", { id: 17, url: VIDEO_URL })).resolves.toBe("ignored");
    expect(deps.sendMessageToTab).not.toHaveBeenCalled();

    deps.getCommandSettings.mockResolvedValueOnce({ shortcuts: { toggleReader: "Mod+Shift+B" } });
    deps.getCommands.mockResolvedValueOnce([{ name: "toggle-reader", shortcut: "Command+Shift+B" }]);
    await expect(orch.handleCommand("toggle-reader", { id: 18, url: VIDEO_URL })).resolves.toBe("triggered");
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(18, {
      type: "reader-toggle",
      readerUrl: READER_URL
    });
  });

  it("读取命令设置异常时回退默认放行", async () => {
    const { orch, deps } = makeHarness();
    deps.getCommandSettings.mockRejectedValueOnce(new Error("storage unavailable"));

    await expect(orch.handleCommand("toggle-reader", { id: 19, url: VIDEO_URL })).resolves.toBe("triggered");
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(19, {
      type: "reader-toggle",
      readerUrl: READER_URL
    });
  });
});

describe("triggerQuickAction", () => {
  it("summary 模式派发规范化 prompt（默认与自定义）；note 与 overview 模式各自派发对应负载", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.triggerQuickAction({
        tabId: TAB_ID,
        settings: { enablePlayerAiQuickAction: true, playerAiActionMode: "summary" }
      })
    ).resolves.toEqual({ ok: true });
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: "",
      chat: { prompt: DEFAULT_PLAYER_AI_QUICK_PROMPT }
    });

    await expect(
      orch.triggerQuickAction({
        tabId: TAB_ID,
        settings: { enablePlayerAiQuickAction: true, playerAiActionMode: "note" }
      })
    ).resolves.toEqual({ ok: true });
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: "",
      chat: { mode: "note", turnKind: "video-note" }
    });

    await expect(
      orch.triggerQuickAction({
        tabId: TAB_ID,
        settings: { enablePlayerAiQuickAction: true, playerAiActionMode: "overview" },
        readerUrl: VIDEO_URL
      })
    ).resolves.toEqual({ ok: true });
    expect(deps.sendMessageToTab).toHaveBeenLastCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: READER_URL,
      overview: { manual: true }
    });
  });

  it("未开启 AI 按钮或非支持 readerUrl 时拒绝并不发消息", async () => {
    const { orch, deps } = makeHarness();

    await expect(
      orch.triggerQuickAction({
        tabId: TAB_ID,
        settings: { enablePlayerAiQuickAction: false }
      })
    ).rejects.toThrow("AI 按钮未开启");

    await expect(
      orch.triggerQuickAction({
        tabId: TAB_ID,
        settings: { enablePlayerAiQuickAction: true },
        readerUrl: "https://example.com/"
      })
    ).rejects.toThrow("当前网页不是受支持的视频页");

    expect(deps.sendMessageToTab).not.toHaveBeenCalled();
  });

  it("重试耗尽时抛固定失败文案且仅发单条 reader-enter 消息", async () => {
    const { orch, deps } = makeSpyDelayHarness();
    deps.sendMessageToTab.mockResolvedValue({ ok: false });

    const promise = orch.triggerQuickAction({
      tabId: TAB_ID,
      settings: { enablePlayerAiQuickAction: true, playerAiActionMode: "summary" }
    });
    const assertion = expect(promise).rejects.toThrow("阅读模式触发失败，请刷新浏览器网页重试");
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;

    expect(deps.sendMessageToTab).toHaveBeenCalledTimes(12);
    expect(deps.sendMessageToTab).toHaveBeenCalledWith(TAB_ID, {
      type: "reader-enter",
      readerUrl: "",
      chat: { prompt: DEFAULT_PLAYER_AI_QUICK_PROMPT }
    });
  });
});
