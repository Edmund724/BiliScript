import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus, type BusMessage } from "../helpers/settings-panel-bus.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { flushMicrotasks, resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { clickSegmentedOption, segmentedOptions, segmentedValue } from "../helpers/settings-segmented.js";

type ProvidersReply = { ok: boolean; providers?: Record<string, unknown>[]; error?: string };

const SELECTED_KEY = "biliscript_ai_selected_provider";

let aiProvidersReply: ProvidersReply = { ok: true, providers: [] };
let settingsReply: Record<string, unknown> = {};
let saveSettingsHook: ((msg: BusMessage) => Record<string, unknown>) | null = null;

function installBus() {
  return installSettingsPanelBus<BusMessage>({
    "get-settings": () => ({ ok: true, settings: settingsReply }),
    "save-settings": (msg: BusMessage) => (saveSettingsHook ? saveSettingsHook(msg) : { ok: true }),
    "ai-providers-list": () => aiProvidersReply
  });
}

async function mountPanel(): Promise<HTMLElement> {
  document.body.innerHTML = '<div id="biliscript-reading-view"><div id="biliscript-reading-settings-host"></div></div>';
  await renderReaderSettingsPanel();
  return document.getElementById("biliscript-reading-settings-host")!;
}

function subtitleModelSelect(host: HTMLElement): HTMLSelectElement {
  return host.querySelector<HTMLSelectElement>("#subtitleTranslateModel")!;
}

function overviewSummaryModeSegmented(host: HTMLElement): HTMLElement {
  return host.querySelector<HTMLElement>("#overviewSummaryMode")!;
}

function captureOnChangedListeners(): Array<(changes: Record<string, unknown>, areaName: string) => void> {
  const listeners: Array<(changes: Record<string, unknown>, areaName: string) => void> = [];
  vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
    listeners.push(fn as (changes: Record<string, unknown>, areaName: string) => void);
  });
  return listeners;
}

function fireChanged(listeners: Array<(changes: Record<string, unknown>, areaName: string) => void>, key: string): void {
  for (const listener of listeners) {
    listener({ [key]: { newValue: true } }, key === SELECTED_KEY ? "local" : "sync");
  }
}

const TWO_PROVIDERS = [
  { id: "p1", name: "DeepSeek 官方", enabled: true, hasSavedKey: true, models: ["deepseek-chat", "deepseek-reasoner"] },
  { id: "p2", name: "硅基流动", enabled: true, hasSavedKey: true, models: ["Qwen3-8B"] }
];

beforeEach(() => {
  resetSettingsPanelState();
  aiProvidersReply = { ok: true, providers: [] };
  settingsReply = {};
  saveSettingsHook = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("设置面板概览与模型选择器", () => {
  it("推荐问题默认开启，关闭只保存推荐偏好", async () => {
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();
    const toggle = host.querySelector<HTMLInputElement>("#autoGenerateQuestions")!;
    expect(toggle.checked).toBe(true);
    toggle.click();
    await waitForFast(() => expect(sent[0]?.settings).toEqual({ autoGenerateQuestions: false }));
  });

  it("默认排队，切换立即发送只保存后续消息偏好", async () => {
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();
    expect(segmentedOptions(host, "chatFollowUpMode")).toEqual([["queue", "排队"], ["steer", "立即发送"]]);
    expect(segmentedValue(host, "chatFollowUpMode")).toBe("queue");
    clickSegmentedOption(host, "chatFollowUpMode", "steer");
    await waitForFast(() => expect(sent[0]?.settings).toEqual({ chatFollowUpMode: "steer" }));
    expect(segmentedValue(host, "chatFollowUpMode")).toBe("steer");
  });

  it("发送消息默认选中 Enter，切换 Ctrl+Enter 保存布尔偏好", async () => {
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();
    expect(segmentedOptions(host, "chatSendOnEnter")).toEqual([["true", "Enter"], ["false", "Ctrl+Enter"]]);
    expect(segmentedValue(host, "chatSendOnEnter")).toBe("true");
    clickSegmentedOption(host, "chatSendOnEnter", "false");
    await waitForFast(() => expect(sent[0]?.settings).toEqual({ chatSendOnEnter: false }));
    expect(segmentedValue(host, "chatSendOnEnter")).toBe("false");
  });

  it("概览设置卡片渲染总结默认快速/深入与说明，且不再渲染概览模型与全局思考强度", async () => {
    settingsReply = { overviewSummaryMode: "deep" };
    installBus();
    const host = await mountPanel();

    const segmented = overviewSummaryModeSegmented(host);
    expect(segmentedOptions(host, "overviewSummaryMode")).toEqual([
      ["fast", "快速"],
      ["deep", "深入"]
    ]);
    await waitForFast(() => expect(segmentedValue(host, "overviewSummaryMode")).toBe("deep"));
    expect(segmented.closest("[data-setting-key]")?.getAttribute("data-setting-key")).toBe("overview.summaryMode");
    expect(segmented.closest(".biliscript-set-card")?.querySelector("p.biliscript-set-hint")?.textContent).toBe(
      "深入的档位跟随对话"
    );
    expect(host.querySelector("#aiDefaultModel")).toBeNull();
    expect(host.querySelector("#aiThinkingLevel")).toBeNull();
    expect(host.querySelector("#aiThinkingHint")).toBeNull();
    expect(host.querySelector('[data-setting-key="ai.defaultModel"]')).toBeNull();
    expect(host.querySelector('[data-setting-key="ai.thinkingLevel"]')).toBeNull();
  });

  it("切换总结默认写入 overviewSummaryMode，不改其他模型或字幕翻译设置", async () => {
    settingsReply = { overviewSummaryMode: "fast", subtitleTranslateProviderId: "p1", subtitleTranslateModel: "deepseek-chat" };
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      settingsReply = { ...settingsReply, ...(msg.settings as Record<string, unknown>) };
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();
    await waitForFast(() => expect(segmentedValue(host, "overviewSummaryMode")).toBe("fast"));

    clickSegmentedOption(host, "overviewSummaryMode", "deep");

    await waitForFast(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.settings).toEqual({ overviewSummaryMode: "deep" });
  });

  it("字幕翻译模型下拉框独立水合，不含默认提示", async () => {
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    });

    expect(Array.from(subtitleModelSelect(host).options).some((opt) => opt.value === "")).toBe(false);
    expect(host.querySelector(".ai-provider-default-btn")).toBeNull();
    expect(host.querySelector(".ai-provider-row .provider-row-model")).toBeNull();
    expect(host.querySelector(".ai-provider-row .provider-row-badge")).toBeNull();
    expect(host.querySelector("#aiActiveDefaultSummary")).toBeNull();
    expect(host.querySelector("#aiChatSelectionSummary")).toBeNull();
    expect(host.querySelector("#subtitleTranslateFollowHint")).toBeNull();
  });

  it("字幕翻译模型下拉框持久化 subtitleTranslate*，不改写其他设置", async () => {
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-chat"
    };
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      settingsReply = { ...settingsReply, ...(msg.settings as Record<string, unknown>) };
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    });

    const select = subtitleModelSelect(host);
    select.value = `p1${String.fromCharCode(1)}deepseek-reasoner`;
    select.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.settings).toEqual({
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-reasoner"
    });
  });

  it("无自定义平台时字幕翻译仍默认启用 Index-Translate", async () => {
    aiProvidersReply = { ok: true, providers: [] };
    installBus();
    const host = await mountPanel();

    expect(host.querySelector<HTMLSelectElement>("#subtitleTranslateSource")!.value).toBe("bilibili-index-translate");
    expect(subtitleModelSelect(host).disabled).toBe(false);
    expect(Array.from(subtitleModelSelect(host).options).map((o) => o.textContent)).toEqual([
      "Index-Translate-35B-A3B",
      "Index-Translate-9B",
      "Index-Translate-2B"
    ]);
    expect(subtitleModelSelect(host).value).toBe(`bilibili-index-translate${String.fromCharCode(1)}Index-Translate-35B-A3B`);
  });

  it("对话选中变化（local）不影响字幕翻译下拉框", async () => {
    const listeners = captureOnChangedListeners();
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    await chrome.storage.local.set({ [SELECTED_KEY]: `p1${String.fromCharCode(1)}deepseek-reasoner` });
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    });

    fireChanged(listeners, SELECTED_KEY);
    await flushMicrotasks();
    expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
  });

  it("storage.onChanged：subtitleTranslateModel 与 aiProviders 变化驱动字幕翻译下拉刷新", async () => {
    const listeners = captureOnChangedListeners();
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-chat"
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    });

    settingsReply = {
      ...settingsReply,
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    fireChanged(listeners, "subtitleTranslateModel");

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    });

    aiProvidersReply = { ok: true, providers: [TWO_PROVIDERS[0]] };
    settingsReply = {
      ...settingsReply,
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-reasoner"
    };
    fireChanged(listeners, "aiProviders");

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-reasoner`);
    });
  });

  it("字幕翻译模型下拉触发器与选项显示「平台名/模型名」，聚合平台剥离 org 前缀且落盘无重复前缀", async () => {
    aiProvidersReply = {
      ok: true,
      providers: [
        { id: "p-ms", name: "ModelScope", enabled: true, hasSavedKey: true, models: ["deepseek-ai/DeepSeek-V4.1-Flash-1017"] },
        { id: "p-gm", name: "Gemini", enabled: true, hasSavedKey: true, models: ["gemini-4-hydrogen"] },
        { id: "p-ds", name: "DeepSeek", enabled: true, hasSavedKey: true, models: ["deepseek-flash"] }
      ]
    };
    settingsReply = {
      subtitleTranslateProviderId: "p-ms",
      subtitleTranslateModel: "deepseek-ai/DeepSeek-V4.1-Flash-1017"
    };
    const sent: BusMessage[] = [];
    saveSettingsHook = (msg) => {
      sent.push(msg);
      settingsReply = { ...settingsReply, ...(msg.settings as Record<string, unknown>) };
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(subtitleModelSelect(host).value).toBe(`p-ms${String.fromCharCode(1)}deepseek-ai/DeepSeek-V4.1-Flash-1017`);
    });

    const expectedLabels = [
      "ModelScope/DeepSeek-V4.1-Flash-1017",
      "Gemini/gemini-4-hydrogen",
      "DeepSeek/deepseek-flash"
    ];

    const subWrapper = subtitleModelSelect(host).closest(".custom-select-wrapper")!;
    expect(subWrapper.querySelector(".custom-select-value")?.textContent).toBe("ModelScope/DeepSeek-V4.1-Flash-1017");
    expect(
      Array.from(subWrapper.querySelectorAll(".custom-select-option")).map((el) => el.textContent)
    ).toEqual(expectedLabels);

    expect(host.querySelector("#aiProvidersSummary")?.textContent).toBe("已配置");
    expect(host.querySelector("#openSubtitleSettingsBtn .biliscript-entry-summary-text")).toBeNull();

    subWrapper.querySelectorAll<HTMLElement>(".custom-select-option")[1]?.click();
    await waitForFast(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.settings).toEqual({
      subtitleTranslateProviderId: "p-gm",
      subtitleTranslateModel: "gemini-4-hydrogen"
    });
    expect(subWrapper.querySelector(".custom-select-value")?.textContent).toBe("Gemini/gemini-4-hydrogen");

    subWrapper.querySelectorAll<HTMLElement>(".custom-select-option")[0]?.click();
    await waitForFast(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]?.settings).toEqual({
      subtitleTranslateProviderId: "p-ms",
      subtitleTranslateModel: "deepseek-ai/DeepSeek-V4.1-Flash-1017"
    });
  });
});
