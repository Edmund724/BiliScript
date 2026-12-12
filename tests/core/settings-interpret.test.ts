import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { normalizeSettings } from "../../apps/extension/src/core/settings-store.js";

describe("同声传译字幕设置归一化", () => {
  it("默认中文自动模式，仅接受 14 种目标语言与三种显示模式", () => {
    expect(DEFAULT_SETTINGS.liveInterpretTargetLang).toBe("zh");
    expect(DEFAULT_SETTINGS.liveInterpretDisplayMode).toBe("auto");
    expect(DEFAULT_SETTINGS.liveInterpretFontScale).toBe(100);
    expect(DEFAULT_SETTINGS.liveInterpretBlurSecondary).toBe(false);
    expect(normalizeSettings({}).liveInterpretTargetLang).toBe("zh");
    expect(normalizeSettings({}).liveInterpretDisplayMode).toBe("auto");
    expect(normalizeSettings({}).liveInterpretFontScale).toBe(100);
    expect(normalizeSettings({}).liveInterpretBlurSecondary).toBe(false);

    expect(normalizeSettings({ liveInterpretFontScale: 50 }).liveInterpretFontScale).toBe(75);
    expect(normalizeSettings({ liveInterpretFontScale: 200 }).liveInterpretFontScale).toBe(150);
    expect(normalizeSettings({ liveInterpretFontScale: 120 }).liveInterpretFontScale).toBe(120);
    expect(normalizeSettings({ liveInterpretBlurSecondary: true }).liveInterpretBlurSecondary).toBe(true);
    expect(normalizeSettings({ liveInterpretBlurSecondary: "yes" }).liveInterpretBlurSecondary).toBe(false);

    for (const lang of ["zh", "en", "ja", "ko", "de", "fr", "es", "ru", "it", "pt", "tr", "el", "id", "ms"]) {
      expect(normalizeSettings({ liveInterpretTargetLang: lang }).liveInterpretTargetLang).toBe(lang);
    }
    for (const mode of ["auto", "translation", "bilingual"]) {
      expect(normalizeSettings({ liveInterpretDisplayMode: mode }).liveInterpretDisplayMode).toBe(mode);
    }

    expect(normalizeSettings({ liveInterpretTargetLang: "en-US" }).liveInterpretTargetLang).toBe("zh");
    expect(normalizeSettings({ liveInterpretDisplayMode: "original" }).liveInterpretDisplayMode).toBe("auto");

    expect(DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles).toBe(true);
    expect(normalizeSettings({}).enableEnhancedPlayerSubtitles).toBe(true);
    expect(normalizeSettings({ enableEnhancedPlayerSubtitles: false }).enableEnhancedPlayerSubtitles).toBe(false);

    expect(DEFAULT_SETTINGS.liveInterpretTextColor).toBe("#ffffff");
    expect(DEFAULT_SETTINGS.liveInterpretStrokeStyle).toBe("shadow");
    expect(DEFAULT_SETTINGS.liveInterpretBgOpacity).toBe(68);
    expect(DEFAULT_SETTINGS.liveInterpretPositionPreset).toBe("bottom-center");
    expect(DEFAULT_SETTINGS.liveInterpretProportionalScale).toBe(true);
    expect(DEFAULT_SETTINGS.liveInterpretFadeTransition).toBe(false);

    expect(normalizeSettings({ liveInterpretTextColor: "#FFE135" }).liveInterpretTextColor).toBe("#ffe135");
    expect(normalizeSettings({ liveInterpretTextColor: "red" }).liveInterpretTextColor).toBe("#ffffff");
    expect(normalizeSettings({ liveInterpretStrokeStyle: "heavy" }).liveInterpretStrokeStyle).toBe("heavy");
    expect(normalizeSettings({ liveInterpretStrokeStyle: "glow" }).liveInterpretStrokeStyle).toBe("shadow");
    expect(normalizeSettings({ liveInterpretBgOpacity: -10 }).liveInterpretBgOpacity).toBe(0);
    expect(normalizeSettings({ liveInterpretBgOpacity: 150 }).liveInterpretBgOpacity).toBe(100);
    expect(normalizeSettings({ liveInterpretPositionPreset: "bottom-right" }).liveInterpretPositionPreset).toBe("bottom-right");
    expect(normalizeSettings({ liveInterpretPositionPreset: "center" }).liveInterpretPositionPreset).toBe("bottom-center");
    expect(normalizeSettings({ liveInterpretProportionalScale: false }).liveInterpretProportionalScale).toBe(false);
    expect(normalizeSettings({ liveInterpretFadeTransition: true }).liveInterpretFadeTransition).toBe(true);
  });

  it("字幕翻译平台与模型默认内置免 Key Index-Translate，自定义与非法值按规归一化", () => {
    expect(DEFAULT_SETTINGS.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(DEFAULT_SETTINGS.subtitleTranslateModel).toBe("Index-Translate-35B-A3B");

    expect(normalizeSettings({}).subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(normalizeSettings({}).subtitleTranslateModel).toBe("Index-Translate-35B-A3B");

    const indexCustomTier = normalizeSettings({
      subtitleTranslateProviderId: "bilibili-index-translate",
      subtitleTranslateModel: "index-translate-9b"
    });
    expect(indexCustomTier.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(indexCustomTier.subtitleTranslateModel).toBe("Index-Translate-9B");

    const indexUnknownModel = normalizeSettings({
      subtitleTranslateProviderId: "bilibili-index-translate",
      subtitleTranslateModel: "gpt-4o-mini"
    });
    expect(indexUnknownModel.subtitleTranslateModel).toBe("Index-Translate-35B-A3B");

    const custom = normalizeSettings({
      subtitleTranslateProviderId: "  provider-custom  ",
      subtitleTranslateModel: "  gpt-4o-mini  "
    });
    expect(custom.subtitleTranslateProviderId).toBe("provider-custom");
    expect(custom.subtitleTranslateModel).toBe("gpt-4o-mini");

    const customEmptyModel = normalizeSettings({
      subtitleTranslateProviderId: "provider-custom",
      subtitleTranslateModel: ""
    });
    expect(customEmptyModel.subtitleTranslateProviderId).toBe("provider-custom");
    expect(customEmptyModel.subtitleTranslateModel).toBe("");

    const fallback = normalizeSettings({
      subtitleTranslateProviderId: 12345,
      subtitleTranslateModel: null
    });
    expect(fallback.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(fallback.subtitleTranslateModel).toBe("Index-Translate-35B-A3B");

    const siliconflowDefault = normalizeSettings({
      subtitleTranslateProviderId: "siliconflow-translate",
      subtitleTranslateModel: ""
    });
    expect(siliconflowDefault.subtitleTranslateProviderId).toBe("siliconflow-translate");
    expect(siliconflowDefault.subtitleTranslateModel).toBe("tencent/Hunyuan-MT-7B");

    const siliconflowUnknown = normalizeSettings({
      subtitleTranslateProviderId: "siliconflow-translate",
      subtitleTranslateModel: "Qwen/Qwen2.5-7B-Instruct"
    });
    expect(siliconflowUnknown.subtitleTranslateModel).toBe("tencent/Hunyuan-MT-7B");
  });
});
