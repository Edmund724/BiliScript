import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import chatCases from "../fixtures/cross-platform/chat.json";
import { installSettingsPanelBus, type BusMessage } from "../helpers/settings-panel-bus.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { flushMicrotasks, resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";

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

function defaultModelSelect(host: HTMLElement): HTMLSelectElement {
  return host.querySelector<HTMLSelectElement>("#aiDefaultModel")!;
}

function subtitleModelSelect(host: HTMLElement): HTMLSelectElement {
  return host.querySelector<HTMLSelectElement>("#subtitleTranslateModel")!;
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

describe("设置面板独立模型选择器（无默认按钮/提示）", () => {
  it("AI 行不渲染「设为默认」与行内模型副行，两个下拉框各自独立水合且不含默认提示", async () => {
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      defaultModel: "p1",
      defaultAiModel: "deepseek-reasoner",
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-reasoner`);
    });

    expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    expect(Array.from(defaultModelSelect(host).options).some((opt) => opt.value === "")).toBe(false);
    expect(Array.from(subtitleModelSelect(host).options).some((opt) => opt.value === "")).toBe(false);
    expect(host.querySelector(".ai-provider-default-btn")).toBeNull();
    expect(host.querySelector(".ai-provider-row .provider-row-model")).toBeNull();
    expect(host.querySelector(".ai-provider-row .provider-row-badge")).toBeNull();
    expect(host.querySelector("#aiActiveDefaultSummary")).toBeNull();
    expect(host.querySelector("#aiChatSelectionSummary")).toBeNull();
    expect(host.querySelector("#subtitleTranslateFollowHint")).toBeNull();
  });

  it("未知模型显示全局偏好，不勾选生效档位，仍可改回默认", async () => {
    const { defaultProvider, preference } = chatCases;
    aiProvidersReply = { ok: true, providers: [{ ...defaultProvider, enabled: true, presetId: "custom" }] };
    settingsReply = { defaultModel: defaultProvider.id, defaultAiModel: defaultProvider.model, aiThinkingLevel: preference.level };
    installBus();
    const host = await mountPanel();
    const select = host.querySelector<HTMLSelectElement>("#aiThinkingLevel")!;
    const shell = select.closest(".custom-select-wrapper")!;
    await waitForFast(() => expect(shell.querySelector(".custom-select-value")?.textContent).toBe(preference.label));
    expect(shell.querySelector('[aria-selected="true"]')).toBeNull();
    expect(Array.from(select.options, option => option.value)).toEqual(["default"]);
    select.value = "default";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(shell.querySelector(".custom-select-value")?.textContent).toBe("默认"));
  });

  it("全局思考强度随默认模型更新，保存时不改聊天覆盖值", async () => {
    aiProvidersReply = { ok: true, providers: [
      { id: "p1", presetId: "deepseek", enabled: true, models: ["deepseek-v4-pro"] },
      { id: "p2", presetId: "qwen", enabled: true, models: ["qwen3.8-max"] }
    ] };
    settingsReply = { defaultModel: "p1", defaultAiModel: "deepseek-v4-pro", aiThinkingLevel: "high", chatThinkingLevel: "off" };
    const sent: unknown[] = [];
    saveSettingsHook = msg => {
      sent.push(msg.settings);
      return { ok: true };
    };
    installBus();
    const host = await mountPanel();
    const select = host.querySelector<HTMLSelectElement>("#aiThinkingLevel")!;
    await waitForFast(() => expect(select.value).toBe("high"));
    expect(Array.from(select.options, row => row.textContent)).toEqual(["默认", "关闭", "轻度", "高", "Max"]);
    const model = defaultModelSelect(host);
    model.value = `p2${String.fromCharCode(1)}qwen3.8-max`;
    model.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(select.value).toBe("medium"));
    expect(host.querySelector("#aiThinkingHint")?.textContent).toBe("当前模型不支持「高」，已使用「中」");
    select.value = "xhigh";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(sent).toContainEqual({ aiThinkingLevel: "xhigh" }));
    expect(host.querySelector<HTMLElement>("#aiThinkingHint")?.hidden).toBe(true);
  });

  it("两个下拉框各自独立持久化，互不改写对方设置", async () => {
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      defaultModel: "p1",
      defaultAiModel: "deepseek-chat",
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
      expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    });

    const overviewSelect = defaultModelSelect(host);
    overviewSelect.value = `p2${String.fromCharCode(1)}Qwen3-8B`;
    overviewSelect.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.settings).toEqual({ defaultModel: "p2", defaultAiModel: "Qwen3-8B" });
    expect(subtitleModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);

    const subSelect = subtitleModelSelect(host);
    subSelect.value = `p1${String.fromCharCode(1)}deepseek-reasoner`;
    subSelect.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]?.settings).toEqual({
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-reasoner"
    });
    expect(overviewSelect.value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
  });

  it("无自定义平台时通用模型下拉禁用并显示「暂无可用模型」，字幕翻译仍默认启用 Index-Translate", async () => {
    aiProvidersReply = { ok: true, providers: [] };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(defaultModelSelect(host).disabled).toBe(true);
    });
    expect(defaultModelSelect(host).options[0]?.textContent).toBe("暂无可用模型");
    expect(host.querySelector<HTMLSelectElement>("#subtitleTranslateSource")!.value).toBe("bilibili-index-translate");
    expect(subtitleModelSelect(host).disabled).toBe(false);
    expect(Array.from(subtitleModelSelect(host).options).map((o) => o.textContent)).toEqual([
      "Index-Translate-35B-A3B",
      "Index-Translate-9B",
      "Index-Translate-2B"
    ]);
    expect(subtitleModelSelect(host).value).toBe(`bilibili-index-translate${String.fromCharCode(1)}Index-Translate-35B-A3B`);
  });

  it("对话选中变化（local）不影响设置页两个下拉框", async () => {
    const listeners = captureOnChangedListeners();
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      defaultModel: "p1",
      defaultAiModel: "deepseek-chat",
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    await chrome.storage.local.set({ [SELECTED_KEY]: `p1${String.fromCharCode(1)}deepseek-reasoner` });
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    });

    fireChanged(listeners, SELECTED_KEY);
    await flushMicrotasks();
    expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
  });

  it("storage.onChanged：他端改动 defaultAiModel / subtitleTranslateModel / aiProviders 驱动下拉刷新", async () => {
    const listeners = captureOnChangedListeners();
    aiProvidersReply = { ok: true, providers: TWO_PROVIDERS };
    settingsReply = {
      defaultModel: "p1",
      defaultAiModel: "deepseek-chat",
      subtitleTranslateProviderId: "p1",
      subtitleTranslateModel: "deepseek-chat"
    };
    installBus();
    const host = await mountPanel();

    await waitForFast(() => {
      expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-chat`);
    });

    settingsReply = {
      ...settingsReply,
      defaultAiModel: "deepseek-reasoner",
      subtitleTranslateProviderId: "p2",
      subtitleTranslateModel: "Qwen3-8B"
    };
    fireChanged(listeners, "defaultAiModel");

    await waitForFast(() => {
      expect(defaultModelSelect(host).value).toBe(`p1${String.fromCharCode(1)}deepseek-reasoner`);
      expect(subtitleModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    });

    aiProvidersReply = { ok: true, providers: [TWO_PROVIDERS[1]] };
    fireChanged(listeners, "aiProviders");

    await waitForFast(() => {
      expect(defaultModelSelect(host).value).toBe(`p2${String.fromCharCode(1)}Qwen3-8B`);
    });
  });

  it("模型下拉触发器与选项显示「平台名·模型名」，聚合平台剥离 org 前缀且落盘与摘要无重复前缀", async () => {
    aiProvidersReply = {
      ok: true,
      providers: [
        { id: "p-ms", name: "ModelScope", enabled: true, hasSavedKey: true, models: ["deepseek-ai/DeepSeek-V4.1-Flash-1017"] },
        { id: "p-gm", name: "Gemini", enabled: true, hasSavedKey: true, models: ["gemini-4-hydrogen"] },
        { id: "p-ds", name: "DeepSeek", enabled: true, hasSavedKey: true, models: ["deepseek-flash"] }
      ]
    };
    settingsReply = {
      defaultModel: "p-ms",
      defaultAiModel: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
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
      expect(defaultModelSelect(host).value).toBe(`p-ms${String.fromCharCode(1)}deepseek-ai/DeepSeek-V4.1-Flash-1017`);
    });

    const expectedLabels = [
      "ModelScope·DeepSeek-V4.1-Flash-1017",
      "Gemini·gemini-4-hydrogen",
      "DeepSeek·deepseek-flash"
    ];

    const defaultWrapper = defaultModelSelect(host).closest(".custom-select-wrapper")!;
    expect(defaultWrapper.querySelector(".custom-select-value")?.textContent).toBe("ModelScope·DeepSeek-V4.1-Flash-1017");
    expect(
      Array.from(defaultWrapper.querySelectorAll(".custom-select-option")).map((el) => el.textContent)
    ).toEqual(expectedLabels);

    const subWrapper = subtitleModelSelect(host).closest(".custom-select-wrapper")!;
    expect(subWrapper.querySelector(".custom-select-value")?.textContent).toBe("ModelScope·DeepSeek-V4.1-Flash-1017");
    expect(
      Array.from(subWrapper.querySelectorAll(".custom-select-option")).map((el) => el.textContent)
    ).toEqual(expectedLabels);

    expect(host.querySelector("#aiProvidersSummary")?.textContent).toBe("已配置");
    expect(host.querySelector("#openSubtitleSettingsBtn .biliscript-entry-summary-text")).toBeNull();

    defaultWrapper.querySelectorAll<HTMLElement>(".custom-select-option")[1]?.click();
    await waitForFast(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.settings).toEqual({ defaultModel: "p-gm", defaultAiModel: "gemini-4-hydrogen" });
    expect(defaultWrapper.querySelector(".custom-select-value")?.textContent).toBe("Gemini·gemini-4-hydrogen");
    expect(host.querySelector("#aiProvidersSummary")?.textContent).toBe("已配置");

    defaultWrapper.querySelectorAll<HTMLElement>(".custom-select-option")[0]?.click();
    await waitForFast(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]?.settings).toEqual({ defaultModel: "p-ms", defaultAiModel: "deepseek-ai/DeepSeek-V4.1-Flash-1017" });
  });
});
