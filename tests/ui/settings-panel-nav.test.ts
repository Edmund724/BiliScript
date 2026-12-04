import { beforeEach, describe, expect, it, vi } from "vitest";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../../extension/chat/slash-skills.js";
import { state } from "../../extension/core/state.js";
import * as siteModule from "../../extension/shared/site.js";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";
import {
  openAppearanceSettings,
  openNoteExportSettings,
  renderReaderSettingsPanel
} from "../../extension/ui/settings-panel.js";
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

const SUBPAGE_CASES = [
  { entryId: "openAiProvidersBtn", subpageId: "biliscriptSettingsSubpageAiProviders", title: "AI 模型平台" },
  { entryId: "openAsrSettingsBtn", subpageId: "biliscriptSettingsSubpageAsr", title: "语音转写" },
  { entryId: "openSearchSettingsBtn", subpageId: "biliscriptSettingsSubpageSearch", title: "联网搜索" },
  { entryId: "openLiveSettingsBtn", subpageId: "biliscriptSettingsSubpageLive", title: "实时伴看" },
  { entryId: "openAiPromptBtn", subpageId: "biliscriptSettingsSubpageAiPrompt", title: "AI 概览与对话" },
  { entryId: "openSubtitleSettingsBtn", subpageId: "biliscriptSettingsSubpageSubtitle", title: "字幕翻译与导出" },
  { entryId: "openNotesSettingsBtn", subpageId: "biliscriptSettingsSubpageNotes", title: "视频笔记" },
  { entryId: "openAppearanceBtn", subpageId: "biliscriptSettingsSubpageAppearance", title: "阅读器与播放器" },
  { entryId: "openShortcutsBtn", subpageId: "biliscriptSettingsSubpageShortcuts", title: "快捷键" },
  { entryId: "openAgentSettingsBtn", subpageId: "biliscriptSettingsSubpageAgent", title: "本地 Agent 连接" },
  { entryId: "openAdvancedSettingsBtn", subpageId: "biliscriptSettingsSubpageAdvanced", title: "高级设置" }
] as const;

describe("设置抽屉三级总览与子页导航", () => {
  it("首次渲染默认停在设置总览，3 张总览卡片与 11 个子页入口完整且子页隐藏", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const resetBtn = host.querySelector<HTMLButtonElement>("#biliscriptSettingsResetBtn")!;

    expect(title.textContent?.trim()).toBe("设置");
    expect(rootView.hidden).toBe(false);
    expect(rootView.querySelectorAll("[data-settings-root-card]")).toHaveLength(3);
    expect(rootView.querySelectorAll(".biliscript-entry-row")).toHaveLength(11);
    expect(resetBtn.hidden).toBe(false);
    expect(host.querySelector("#agentBridgeAddressView")?.hasAttribute("hidden")).toBe(true);

    for (const item of SUBPAGE_CASES) {
      const subpage = host.querySelector<HTMLElement>(`#${item.subpageId}`);
      expect(subpage, `${item.subpageId} 应存在`).not.toBeNull();
      expect(subpage!.hidden, `${item.subpageId} 默认应隐藏`).toBe(true);
    }
  });

  it("点击全部 11 个入口逐一进入对应子页，返回总览后恢复滚动与来源入口焦点", async () => {
    const host = await mountPanel();
    const panelEl = document.getElementById("biliscript-reading-settings-panel")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;
    const resetBtn = host.querySelector<HTMLButtonElement>("#biliscriptSettingsResetBtn")!;
    const status = host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;

    for (const item of SUBPAGE_CASES) {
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

  it("本地 Agent 三级地址页复用顶部返回键逐级回退并归还焦点", async () => {
    const host = await mountPanel();
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const addressView = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;
    const openAgentBtn = host.querySelector<HTMLButtonElement>("#openAgentSettingsBtn")!;
    const addressBtn = host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    openAgentBtn.click();
    expect(agentView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("本地 Agent 连接");

    addressBtn.click();
    expect(agentView.hidden).toBe(true);
    expect(addressView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("连接地址");

    backBtn.click();
    expect(addressView.hidden).toBe(true);
    expect(agentView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("本地 Agent 连接");
    expect(document.activeElement).toBe(addressBtn);

    backBtn.click();
    expect(agentView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("设置");
    expect(document.activeElement).toBe(openAgentBtn);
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

  it("伴看语音与画面在实时伴看子页内直接平铺展示，无折叠触发器", async () => {
    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openLiveSettingsBtn")!.click();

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

  it("openLiveSettings 定位到实时伴看子页，关闭设置抽屉后自动复位回总览", async () => {
    const host = await mountPanel();
    const { closeReaderSettingsMode, openReaderSettingsMode } = await import("../../extension/reader/settings-mode.js");
    const panel = await import("../../extension/ui/settings-panel.js");
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const liveView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;

    openReaderSettingsMode();
    await panel.openLiveSettings("live");

    expect(liveView.hidden).toBe(false);
    expect(rootView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("实时伴看");
    const heading = liveView.querySelector<HTMLElement>(".biliscript-set-h")!;
    expect(heading.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(heading);

    closeReaderSettingsMode();
    expect(liveView.hidden).toBe(true);
    expect(rootView.hidden).toBe(false);
    expect(title.textContent?.trim()).toBe("设置");
  });

  it("首次渲染完成前调用 openLiveSettings 仍会切到实时伴看子页", async () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <section id="biliscript-reading-settings-panel">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </div>`;
    installSettingsPanelBus();
    const panel = await import("../../extension/ui/settings-panel.js");
    await panel.openLiveSettings("live");

    const host = document.getElementById("biliscript-reading-settings-host")!;
    await waitForFast(() => {
      expect(host.dataset.biliscriptSettingsRendered).toBe("1");
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")?.hidden).toBe(false);
    });
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("实时伴看");
  });

  it("仅在设置面板发生滚动时标记 data-biliscript-settings-scrolled，切页与关闭时同步复位", async () => {
    const host = await mountPanel();
    const panelEl = document.getElementById("biliscript-reading-settings-panel")!;
    const { openReaderSettingsMode, stepBackReaderSettings, closeReaderSettingsMode } = await import(
      "../../extension/reader/settings-mode.js"
    );

    openReaderSettingsMode();
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);

    panelEl.scrollTop = 48;
    panelEl.dispatchEvent(new Event("scroll"));
    expect(panelEl.getAttribute("data-biliscript-settings-scrolled")).toBe("1");

    host.querySelector<HTMLButtonElement>("#openAdvancedSettingsBtn")!.click();
    expect(panelEl.scrollTop).toBe(0);
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);

    stepBackReaderSettings();
    expect(panelEl.scrollTop).toBe(48);
    expect(panelEl.getAttribute("data-biliscript-settings-scrolled")).toBe("1");

    closeReaderSettingsMode();
    expect(panelEl.scrollTop).toBe(0);
    expect(panelEl.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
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
    expect(title.textContent?.trim()).toBe("阅读器与播放器");
    expect(document.activeElement).toBe(chatHeading);

    await openNoteExportSettings();
    expect(notesView.hidden).toBe(false);
    expect(subtitleView.hidden).toBe(true);
    expect(appearanceView.hidden).toBe(true);
    expect(title.textContent?.trim()).toBe("视频笔记");
    expect(document.activeElement).toBe(noteExportHeading);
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
      const liveRow = host.querySelector<HTMLInputElement>("#enablePlayerLiveQuickAction")!.closest<HTMLElement>(".biliscript-toggle-row")!;
      const liveHint = host.querySelector<HTMLElement>("#enablePlayerLiveQuickActionHint")!;

      expect(aiRow.hidden).toBe(false);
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
          overviewAiQuotes: true,
          enablePlayerAiQuickAction: true,
          playerAiActionMode: "note"
        }
      })
    });

    await waitForFast(() => {
      expect(host.querySelector("#aiPromptSummary")?.textContent).toBe("自动概览 · 2 条指令");
    });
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
      "../../extension/reader/settings-mode.js"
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
    expect(sysBody.hidden).toBe(true);
    expect(sysStatus.textContent).toBe("已修改");

    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("false");
    expect(glossaryBody.hidden).toBe(true);
    expect(glossaryStatus.textContent).toBe("已设 2 条");

    expect(tplToggle.getAttribute("aria-expanded")).toBe("false");
    expect(tplBody.hidden).toBe(true);
    expect(tplStatus.textContent).toBe("已修改");

    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    sysToggle.click();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("true");
    expect(sysBody.hidden).toBe(false);

    sysReset.click();
    expect(sysStatus.textContent).toBe("默认");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openSubtitleSettingsBtn")!.click();
    glossaryToggle.click();
    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("true");
    expect(glossaryBody.hidden).toBe(false);

    glossaryInput.value = "";
    glossaryInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(glossaryStatus.textContent).toBe("未设置");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openNotesSettingsBtn")!.click();
    tplToggle.click();
    expect(tplToggle.getAttribute("aria-expanded")).toBe("true");
    expect(tplBody.hidden).toBe(false);
    tplReset.click();
    expect(tplStatus.textContent).toBe("默认");

    host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!.click();
    host.querySelector<HTMLButtonElement>("#openAiPromptBtn")!.click();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("true");
    expect(sysBody.hidden).toBe(false);

    closeReaderSettingsMode();
    expect(sysToggle.getAttribute("aria-expanded")).toBe("false");
    expect(sysBody.hidden).toBe(true);
    expect(glossaryToggle.getAttribute("aria-expanded")).toBe("false");
    expect(glossaryBody.hidden).toBe(true);
    expect(tplToggle.getAttribute("aria-expanded")).toBe("false");
    expect(tplBody.hidden).toBe(true);
  });
});
