import { describe, expect, it } from "vitest";
import type { SubtitleTrack } from "../../apps/extension/src/bilibili/gateway.js";
import {
  buildBilingualVideoKey,
  formatYoutubeOfficialFallbackNotice,
  resolveBilingualPlan,
  resolveMainTrackSourceLan,
  resolveNativeSecondaryPartner
} from "@biliscript/core/subtitle/bilingual-policy";

const BILI_ZH: SubtitleTrack = {
  id: "cc-zh",
  lan: "zh-CN",
  lanDoc: "中文（简体）",
  subtitleUrl: "https://sub.test/zh.json",
  source: "player"
};

const BILI_AI_ZH: SubtitleTrack = {
  id: "ai-zh-1",
  lan: "ai-zh",
  lanDoc: "中文",
  subtitleUrl: "https://sub.test/ai-zh.json",
  source: "player"
};

const BILI_EN: SubtitleTrack = {
  id: "cc-en",
  lan: "en-US",
  lanDoc: "English",
  subtitleUrl: "https://sub.test/en.json",
  source: "player"
};

const BILI_JA: SubtitleTrack = {
  id: "cc-ja",
  lan: "ja-JP",
  lanDoc: "日本語",
  subtitleUrl: "https://sub.test/ja.json",
  source: "player"
};

const ASR_TRACK: SubtitleTrack = {
  id: "asr",
  lan: "asr-zh",
  lanDoc: "自配平台转写",
  subtitleUrl: "",
  source: "asr",
  origin: "asr"
};

const YT_EN: SubtitleTrack = {
  id: "yt-cc-.en",
  lan: "en",
  lanDoc: "English",
  subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytPol001&lang=en",
  origin: "youtube",
  source: "youtube-cc",
  isTranslatable: true,
  site: "youtube"
};

const YT_ZH: SubtitleTrack = {
  id: "yt-cc-.zh-Hans",
  lan: "zh-Hans",
  lanDoc: "中文（简体）",
  subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytPol001&lang=zh-Hans",
  origin: "youtube",
  source: "youtube-cc",
  isTranslatable: true,
  site: "youtube"
};

describe("bilingual-policy 纯策略深模块", () => {
  it("buildBilingualVideoKey 按站点隔离归属键，formatYoutubeOfficialFallbackNotice 统一双文案", () => {
    expect(buildBilingualVideoKey("bilibili", "BV1abc", "101")).toBe("bilibili|BV1abc|101");
    expect(buildBilingualVideoKey("youtube", "BV1abc", "101")).toBe("youtube|BV1abc|101");
    expect(formatYoutubeOfficialFallbackNotice("tlang")).toBe(
      "YouTube 自动翻译暂不可用，已切换扩展 AI 翻译"
    );
    expect(formatYoutubeOfficialFallbackNotice("native")).toBe(
      "YouTube 官方副字幕加载失败，已切换扩展 AI 翻译"
    );
  });

  it("resolveMainTrackSourceLan 还原 YouTube tlang 源轨语种并优先使用收敛后的 ASR 语种元数据", () => {
    expect(
      resolveMainTrackSourceLan({
        tracks: [YT_EN],
        selectedSubtitleId: "yt-tlang-yt-cc-.en-ja",
        selectedSubtitleUrl: "https://www.youtube.com/api/timedtext?v=ytPol001&lang=en&tlang=ja"
      })
    ).toBe("en");

    const ASR_AUTO_TRACK: SubtitleTrack = {
      id: "asr",
      lan: "asr-auto",
      lanDoc: "语音转写",
      subtitleUrl: "",
      source: "asr",
      origin: "asr"
    };

    expect(
      resolveMainTrackSourceLan({
        tracks: [ASR_TRACK],
        selectedSubtitleId: "asr",
        asrLanguage: "auto"
      })
    ).toBe("asr-zh");

    expect(
      resolveMainTrackSourceLan({
        tracks: [{ ...ASR_TRACK, lan: "asr-ja" }],
        selectedSubtitleId: "asr",
        asrLanguage: "auto"
      })
    ).toBe("asr-ja");

    expect(
      resolveMainTrackSourceLan({
        tracks: [ASR_AUTO_TRACK],
        selectedSubtitleId: "asr",
        asrLanguage: "en"
      })
    ).toBe("asr-en");

    expect(
      resolveMainTrackSourceLan({
        tracks: [ASR_AUTO_TRACK],
        selectedSubtitleId: "asr",
        asrLanguage: "auto",
        subtitleBody: [{ content: "今天我们来聊聊 TypeScript 架构设计。" }]
      })
    ).toBe("asr-zh");

    expect(
      resolveMainTrackSourceLan({
        tracks: [ASR_AUTO_TRACK],
        selectedSubtitleId: "asr",
        asrLanguage: "auto"
      })
    ).toBe("auto");

    expect(resolveMainTrackSourceLan({ tracks: [] })).toBe("");
  });

  it("resolveBilingualPlan 在 auto 模式 ASR 收敛为中文/日文后自动剔除同族目标并回退异族默认语言", () => {
    const zhAsrPlan = resolveBilingualPlan({
      site: "bilibili",
      bvid: "BV1asrZh",
      cid: "1",
      tracks: [ASR_TRACK],
      selectedSubtitleId: "asr",
      asrLanguage: "auto",
      configuredTargetLang: "zh"
    });
    expect(zhAsrPlan.kind).toBe("ai-translation");
    expect(zhAsrPlan.sourceLan).toBe("asr-zh");
    expect(zhAsrPlan.targetLang).toBe("en");
    expect(zhAsrPlan.availableTargetLangOptions.map((o) => o.value)).not.toContain("zh");
    expect(zhAsrPlan.availableTargetLangOptions.map((o) => o.value)).toContain("en");

    const jaAsrPlan = resolveBilingualPlan({
      site: "bilibili",
      bvid: "BV1asrJa",
      cid: "2",
      tracks: [{ ...ASR_TRACK, lan: "asr-ja" }],
      selectedSubtitleId: "asr",
      asrLanguage: "auto",
      configuredTargetLang: "ja"
    });
    expect(jaAsrPlan.sourceLan).toBe("asr-ja");
    expect(jaAsrPlan.targetLang).toBe("zh");
    expect(jaAsrPlan.availableTargetLangOptions.map((o) => o.value)).not.toContain("ja");
  });

  it("resolveNativeSecondaryPartner 覆盖显式点选、preferredId、同族非中文回落 zh-CN 与异族兜底", () => {
    const explicitMain = resolveNativeSecondaryPartner({
      tracks: [BILI_ZH, BILI_EN],
      mainTrackId: BILI_ZH.id,
      explicitRef: { id: BILI_ZH.id, url: BILI_ZH.subtitleUrl, lang: BILI_ZH.lan }
    });
    expect(explicitMain).toEqual({ kind: "none", reason: "main-track" });

    const byPreferredId = resolveNativeSecondaryPartner({
      tracks: [BILI_ZH, BILI_EN, BILI_JA],
      mainTrack: BILI_ZH,
      preferredTrackId: BILI_JA.id,
      preferredLang: "en-US"
    });
    expect(byPreferredId).toMatchObject({ kind: "target", target: { id: BILI_JA.id } });

    const defaultEnCollisionFallsBackToZh = resolveNativeSecondaryPartner({
      tracks: [BILI_EN, BILI_ZH],
      mainTrack: BILI_EN,
      preferredLang: "en-US",
      defaultPreferredLang: "en-US",
      fallbackToDifferentFamily: false
    });
    expect(defaultEnCollisionFallsBackToZh).toMatchObject({
      kind: "target",
      target: { id: BILI_ZH.id }
    });

    const explicitNonDefaultCollisionReturnsMainTrack = resolveNativeSecondaryPartner({
      tracks: [BILI_EN, BILI_ZH],
      mainTrack: BILI_EN,
      preferredLang: "ai-en",
      defaultPreferredLang: "en-US",
      fallbackToDifferentFamily: false
    });
    expect(explicitNonDefaultCollisionReturnsMainTrack).toEqual({
      kind: "none",
      reason: "main-track"
    });

    const diffFamilyFallback = resolveNativeSecondaryPartner({
      tracks: [BILI_ZH, BILI_JA],
      mainTrack: BILI_ZH,
      preferredLang: "en-US",
      fallbackToDifferentFamily: true
    });
    expect(diffFamilyFallback).toMatchObject({ kind: "target", target: { id: BILI_JA.id } });
  });

  it("resolveBilingualPlan 判别联合覆盖 B 站原生/精翻与 YouTube 官方原生/tlang/降级 AI", () => {
    const biliNative = resolveBilingualPlan({
      site: "bilibili",
      bvid: "BV1pair",
      cid: "1",
      tracks: [BILI_AI_ZH, BILI_EN],
      selectedSubtitleId: BILI_AI_ZH.id,
      secondarySubtitleLang: "en-US",
      defaultSecondarySubtitleLang: "en-US"
    });
    expect(biliNative.kind).toBe("native-pair");
    expect(biliNative.aiRefineAction).toEqual({
      kind: "foreign-refine",
      label: "基于原版外语轨 AI 精翻"
    });
    if (biliNative.kind === "native-pair") {
      expect(biliNative.partner).toMatchObject({ kind: "target", target: { id: BILI_EN.id } });
    }

    const biliRefine = resolveBilingualPlan({
      site: "bilibili",
      bvid: "BV1pair",
      cid: "1",
      tracks: [BILI_AI_ZH, BILI_EN],
      selectedSubtitleId: BILI_EN.id,
      aiRefineActive: true,
      configuredTargetLang: "zh"
    });
    expect(biliRefine.kind).toBe("ai-translation");
    expect(biliRefine.aiRefineAction).toEqual({
      kind: "exit-refine",
      label: "返回原生副字幕"
    });

    const ytNative = resolveBilingualPlan({
      site: "youtube",
      bvid: "ytPol001",
      cid: "yt",
      tracks: [YT_EN, YT_ZH],
      selectedSubtitleId: YT_EN.id,
      configuredTargetLang: "zh"
    });
    expect(ytNative.kind).toBe("youtube-official");
    if (ytNative.kind === "youtube-official") {
      expect(ytNative.official.kind).toBe("native");
      expect(ytNative.official.target.id).toBe(YT_ZH.id);
    }

    const ytTlang = resolveBilingualPlan({
      site: "youtube",
      bvid: "ytPol001",
      cid: "yt",
      tracks: [YT_EN],
      selectedSubtitleId: YT_EN.id,
      configuredTargetLang: "zh"
    });
    expect(ytTlang.kind).toBe("youtube-official");
    if (ytTlang.kind === "youtube-official") {
      expect(ytTlang.official.kind).toBe("tlang");
      expect(ytTlang.official.target.id).toBe("yt-tlang-yt-cc-.en-zh-Hans");
    }

    const ytTlangRefine = resolveBilingualPlan({
      site: "youtube",
      bvid: "ytPol001",
      cid: "yt",
      tracks: [YT_EN],
      selectedSubtitleId: YT_EN.id,
      configuredTargetLang: "zh",
      aiRefineActive: true
    });
    expect(ytTlangRefine.kind).toBe("ai-translation");
    expect(ytTlangRefine.aiRefineAction).toEqual({
      kind: "exit-refine",
      label: "返回 YouTube 自动翻译"
    });

    const ytFallback = resolveBilingualPlan({
      site: "youtube",
      bvid: "ytPol001",
      cid: "yt",
      tracks: [YT_EN],
      selectedSubtitleId: YT_EN.id,
      configuredTargetLang: "zh",
      youtubeFallbackDisabled: true
    });
    expect(ytFallback.kind).toBe("ai-translation");
    expect(ytFallback.youtubeOfficialCandidate?.kind).toBe("tlang");
  });
});
