import { beforeEach, describe, expect, it, vi } from "vitest";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../../apps/extension/src/chat/slash-skills.js";
import { state } from "@biliscript/reader/state/page-state";
import * as siteModule from "@biliscript/reader/shared/site";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";
import {
  disposeReaderSettingsPanel,
  openAgentAddressSettings,
  openAgentSettings,
  openAppearanceSettings,
  openLiveSettings,
  openNoteExportSettings,
  openReaderAsrSetup,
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
  { entryId: "openVoiceSearchLiveBtn", subpageId: "biliscriptSettingsSubpageVoiceSearchLive", title: "语音、搜索与伴看" },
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

  it("首次渲染默认停在设置总览，3 张卡片共 10 行全实名入口（8 子页 + 凭据迁移和新手引导），无「进阶/高级」黑盒词", async () => {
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
    expect(rootView.querySelectorAll(".biliscript-entry-row")).toHaveLength(8);
    const rootRows = Array.from(rootView.querySelectorAll<HTMLElement>(".biliscript-root-entry-row"));
    expect(rootRows).toHaveLength(10);
    expect(rootRows.every((row) => row.querySelector(".biliscript-entry-icon svg") !== null)).toBe(true);
    expect(rootRows.every((row) => (row.querySelector(".biliscript-entry-subtitle")?.textContent?.trim().length ?? 0) > 0)).toBe(true);
    const allRootLabels = rootRows.map((row) => row.querySelector(".biliscript-set-label")?.textContent?.trim());
    expect(allRootLabels).toEqual([
      "AI 模型平台",
      "语音、搜索与伴看",
      "外观、朗读与播放器",
      "概览、对话与快捷指令",
      "字幕翻译与导出",
      "视频笔记",
      "快捷键、数据与外部连接",
      "凭据迁移",
      "新手引导 / 快速上手",
      "关于"
    ]);
    expect(rootView.querySelectorAll(".biliscript-entry-summary-text")).toHaveLength(3);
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
      expect(status.hidden).toBe(false);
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

  it("「语音、搜索与伴看」默认选中语音转写，点击与键盘切换五段胶囊不叠加返回栈，语音合成分段复用常驻面板，返回键一步回总览", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const hubView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageVoiceSearchLive")!;
    const openBtn = host.querySelector<HTMLButtonElement>("#openVoiceSearchLiveBtn")!;
    const tabs = host.querySelector<HTMLElement>("#voiceSearchLiveTabs")!;
    const asrTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabAsr")!;
    const ocrTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabOcr")!;
    const ttsTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabTts")!;
    const searchTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabSearch")!;
    const liveTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabLive")!;
    const asrPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelAsr")!;
    const ocrPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelOcr")!;
    const ttsPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelTts")!;
    const searchPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelSearch")!;
    const livePanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelLive")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    openBtn.click();
    expect(hubView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("语音、搜索与伴看");
    expect(tabs.getAttribute("data-segment-count")).toBe("5");
    expect(tabs.getAttribute("data-active-index")).toBe("0");
    expect(asrTab.getAttribute("aria-selected")).toBe("true");
    expect(asrPanel.hidden).toBe(false);
    expect(asrPanel.hasAttribute("data-tab-dir")).toBe(false);
    expect(ocrPanel.hidden).toBe(true);
    expect(ttsPanel.hidden).toBe(true);
    expect(ttsPanel.querySelector("#ttsPlatform")).not.toBeNull();
    expect(searchPanel.hidden).toBe(true);
    expect(livePanel.hidden).toBe(true);

    ocrTab.click();
    expect(tabs.getAttribute("data-active-index")).toBe("1");
    expect(ocrTab.getAttribute("aria-selected")).toBe("true");
    expect(asrPanel.hidden).toBe(true);
    expect(ocrPanel.hidden).toBe(false);
    expect(ocrPanel.getAttribute("data-tab-dir")).toBe("forward");
    expect(ocrPanel.querySelector("#ocrModelHost .offline-ocr-model")).not.toBeNull();

    ttsTab.click();
    expect(tabs.getAttribute("data-active-index")).toBe("2");
    expect(ttsTab.getAttribute("aria-selected")).toBe("true");
    expect(ocrPanel.hidden).toBe(true);
    expect(ttsPanel.hidden).toBe(false);
    expect(ttsPanel.getAttribute("data-tab-dir")).toBe("forward");
    expect(ttsPanel.querySelector("#ttsPlatform")).not.toBeNull();
    expect(Array.from(ttsPanel.querySelectorAll(".biliscript-set-h"), (el) => el.textContent?.trim()))
      .toEqual(["朗读平台", "朗读设置"]);

    searchTab.click();
    expect(tabs.getAttribute("data-active-index")).toBe("3");
    expect(searchTab.getAttribute("aria-selected")).toBe("true");
    expect(ttsPanel.hidden).toBe(true);
    expect(ttsPanel.querySelector("#ttsPlatform")).not.toBeNull();
    expect(searchPanel.hidden).toBe(false);
    expect(searchPanel.getAttribute("data-tab-dir")).toBe("forward");

    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs.getAttribute("data-active-index")).toBe("4");
    expect(liveTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(liveTab);
    expect(livePanel.hidden).toBe(false);
    expect(livePanel.getAttribute("data-tab-dir")).toBe("forward");
    expect(searchPanel.hidden).toBe(true);

    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(tabs.getAttribute("data-active-index")).toBe("0");
    expect(asrTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(asrTab);
    expect(asrPanel.hidden).toBe(false);
    expect(asrPanel.getAttribute("data-tab-dir")).toBe("backward");

    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(tabs.getAttribute("data-active-index")).toBe("4");
    expect(liveTab.getAttribute("aria-selected")).toBe("true");
    expect(livePanel.hidden).toBe(false);
    expect(livePanel.getAttribute("data-tab-dir")).toBe("forward");
    expect(searchPanel.hidden).toBe(true);

    backBtn.click();
    expect(hubView.hidden).toBe(true);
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

  it("伴看语音与画面在「实时伴看」胶囊段内直接平铺展示，无折叠触发器", async () => {
    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openVoiceSearchLiveBtn")!.click();
    host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabLive")!.click();

    expect(host.querySelector("#toggleLiveAudioBtn")).toBeNull();
    expect(host.querySelector("#liveAudioContainer")).toBeNull();
    expect(host.querySelector("#liveAudioSummary")).toBeNull();

    const audioSection = host.querySelector<HTMLElement>('[data-settings-section="live-audio"]')!;
    expect(audioSection).not.toBeNull();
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

    const palette = host.querySelector<HTMLSelectElement>("#readerPalette")!;
    const glow = host.querySelector<HTMLInputElement>("#chatInputGlow")!;
    const glowRow = glow.closest<HTMLElement>(".biliscript-toggle-row")!;

    expect(glow.checked).toBe(true);
    expect(glow.disabled).toBe(true);
    expect(glowRow.classList.contains("is-disabled")).toBe(true);

    palette.value = "flyme";
    palette.dispatchEvent(new Event("change", { bubbles: true }));

    expect(glow.disabled).toBe(false);
    expect(glowRow.classList.contains("is-disabled")).toBe(false);
    expect(glow.checked).toBe(true);
    await waitForFast(() => {
      expect(sentMessages).toContainEqual({ type: "save-settings", settings: { readerPalette: "flyme" } });
    });
  });

  it("openLiveSettings 定位到「语音、搜索与伴看」并激活实时伴看胶囊，关闭设置抽屉后自动复位回总览", async () => {
    const host = await mountPanel();
    const { closeReaderSettingsMode, openReaderSettingsMode } = await import("../../apps/extension/src/reader/settings-mode.js");
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const hubView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageVoiceSearchLive")!;
    const livePanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelLive")!;
    const liveTab = host.querySelector<HTMLButtonElement>("#voiceSearchLiveTabLive")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;

    openReaderSettingsMode();
    await openLiveSettings("live");

    expect(hubView.hidden).toBe(false);
    expect(livePanel.hidden).toBe(false);
    expect(liveTab.getAttribute("aria-selected")).toBe("true");
    expect(rootView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("语音、搜索与伴看");
    const heading = livePanel.querySelector<HTMLElement>(".biliscript-set-h")!;
    expect(heading.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(heading);

    closeReaderSettingsMode();
    expect(hubView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("设置");
  });

  it("首次渲染完成前调用 openLiveSettings 仍会切到「语音、搜索与伴看」并激活实时伴看胶囊", async () => {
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
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageVoiceSearchLive")?.hidden).toBe(false);
      expect(host.querySelector<HTMLElement>("#voiceSearchLivePanelLive")?.hidden).toBe(false);
    });
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("语音、搜索与伴看");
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
    const voiceHub = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageVoiceSearchLive")!;
    const asrPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelAsr")!;
    const ttsPanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelTts")!;
    const systemHub = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSystemHub")!;
    const shortcutsView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const addressView = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;

    await openReaderAsrSetup();
    expect(voiceHub.hidden).toBe(false);
    expect(asrPanel.hidden).toBe(false);
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openVoiceSearchLiveBtn"));

    openReaderSettingsMode();
    await openTtsSettings();
    expect(voiceHub.hidden).toBe(false);
    expect(ttsPanel.hidden).toBe(false);
    stepBackReaderSettings();
    expect(rootView.hidden).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#openVoiceSearchLiveBtn"));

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
    const livePanel = host.querySelector<HTMLElement>("#voiceSearchLivePanelLive")!;

    expect(playerBehavior.querySelector("#enablePlayerAiQuickAction")).not.toBeNull();
    expect(playerBehavior.querySelector("#enableWatchLaterRemoveButton")).not.toBeNull();
    expect(playerBehavior.querySelector<HTMLInputElement>("#enableWatchLaterRemoveButton")!.checked).toBe(false);
    expect(playerBehavior.querySelector("#playerAiActionMode")).not.toBeNull();
    expect(playerBehavior.querySelector("#playerAiQuickPrompt")).not.toBeNull();
    expect(playerBehavior.querySelector("#enablePlayerLiveQuickAction")).not.toBeNull();
    expect(playerBehavior.querySelector("#enablePlayerLiveQuickActionHint")).not.toBeNull();

    expect(aiPromptView.querySelector('[data-settings-section="ai-button"]')).toBeNull();
    expect(aiPromptView.querySelector("#enablePlayerAiQuickAction")).toBeNull();
    expect(livePanel.querySelector('[data-settings-section="live-button"]')).toBeNull();
    expect(livePanel.querySelector("#enablePlayerLiveQuickAction")).toBeNull();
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
    expect(emptyDerived.voiceSearchLive).toBe("未开启");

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
    expect(configured.voiceSearchLive).toBe("已开启");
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
    expect(liveGatedOff.voiceSearchLive).toBe("未开启");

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
      expect(host.querySelector("#voiceSearchLiveSummary")?.textContent).toBe("已开启");
    });
    expect(host.querySelector("#openSystemHubBtn .biliscript-entry-summary-text")).toBeNull();
    expect(host.querySelector("#systemHubSubtitle")?.textContent).toBe("快捷键 · 缓存备份 · 外部连接");
  });
});
