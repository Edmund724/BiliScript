import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_PLAYER_AI_QUICK_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7,
  LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V8
} from "@biliscript/core/settings/default-prompts";

let syncGetMock: Mock;
let syncSetMock: Mock;

async function loadStoreModule() {
  return import("../../apps/extension/src/core/settings-store.js");
}

async function loadSchemaModule() {
  return import("@biliscript/core/settings/schema");
}

beforeEach(() => {
  resetModuleState();
  syncGetMock = vi.fn(async (defaults) => ({ ...defaults }));
  syncSetMock = vi.fn(async () => {});
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome?.runtime,
      getManifest: vi.fn(() => ({ version: "2.0.0" })),
      onInstalled: { addListener: vi.fn() }
    },
    tabs: {
      ...globalThis.chrome?.tabs,
      onUpdated: { addListener: vi.fn() }
    },
    storage: {
      ...globalThis.chrome?.storage,
      sync: {
        ...globalThis.chrome?.storage?.sync,
        get: syncGetMock,
        set: syncSetMock
      }
    }
  });
});

describe("normalizeSettings 纯函数", () => {
  it("返回新对象且不改入参，非受管字段原样保留", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const input = { ...DEFAULT_SETTINGS, unknownKey: "passthrough", downloadFormat: "ass" };
    const out = normalizeSettings(input);
    expect(out).not.toBe(input);
    expect(input.downloadFormat).toBe("ass");
    expect(out.downloadFormat).toBe("srt");
    expect(out.unknownKey).toBe("passthrough");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, downloadFormat: "vtt" }).downloadFormat).toBe("vtt");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, downloadFormat: "vtt-secondary" }).downloadFormat).toBe("vtt-secondary");
  });

  it("笔记导出字段已退出设置键面：DEFAULT_SETTINGS 不再声明这些键", async () => {
    for (const key of [
      "tags",
      "includeHotCommentsInNote",
      "includePlayerEmbedInNote",
      "frontmatterFields",
      "fixedFrontmatterProperties",
      "notePlaceholderSections"
    ]) {
      expect(Object.keys(DEFAULT_SETTINGS), `DEFAULT_SETTINGS 仍声明 ${key}`).not.toContain(key);
      expect(DEFAULT_SETTINGS[key]).toBeUndefined();
    }
  });

  it("aiSystemPrompt：八代历史默认都映射为当前默认，自定义文本原样保留", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    for (const legacy of [
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V2,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V3,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V4,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V5,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V6,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V7,
      LEGACY_DEFAULT_AI_SYSTEM_PROMPT_V8
    ]) {
      expect(normalizeSettings({ ...DEFAULT_SETTINGS, aiSystemPrompt: legacy }).aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    }
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, aiSystemPrompt: "我的自定义人设" }).aiSystemPrompt).toBe("我的自定义人设");
  });

  it("新装缺键：aiSystemPrompt 保持留空，playerAiQuickPrompt 回落默认", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const out = normalizeSettings({ ...DEFAULT_SETTINGS });
    expect(out.aiSystemPrompt).toBe("");
    expect(out.playerAiQuickPrompt).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
  });

  it("清空保存：aiSystemPrompt 空串保持留空，playerAiQuickPrompt 空串回落当前默认", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const out = normalizeSettings({ ...DEFAULT_SETTINGS, aiSystemPrompt: "  ", playerAiQuickPrompt: "" });
    expect(out.aiSystemPrompt).toBe("");
    expect(out.playerAiQuickPrompt).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
  });

  it("normalizeSettingField / buildDefaultPreferencePatch / normalizeSettingsPatch 单源一致", async () => {
    const { normalizeSettingField, buildDefaultPreferencePatch, normalizeSettingsPatch, normalizeSettings } =
      await loadSchemaModule();
    expect(normalizeSettingField("aiSystemPrompt", "   ")).toBe("");
    expect(normalizeSettingField("aiSystemPrompt", LEGACY_DEFAULT_AI_SYSTEM_PROMPT)).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(normalizeSettingField("aiSystemPrompt", " 自定义提示词 ")).toBe("自定义提示词");
    expect(normalizeSettingField("enablePlayerAiQuickAction", "truthy")).toBe(false);
    expect(normalizeSettingField("includeTimestampInBody", undefined)).toBe(true);
    expect(normalizeSettingField("includeTimestampInBody", false)).toBe(false);
    expect(normalizeSettingField("enableDebugLogs", undefined)).toBe(false);

    const patchA = buildDefaultPreferencePatch();
    expect(patchA).not.toHaveProperty("aiSystemPrompt");
    expect(patchA).not.toHaveProperty("playerAiQuickPrompt");
    expect(patchA).not.toHaveProperty("noteExportTemplate");
    expect(patchA).not.toHaveProperty("noteCustomPrompt");
    expect(patchA).not.toHaveProperty("subtitleTranslateGlossary");
    expect(patchA).not.toHaveProperty("obsidianVaultName");
    expect(patchA).not.toHaveProperty("obsidianFolder");
    expect(patchA).not.toHaveProperty("noteDownloadSubdir");
    expect(patchA).not.toHaveProperty("shortcuts");
    expect(patchA).not.toHaveProperty("enableAgentBridge");
    expect(patchA).not.toHaveProperty("chatHistoryMaxCount");
    expect(patchA).not.toHaveProperty("videoCacheMaxMb");
    expect(patchA).not.toHaveProperty("defaultModel");
    expect(patchA).not.toHaveProperty("liveLowBandwidth");
    expect(patchA).not.toHaveProperty("asrAutoFallback");

    expect(patchA.readerThemeUserSet).toBe(DEFAULT_SETTINGS.readerThemeUserSet);
    expect(patchA.customPanelWidthEnabled).toBe(DEFAULT_SETTINGS.customPanelWidthEnabled);
    expect(patchA.customPanelWidth).toBe(DEFAULT_SETTINGS.customPanelWidth);
    expect(patchA.liveInterpretDisplayMode).toBe(DEFAULT_SETTINGS.liveInterpretDisplayMode);
    expect(patchA.liveInterpretFontScale).toBe(DEFAULT_SETTINGS.liveInterpretFontScale);
    expect(patchA.liveInterpretBlurSecondary).toBe(DEFAULT_SETTINGS.liveInterpretBlurSecondary);
    expect(patchA.liveInterpretTextColor).toBe(DEFAULT_SETTINGS.liveInterpretTextColor);
    expect(patchA.liveInterpretStrokeStyle).toBe(DEFAULT_SETTINGS.liveInterpretStrokeStyle);
    expect(patchA.liveInterpretBgOpacity).toBe(DEFAULT_SETTINGS.liveInterpretBgOpacity);
    expect(patchA.liveInterpretPositionPreset).toBe(DEFAULT_SETTINGS.liveInterpretPositionPreset);
    expect(patchA.liveInterpretProportionalScale).toBe(DEFAULT_SETTINGS.liveInterpretProportionalScale);
    expect(patchA.liveInterpretFadeTransition).toBe(DEFAULT_SETTINGS.liveInterpretFadeTransition);

    expect(
      normalizeSettings({ ...DEFAULT_SETTINGS, customPanelWidth: 460, customPanelWidthEnabled: false })
        .customPanelWidthEnabled
    ).toBe(true);
    expect(
      normalizeSettingsPatch({
        subtitleTranslateProviderId: "bilibili-index-translate",
        subtitleTranslateModel: "bogus-model"
      })
    ).toEqual({
      subtitleTranslateProviderId: "bilibili-index-translate",
      subtitleTranslateModel: "Index-Translate-35B-A3B"
    });
  });
});

describe("normalizeReaderContentWidth", () => {
  it("standard / fill 放行，非法值回落 standard，且纳入恢复默认载荷", async () => {
    const { normalizeReaderContentWidth } = await import("@biliscript/core/settings/validators");
    const { buildDefaultPreferencePatch, normalizeSettingsPatch } = await import("@biliscript/core/settings/schema");

    expect(DEFAULT_SETTINGS.readerContentWidth).toBe("standard");
    expect(normalizeReaderContentWidth("fill")).toBe("fill");
    expect(normalizeReaderContentWidth("standard")).toBe("standard");
    expect(normalizeReaderContentWidth("wide")).toBe("standard");
    expect(normalizeReaderContentWidth(null)).toBe("standard");
    expect(normalizeSettingsPatch({ readerContentWidth: "fill" })).toEqual({ readerContentWidth: "fill" });
    expect(normalizeSettingsPatch({ readerContentWidth: "bogus" })).toEqual({ readerContentWidth: "standard" });
    expect(buildDefaultPreferencePatch().readerContentWidth).toBe("standard");
  });
});

describe("normalizeReaderTableDisplay", () => {
  it("auto / wrap / scroll 放行，非法值回落 auto，且纳入恢复默认载荷", async () => {
    const { normalizeReaderTableDisplay } = await import("@biliscript/core/settings/validators");
    const { buildDefaultPreferencePatch, normalizeSettingsPatch } = await import("@biliscript/core/settings/schema");

    expect(DEFAULT_SETTINGS.readerTableDisplay).toBe("auto");
    expect(normalizeReaderTableDisplay("wrap")).toBe("wrap");
    expect(normalizeReaderTableDisplay("scroll")).toBe("scroll");
    expect(normalizeReaderTableDisplay("wide")).toBe("auto");
    expect(normalizeReaderTableDisplay(null)).toBe("auto");
    expect(normalizeSettingsPatch({ readerTableDisplay: "wrap" })).toEqual({ readerTableDisplay: "wrap" });
    expect(normalizeSettingsPatch({ readerTableDisplay: "bogus" })).toEqual({ readerTableDisplay: "auto" });
    expect(buildDefaultPreferencePatch().readerTableDisplay).toBe("auto");
  });
});

describe("normalizeReaderTheme", () => {
  it("bilibili/system/light/dark 原样放行；退役值 flyme 收敛为 bilibili", async () => {
    const { normalizeReaderTheme } = await import("@biliscript/core/settings/validators");
    expect(normalizeReaderTheme("flyme")).toBe("bilibili");
    expect(normalizeReaderTheme("bilibili")).toBe("bilibili");
    expect(normalizeReaderTheme("system")).toBe("system");
    expect(normalizeReaderTheme("light")).toBe("light");
    expect(normalizeReaderTheme("dark")).toBe("dark");
  });

  it("非法值回落 bilibili", async () => {
    const { normalizeReaderTheme } = await import("@biliscript/core/settings/validators");
    for (const dirty of ["neon", "", null, undefined, 1, {}, []]) {
      expect(normalizeReaderTheme(dirty), `脏值 ${JSON.stringify(dirty)} 应回落 bilibili`).toBe("bilibili");
    }
  });

  it("已退役纸色档 paper 归一为 bilibili", async () => {
    const { normalizeReaderTheme } = await import("@biliscript/core/settings/validators");
    expect(normalizeReaderTheme("paper")).toBe("bilibili");
  });
});

describe("normalizeChatInputGlow", () => {
  it("布尔值原样放行，默认/缺失值回落 true，仅显式 false 返回 false", async () => {
    const { normalizeChatInputGlow } = await import("@biliscript/core/settings/validators");
    expect(normalizeChatInputGlow(true)).toBe(true);
    expect(normalizeChatInputGlow(false)).toBe(false);
    expect(normalizeChatInputGlow(undefined)).toBe(true);
    expect(normalizeChatInputGlow(null)).toBe(true);
    expect(normalizeChatInputGlow("")).toBe(true);
  });
});

describe("normalizeSettings：外观色板归一", () => {
  it("readerPalette=editorial 放行，非法/缺失值归一为 flyme", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(normalizeSettings({ readerPalette: "editorial" }).readerPalette).toBe("editorial");
    for (const dirty of ["neon", "", null, undefined]) {
      const out = normalizeSettings({ readerPalette: dirty });
      expect(out.readerPalette, `readerPalette ${JSON.stringify(dirty)}`).toBe("flyme");
    }
  });

  it("写路径同口径：saveSettings 落盘的 readerPalette 经归一步骤收敛", async () => {
    const { saveSettings } = await loadStoreModule();

    await saveSettings({ readerPalette: "neon" });

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    expect(syncSetMock.mock.calls[0][0].readerPalette).toBe("flyme");

    await saveSettings({ readerPalette: "editorial" });
    expect(syncSetMock.mock.calls[1][0].readerPalette).toBe("editorial");
  });
});

describe("normalizeSettings：两个一次性状态位", () => {
  it("searchPresetsAutoActivated：缺省/脏值回落 false，显式 true 保留", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(DEFAULT_SETTINGS.searchPresetsAutoActivated).toBe(false);
    expect(normalizeSettings({}).searchPresetsAutoActivated).toBe(false);
    expect(normalizeSettings({ searchPresetsAutoActivated: true }).searchPresetsAutoActivated).toBe(true);
    for (const dirty of ["true", 1, 0, null, undefined, {}]) {
      expect(
        normalizeSettings({ searchPresetsAutoActivated: dirty }).searchPresetsAutoActivated,
        `脏值 ${JSON.stringify(dirty)} 应回落 false`
      ).toBe(false);
    }
  });

  it("写路径：searchPresetsAutoActivated 在白名单内且经归一化落盘", async () => {
    const { saveSettings } = await loadStoreModule();

    await saveSettings({ searchPresetsAutoActivated: true });

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted).toHaveProperty("searchPresetsAutoActivated", true);
  });
});

describe("normalizeSettings 是唯一归一化路径", () => {
  it("读路径：getMergedSettings 输出等于对原始合并结果应用 normalizeSettings", async () => {
    const { getMergedSettings } = await loadStoreModule();
    const { normalizeSettings } = await loadSchemaModule();
    const stored = {
      aiSystemPrompt: LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
      overviewSummaryMode: "bogus",
      aiThinkingLevel: "high",
      readerTheme: "not-a-theme",
      unknownKey: "passthrough"
    };
    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults, ...stored }));

    const merged = await getMergedSettings();
    const rawMerge = { ...DEFAULT_SETTINGS, ...stored };
    expect(merged).toEqual(normalizeSettings(rawMerge));
    expect(merged.aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(merged.overviewSummaryMode).toBe("fast");
    expect(merged).not.toHaveProperty("aiThinkingLevel");
  });

  it("写路径同口径：全量写回带退役 readerTheme=flyme 时归一为 bilibili", async () => {
    const { saveSettings } = await loadStoreModule();
    const { normalizeSettings } = await loadSchemaModule();
    const payload = { ...DEFAULT_SETTINGS, readerTheme: "flyme" };

    await saveSettings(payload);

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    expect(syncSetMock.mock.calls[0][0]).toEqual(normalizeSettings(payload));
    expect(syncSetMock.mock.calls[0][0].readerTheme).toBe("bilibili");
  });

  it("写路径：全量 payload 落盘值等于 normalizeSettings 的输出", async () => {
    const { saveSettings } = await loadStoreModule();
    const { normalizeSettings } = await loadSchemaModule();
    const payload = {
      ...DEFAULT_SETTINGS,
      aiSystemPrompt: LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
      overviewSummaryMode: "bogus"
    };

    await saveSettings(payload);

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    expect(syncSetMock.mock.calls[0][0]).toEqual(normalizeSettings(payload));
    expect(syncSetMock.mock.calls[0][0].aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(syncSetMock.mock.calls[0][0].overviewSummaryMode).toBe("fast");
  });

  it("写路径：清空 aiSystemPrompt 落盘空串，playerAiQuickPrompt 回落当前默认", async () => {
    const { saveSettings } = await loadStoreModule();

    await saveSettings({
      ...DEFAULT_SETTINGS,
      aiSystemPrompt: "",
      playerAiQuickPrompt: ""
    });

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted.aiSystemPrompt).toBe("");
    expect(persisted.playerAiQuickPrompt).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
  });

  it("写路径：笔记导出字段被白名单丢弃，其余键照常落盘", async () => {
    const { saveSettings } = await loadStoreModule();

    await saveSettings({
      ...DEFAULT_SETTINGS,
      tags: "clippings,bilibili",
      includeHotCommentsInNote: true,
      includePlayerEmbedInNote: true,
      frontmatterFields: ["title"],
      fixedFrontmatterProperties: [{ key: "k", type: "text", value: "v" }],
      notePlaceholderSections: [{ title: "t", position: "before_intro", content: "c" }]
    });

    expect(syncSetMock).toHaveBeenCalledTimes(1);
    const persisted = syncSetMock.mock.calls[0][0];
    for (const key of [
      "tags",
      "includeHotCommentsInNote",
      "includePlayerEmbedInNote",
      "frontmatterFields",
      "fixedFrontmatterProperties",
      "notePlaceholderSections"
    ]) {
      expect(persisted, `${key} 不应落盘`).not.toHaveProperty(key);
    }
    expect(persisted.downloadFormat).toBe(DEFAULT_SETTINGS.downloadFormat);
    expect(persisted.includeDateInFilename).toBe(DEFAULT_SETTINGS.includeDateInFilename);
  });
});

describe("overviewSummaryMode：快速/深入值域与旧全局思考强度清理", () => {
  const MODES = ["fast", "deep"] as const;

  it("读路径：fast 与 deep 全部原样读回", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    for (const mode of MODES) {
      expect(normalizeSettings({ ...DEFAULT_SETTINGS, overviewSummaryMode: mode }).overviewSummaryMode, mode).toBe(mode);
    }
  });

  it("写路径：fast 与 deep 全部原样落盘", async () => {
    const { saveSettings } = await loadStoreModule();
    for (const mode of MODES) {
      syncSetMock.mockClear();
      await saveSettings({ overviewSummaryMode: mode });
      expect(syncSetMock.mock.calls[0][0], mode).toEqual({ overviewSummaryMode: mode });
    }
  });

  it("出厂默认 = fast；显式垃圾/空值同口径回落 fast", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(DEFAULT_SETTINGS.overviewSummaryMode).toBe("fast");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS }).overviewSummaryMode).toBe("fast");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, overviewSummaryMode: undefined }).overviewSummaryMode).toBe("fast");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, overviewSummaryMode: "" }).overviewSummaryMode).toBe("fast");
  });

  it("非法值回落 fast", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const { saveSettings } = await loadStoreModule();
    for (const bogus of ["bogus", "FAST", "", null, undefined, 3]) {
      expect(normalizeSettings({ ...DEFAULT_SETTINGS, overviewSummaryMode: bogus }).overviewSummaryMode, String(bogus)).toBe("fast");
    }
    for (const bogus of ["bogus", "FAST", "", null, 3]) {
      syncSetMock.mockClear();
      await saveSettings({ overviewSummaryMode: bogus });
      expect(syncSetMock.mock.calls[0][0], String(bogus)).toEqual({ overviewSummaryMode: "fast" });
    }
  });

  it("已移除的 aiThinkingLevel 在读路径与写路径都被清理", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const { saveSettings } = await loadStoreModule();
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, aiThinkingLevel: "high" })).not.toHaveProperty("aiThinkingLevel");
    syncSetMock.mockClear();
    await saveSettings({ aiThinkingLevel: "high" });
    expect(syncSetMock).not.toHaveBeenCalled();
    await saveSettings({ aiThinkingLevel: "high", overviewSummaryMode: "deep" });
    expect(syncSetMock).toHaveBeenCalledTimes(1);
    expect(syncSetMock.mock.calls[0][0]).toEqual({ overviewSummaryMode: "deep" });
  });
});

describe("initializeSettingsStorage 安装/更新迁移", () => {
  it("onInstalled 落盘归一化后的设置：LEGACY 提示词改写为当前默认，非法 overviewSummaryMode 回落 fast 并清理旧 aiThinkingLevel", async () => {
    await import("../../apps/extension/src/entry/background.js");
    const onInstalledListener = vi.mocked(chrome.runtime.onInstalled.addListener).mock
      .calls[0][0] as unknown as () => unknown;
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      aiSystemPrompt: LEGACY_DEFAULT_AI_SYSTEM_PROMPT,
      overviewSummaryMode: "bogus",
      aiThinkingLevel: "high"
    }));

    await onInstalledListener();

    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted.aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(persisted.aiSystemPrompt).not.toBe(LEGACY_DEFAULT_AI_SYSTEM_PROMPT);
    expect(persisted.overviewSummaryMode).toBe("fast");
    expect(persisted).not.toHaveProperty("aiThinkingLevel");
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      expect(persisted).toHaveProperty(key);
    }
  });

  it("存储中已是当前值的字段原样保留，不产生多余改写", async () => {
    await import("../../apps/extension/src/entry/background.js");
    const onInstalledListener = vi.mocked(chrome.runtime.onInstalled.addListener).mock
      .calls[0][0] as unknown as () => unknown;
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      downloadFormat: "srt",
      overviewSummaryMode: "deep"
    }));

    await onInstalledListener();

    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted.downloadFormat).toBe("srt");
    expect(persisted.overviewSummaryMode).toBe("deep");
  });

  it("onInstalled 新装迁移：aiSystemPrompt 保持留空（请求期按站点解析默认），playerAiQuickPrompt 回落当前默认", async () => {
    await import("../../apps/extension/src/entry/background.js");
    const onInstalledListener = vi.mocked(chrome.runtime.onInstalled.addListener).mock
      .calls[0][0] as unknown as () => unknown;
    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults }));

    await onInstalledListener();

    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted.aiSystemPrompt).toBe("");
    expect(persisted.playerAiQuickPrompt).toBe(DEFAULT_PLAYER_AI_QUICK_PROMPT);
    expect(persisted.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(persisted.subtitleTranslateModel).toBe("Index-Translate-35B-A3B");
  });

  it("onInstalled 存量空翻译配置迁入免 Key Index-Translate 且不覆盖通用 AI 默认平台", async () => {
    await import("../../apps/extension/src/entry/background.js");
    const onInstalledListener = vi.mocked(chrome.runtime.onInstalled.addListener).mock
      .calls[0][0] as unknown as () => unknown;
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      defaultModel: "deepseek-p1",
      defaultAiModel: "deepseek-chat",
      subtitleTranslateProviderId: "",
      subtitleTranslateModel: ""
    }));

    await onInstalledListener();

    const persisted = syncSetMock.mock.calls[0][0];
    expect(persisted.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(persisted.subtitleTranslateModel).toBe("Index-Translate-35B-A3B");
    expect(persisted.defaultModel).toBe("deepseek-p1");
    expect(persisted.defaultAiModel).toBe("deepseek-chat");
  });

  it("Firefox 初始化时恢复画面字幕偏好，保留云同步的侧栏偏好", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome?.runtime,
        getURL: vi.fn((path: string) => `moz-extension://test/${path}`)
      }
    });
    await import("../../apps/extension/src/entry/background.js");
    const onInstalledListener = vi.mocked(chrome.runtime.onInstalled.addListener).mock
      .calls[0][0] as unknown as () => unknown;
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      ocrEnabled: true,
      readerSplitLayout: true
    }));

    syncSetMock.mockClear();
    await onInstalledListener();
    const persisted = syncSetMock.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(persisted, "readerSplitLayout")).toBe(false);
    expect(persisted.ocrEnabled).toBe(true);
  });
});

describe("normalizeSettings：文摘面板排版设置归一", () => {
  it("readerFontSizeScale 限制在 70～130，缺失/非法回落 100", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(normalizeSettings({ readerFontSizeScale: 100 }).readerFontSizeScale).toBe(100);
    expect(normalizeSettings({ readerFontSizeScale: 60 }).readerFontSizeScale).toBe(70);
    expect(normalizeSettings({ readerFontSizeScale: 150 }).readerFontSizeScale).toBe(130);
    expect(normalizeSettings({ readerFontSizeScale: "invalid" }).readerFontSizeScale).toBe(100);
    expect(normalizeSettings({ readerFontSizeScale: null }).readerFontSizeScale).toBe(100);
  });

  it("chatLineHeight 限制在 120～200，缺失/非法回落 160", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(normalizeSettings({ chatLineHeight: 160 }).chatLineHeight).toBe(160);
    expect(normalizeSettings({ chatLineHeight: 100 }).chatLineHeight).toBe(120);
    expect(normalizeSettings({ chatLineHeight: 250 }).chatLineHeight).toBe(200);
    expect(normalizeSettings({ chatLineHeight: "bad" }).chatLineHeight).toBe(160);
    expect(normalizeSettings({ chatLineHeight: undefined }).chatLineHeight).toBe(160);
  });

  it("chatParagraphSpacing 限制在 4～20，缺失/非法回落 12", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    expect(normalizeSettings({ chatParagraphSpacing: 12 }).chatParagraphSpacing).toBe(12);
    expect(normalizeSettings({ chatParagraphSpacing: 2 }).chatParagraphSpacing).toBe(4);
    expect(normalizeSettings({ chatParagraphSpacing: 30 }).chatParagraphSpacing).toBe(20);
    expect(normalizeSettings({ chatParagraphSpacing: "" }).chatParagraphSpacing).toBe(12);
  });
});

describe("getMergedSettings：宽度自定义标记存量补齐", () => {
  it("只设宽度未设开关键 → 读路径按已自定义对待", async () => {
    const { getMergedSettings } = await loadStoreModule();
    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults, customPanelWidth: 460 }));

    const merged = await getMergedSettings();

    expect(merged.customPanelWidth).toBe(460);
    expect(merged.customPanelWidthEnabled).toBe(true);
  });

  it("宽度为默认值（540）时不置位：未自定义保持默认几何", async () => {
    const { getMergedSettings } = await loadStoreModule();
    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults, customPanelWidth: 540 }));

    const merged = await getMergedSettings();

    expect(merged.customPanelWidthEnabled).toBe(false);
  });

  it("显式恢复默认（宽度 540 + 标记 false）读回不再置位", async () => {
    const { getMergedSettings } = await loadStoreModule();
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      customPanelWidth: 540,
      customPanelWidthEnabled: false
    }));

    const merged = await getMergedSettings();

    expect(merged.customPanelWidthEnabled).toBe(false);
  });

  it("显式 true 原样保留（含宽度恰为默认值的显式自定义）", async () => {
    const { getMergedSettings } = await loadStoreModule();
    syncGetMock.mockImplementation(async (defaults) => ({
      ...defaults,
      customPanelWidth: 540,
      customPanelWidthEnabled: true
    }));

    const merged = await getMergedSettings();

    expect(merged.customPanelWidthEnabled).toBe(true);
  });
});

describe("normalizeDetachedWindowMode 与 detachedWindowMode 持久化", () => {
  it("normalizeSettings / getMergedSettings / saveSettings 正确规范化并落盘 detachedWindowMode", async () => {
    const { normalizeSettings } = await loadSchemaModule();
    const { getMergedSettings } = await loadStoreModule();
    const { saveSettings } = await loadStoreModule();
    expect(DEFAULT_SETTINGS.detachedWindowMode).toBe("pip");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, detachedWindowMode: "popup" }).detachedWindowMode).toBe("popup");
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, detachedWindowMode: "invalid" }).detachedWindowMode).toBe("pip");

    syncGetMock.mockImplementationOnce(async (defaults) => ({ ...defaults, detachedWindowMode: "popup" }));
    const merged = await getMergedSettings();
    expect(merged.detachedWindowMode).toBe("popup");

    await saveSettings({ detachedWindowMode: "popup" });
    expect(syncSetMock).toHaveBeenCalledWith({ detachedWindowMode: "popup" });

    await saveSettings({ detachedWindowMode: "bogus" });
    expect(syncSetMock).toHaveBeenCalledWith({ detachedWindowMode: "pip" });
  });
});

describe("视频笔记与统一导出 7 个设置字段归一化与重置（#22）", () => {
  it("DEFAULT_SETTINGS 暴露 7 个视频笔记字段的预期默认值", () => {
    expect(DEFAULT_SETTINGS.playerAiActionMode).toBe("summary");
    expect(DEFAULT_SETTINGS.playerAiAutoExportNote).toBe(false);
    expect(DEFAULT_SETTINGS.notePromptPreset).toBe("general");
    expect(DEFAULT_SETTINGS.noteCustomPrompt).toBe("");
    expect(DEFAULT_SETTINGS.noteExportTarget).toBe("download");
    expect(DEFAULT_SETTINGS.noteDownloadSubdir).toBe("");
    expect(DEFAULT_SETTINGS.noteIncludeKeyframes).toBe(false);
  });

  it("playerAiActionMode、notePromptPreset、noteExportTarget 与布尔字段正确放行合法值并回退脏值", async () => {
    const validators = await import("@biliscript/core/settings/validators");
    expect(validators.normalizePlayerAiActionMode("summary")).toBe("summary");
    expect(validators.normalizePlayerAiActionMode("note")).toBe("note");
    expect(validators.normalizePlayerAiActionMode("invalid")).toBe("summary");
    expect(validators.normalizePlayerAiActionMode(null)).toBe("summary");

    expect(validators.normalizePlayerAiAutoExportNote(true)).toBe(true);
    expect(validators.normalizePlayerAiAutoExportNote(false)).toBe(false);
    expect(validators.normalizePlayerAiAutoExportNote("true")).toBe(false);

    expect(validators.normalizeNotePromptPreset("general")).toBe("general");
    expect(validators.normalizeNotePromptPreset("tutorial")).toBe("tutorial");
    expect(validators.normalizeNotePromptPreset("course")).toBe("course");
    expect(validators.normalizeNotePromptPreset("opinion")).toBe("opinion");
    expect(validators.normalizeNotePromptPreset("custom")).toBe("custom");
    expect(validators.normalizeNotePromptPreset("unknown")).toBe("general");
    expect(validators.normalizeNotePromptPreset(42)).toBe("general");

    expect(validators.normalizeNoteExportTarget("download")).toBe("download");
    expect(validators.normalizeNoteExportTarget("obsidian")).toBe("obsidian");
    expect(validators.normalizeNoteExportTarget("notion")).toBe("download");
    expect(validators.normalizeNoteExportTarget(undefined)).toBe("download");

    expect(validators.normalizeNoteIncludeKeyframes(true)).toBe(true);
    expect(validators.normalizeNoteIncludeKeyframes(false)).toBe(false);
    expect(validators.normalizeNoteIncludeKeyframes(1)).toBe(false);
  });

  it("noteCustomPrompt 规范化换行并按 UTF-8 4096 字节边界安全截断多字节字符", async () => {
    const { normalizeNoteCustomPrompt, MAX_NOTE_CUSTOM_PROMPT_BYTES } = await import("@biliscript/core/settings/validators");
    expect(MAX_NOTE_CUSTOM_PROMPT_BYTES).toBe(4096);
    expect(normalizeNoteCustomPrompt(null)).toBe("");
    expect(normalizeNoteCustomPrompt("  第一行\r\n第二行\r第三行  ")).toBe("第一行\n第二行\n第三行");

    const hugeCjk = "笔记".repeat(1200);
    const truncated = normalizeNoteCustomPrompt(hugeCjk);
    const byteLength = new TextEncoder().encode(truncated).length;
    expect(byteLength).toBeLessThanOrEqual(4096);
    expect(byteLength).toBeGreaterThan(4080);
    expect(truncated.endsWith("\uFFFD")).toBe(false);
  });

  it.each([
    ["BiliScript-Notes", "BiliScript-Notes"],
    ["\\BiliScript\\Notes\\2026\\", "BiliScript/Notes/2026"],
    ["../../etc", "etc"],
    ["D:\\Notes", "Notes"],
    ["C:\\Users\\Alice\\Notes", "Users/Alice/Notes"],
    ["a//b/..", "a/b"],
    ["a/./b", "a/b"],
    ["foo/<bad>:name|?*", "foo/badname"],
    ["foo\u0000\u001f/bar...", "foo/bar"],
    ["CON/NUL/PRN/COM1/LPT9/valid", "valid"],
    ["../../../", ""],
    ["C:", ""],
    [null, ""],
    [123, ""]
  ])("noteDownloadSubdir 路径清洗：%j -> %j", async (input, expected) => {
    const { normalizeNoteDownloadSubdir } = await import("@biliscript/core/settings/validators");
    expect(normalizeNoteDownloadSubdir(input)).toBe(expected);
  });

  it("noteDownloadSubdir 超长路径截断在 120 字符内且不遗留尾部斜杠或非法段", async () => {
    const { normalizeNoteDownloadSubdir, MAX_NOTE_DOWNLOAD_SUBDIR_LENGTH } = await import("@biliscript/core/settings/validators");
    expect(MAX_NOTE_DOWNLOAD_SUBDIR_LENGTH).toBe(120);
    const longPath = `${"a".repeat(119)}/sub`;
    const normalized = normalizeNoteDownloadSubdir(longPath);
    expect(normalized.length).toBeLessThanOrEqual(120);
    expect(normalized.endsWith("/")).toBe(false);
    expect(normalized).toBe("a".repeat(119));
  });

  it("normalizeSettings、normalizeSettingsPatch 与 buildDefaultPreferencePatch 覆盖全部 7 个字段", async () => {
    const { normalizeSettings, normalizeSettingsPatch, buildDefaultPreferencePatch } = await loadSchemaModule();
    const normalized = normalizeSettings({
      ...DEFAULT_SETTINGS,
      playerAiActionMode: "note",
      playerAiAutoExportNote: true,
      notePromptPreset: "course",
      noteCustomPrompt: "  自定义要求  ",
      noteExportTarget: "obsidian",
      noteDownloadSubdir: "D:\\BiliScript\\Notes",
      noteIncludeKeyframes: true
    });
    expect(normalized.playerAiActionMode).toBe("note");
    expect(normalized.playerAiAutoExportNote).toBe(true);
    expect(normalized.notePromptPreset).toBe("course");
    expect(normalized.noteCustomPrompt).toBe("自定义要求");
    expect(normalized.noteExportTarget).toBe("obsidian");
    expect(normalized.noteDownloadSubdir).toBe("BiliScript/Notes");
    expect(normalized.noteIncludeKeyframes).toBe(true);

    const patch = normalizeSettingsPatch({
      playerAiActionMode: "bogus",
      playerAiAutoExportNote: "yes",
      notePromptPreset: "invalid",
      noteCustomPrompt: "ok",
      noteExportTarget: "bad",
      noteDownloadSubdir: "../../vault",
      noteIncludeKeyframes: true
    });
    expect(patch).toEqual({
      playerAiActionMode: "summary",
      playerAiAutoExportNote: false,
      notePromptPreset: "general",
      noteCustomPrompt: "ok",
      noteExportTarget: "download",
      noteDownloadSubdir: "vault",
      noteIncludeKeyframes: true
    });

    const resetPatch = buildDefaultPreferencePatch();
    expect(resetPatch.playerAiActionMode).toBe("summary");
    expect(resetPatch.playerAiAutoExportNote).toBe(false);
    expect(resetPatch.notePromptPreset).toBe("general");
    expect(resetPatch).not.toHaveProperty("noteCustomPrompt");
    expect(resetPatch.noteExportTarget).toBe("download");
    expect(resetPatch).not.toHaveProperty("noteDownloadSubdir");
    expect(resetPatch.noteIncludeKeyframes).toBe(false);
    expect(resetPatch.noteIncludeDateInFilename).toBe(true);
  });

  it("noteIncludeDateInFilename 首次读取未落盘时继承 includeDateInFilename，已落盘后彼此独立", async () => {
    const { getMergedSettings } = await loadStoreModule();
    const { mergeSettingsWithDefaults } = await loadSchemaModule();
    expect(
      mergeSettingsWithDefaults({ includeDateInFilename: false }).noteIncludeDateInFilename
    ).toBe(false);
    expect(
      mergeSettingsWithDefaults({
        includeDateInFilename: false,
        noteIncludeDateInFilename: true
      }).noteIncludeDateInFilename
    ).toBe(true);
    expect(
      mergeSettingsWithDefaults({
        includeDateInFilename: true,
        noteIncludeDateInFilename: false
      }).noteIncludeDateInFilename
    ).toBe(false);

    vi.stubGlobal("chrome", {
      storage: {
        sync: {
          get: vi.fn(async (defaults?: Record<string, unknown>) => ({
            ...(defaults ?? {}),
            includeDateInFilename: false
          }))
        }
      }
    });
    const migrated = await getMergedSettings();
    expect(migrated.includeDateInFilename).toBe(false);
    expect(migrated.noteIncludeDateInFilename).toBe(false);
  });
});

describe("timestampSeekAutoPlay：默认值、归一化与配置备份恢复", () => {
  it("默认开启，非法值回落 true，恢复默认补丁包含 true", async () => {
    const { normalizeSettings, normalizeSettingsPatch, buildDefaultPreferencePatch } = await loadSchemaModule();
    expect(DEFAULT_SETTINGS.timestampSeekAutoPlay).toBe(true);
    expect(normalizeSettings({}).timestampSeekAutoPlay).toBe(true);
    expect(normalizeSettings({ timestampSeekAutoPlay: false }).timestampSeekAutoPlay).toBe(false);
    expect(normalizeSettings({ timestampSeekAutoPlay: "invalid" }).timestampSeekAutoPlay).toBe(true);
    expect(normalizeSettingsPatch({ timestampSeekAutoPlay: false })).toEqual({ timestampSeekAutoPlay: false });
    expect(normalizeSettingsPatch({ timestampSeekAutoPlay: "invalid" })).toEqual({ timestampSeekAutoPlay: true });
    expect(buildDefaultPreferencePatch().timestampSeekAutoPlay).toBe(true);
  });

  it("配置导出与导入完整往返 timestampSeekAutoPlay", async () => {
    const {
      exportConfigBackup,
      importConfigBackup,
      parseAndValidateConfigBackup,
      serializeConfigBackup
    } = await import("../../apps/extension/src/core/config-backup.js");
    const syncData: Record<string, unknown> = { timestampSeekAutoPlay: false };
    const localData: Record<string, unknown> = {};
    const makeArea = (store: Record<string, unknown>) => ({
      get: async (keys?: string | string[] | Record<string, unknown> | null) => {
        if (keys === null || keys === undefined) return { ...store };
        if (typeof keys === "string") return keys in store ? { [keys]: store[keys] } : {};
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (key in store) out[key] = store[key];
          }
          return out;
        }
        const out: Record<string, unknown> = {};
        for (const [key, fallback] of Object.entries(keys)) {
          out[key] = key in store ? store[key] : fallback;
        }
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          delete store[key];
        }
      }
    });
    const sourceStorage = { sync: makeArea(syncData), local: makeArea(localData) };
    const exported = await exportConfigBackup({ storage: sourceStorage });
    expect(exported.settings.timestampSeekAutoPlay).toBe(false);

    const parsed = parseAndValidateConfigBackup(serializeConfigBackup(exported));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const targetSync: Record<string, unknown> = { timestampSeekAutoPlay: true };
    const targetLocal: Record<string, unknown> = {};
    const targetStorage = { sync: makeArea(targetSync), local: makeArea(targetLocal) };
    await importConfigBackup(parsed, { mode: "merge", storage: targetStorage });
    expect(targetSync.timestampSeekAutoPlay).toBe(false);
  });

  it("merge 模式导入备份时，缺少 noteIncludeDateInFilename 仍继承旧键 includeDateInFilename=false", async () => {
    const {
      importConfigBackup,
      parseAndValidateConfigBackup,
      serializeConfigBackup
    } = await import("../../apps/extension/src/core/config-backup.js");
    const makeArea = (store: Record<string, unknown>) => ({
      get: async (keys?: string | string[] | Record<string, unknown> | null) => {
        if (keys === null || keys === undefined) return { ...store };
        if (typeof keys === "string") return keys in store ? { [keys]: store[keys] } : {};
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (key in store) out[key] = store[key];
          }
          return out;
        }
        const out: Record<string, unknown> = {};
        for (const [key, fallback] of Object.entries(keys)) {
          out[key] = key in store ? store[key] : fallback;
        }
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          delete store[key];
        }
      }
    });

    const parsed = parseAndValidateConfigBackup(
      serializeConfigBackup({
        app: "biliscript",
        schemaVersion: 1,
        exportedAt: "2026-04-01T00:00:00.000Z",
        includesSecrets: false,
        settings: { includeDateInFilename: false }
      })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const targetSync: Record<string, unknown> = { includeDateInFilename: false };
    const targetLocal: Record<string, unknown> = {};
    const targetStorage = { sync: makeArea(targetSync), local: makeArea(targetLocal) };
    const result = await importConfigBackup(parsed, { mode: "merge", storage: targetStorage });
    expect(result.settings.includeDateInFilename).toBe(false);
    expect(result.settings.noteIncludeDateInFilename).toBe(false);
  });
});

describe("readerBilingualTargetLang 与显式单/双语 downloadFormat 归一化", () => {
  it("downloadFormat 接受全部 7 种显式单/双语与仅副轨枚举值，非法值回退 srt", async () => {
    const { normalizeSettings, normalizeSettingsPatch } = await loadSchemaModule();
    expect(DEFAULT_SETTINGS.downloadFormat).toBe("srt");
    expect(normalizeSettings({ downloadFormat: "srt" }).downloadFormat).toBe("srt");
    expect(normalizeSettings({ downloadFormat: "srt-bilingual" }).downloadFormat).toBe("srt-bilingual");
    expect(normalizeSettings({ downloadFormat: "vtt" }).downloadFormat).toBe("vtt");
    expect(normalizeSettings({ downloadFormat: "vtt-bilingual" }).downloadFormat).toBe("vtt-bilingual");
    expect(normalizeSettings({ downloadFormat: "vtt-secondary" }).downloadFormat).toBe("vtt-secondary");
    expect(normalizeSettings({ downloadFormat: "txt" }).downloadFormat).toBe("txt");
    expect(normalizeSettings({ downloadFormat: "txt-bilingual" }).downloadFormat).toBe("txt-bilingual");
    expect(normalizeSettings({ downloadFormat: "ass" }).downloadFormat).toBe("srt");
    expect(normalizeSettingsPatch({ downloadFormat: "txt-bilingual" })).toEqual({
      downloadFormat: "txt-bilingual"
    });
  });

  it("readerBilingualTargetLang 首次读取缺省平滑继承 liveInterpretTargetLang，独立保存且纳入恢复默认偏好", async () => {
    const {
      normalizeSettings,
      normalizeSettingsPatch,
      buildDefaultPreferencePatch
    } = await loadSchemaModule();
    const { getMergedSettings } = await loadStoreModule();
    expect(DEFAULT_SETTINGS.readerBilingualTargetLang).toBe("zh");
    expect(normalizeSettings({}).readerBilingualTargetLang).toBe("zh");
    expect(normalizeSettings({ liveInterpretTargetLang: "ja" }).readerBilingualTargetLang).toBe("ja");
    expect(
      normalizeSettings({ liveInterpretTargetLang: "ja", readerBilingualTargetLang: null }).readerBilingualTargetLang
    ).toBe("ja");
    expect(
      normalizeSettings({ liveInterpretTargetLang: "invalid", readerBilingualTargetLang: null })
        .readerBilingualTargetLang
    ).toBe("zh");
    expect(
      normalizeSettings({ liveInterpretTargetLang: "ja", readerBilingualTargetLang: "en" })
    ).toMatchObject({
      liveInterpretTargetLang: "ja",
      readerBilingualTargetLang: "en"
    });
    expect(normalizeSettingsPatch({ readerBilingualTargetLang: "fr" })).toEqual({
      readerBilingualTargetLang: "fr"
    });
    expect(normalizeSettingsPatch({ readerBilingualTargetLang: "en-US" })).toEqual({
      readerBilingualTargetLang: "zh"
    });
    expect(buildDefaultPreferencePatch().readerBilingualTargetLang).toBe("zh");

    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      storage: {
        ...globalThis.chrome?.storage,
        sync: {
          ...globalThis.chrome?.storage?.sync,
          get: vi.fn(async (defaults?: Record<string, unknown>) => ({
            ...(defaults ?? {}),
            liveInterpretTargetLang: "ko"
          }))
        }
      }
    });
    const migrated = await getMergedSettings();
    expect(migrated.liveInterpretTargetLang).toBe("ko");
    expect(migrated.readerBilingualTargetLang).toBe("ko");
  });

  it("asrAutoFallback 三档策略默认 on-demand，旧布尔值无损迁移 true→always、false→on-demand，读写与 onInstalled 口径一致", async () => {
    const {
      normalizeAsrAutoFallback,
      shouldAutoTranscribeOnVideoOpen,
      shouldAutoTranscribeOnDemand
    } = await import("@biliscript/core/settings/validators");
    const { normalizeSettings, normalizeSettingsPatch } = await loadSchemaModule();
    const { getMergedSettings, saveSettings } = await loadStoreModule();

    expect(DEFAULT_SETTINGS.asrAutoFallback).toBe("on-demand");
    expect(normalizeAsrAutoFallback(true)).toBe("always");
    expect(normalizeAsrAutoFallback(false)).toBe("on-demand");
    expect(normalizeAsrAutoFallback("always")).toBe("always");
    expect(normalizeAsrAutoFallback("on-demand")).toBe("on-demand");
    expect(normalizeAsrAutoFallback("manual")).toBe("manual");
    expect(normalizeAsrAutoFallback("invalid")).toBe("on-demand");
    expect(normalizeAsrAutoFallback(undefined)).toBe("on-demand");

    expect(shouldAutoTranscribeOnVideoOpen("always")).toBe(true);
    expect(shouldAutoTranscribeOnVideoOpen(true)).toBe(true);
    expect(shouldAutoTranscribeOnVideoOpen("on-demand")).toBe(false);
    expect(shouldAutoTranscribeOnVideoOpen(false)).toBe(false);
    expect(shouldAutoTranscribeOnVideoOpen("manual")).toBe(false);

    expect(shouldAutoTranscribeOnDemand("always")).toBe(true);
    expect(shouldAutoTranscribeOnDemand("on-demand")).toBe(true);
    expect(shouldAutoTranscribeOnDemand(false)).toBe(true);
    expect(shouldAutoTranscribeOnDemand("manual")).toBe(false);

    expect(normalizeSettings({ asrAutoFallback: true }).asrAutoFallback).toBe("always");
    expect(normalizeSettings({ asrAutoFallback: false }).asrAutoFallback).toBe("on-demand");
    expect(normalizeSettings({ asrAutoFallback: "manual" }).asrAutoFallback).toBe("manual");
    expect(normalizeSettingsPatch({ asrAutoFallback: true })).toEqual({ asrAutoFallback: "always" });
    expect(normalizeSettingsPatch({ asrAutoFallback: false })).toEqual({ asrAutoFallback: "on-demand" });

    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults, asrAutoFallback: true }));
    expect((await getMergedSettings()).asrAutoFallback).toBe("always");

    syncGetMock.mockImplementation(async (defaults) => ({ ...defaults, asrAutoFallback: false }));
    expect((await getMergedSettings()).asrAutoFallback).toBe("on-demand");

    syncSetMock.mockClear();
    await saveSettings({ asrAutoFallback: "manual" });
    expect(syncSetMock).toHaveBeenCalledWith({ asrAutoFallback: "manual" });
  });

  it("enableWatchLaterRemoveButton 默认关闭，归一化校验与 .json 配置备份导入导出兼容", async () => {
    const {
      SETTINGS_SCHEMA,
      normalizeSettingField,
      normalizeSettings,
      normalizeSettingsPatch
    } = await loadSchemaModule();
    const {
      exportConfigBackup,
      importConfigBackup,
      parseAndValidateConfigBackup,
      serializeConfigBackup
    } = await import("../../apps/extension/src/core/config-backup.js");
    const { createMemoryStorageArea } = await import("../helpers/memory-storage-area.js");

    expect(DEFAULT_SETTINGS.enableWatchLaterRemoveButton).toBe(false);
    expect(SETTINGS_SCHEMA.enableWatchLaterRemoveButton.defaultValue).toBe(false);
    expect(SETTINGS_SCHEMA.enableWatchLaterRemoveButton.resetPreference).toBe(true);
    expect(normalizeSettingField("enableWatchLaterRemoveButton", true)).toBe(true);
    expect(normalizeSettingField("enableWatchLaterRemoveButton", false)).toBe(false);
    expect(normalizeSettingField("enableWatchLaterRemoveButton", "truthy")).toBe(false);
    expect(normalizeSettingField("enableWatchLaterRemoveButton", undefined)).toBe(false);
    expect(normalizeSettings({}).enableWatchLaterRemoveButton).toBe(false);
    expect(normalizeSettingsPatch({ enableWatchLaterRemoveButton: true })).toEqual({
      enableWatchLaterRemoveButton: true
    });

    const sourceSyncMap = new Map<string, unknown>([["enableWatchLaterRemoveButton", true]]);
    const sourceStorage = {
      sync: createMemoryStorageArea(sourceSyncMap),
      local: createMemoryStorageArea(new Map())
    };
    const exported = await exportConfigBackup({ storage: sourceStorage });
    expect(exported.settings.enableWatchLaterRemoveButton).toBe(true);

    const parsed = parseAndValidateConfigBackup(serializeConfigBackup(exported));
    expect(parsed.ok).toBe(true);
    const validParsed = parsed as Extract<typeof parsed, { ok: true }>;

    const targetSyncMap = new Map<string, unknown>([["enableWatchLaterRemoveButton", false]]);
    const targetStorage = {
      sync: createMemoryStorageArea(targetSyncMap),
      local: createMemoryStorageArea(new Map())
    };
    await importConfigBackup(validParsed, { mode: "merge", storage: targetStorage });
    expect(targetSyncMap.get("enableWatchLaterRemoveButton")).toBe(true);

    const legacyParsed = parseAndValidateConfigBackup(
      serializeConfigBackup({
        app: "biliscript",
        schemaVersion: 1,
        exportedAt: "2026-12-10T00:00:00.000Z",
        includesSecrets: false,
        settings: { readerTheme: "dark" }
      })
    );
    expect(legacyParsed.ok).toBe(true);
    const validLegacy = legacyParsed as Extract<typeof legacyParsed, { ok: true }>;
    await importConfigBackup(validLegacy, { mode: "overwrite", storage: targetStorage });
    expect(targetSyncMap.get("enableWatchLaterRemoveButton")).toBe(false);
  });
});

describe("showVideoPageReaderButton 归一化与 Firefox readerSplitLayout 云同步保护", () => {
  it("showVideoPageReaderButton 默认开启，非法值回落 true，纳入恢复默认偏好", async () => {
    const {
      normalizeSettings,
      normalizeSettingsPatch,
      buildDefaultPreferencePatch
    } = await loadSchemaModule();
    expect(DEFAULT_SETTINGS.showVideoPageReaderButton).toBe(true);
    expect(normalizeSettings({}).showVideoPageReaderButton).toBe(true);
    expect(normalizeSettings({ showVideoPageReaderButton: false }).showVideoPageReaderButton).toBe(false);
    expect(normalizeSettings({ showVideoPageReaderButton: "false" }).showVideoPageReaderButton).toBe(true);
    expect(normalizeSettingsPatch({ showVideoPageReaderButton: false })).toEqual({
      showVideoPageReaderButton: false
    });
    expect(normalizeSettingsPatch({ showVideoPageReaderButton: 0 })).toEqual({
      showVideoPageReaderButton: true
    });
    expect(buildDefaultPreferencePatch().showVideoPageReaderButton).toBe(true);
  });

  it("Firefox 可以保存画面字幕偏好，跳过侧栏偏好", async () => {
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome?.runtime,
        getURL: vi.fn((path: string) => `moz-extension://test/${path}`)
      }
    });
    const { saveSettings } = await loadStoreModule();

    syncSetMock.mockClear();
    await saveSettings({ readerTheme: "dark", readerSplitLayout: false, ocrEnabled: false });
    expect(syncSetMock).toHaveBeenCalledTimes(1);
    expect(syncSetMock.mock.calls[0][0]).toEqual({ readerTheme: "dark", ocrEnabled: false });

    syncSetMock.mockClear();
    await saveSettings({ readerSplitLayout: false });
    expect(syncSetMock).not.toHaveBeenCalled();
  });
});

describe("overviewAiQuotes 旧键迁移", () => {
  it("梗概与章节均关闭且旧金句开启时开启梗概并丢弃旧键", async () => {
    const { mergeSettingsWithDefaults, normalizeSettingsPatch } = await loadSchemaModule();
    const legacy = { overviewAiSummary: false, overviewAiChapters: false, overviewAiQuotes: true };
    const merged = mergeSettingsWithDefaults(legacy);
    expect(merged).toMatchObject({ overviewAiSummary: true, overviewAiChapters: false });
    expect(merged).not.toHaveProperty("overviewAiQuotes");

    const patch = normalizeSettingsPatch(legacy);
    expect(patch).toEqual({ overviewAiSummary: true, overviewAiChapters: false });
    expect(patch).not.toHaveProperty("overviewAiQuotes");
  });
});
