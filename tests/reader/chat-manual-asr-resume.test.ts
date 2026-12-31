import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain } from "../helpers/reader-skeleton.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  SILICONFLOW_BILLING_PRICE_LABEL
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { SILICONFLOW_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { dismissConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import type { TestState } from "./reader-test-env.js";

const { gatewayMock, gatewayCoreMock, asrFallbackMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async (_count?: number) => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  },
  asrFallbackMock: {
    loadAsrTrack: vi.fn(
      async (_options?: {
        runId: number;
        sourceLabel?: string;
        allowTranscribe?: boolean;
        force?: boolean;
      }) => "done" as "done" | "skip" | "empty" | "error"
    ),
    maybeRunAsrFallback: vi.fn(
      async (_options?: { runId: number; trigger?: string; signal?: AbortSignal }) =>
        "skip" as "done" | "skip" | "empty" | "error"
    ),
    hasActiveAsrTranscribe: vi.fn(() => false),
    awaitActiveAsrTranscribe: vi.fn(async () => {}),
    cancelActiveAsrTranscribe: vi.fn(() => false)
  }
}));

vi.mock("../../apps/extension/src/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments,
  fetchHotCommentsResult: async () => ({ comments: [], status: "empty" })
}));

vi.mock("../../apps/extension/src/bilibili/bg-transport.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));

vi.mock("../../apps/extension/src/asr/active-fallback.js", () => ({
  loadActiveAsrFallback: vi.fn(async () => asrFallbackMock)
}));

vi.mock("../../apps/extension/src/subtitle/lazy.js", () => ({
  ensureSummarizeChain: vi.fn(async () => ({}))
}));

interface FakePort {
  name: string;
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onMessage: { addListener: (fn: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
}

const SILICONFLOW_V32 = {
  id: "asr_sf_v32",
  presetId: SILICONFLOW_ASR_PRESET_ID,
  name: "硅基流动",
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "XingChenAGI/XingChenASR-V3.2",
  hasSavedKey: true
};

let state: TestState;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let lazyChat: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js");
let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");
let readerBus: typeof import("../../apps/extension/src/reader/event-bus.js");
let contentEventBus: typeof import("../../apps/extension/src/shared/content-event-bus.js").contentEventBus;

const ports: FakePort[] = [];
let asrProviders: Array<Record<string, unknown>> = [];
let runtimeSettings: Record<string, unknown> = {};
let saveSettingsCalls: Array<Record<string, unknown>> = [];

function stubChromeHost(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: { sendMessage: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: ReturnType<typeof vi.fn> };
      onChanged: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    };
  };
  chromeStub.runtime.sendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({
      ok: true,
      providers: [{ id: "p1", name: "平台一", model: "模型一", enabled: true }]
    }),
    "asr-providers-list": () => ({ ok: true, providers: asrProviders }),
    "get-settings": () => ({ ok: true, settings: runtimeSettings }),
    "save-settings": (msg: unknown) => {
      const payload = (msg as { settings?: Record<string, unknown> })?.settings ?? {};
      saveSettingsCalls.push(payload);
      runtimeSettings = { ...runtimeSettings, ...payload };
      return { ok: true };
    },
    "subtitle-cache": () => ({ handled: false }),
    "ensure-offscreen": () => ({ ok: true, ensured: true })
  });
  chromeStub.runtime.connect = vi.fn(() => {
    const messageListeners = new Set<(msg: unknown) => void>();
    const port: FakePort = {
      name: "offscreen-chat",
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: { addListener: (fn) => messageListeners.add(fn) },
      onDisconnect: { addListener: () => {} }
    };
    queueMicrotask(() => messageListeners.forEach((fn) => fn({ __offscreenAck: true })));
    ports.push(port);
    return port;
  });
  chromeStub.storage.local = createMemoryStorageArea();
  chromeStub.storage.sync.set = vi.fn(async () => {});
  chromeStub.storage.onChanged.addListener = vi.fn();
  chromeStub.storage.onChanged.removeListener = vi.fn();
}

function seedNoSubtitleClip(
  reason: "asr-disabled" | "youtube-no-subtitles" | "asr-siliconflow-paid-blocked" = "asr-disabled"
): void {
  state.clip.site = reason === "youtube-no-subtitles" ? "youtube" : "bilibili";
  state.clip.title = "无字幕测试视频";
  state.clip.bvid = "BV1test000000";
  state.clip.cid = "101";
  state.clip.aid = "7100";
  state.clip.fetchRunId = 7;
  state.clip.subtitleFetchState = "empty";
  state.clip.noSubtitleReason = reason;
  state.clip.subtitleBody = [];
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function completeAsrWithSubtitles(content = "语音转写完成的完整字幕"): void {
  state.clip.subtitleFetchState = "ready";
  state.clip.noSubtitleReason = null;
  state.clip.subtitleBody = [{ from: 0, to: 12, content }];
  statusBus.publishSubtitleStatusPhase("subtitle-ready");
  statusBus.publishSubtitleStatusPhase("asr-done");
}

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(READER_MODE_URL);
  document.body.innerHTML = "";
  ports.length = 0;
  asrProviders = [];
  runtimeSettings = { asrAutoFallback: "manual", asrSiliconFlowPaidConfirmed: false };
  saveSettingsCalls = [];
  asrFallbackMock.loadAsrTrack.mockReset();
  asrFallbackMock.loadAsrTrack.mockResolvedValue("done");
  asrFallbackMock.maybeRunAsrFallback.mockReset();
  asrFallbackMock.maybeRunAsrFallback.mockResolvedValue("skip");
  asrFallbackMock.hasActiveAsrTranscribe.mockReset();
  asrFallbackMock.hasActiveAsrTranscribe.mockReturnValue(false);
  asrFallbackMock.awaitActiveAsrTranscribe.mockReset();
  asrFallbackMock.awaitActiveAsrTranscribe.mockResolvedValue(undefined);

  state = (await import("@biliscript/reader/state/page-state")).state as TestState;
  state.settings.asrAutoFallback = "manual";
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  readerBus = await import("../../apps/extension/src/reader/event-bus.js");
  contentEventBus = (await import("../../apps/extension/src/shared/content-event-bus.js")).contentEventBus;

  uiRenderer.ensureUiReady({ forceRecreate: true });
  mountPlayerChain();
  stubChromeHost();
  statusBus.publishSubtitleStatusPhase("idle");
});

afterEach(() => {
  dismissConfirmDialog();
  vi.restoreAllMocks();
});

describe("AI 对话页手动语音转写与一键总结自动续发（#156）", () => {
  it("关闭自动语音转写打开无字幕视频：输入框上方提示条显示「使用语音转写」并可启动转写切为进行中态", async () => {
    seedNoSubtitleClip("asr-disabled");
    asrFallbackMock.loadAsrTrack.mockImplementation(async () => {
      statusBus.publishSubtitleStatusPhase("asr-transcribing");
      return "done";
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const inputCard = document.querySelector<HTMLElement>(".chat-input-card")!;
    const manualBtn = inputCard.querySelector<HTMLButtonElement>(
      '.chat-context-notice button[data-chat-notice-action="manual-asr"]'
    );
    expect(manualBtn).not.toBeNull();
    expect(manualBtn?.textContent).toBe("使用语音转写");

    manualBtn!.click();

    await vi.waitFor(() => expect(asrFallbackMock.loadAsrTrack).toHaveBeenCalledTimes(1));
    expect(asrFallbackMock.loadAsrTrack).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 7,
        allowTranscribe: true
      })
    );
    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    expect(asrNotice.hidden).toBe(false);
    expect(asrNotice.textContent).toBe("当前视频无字幕，正在进行语音转写…");
    expect(inputCard.querySelector(".chat-context-notice")).toBeNull();
  });

  it("AI 按钮一键总结被无字幕拦截后点一次「使用语音转写」：转写中显示自动续发提示，完成后自动输出总结", async () => {
    seedNoSubtitleClip("asr-disabled");
    let finishTranscribe!: () => void;
    asrFallbackMock.loadAsrTrack.mockImplementation(async () => {
      statusBus.publishSubtitleStatusPhase("asr-transcribing");
      await new Promise<void>((resolve) => {
        finishTranscribe = resolve;
      });
      completeAsrWithSubtitles("转写后的核心内容");
      return "done";
    });

    const chat = await lazyChat.ensureReaderChatTab();
    const prompt = "整理这期视频的内容，输出结构化总结。";
    const accepted = await chat.runQuickActionPrompt(prompt);

    expect(accepted).toBe(false);
    expect(ports).toHaveLength(0);

    const inputCard = document.querySelector<HTMLElement>(".chat-input-card")!;
    const manualBtn = inputCard.querySelector<HTMLButtonElement>(
      '.chat-context-notice button[data-chat-notice-action="manual-asr"]'
    )!;
    expect(manualBtn).not.toBeNull();

    manualBtn.click();

    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    await vi.waitFor(() => expect(asrNotice.hidden).toBe(false));
    expect(asrNotice.textContent).toBe("当前视频无字幕，正在进行语音转写，完成后自动开始总结…");
    expect(ports).toHaveLength(0);

    finishTranscribe();

    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe(prompt);
    expect(asrNotice.hidden).toBe(true);
  });

  it("一键总结被拦截后在其他页签手动触发转写：转写完成字幕就绪后仍自动续发刚才的一键总结", async () => {
    seedNoSubtitleClip("asr-disabled");
    const chat = await lazyChat.ensureReaderChatTab();
    const prompt = "总结一下核心论点";

    await expect(chat.runQuickActionPrompt(prompt)).resolves.toBe(false);
    expect(ports).toHaveLength(0);

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    expect(asrNotice.hidden).toBe(false);
    expect(asrNotice.textContent).toBe("当前视频无字幕，正在进行语音转写，完成后自动开始总结…");

    completeAsrWithSubtitles("其他页签转写完成的字幕");

    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe(prompt);
  });

  it("转写等待期间切换视频：自动清理挂起的一键总结，后续字幕就绪不会误发到新视频", async () => {
    seedNoSubtitleClip("asr-disabled");
    const chat = await lazyChat.ensureReaderChatTab();

    await expect(chat.runQuickActionPrompt("旧视频一键总结")).resolves.toBe(false);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    setLocationUrl("https://www.bilibili.com/video/BV1newvideo999/");
    state.clip.bvid = "BV1newvideo999";
    state.clip.cid = "202";
    contentEventBus.emit("host:url-change", { url: location.href });

    completeAsrWithSubtitles("新视频或迟到的字幕");
    await flushMicrotasks();

    expect(ports).toHaveLength(0);
  });

  it("转写等待期间关闭对话面板：自动清理挂起的一键总结，转写完成后不再误触发", async () => {
    seedNoSubtitleClip("asr-disabled");
    const chat = await lazyChat.ensureReaderChatTab();

    await expect(chat.runQuickActionPrompt("待续发总结")).resolves.toBe(false);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    chat.closeChatSession();
    completeAsrWithSubtitles("面板关闭后才完成的转写");
    await flushMicrotasks();

    expect(ports).toHaveLength(0);
  });

  it("转写等待期间用户主动发送其他消息：仅发送用户新消息，原先挂起的一键总结不再触发", async () => {
    seedNoSubtitleClip("asr-disabled");
    const chat = await lazyChat.ensureReaderChatTab();

    await expect(chat.runQuickActionPrompt("挂起的一键总结")).resolves.toBe(false);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
    input.value = "我自己想问的新问题";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    sendBtn.click();

    const waitCard = document.querySelector<HTMLElement>(".chat-subtitle-wait")!;
    await vi.waitFor(() => expect(waitCard.hidden).toBe(false));

    completeAsrWithSubtitles("转写完成的字幕");

    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    await flushMicrotasks();
    expect(ports).toHaveLength(1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("我自己想问的新问题");
  });

  it("点击「使用语音转写」时未配置 ASR 平台：引导打开语音转写设置页且不进入转写态", async () => {
    seedNoSubtitleClip("asr-disabled");
    asrFallbackMock.loadAsrTrack.mockResolvedValue("skip");
    const uiCommands: Array<{ name: string; payload?: unknown }> = [];
    readerBus.subscribeUiCommand((name, payload) => {
      uiCommands.push({ name, payload });
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const manualBtn = document.querySelector<HTMLButtonElement>(
      '.chat-input-card .chat-context-notice button[data-chat-notice-action="manual-asr"]'
    )!;
    manualBtn.click();

    await vi.waitFor(() =>
      expect(uiCommands).toContainEqual({ name: "open-settings", payload: { target: "asr" } })
    );
    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    expect(asrNotice.hidden).toBe(true);
  });

  it("硅基流动按量计费模型拦截：点「使用语音转写」先弹计费确认，取消中止、确认后启动转写并自动续发", async () => {
    vi.spyOn(Date, "now").mockReturnValue(SILICONFLOW_BILLING_CUTOFF_MS + 60_000);
    asrProviders = [SILICONFLOW_V32];
    runtimeSettings = {
      asrAutoFallback: true,
      activeAsrProviderId: SILICONFLOW_V32.id,
      asrSiliconFlowPaidConfirmed: false
    };
    seedNoSubtitleClip("asr-siliconflow-paid-blocked");
    asrFallbackMock.loadAsrTrack.mockImplementation(async () => {
      statusBus.publishSubtitleStatusPhase("asr-transcribing");
      completeAsrWithSubtitles("确认计费后转写完成的字幕");
      return "done";
    });

    const chat = await lazyChat.ensureReaderChatTab();
    const prompt = "硅基流动确认后的总结";
    await expect(chat.runQuickActionPrompt(prompt)).resolves.toBe(false);

    const inputCard = document.querySelector<HTMLElement>(".chat-input-card")!;
    const manualBtn = inputCard.querySelector<HTMLButtonElement>(
      '.chat-context-notice button[data-chat-notice-action="manual-asr"]'
    )!;
    const settingsLink = inputCard.querySelector<HTMLAnchorElement>(
      '.chat-context-notice a[data-chat-notice-action="open-settings"]'
    )!;
    expect(manualBtn.classList.contains("is-primary")).toBe(false);
    expect(settingsLink.textContent).toBe("切换免费平台");

    manualBtn.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm-dialog-message")).not.toBeNull());
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain(
      SILICONFLOW_BILLING_PRICE_LABEL
    );

    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm-dialog-message")).toBeNull());
    await flushMicrotasks();
    expect(asrFallbackMock.loadAsrTrack).not.toHaveBeenCalled();
    expect(saveSettingsCalls).toHaveLength(0);
    expect(ports).toHaveLength(0);

    manualBtn.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm-dialog-confirm")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();

    await vi.waitFor(() => expect(asrFallbackMock.loadAsrTrack).toHaveBeenCalledTimes(1));
    expect(saveSettingsCalls).toEqual([{ asrSiliconFlowPaidConfirmed: true }]);
    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe(prompt);
  });

  it("按需自动（on-demand）策略：打开对话页不自动转写，点播放器 AI 一键总结自动触发转写并续发", async () => {
    runtimeSettings = { asrAutoFallback: "on-demand", asrSiliconFlowPaidConfirmed: false };
    state.settings.asrAutoFallback = "on-demand";
    seedNoSubtitleClip("asr-disabled");

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    expect(asrFallbackMock.maybeRunAsrFallback).not.toHaveBeenCalled();
    expect(document.querySelector(".chat-context-notice")?.textContent).toContain("发送消息时将自动转写");

    let finishQuickAsr!: () => void;
    asrFallbackMock.maybeRunAsrFallback.mockImplementationOnce(async () => {
      statusBus.publishSubtitleStatusPhase("asr-transcribing");
      await new Promise<void>((resolve) => {
        finishQuickAsr = resolve;
      });
      completeAsrWithSubtitles("按需一键总结字幕");
      return "done";
    });

    const quickPromise = chat.runQuickActionPrompt("一键总结按需转写");
    await vi.waitFor(() => expect(asrFallbackMock.maybeRunAsrFallback).toHaveBeenCalledTimes(1));
    expect(ports).toHaveLength(0);

    finishQuickAsr();
    await expect(quickPromise).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("一键总结按需转写");
  });

  it("按需自动（on-demand）策略：对话页主动发送消息自动触发转写并续发原消息", async () => {
    runtimeSettings = { asrAutoFallback: "on-demand", asrSiliconFlowPaidConfirmed: false };
    state.settings.asrAutoFallback = "on-demand";
    seedNoSubtitleClip("asr-disabled");

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    asrFallbackMock.maybeRunAsrFallback.mockImplementationOnce(async () => {
      statusBus.publishSubtitleStatusPhase("asr-transcribing");
      completeAsrWithSubtitles("按需对话发消息字幕");
      return "done";
    });

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
    input.value = "按需转写后请回答我的问题";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    sendBtn.click();

    await vi.waitFor(() => expect(asrFallbackMock.maybeRunAsrFallback).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      expect(ports).toHaveLength(1);
      expect(ports[0].postMessage).toHaveBeenCalledTimes(1);
    });
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("按需转写后请回答我的问题");
  });

  it("从不自动（manual）策略：一键总结与发消息均不触发按需转写，等待显式手动点击", async () => {
    runtimeSettings = { asrAutoFallback: "manual", asrSiliconFlowPaidConfirmed: false };
    state.settings.asrAutoFallback = "manual";
    seedNoSubtitleClip("asr-disabled");

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    await expect(chat.runQuickActionPrompt("手动模式一键总结")).resolves.toBe(false);
    expect(asrFallbackMock.maybeRunAsrFallback).not.toHaveBeenCalled();
    expect(ports).toHaveLength(0);

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
    input.value = "手动模式提问";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    sendBtn.click();

    await vi.waitFor(() => {
      expect(document.querySelector(".chat-context-notice")?.textContent).toContain("自动转写未开启");
    });
    expect(asrFallbackMock.maybeRunAsrFallback).not.toHaveBeenCalled();
    expect(ports).toHaveLength(0);
  });
});
