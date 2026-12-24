import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../../apps/extension/src/chat/slash-skills.js";
import { state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { resetActiveReaderHost, setActiveReaderHost } from "@biliscript/reader/shared/active-host";
import { collectElements, setStatus } from "../../apps/extension/src/ui/settings/elements.js";
import * as siteModule from "@biliscript/reader/shared/site";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";
import { clickSegmentedOption } from "../helpers/settings-segmented.js";
import {
  disposeReaderSettingsPanel,
  openAgentAddressSettings,
  openAgentSettings,
  openAppearanceSettings,
  openLiveSettings,
  openNoteExportSettings,
  openReaderAsrSetup,
  openSettingsSection,
  openShortcutsSettings,
  openTtsSettings,
  renderReaderSettingsPanel
} from "../../apps/extension/src/ui/settings-panel.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";

beforeEach(() => {
  resetSettingsPanelState();
});

async function mountPanel(overrides: Record<string, BusResponder> = {}): Promise<HTMLElement> {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </section>
    </div>
  `;
  installSettingsPanelBus(overrides);
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  expect(host.dataset.biliscriptSettingsRendered).toBe("1");
  return host;
}

const ROOT_SUBPAGE_CASES = [
  { entryId: "openAiProvidersBtn", subpageId: "biliscriptSettingsSubpageAiProviders", title: "AI 模型平台" },
  { entryId: "openSubtitleRecognitionBtn", subpageId: "biliscriptSettingsSubpageSubtitleRecognition", title: "字幕识别" },
  { entryId: "openLiveSettingsBtn", subpageId: "biliscriptSettingsSubpageLive", title: "实时伴看" },
  { entryId: "openAppearanceBtn", subpageId: "biliscriptSettingsSubpageAppearance", title: "外观、朗读与播放器" },
  { entryId: "openAiPromptBtn", subpageId: "biliscriptSettingsSubpageAiPrompt", title: "概览、对话与快捷指令" },
  { entryId: "openSubtitleSettingsBtn", subpageId: "biliscriptSettingsSubpageSubtitle", title: "字幕翻译与导出" },
  { entryId: "openNotesSettingsBtn", subpageId: "biliscriptSettingsSubpageNotes", title: "视频笔记" },
  { entryId: "openSystemHubBtn", subpageId: "biliscriptSettingsSubpageSystemHub", title: "快捷键、数据与外部连接" },
  { entryId: "openAboutSettingsBtn", subpageId: "biliscriptSettingsSubpageAbout", title: "关于" }
] as const;

describe("设置抽屉全实名 3 卡总览与多层子页导航", () => {
  it("同一宿主销毁后重开，设置页导航仍能进入与返回", async () => {
    const host = await mountPanel();
    disposeReaderSettingsPanel();
    await renderReaderSettingsPanel();
    host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAbout")!.hidden).toBe(false);
    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!.hidden).toBe(false);
  });

  it("首次渲染默认停在设置总览，3 张卡片共 11 行全实名入口（9 子页 + 凭据迁移和新手引导），无「进阶/高级」黑盒词", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const resetBtn = host.querySelector<HTMLButtonElement>("#biliscriptSettingsResetBtn")!;

    expect(title.textContent?.trim()).toBe("设置");
    expect(rootView.hidden).toBe(false);
    const cards = Array.from(rootView.querySelectorAll<HTMLElement>("[data-settings-root-card]"));
    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.querySelector(".biliscript-set-h")?.textContent?.trim())).toEqual([
      "模型与扩展服务",
      "内容与阅读体验",
      "系统与外部协同"
    ]);
    expect(rootView.querySelectorAll(".biliscript-entry-row")).toHaveLength(9);
    const rootRows = Array.from(rootView.querySelectorAll<HTMLElement>(".biliscript-root-entry-row"));
    expect(rootRows).toHaveLength(11);
    expect(rootRows.every((row) => row.querySelector(".biliscript-entry-icon svg") !== null)).toBe(true);
    expect(rootRows.every((row) => (row.querySelector(".biliscript-entry-subtitle")?.textContent?.trim().length ?? 0) > 0)).toBe(true);
    const allRootLabels = rootRows.map((row) => row.querySelector(".biliscript-set-label")?.textContent?.trim());
    expect(allRootLabels).toEqual([
      "AI 模型平台",
      "字幕识别",
      "实时伴看",
      "外观、朗读与播放器",
      "概览、对话与快捷指令",
      "字幕翻译与导出",
      "视频笔记",
      "快捷键、数据与外部连接",
      "凭据迁移",
      "新手引导 / 快速上手",
      "关于"
    ]);
    expect(rootView.querySelectorAll(".biliscript-entry-summary-text")).toHaveLength(4);
    expect(rootView.textContent).not.toMatch(/高级|进阶/);
    expect(resetBtn.hidden).toBe(false);
    expect(host.querySelector("#agentBridgeAddressView")?.hasAttribute("hidden")).toBe(true);

    for (const item of ROOT_SUBPAGE_CASES) {
      const subpage = host.querySelector<HTMLElement>(`#${item.subpageId}`);
      expect(subpage, `${item.subpageId} 应存在`).not.toBeNull();
      expect(subpage!.hidden, `${item.subpageId} 默认应隐藏`).toBe(true);
    }
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")?.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")?.hidden).toBe(true);
  });

  it("点击全部总览入口逐一进入对应子页，返回总览后恢复滚动与来源入口焦点", async () => {
    const host = await mountPanel();
    const panelEl = document.getElementById("biliscript-reading-settings-panel")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;
    const resetBtn = host.querySelector<HTMLButtonElement>("#biliscriptSettingsResetBtn")!;
    const status = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;

    for (const item of ROOT_SUBPAGE_CASES) {
      panelEl.scrollTop = 72;
      const entryBtn = host.querySelector<HTMLButtonElement>(`#${item.entryId}`)!;
      entryBtn.click();

      const subpage = host.querySelector<HTMLElement>(`#${item.subpageId}`)!;
      expect(rootView.hidden).toBe(true);
      expect(subpage.hidden).toBe(false);
      expect(title.textContent?.trim()).toBe(item.title);
      expect(resetBtn.hidden).toBe(true);
      expect(status.closest(".biliscript-set-actions")).not.toBeNull();
      expect(status.dataset.floating).toBe("1");
      expect(status.hidden).toBe(true);
      expect(panelEl.scrollTop).toBe(0);

      backBtn.click();

      expect(subpage.hidden).toBe(true);
      expect(rootView.hidden).toBe(false);
      expect(title.textContent?.trim()).toBe("设置");
      expect(resetBtn.hidden).toBe(false);
      expect(panelEl.scrollTop).toBe(72);
      expect(document.activeElement).toBe(entryBtn);
    }
  });

  it("「字幕识别」单页平铺识别策略与语音转写、画面字幕，2–3 档策略直选呈现；语音合成、联网搜索、实时伴看已按归属移出", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const recognitionView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!;
    const openBtn = host.querySelector<HTMLButtonElement>("#openSubtitleRecognitionBtn")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    openBtn.click();
    expect(recognitionView.hidden).toBe(false);
    expect(rootView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("字幕识别");
    expect(recognitionView.querySelectorAll(".biliscript-settings-segmented")).toHaveLength(2);
    expect(recognitionView.querySelector("#asrAutoFallback")?.getAttribute("role")).toBe("tablist");
    expect(recognitionView.querySelector("#ocrEnabled")?.getAttribute("role")).toBe("tablist");
    expect(recognitionView.querySelector('[data-settings-section="recognition-strategy"]')?.textContent).toContain("识别策略");
    expect(recognitionView.querySelector<HTMLElement>("#subtitleRecognitionAsrSection")?.hidden).toBe(false);
    expect(recognitionView.querySelector<HTMLElement>("#ocrPreferences")?.hidden).toBe(false);
    expect(recognitionView.querySelector("#ocrModelHost .offline-ocr-model")).not.toBeNull();
    expect(recognitionView.querySelector('[data-settings-section="offline-asr-model"]')).not.toBeNull();

    const appearanceView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const ttsHost = appearanceView.querySelector<HTMLElement>("#ttsSettingsHost")!;
    expect(ttsHost.querySelector("#ttsPlatform")).not.toBeNull();
    expect(Array.from(ttsHost.querySelectorAll(".biliscript-set-h"), (el) => el.textContent?.trim()))
      .toEqual(["朗读平台", "朗读设置"]);
    expect(ttsHost.querySelector("#ttsVolume")).toBeNull();

    const aiPromptView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!;
    expect(aiPromptView.querySelector('[data-settings-section="search"] #searchProvidersList')).not.toBeNull();
    expect(aiPromptView.querySelector('[data-settings-section="search-preferences"] #allowPaidSearchProviders')).not.toBeNull();

    const liveView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;
    expect(liveView.querySelector('[data-settings-section="live"] #liveProvidersList')).not.toBeNull();
    expect(liveView.querySelector('[data-settings-section="live-audio"] #liveVoiceVolume')).not.toBeNull();

    backBtn.click();
    expect(recognitionView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(openBtn);
  });

  it("「快捷键、数据与外部连接」支持 4 层栈（总览 → 中枢 → 外部连接 → 连接地址）与快捷键三级页逐层回退并恢复焦点", async () => {
    const host = await mountPanel();
    const panelEl = document.getElementById("biliscript-reading-settings-panel")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const systemView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSystemHub")!;
    const shortcutsView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const addressView = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;
    const openSystemBtn = host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!;
    const openShortcutsBtn = host.querySelector<HTMLButtonElement>("#openShortcutsBtn")!;
    const openAgentBtn = host.querySelector<HTMLButtonElement>("#openAgentSettingsBtn")!;
    const addressBtn = host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    openSystemBtn.click();
    expect(systemView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("快捷键、数据与外部连接");
    expect(systemView.querySelector('[data-settings-section="data-storage"] .biliscript-set-h')?.textContent?.trim()).toBe(
      "聊天记录与视频缓存"
    );
    const debug = systemView.querySelector<HTMLDetailsElement>('[data-settings-section="debug"] details')!;
    expect(debug.open).toBe(false);
    debug.querySelector("summary")!.click();
    expect(debug.open).toBe(true);
    expect(debug.querySelector("#enableDebugLogs")).not.toBeNull();

    panelEl.scrollTop = 36;
    openShortcutsBtn.click();
    expect(shortcutsView.hidden).toBe(false);
    expect(systemView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("快捷键");

    backBtn.click();
    expect(shortcutsView.hidden).toBe(true);
    expect(systemView.hidden).toBe(false);
    expect(panelEl.scrollTop).toBe(36);
    expect(document.activeElement).toBe(openShortcutsBtn);

    openAgentBtn.click();
    expect(agentView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("外部 Agent 与 MCP 连接");

    addressBtn.click();
    expect(agentView.hidden).toBe(true);
    expect(addressView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("连接地址");

    backBtn.click();
    expect(addressView.hidden).toBe(true);
    expect(agentView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("外部 Agent 与 MCP 连接");
    expect(document.activeElement).toBe(addressBtn);

    backBtn.click();
    expect(agentView.hidden).toBe(true);
    expect(systemView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("快捷键、数据与外部连接");
    expect(document.activeElement).toBe(openAgentBtn);

    backBtn.click();
    expect(systemView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("设置");
    expect(document.activeElement).toBe(openSystemBtn);
  });

  it("不支持本地桥接环境隐藏外部连接入口，总览与子页标题均降级为「快捷键与数据管理」", async () => {
    const baseCaps = siteModule.getSiteCapabilities("bilibili");
    const capSpy = vi.spyOn(siteModule, "getSiteCapabilities").mockReturnValue({
      ...baseCaps,
      supportsAgentBridge: false
    });
    try {
      const host = await mountPanel();
      expect(host.querySelector<HTMLElement>("#systemHubLabel")?.textContent?.trim()).toBe("快捷键与数据管理");
      const openAgentBtn = host.querySelector<HTMLButtonElement>("#openAgentSettingsBtn")!;
      expect(openAgentBtn.hidden).toBe(true);
      expect(openAgentBtn.getAttribute("aria-hidden")).toBe("true");

      host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("快捷键与数据管理");
    } finally {
      capSpy.mockRestore();
    }
  });

  it("宿主页脚本点击凭据迁移入口不会发起打开请求", async () => {
    const openTransfer = vi.fn(() => ({ ok: true }));
    const host = await mountPanel({ "open-credential-transfer": openTransfer });
    host.querySelector<HTMLButtonElement>("#openCredentialTransferBtn")!.click();
    expect(openTransfer).not.toHaveBeenCalled();
  });

  it("点击设置总览中的「新手引导 / 快速上手」发送 open-onboarding 消息", async () => {
    const sentMessages: unknown[] = [];
    const host = await mountPanel({
      "open-onboarding": (message) => {
        sentMessages.push(message);
        return { ok: true };
      }
    });
    const btn = host.querySelector<HTMLButtonElement>("#openOnboardingBtn")!;
    expect(btn).not.toBeNull();
    expect(btn.textContent).toContain("新手引导 / 快速上手");
    btn.click();
    await waitForFast(() => {
      expect(sentMessages).toContainEqual({ type: "open-onboarding" });
    });
  });

  it("实时伴看独立成页，伴看语音与画面直接平铺展示，无折叠触发器", async () => {
    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openLiveSettingsBtn")!.click();

    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("实时伴看");
    expect(host.querySelector("#toggleLiveAudioBtn")).toBeNull();
    expect(host.querySelector("#liveAudioContainer")).toBeNull();
    expect(host.querySelector("#liveAudioSummary")).toBeNull();

    const audioSection = host.querySelector<HTMLElement>('[data-settings-section="live-audio"]')!;
    expect(audioSection).not.toBeNull();
    expect(audioSection.closest("#biliscriptSettingsSubpageLive")).not.toBeNull();
    expect(audioSection.querySelector(".biliscript-set-h")?.textContent?.trim()).toBe("伴看语音与画面");
    for (const id of ["liveVoiceVolume", "liveVoiceSpeed", "liveShareVideoAudio", "liveVoicePriority", "liveLowBandwidth"]) {
      const el = audioSection.querySelector<HTMLElement>(`#${id}`)!;
      expect(el).not.toBeNull();
      expect(el.closest("[hidden]")).toBeNull();
    }
  });

  it("播放器 AI 快捷按钮关闭时隐藏提示词输入框，开启时显示", async () => {
    const host = await mountPanel({
      "get-settings": () => ({ ok: true, settings: { enablePlayerAiQuickAction: false } })
    });
    const toggle = host.querySelector<HTMLInputElement>("#enablePlayerAiQuickAction")!;
    const prompt = host.querySelector<HTMLTextAreaElement>("#playerAiQuickPrompt")!;

    expect(toggle.checked).toBe(false);
    expect(prompt.hidden).toBe(true);

    toggle.click();
    expect(toggle.checked).toBe(true);
    expect(prompt.hidden).toBe(false);

    toggle.click();
    expect(toggle.checked).toBe(false);
    expect(prompt.hidden).toBe(true);
  });

  it("数字刊物色板下禁用输入框光晕开关但不篡改存储值，切回蓝雾玻璃恢复可用", async () => {
    const sentMessages: unknown[] = [];
    const host = await mountPanel({
      "get-settings": () => ({ ok: true, settings: { readerPalette: "editorial", chatInputGlow: true } }),
      "save-settings": (message) => {
        sentMessages.push(message);
        return { ok: true };
      }
    });

    const glow = host.querySelector<HTMLInputElement>("#chatInputGlow")!;
    const glowRow = glow.closest<HTMLElement>(".biliscript-toggle-row")!;

    expect(glow.checked).toBe(true);
    expect(glow.disabled).toBe(true);
    expect(glowRow.classList.contains("is-disabled")).toBe(true);

    clickSegmentedOption(host, "readerPalette", "flyme");

    expect(glow.disabled).toBe(false);
    expect(glowRow.classList.contains("is-disabled")).toBe(false);
    expect(glow.checked).toBe(true);
    await waitForFast(() => {
      expect(sentMessages).toContainEqual({ type: "save-settings", settings: { readerPalette: "flyme" } });
    });
  });

  it("openLiveSettings 定位到「实时伴看」并聚焦平台标题，关闭设置抽屉后自动复位回总览", async () => {
    const host = await mountPanel();
    const { closeReaderSettingsMode, openReaderSettingsMode } = await import("../../apps/extension/src/reader/settings-mode.js");
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const liveView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;

    openReaderSettingsMode();
    await openLiveSettings("live");

    expect(liveView.hidden).toBe(false);
    expect(rootView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("实时伴看");
    const heading = liveView.querySelector<HTMLElement>('[data-settings-section="live"] .biliscript-set-h')!;
    expect(heading.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(heading);

    closeReaderSettingsMode();
    expect(liveView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("设置");
  });

  it("首次渲染完成前调用 openLiveSettings 仍会切到「实时伴看」", async () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <section id="biliscript-reading-settings-panel">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </div>`;
    installSettingsPanelBus();
    await openLiveSettings("live");

    const host = document.getElementById("biliscript-reading-settings-host")!;
    await waitForFast(() => {
      expect(host.dataset.biliscriptSettingsRendered).toBe("1");
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")?.hidden).toBe(false);
    });
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("实时伴看");
  });

  it("外部深链（ASR、语音合成、快捷键、外部连接、连接地址）直达目标并沿访问栈逐层回退恢复焦点", async () => {
    const host = await mountPanel({
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: false, activeAsrProviderId: "asr-1" } }),
      "asr-providers-list": () => ({
        ok: true,
        providers: [
          {
            id: "asr-1",
            presetId: "bailian-paraformer",
            name: "阿里云百炼",
            type: "dashscope-paraformer",
            baseUrl: "https://dashscope.aliyuncs.com/api/v1",
            model: "paraformer-v2",
            enabled: true,
            hasSavedKey: true
          }
        ]
      })
    });
    const { openReaderSettingsMode, stepBackReaderSettings } = await import("../../apps/extension/src/reader/settings-mode.js");
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const recognitionView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!;
    const asrSection = host.querySelector<HTMLElement>("#subtitleRecognitionAsrSection")!;
    const appearanceView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const ttsHost = host.querySelector<HTMLElement>("#ttsSettingsHost")!;
    const systemHub = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSystemHub")!;
    const shortcutsView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const addressView = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;

    await openReaderAsrSetup();
    expect(recognitionView.hidden).toBe(false);
    expect(asrSection.hidden).toBe(false);
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openSubtitleRecognitionBtn"));

    openReaderSettingsMode();
    await openTtsSettings();
    expect(appearanceView.hidden).toBe(false);
    expect(ttsHost.hidden).toBe(false);
    expect(ttsHost.querySelector("#ttsPlatform")).not.toBeNull();
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openAppearanceBtn"));

    openReaderSettingsMode();
    await openShortcutsSettings();
    expect(shortcutsView.hidden).toBe(false);
    stepBackReaderSettings();
    expect(systemHub.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openShortcutsBtn"));
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openSystemHubBtn"));

    await openAgentAddressSettings();
    expect(addressView.hidden).toBe(false);
    stepBackReaderSettings();
    expect(agentView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#agentBridgeAddressBtn"));
    stepBackReaderSettings();
    expect(systemHub.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openAgentSettingsBtn"));
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openSystemHubBtn"));

    await openAgentSettings();
    expect(agentView.hidden).toBe(false);
    stepBackReaderSettings();
    expect(systemHub.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openAgentSettingsBtn"));
  });

  it("分栏直达连接地址时选中系统入口，逐层返回后切换入口更新选中态", async ({ onTestFinished }) => {
    const resize = new Map<Element, () => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly notify: () => void) {}
      observe(target: Element) { resize.set(target, this.notify); }
      unobserve(target: Element) { resize.delete(target); }
      disconnect() {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const host = await mountPanel();
    host.style.setProperty("--bs-settings-split", "1");
    Object.defineProperty(host, "clientWidth", { value: 900 });
    resize.get(host)?.();
    const currentEntry = () => host.querySelector('#biliscriptSettingsRootView [aria-current="page"]')?.id;
    const back = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    await openAgentAddressSettings();
    expect(currentEntry()).toBe("openSystemHubBtn");
    back.click();
    expect(document.activeElement?.id).toBe("agentBridgeAddressBtn");
    expect(currentEntry()).toBe("openSystemHubBtn");
    back.click();
    expect(document.activeElement?.id).toBe("openAgentSettingsBtn");
    expect(currentEntry()).toBe("openSystemHubBtn");
    host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
    expect(currentEntry()).toBe("openAboutSettingsBtn");
  });

  it("仅在设置面板发生滚动时标记 data-biliscript-settings-scrolled，切页与关闭时同步复位", async () => {
    const host = await mountPanel();
    const panelEl = document.getElementById("biliscript-reading-settings-panel")!;
    const { openReaderSettingsMode, stepBackReaderSettings, closeReaderSettingsMode } = await import(
      "../../apps/extension/src/reader/settings-mode.js"
    );

    openReaderSettingsMode();
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    expect(panelEl.hasAttribute("data-biliscript-scrolled")).toBe(false);

    panelEl.scrollTop = 48;
    panelEl.dispatchEvent(new Event("scroll"));
    expect(panelEl.getAttribute("data-biliscript-settings-scrolled")).toBe("1");
    expect(panelEl.getAttribute("data-biliscript-scrolled")).toBe("1");

    host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    expect(panelEl.scrollTop).toBe(0);
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    expect(panelEl.hasAttribute("data-biliscript-scrolled")).toBe(false);

    stepBackReaderSettings();
    expect(panelEl.scrollTop).toBe(48);
    expect(panelEl.getAttribute("data-biliscript-settings-scrolled")).toBe("1");
    expect(panelEl.getAttribute("data-biliscript-scrolled")).toBe("1");

    closeReaderSettingsMode();
    expect(panelEl.scrollTop).toBe(0);
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    expect(panelEl.hasAttribute("data-biliscript-scrolled")).toBe(false);
  });

  it("外部深链「联网搜索」「画面字幕」直达新归属页面并聚焦对应分区标题，旧别名仍可进入字幕识别", async () => {
    const host = await mountPanel();
    const { openReaderSettingsMode } = await import("../../apps/extension/src/reader/settings-mode.js");
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;

    openReaderSettingsMode();
    await openSettingsSection("search");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("概览、对话与快捷指令");
    expect(document.activeElement).toBe(
      host.querySelector('[data-settings-section="search"] .biliscript-set-h')
    );

    await openSettingsSection("ocr");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("字幕识别");
    expect(document.activeElement).toBe(
      host.querySelector('#ocrPreferences .biliscript-set-h')
    );

    await openSettingsSection("voice-search-live");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitleRecognition")!.hidden).toBe(false);
    expect(document.activeElement).toBe(
      host.querySelector('[data-settings-section="asr"] .biliscript-set-h')
    );
  });

  it("openAppearanceSettings 与 openNoteExportSettings 复用已挂载元素定位到对应子页与分区标题", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const appearanceView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const subtitleView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitle")!;
    const notesView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageNotes")!;
    const chatHeading = host.querySelector<HTMLElement>("#chatPreferencesHeading")!;
    const noteExportHeading = host.querySelector<HTMLElement>(
      '.biliscript-set-group[data-settings-section="note-export"] .biliscript-set-h'
    )!;

    await openAppearanceSettings();
    expect(appearanceView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("外观、朗读与播放器");
    expect(document.activeElement).toBe(chatHeading);

    await openNoteExportSettings();
    expect(notesView.hidden).toBe(false);
    expect(subtitleView.hidden).toBe(true);
    expect(appearanceView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("视频笔记");
    expect(document.activeElement).toBe(noteExportHeading);
  });

  it("视频概览区块仅展示总结默认档位提示，不展示常驻快捷键解释段落", async () => {
    const host = await mountPanel();
    const hints = [...host.querySelectorAll("[data-settings-section='overview'] .biliscript-set-hint")];
    expect(hints.map((hint) => hint.textContent?.trim())).toEqual(["深入的档位跟随对话"]);
    expect(host.querySelector("#overviewShortcutHint")).toBeNull();
  });
});

describe("设置子页播放器按钮归位、站点门控、摘要与三大受控折叠区", () => {
  it("播放器 AI 按钮与伴看按钮均归位至外观与播放器「播放器交互」区块，原所在子页无残留", async () => {
    const host = await mountPanel();
    const appearanceView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const playerBehavior = appearanceView.querySelector<HTMLElement>('[data-settings-section="player-behavior"]')!;
    const aiPromptView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!;
    const liveView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;

    expect(playerBehavior.querySelector("#enablePlayerAiQuickAction")).not.toBeNull();
    expect(playerBehavior.querySelector("#enableWatchLaterRemoveButton")).not.toBeNull();
    expect(playerBehavior.querySelector<HTMLInputElement>("#enableWatchLaterRemoveButton")!.checked).toBe(false);
    expect(playerBehavior.querySelector("#playerAiActionMode")).not.toBeNull();
    expect(playerBehavior.querySelector("#playerAiQuickPrompt")).not.toBeNull();
    expect(playerBehavior.querySelector("#enablePlayerLiveQuickAction")).not.toBeNull();
    expect(playerBehavior.querySelector("#enablePlayerLiveQuickActionHint")).not.toBeNull();

    expect(aiPromptView.querySelector('[data-settings-section="ai-button"]')).toBeNull();
    expect(aiPromptView.querySelector("#enablePlayerAiQuickAction")).toBeNull();
    expect(liveView.querySelector('[data-settings-section="live-button"]')).toBeNull();
    expect(liveView.querySelector("#enablePlayerLiveQuickAction")).toBeNull();
  });

  it("不支持实时伴看或播放器 AI 按钮的环境分别隐藏对应控件与提示", async () => {
    state.clip.setSite("youtube");
    try {
      const host = await mountPanel({
        "get-settings": () => ({
          ok: true,
          settings: {
            enablePlayerAiQuickAction: true,
            playerAiActionMode: "summary",
            enablePlayerLiveQuickAction: true
          }
        })
      });

      const aiRow = host.querySelector<HTMLInputElement>("#enablePlayerAiQuickAction")!.closest<HTMLElement>(".biliscript-toggle-row")!;
      const watchLaterRow = host.querySelector<HTMLInputElement>("#enableWatchLaterRemoveButton")!.closest<HTMLElement>(".biliscript-toggle-row")!;
      const liveRow = host.querySelector<HTMLInputElement>("#enablePlayerLiveQuickAction")!.closest<HTMLElement>(".biliscript-toggle-row")!;
      const liveHint = host.querySelector<HTMLElement>("#enablePlayerLiveQuickActionHint")!;

      expect(aiRow.hidden).toBe(false);
      expect(watchLaterRow.hidden).toBe(true);
      expect(watchLaterRow.getAttribute("aria-hidden")).toBe("true");
      expect(liveRow.hidden).toBe(true);
      expect(liveHint.hidden).toBe(true);
    } finally {
      state.clip.setSite("bilibili");
    }

    const baseCaps = siteModule.getSiteCapabilities("bilibili");
    const capSpy = vi.spyOn(siteModule, "getSiteCapabilities").mockReturnValue({
      ...baseCaps,
      supportsPlayerQuickAiButton: false
    });
    try {
      resetSettingsPanelState();
      const host = await mountPanel({
        "get-settings": () => ({
          ok: true,
          settings: {
            enablePlayerAiQuickAction: true,
            playerAiActionMode: "summary"
          }
        })
      });

      const aiRow = host.querySelector<HTMLInputElement>("#enablePlayerAiQuickAction")!.closest<HTMLElement>(".biliscript-toggle-row")!;
      const modeRow = host.querySelector<HTMLSelectElement>("#playerAiActionMode")!.closest<HTMLElement>(".biliscript-set-row")!;
      const promptEl = host.querySelector<HTMLTextAreaElement>("#playerAiQuickPrompt")!;

      expect(aiRow.hidden).toBe(true);
      expect(modeRow.hidden).toBe(true);
      expect(promptEl.hidden).toBe(true);
    } finally {
      capSpy.mockRestore();
    }
  });

  it("概览与对话总览摘要不再拼接快捷按钮碎词，存在自定义 / 指令时回显指令条数", async () => {
    await chrome.storage.local.set({
      [CUSTOM_SLASH_SKILLS_STORAGE_KEY]: [
        { id: "s1", command: "paper", name: "论文精读", description: "", template: "精读" },
        { id: "s2", command: "formula", name: "公式推导", description: "", template: "推导" }
      ]
    });

    const host = await mountPanel({
      "get-settings": () => ({
        ok: true,
        settings: {
          autoGenerateOverview: true,
          overviewAiSummary: true,
          overviewAiChapters: true,
          enablePlayerAiQuickAction: true,
          playerAiActionMode: "note"
        }
      })
    });

    expect(host.querySelectorAll("#slashSkillsList .biliscript-slash-skill-row")).toHaveLength(0);
    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    await waitForFast(() => {
      expect(host.querySelectorAll("#slashSkillsList .biliscript-slash-skill-row")).toHaveLength(2);
    });
    expect(host.querySelector("#openAiPromptBtn .biliscript-entry-summary-text")).toBeNull();
  });

  it("三处多行表单在已有自定义内容时仍默认收起并实时回显状态词，同会话切换保持展开、关闭重开恢复收起", async () => {
    const host = await mountPanel({
      "get-settings": () => ({
        ok: true,
        settings: {
          aiSystemPrompt: "自定义系统提示词",
          subtitleTranslateGlossary: "CUDA = CUDA\nWarp = 线程束",
          noteExportTemplate: "# 自定义模板\n{{body}}"
        }
      })
    });

    const { openReaderSettingsMode, closeReaderSettingsMode } = await import(
      "../../apps/extension/src/reader/settings-mode.js"
    );
    openReaderSettingsMode();

    const sysToggle = host.querySelector<HTMLButtonElement>("#aiSystemPromptToggle")!;
    const sysStatus = host.querySelector<HTMLElement>("#aiSystemPromptStatus")!;
    const sysBody = host.querySelector<HTMLElement>("#aiSystemPromptBody")!;
    const sysReset = host.querySelector<HTMLButtonElement>("#aiSystemPromptResetBtn")!;

    const glossaryToggle = host.querySelector<HTMLButtonElement>("#subtitleTranslateGlossaryToggle")!;
    const glossaryStatus = host.querySelector<HTMLElement>("#subtitleTranslateGlossaryStatus")!;
    const glossaryBody = host.querySelector<HTMLElement>("#subtitleTranslateGlossaryBody")!;
    const glossaryInput = host.querySelector<HTMLTextAreaElement>("#subtitleTranslateGlossary")!;

    const tplToggle = host.querySelector<HTMLButtonElement>("#noteExportTemplateToggle")!;
    const tplStatus = host.querySelector<HTMLElement>("#noteExportTemplateStatus")!;
    const tplBody = host.querySelector<HTMLElement>("#noteExportTemplateBody")!;
    const tplReset = host.querySelector<HTMLButtonElement>("#noteExportResetTemplateBtn")!;

    expect(sysToggle.getAttribute("aria-expanded")).toBe("false");
    expect(sysBody.hasAttribute("inert")).toBe(true);
    expect(sysBody.inert).toBe(true);
    expect(sysBody.getAttribute("aria-hidden")).toBe("true");
    expect(sysBody.dataset.collapsibleState).toBe("collapsed");
    expect(sysStatus.textContent).toBe("已修改");

    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("false");
    expect(glossaryBody.hasAttribute("inert")).toBe(true);
    expect(glossaryBody.inert).toBe(true);
    expect(glossaryBody.getAttribute("aria-hidden")).toBe("true");
    expect(glossaryBody.dataset.collapsibleState).toBe("collapsed");
    expect(glossaryStatus.textContent).toBe("已设 2 条");

    expect(tplToggle.getAttribute("aria-expanded")).toBe("false");
    expect(tplBody.hasAttribute("inert")).toBe(true);
    expect(tplBody.inert).toBe(true);
    expect(tplBody.getAttribute("aria-hidden")).toBe("true");
    expect(tplBody.dataset.collapsibleState).toBe("collapsed");
    expect(tplStatus.textContent).toBe("已修改");

    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    sysToggle.click();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("true");
    expect(sysBody.hasAttribute("inert")).toBe(false);
    expect(sysBody.inert).toBe(false);
    expect(sysBody.getAttribute("aria-hidden")).toBeNull();
    expect(sysBody.dataset.expanded).toBe("true");

    sysReset.click();
    expect(sysStatus.textContent).toBe("默认");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openSubtitleSettingsBtn")!.click();
    glossaryToggle.click();
    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("true");
    expect(glossaryBody.hasAttribute("inert")).toBe(false);
    expect(glossaryBody.inert).toBe(false);
    expect(glossaryBody.getAttribute("aria-hidden")).toBeNull();
    expect(glossaryBody.dataset.expanded).toBe("true");

    glossaryInput.value = "";
    glossaryInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(glossaryStatus.textContent).toBe("未设置");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openNotesSettingsBtn")!.click();
    tplToggle.click();
    expect(tplToggle.getAttribute("aria-expanded")).toBe("true");
    expect(tplBody.hasAttribute("inert")).toBe(false);
    expect(tplBody.inert).toBe(false);
    expect(tplBody.getAttribute("aria-hidden")).toBeNull();
    expect(tplBody.dataset.expanded).toBe("true");
    tplReset.click();
    expect(tplStatus.textContent).toBe("默认");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("true");
    expect(sysBody.hasAttribute("inert")).toBe(false);
    expect(sysBody.dataset.expanded).toBe("true");

    closeReaderSettingsMode();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("false");
    expect(sysBody.hasAttribute("inert")).toBe(true);
    expect(sysBody.inert).toBe(true);
    expect(sysBody.dataset.collapsibleState).toBe("collapsed");
    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("false");
    expect(glossaryBody.hasAttribute("inert")).toBe(true);
    expect(glossaryBody.inert).toBe(true);
    expect(glossaryBody.dataset.collapsibleState).toBe("collapsed");
    expect(tplToggle.getAttribute("aria-expanded")).toBe("false");
    expect(tplBody.hasAttribute("inert")).toBe(true);
    expect(tplBody.inert).toBe(true);
    expect(tplBody.dataset.collapsibleState).toBe("collapsed");
  });

  it("总览页核心服务入口仅输出简短状态词，偏好项不渲染冗长摘要并保留子页状态同步", async () => {
    const { deriveSettingsSummaries } = await import("../../apps/extension/src/ui/settings/summaries.js");
    const baseForm = { enableAgentBridge: false };
    const emptySnapshot = {
      aiProviders: [],
      liveProviders: [],
      activeLiveId: "",
      asrProviders: [],
      activeAsrId: "",
      searchProviders: [],
      activeSearchProviderId: ""
    };

    const emptyDerived = deriveSettingsSummaries({
      form: baseForm,
      providerSnapshot: emptySnapshot,
      agentBridgeState: null
    });
    expect(emptyDerived.aiProviders).toBe("未配置");
    expect(emptyDerived.subtitleRecognition).toBe("未开启");
    expect(emptyDerived.liveSettings).toBe("未开启");

    const disabledAi = deriveSettingsSummaries({
      form: baseForm,
      providerSnapshot: {
        ...emptySnapshot,
        aiProviders: [{ id: "ai-1", name: "DeepSeek", enabled: false }]
      },
      agentBridgeState: null
    });
    expect(disabledAi.aiProviders).toBe("已停用");

    const configured = deriveSettingsSummaries({
      form: baseForm,
      providerSnapshot: {
        ...emptySnapshot,
        aiProviders: [{ id: "ai-1", name: "DeepSeek", enabled: true }],
        asrProviders: [{ id: "asr-1", name: "SiliconFlow 硅基流动（超长名称）", enabled: true }],
        searchProviders: [{ id: "s-1", name: "Tavily Enterprise Search", enabled: true }],
        liveProviders: [{ id: "live-1", name: "Google Gemini Live Multimodal", enabled: true }]
      },
      agentBridgeState: { enabled: true, connected: true, savedUrl: "ws://127.0.0.1:18492" }
    });
    expect(configured.aiProviders).toBe("已配置");
    expect(configured.subtitleRecognition).toBe("已开启");
    expect(configured.liveSettings).toBe("已开启");
    expect(configured.agentSettings).toBe("已连接");

    const liveGatedOff = deriveSettingsSummaries({
      form: baseForm,
      providerSnapshot: {
        ...emptySnapshot,
        liveProviders: [{ id: "live-1", name: "Gemini Live", enabled: true }]
      },
      agentBridgeState: null,
      liveAvailable: false
    });
    expect(liveGatedOff.liveSettings).toBe("未开启");
    expect(liveGatedOff.subtitleRecognition).toBe("未开启");

    const host = await mountPanel({
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: "always", videoCacheMaxMb: 150, enableDebugLogs: false } }),
      "asr-providers-list": () => ({
        ok: true,
        providers: [{ id: "asr-1", name: "SiliconFlow 硅基流动", enabled: true, hasSavedKey: true }]
      }),
      "search-providers-list": () => ({
        ok: true,
        providers: [{ id: "s-1", name: "Tavily", enabled: true, hasSavedKey: true }]
      })
    });
    await waitForFast(() => {
      expect(host.querySelector("#subtitleRecognitionSummary")?.textContent).toBe("已开启");
      expect(host.querySelector("#liveSettingsSummary")?.textContent).toBe("未开启");
    });
    expect(host.querySelector("#openSystemHubBtn .biliscript-entry-summary-text")).toBeNull();
    expect(host.querySelector("#systemHubSubtitle")?.textContent).toBe("快捷键 · 缓存备份 · 外部连接");
  });
});

describe("D2 显式保存表单未保存退场拦截与 D4 吸底状态条自动清理", () => {
  it("未绑定浮动状态条时 setStatus 仍同步显隐", async () => {
    const host = await mountPanel();
    const status = document.createElement("div");
    const elements = { ...collectElements(host), status };
    status.hidden = true;
    setStatus(elements, "已保存");
    expect(status.hidden).toBe(false);
    setStatus(elements, "   ");
    expect(status.hidden).toBe(true);
  });

  it("独立窗口首次挂载设置后归位，更新状态条不再访问子窗口的 setter", async ({ onTestFinished }) => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    assert(doc?.defaultView);
    const win = doc.defaultView;
    const setter = vi.spyOn(win.Node.prototype, "textContent", "set");
    onTestFinished(() => {
      resetActiveReaderHost();
      setter.mockRestore();
      frame.remove();
    });
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    view.innerHTML = '<section id="biliscript-reading-settings-panel"><div id="biliscript-reading-settings-host"></div></section>';
    doc.body.appendChild(doc.adoptNode(view));
    setActiveReaderHost(doc, win);
    installSettingsPanelBus({});
    await renderReaderSettingsPanel();
    const status = doc.getElementById("biliscriptSettingsStatus");
    assert(status);
    document.body.appendChild(document.adoptNode(view));
    resetActiveReaderHost();
    frame.remove();
    setter.mockClear();
    status.textContent = "已保存";
    expect(setter).not.toHaveBeenCalled();
    expect(status.hidden).toBe(false);
  });

  it("深链打开地址页后重新同步设置保留正在编辑的地址", async () => {
    const host = await mountPanel();
    await openAgentAddressSettings();
    const input = collectElements(host).agentBridgeUrl;
    input.value = "ws://127.0.0.1:19003";
    await renderReaderSettingsPanel();
    expect(input.value).toBe("ws://127.0.0.1:19003");
  });

  it.each([
    ["顶栏关闭", () => document.getElementById("biliscript-reading-close-btn")?.click()],
    ["阅读快捷键", () => document.dispatchEvent(new KeyboardEvent("keydown", {
      key: "R", code: "KeyR", altKey: true, shiftKey: true, bubbles: true
    }))]
  ] as const)("%s 允许取消放弃地址草稿", async (_, close) => {
    const { ensureUiReady } = await import("../../apps/extension/src/ui/ui-renderer.js");
    const { openReaderSettingsMode } = await import("../../apps/extension/src/reader/settings-mode.js");
    installSettingsPanelBus({});
    ensureUiReady({ forceRecreate: true });
    transitionReaderShell("open");
    openReaderSettingsMode();
    await renderReaderSettingsPanel();
    await openAgentAddressSettings();
    const input = document.querySelector<HTMLInputElement>("#agentBridgeUrl");
    assert(input);
    input.value = "ws://127.0.0.1:19003";
    state.setSettings({ ...state.settings, shortcuts: { ...state.settings.shortcuts, toggleReader: "Alt+Shift+R" } });
    close();
    const cancel = await waitForFast(() => {
      const button = document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel");
      assert(button);
      return button;
    });
    cancel.click();
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).toBeNull());
    expect(state.reader.readingSettingsExpanded).toBe(true);
    expect(input.value).toBe("ws://127.0.0.1:19003");
  });

  it("全局状态条无文本时 hidden 且带 data-floating=\"1\"，切换子页或关闭设置抽屉时自动清空并隐藏", async () => {
    const host = await mountPanel();
    const { openReaderSettingsMode, closeReaderSettingsMode } = await import(
      "../../apps/extension/src/reader/settings-mode.js"
    );
    const elements = collectElements(host);
    const status = elements.status;

    openReaderSettingsMode();
    expect(status.dataset.floating).toBe("1");
    expect(status.classList.contains("biliscript-set-status-floating")).toBe(true);
    expect(status.hidden).toBe(true);

    host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
    setStatus(elements, "检查更新失败", true);
    expect(status.textContent).toBe("检查更新失败");
    expect(status.dataset.error).toBe("true");
    expect(status.hidden).toBe(false);

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    expect(status.textContent).toBe("");
    expect(status.dataset.error).toBe("false");
    expect(status.hidden).toBe(true);

    setStatus(elements, "已保存");
    expect(status.hidden).toBe(false);
    closeReaderSettingsMode();
    expect(status.textContent).toBe("");
    expect(status.hidden).toBe(true);
  });

  it("硅基流动独立 Key 与自定义斜杠指令未保存时拦截返回、宽栏切页与外部关闭；放弃后清空 Key 并放行", async ({ onTestFinished }) => {
    const resize = new Map<Element, () => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly notify: () => void) {}
      observe(target: Element) { resize.set(target, this.notify); }
      unobserve(target: Element) { resize.delete(target); }
      disconnect() {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });

    const host = await mountPanel({
      "get-settings": () => ({
        ok: true,
        settings: {
          subtitleTranslateProviderId: "siliconflow-translate",
          subtitleTranslateModel: "tencent/Hunyuan-MT-7B"
        }
      }),
      "subtitle-translate-siliconflow-key-status": () => ({
        ok: true,
        hasOwnKey: false,
        hasAsrKey: false
      })
    });
    host.style.setProperty("--bs-settings-split", "1");
    Object.defineProperty(host, "clientWidth", { value: 900 });
    resize.get(host)?.();

    host.querySelector<HTMLButtonElement>("#openSubtitleSettingsBtn")!.click();
    const keyInput = host.querySelector<HTMLInputElement>("#subtitleTranslateSiliconFlowKey")!;
    const subtitleView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSubtitle")!;
    const aiPromptView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!;
    const aboutView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAbout")!;

    keyInput.value = "sk-unsaved-secret";
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));

    host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
    host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
    await waitForFast(() => {
      expect(document.querySelectorAll(".confirm-dialog")).toHaveLength(1);
    });
    expect(subtitleView.hidden).toBe(false);
    expect(aboutView.hidden).toBe(true);

    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).toBeNull());
    expect(subtitleView.hidden).toBe(false);
    expect(keyInput.value).toBe("sk-unsaved-secret");

    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    const confirmBtn = await waitForFast(() => {
      const btn = document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger");
      if (!btn) throw new Error("未弹出未保存确认弹窗");
      return btn;
    });
    confirmBtn.click();
    await waitForFast(() => expect(aiPromptView.hidden).toBe(false));
    expect(subtitleView.hidden).toBe(true);
    expect(keyInput.value).toBe("");

    host.querySelector<HTMLButtonElement>("#addSlashSkillBtn")!.click();
    const cmdInput = host.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
    cmdInput.value = "draft";
    cmdInput.dispatchEvent(new Event("input", { bubbles: true }));

    const closeGuard = (globalThis as Record<symbol, { hasDirty(): boolean; confirmDiscard(): Promise<boolean> } | undefined>)[
      Symbol.for("biliscript.settingsCloseGuard")
    ];
    expect(closeGuard?.hasDirty()).toBe(true);
    const pendingClose = closeGuard!.confirmDiscard();
    await waitForFast(() => expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
    expect(await pendingClose).toBe(true);
    expect(closeGuard?.hasDirty()).toBe(false);
    expect(host.querySelector(".biliscript-slash-skill-editor")).toBeNull();
  });
});
