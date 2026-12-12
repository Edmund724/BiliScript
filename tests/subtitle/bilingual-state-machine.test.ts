// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import type { SubtitleTrack } from "../../apps/extension/src/bilibili/gateway.js";

const mockRuntime = vi.hoisted(() => ({
  llmCalls: [] as Array<{
    items: Array<{ from: number; to: number; content: string }>;
    targetLang: string;
    selectedSubtitleId?: string;
    trackLan?: string;
  }>,
  loadedPrimaryCalls: [] as Array<{ url: string; lang: string; id: string }>,
  loadedSecondaryCalls: [] as Array<{ url: string; lang: string; id: string }>,
  trackBodiesByUrl: new Map<string, Array<{ from: number; to: number; content: string }>>()
}));

vi.mock("../../apps/extension/src/ai/subtitle-translate.js", async () => {
  const actual = await vi.importActual<typeof import("../../apps/extension/src/ai/subtitle-translate.js")>(
    "../../apps/extension/src/ai/subtitle-translate.js"
  );
  return {
    ...actual,
    translateSubtitleTrack: vi.fn(async (input: {
      items: Array<{ from: number; to: number; content: string }>;
      targetLang: string;
      selectedSubtitleId?: string;
      trackLan?: string;
    }) => {
      mockRuntime.llmCalls.push({
        items: input.items,
        targetLang: input.targetLang,
        ...(input.selectedSubtitleId !== undefined ? { selectedSubtitleId: input.selectedSubtitleId } : {}),
        ...(input.trackLan !== undefined ? { trackLan: input.trackLan } : {})
      });
      return {
        mode: "cc-json" as const,
        items: input.items,
        translations: input.items.map((item) => ({
          from: item.from,
          to: item.to,
          content: `[AI-${input.targetLang}] ${item.content}`
        }))
      };
    })
  };
});

const EN_CC_TRACK = {
  id: "cc-en",
  lan: "en-US",
  lanDoc: "English",
  subtitleUrl: "https://sub.test/cc-en.json",
  source: "player"
} satisfies SubtitleTrack;

const ZH_CC_TRACK = {
  id: "cc-zh",
  lan: "zh-CN",
  lanDoc: "中文（简体）",
  subtitleUrl: "https://sub.test/cc-zh.json",
  source: "player"
} satisfies SubtitleTrack;

const ZH_HANS_TRACK = {
  id: "cc-zh-hans",
  lan: "zh-Hans",
  lanDoc: "中文（简体）",
  subtitleUrl: "https://sub.test/zh-hans.json",
  source: "player"
} satisfies SubtitleTrack;

const ZH_HANT_TRACK = {
  id: "cc-zh-hant",
  lan: "zh-Hant",
  lanDoc: "中文（繁體）",
  subtitleUrl: "https://sub.test/zh-hant.json",
  source: "player"
} satisfies SubtitleTrack;

const AI_ZH_TRACK = {
  id: "bili-ai-zh",
  lan: "ai-zh",
  lanDoc: "中文",
  subtitleUrl: "https://sub.test/ai-zh.json",
  source: "player"
} satisfies SubtitleTrack;

const EN_BODY = [
  { from: 0.0, to: 2.4, content: "Welcome to GPU architecture." },
  { from: 2.4, to: 5.0, content: "Let us inspect warp scheduling." }
];

const ZH_MANUAL_SHIFTED_BODY = [
  { from: 0.2, to: 4.8, content: "欢迎来到 GPU 架构课，下面来看线程束调度。" }
];

const AI_ZH_INFERIOR_BODY = [
  { from: 0.0, to: 5.0, content: "欢迎来到吉普架构我们检查经纱时间表" }
];

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
    (message: unknown, callback?: (res: unknown) => void) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "resolve-subtitle-translate-provider"
      ) {
        callback?.({
          ok: true,
          provider: {
            id: "mock-ai",
            name: "Mock AI",
            baseUrl: "https://api.mock",
            models: ["m1"],
            enabled: true
          },
          apiKey: "sk-mock",
          model: "m1",
          isFallback: false
        });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    }
  );
  mockRuntime.llmCalls = [];
  mockRuntime.loadedPrimaryCalls = [];
  mockRuntime.loadedSecondaryCalls = [];
  mockRuntime.trackBodiesByUrl.clear();
  mockRuntime.trackBodiesByUrl.set(EN_CC_TRACK.subtitleUrl, EN_BODY);
  mockRuntime.trackBodiesByUrl.set(ZH_CC_TRACK.subtitleUrl, ZH_MANUAL_SHIFTED_BODY);
  mockRuntime.trackBodiesByUrl.set(AI_ZH_TRACK.subtitleUrl, AI_ZH_INFERIOR_BODY);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("1. 语种族归一化、轨道分类器与目标语言防自翻", () => {
  it("getLangFamily 归一繁简/AI/ASR 语种族，classifySubtitleTrack 严格区分三类轨道性质", async () => {
    const {
      classifySubtitleTrack,
      getAvailableTargetLangOptions,
      getLangFamily,
      resolveTargetLang,
      resolveTargetLangBcp47
    } = await import("../../apps/extension/src/subtitle/selection.js");

    expect(
      ["zh-CN", "zh-Hans", "zh-TW", "zh-HK", "zh-Hant", "ai-zh", "asr-zh"].map(getLangFamily)
    ).toEqual(["zh", "zh", "zh", "zh", "zh", "zh", "zh"]);
    expect(["en-US", "en-GB", "ai-en"].map(getLangFamily)).toEqual(["en", "en", "en"]);
    expect(["ja", "ja-JP", "ai-ja"].map(getLangFamily)).toEqual(["ja", "ja", "ja"]);

    expect(classifySubtitleTrack(EN_CC_TRACK)).toBe("manual-cc");
    expect(classifySubtitleTrack(AI_ZH_TRACK)).toBe("bili-ai");
    expect(classifySubtitleTrack({ id: "asr", lan: "asr-zh", subtitleUrl: "" })).toBe("asr");

    expect(getAvailableTargetLangOptions("zh-Hant").map((o) => o.value)).not.toContain("zh");
    expect(resolveTargetLang("zh-CN", "zh")).toBe("en");
    expect(resolveTargetLangBcp47("zh-CN", "zh-CN")).toBe("en-US");
    expect(resolveTargetLang("zh-Hans", "ja")).toBe("ja");

    expect(getAvailableTargetLangOptions("en-US").map((o) => o.value)).not.toContain("en");
    expect(resolveTargetLang("en-US", "en-US")).toBe("zh");
    expect(resolveTargetLangBcp47("en-US", "en")).toBe("zh-CN");
  });
});

describe("2. 矩阵场景 1：仅有单条 en-US CC", () => {
  it("双语开关可用，默认目标语言 zh-CN，走 CC 流式翻译且缓存键独立、不篡改 CC 主轨身份", async () => {
    const { state, clipState } = await import("../../apps/extension/src/core/state.js");
    const tabUi = await import("../../apps/extension/src/reader/subtitle-tab-ui.js");
    const subtitleAsr = await import("../../apps/extension/src/subtitle/asr-translation.js");
    const cache = await import("../../apps/extension/src/subtitle/cache.js");

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: false, liveInterpretTargetLang: "en" });
    clipState.setBvid("BV1singleEn00");
    clipState.setCid("101");
    clipState.setFetchRunId(1);
    clipState.setSubtitles([EN_CC_TRACK] as never);
    clipState.setSelectedSubtitleId(EN_CC_TRACK.id);
    clipState.setSelectedSubtitleUrl(EN_CC_TRACK.subtitleUrl);
    clipState.setSelectedSubtitleLang(EN_CC_TRACK.lanDoc);
    clipState.setSubtitleBody(EN_BODY as never);
    clipState.setSubtitleFetchState("ready");

    const facts = tabUi.selectSubtitleToolbarFacts();
    expect(facts.bilingualPicker.switchDisabled).toBe(false);
    expect(facts.bilingualPicker.mode).toBe("translation");
    expect(facts.bilingualPicker.selectedValue).toBe("zh");

    const result = await subtitleAsr.ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: facts.bilingualPicker.selectedValue as "zh",
      runId: 1
    });

    expect(result.kind).toBe("done");
    expect(mockRuntime.llmCalls).toHaveLength(1);
    expect(mockRuntime.llmCalls[0].selectedSubtitleId).toBe("cc-en");
    expect(mockRuntime.llmCalls[0].trackLan).toBe("en-US");
    expect(state.clip.selectedSubtitleId).toBe("cc-en");
    expect(clipState.secondarySubtitle.id).toBe("id_cc-en_translate-zh-CN");

    const expectedCacheKey = cache.getSubtitleCacheKey({
      bvid: "BV1singleEn00",
      cid: "101",
      identity: { kind: "track-translated", sourceKey: "id_cc-en", targetLang: "zh-CN" }
    });
    expect(expectedCacheKey).toBe("biliscript_subtitle_cache_BV1singleEn00_101_id_cc-en_translate-zh-CN");
    await expect(cache.loadSubtitleFromCache(expectedCacheKey)).resolves.toHaveLength(2);
  });
});

describe("3. 矩阵场景 2：仅有单条 zh-CN CC 或 zh-Hans + zh-Hant 繁简双轨", () => {
  it("默认零 LLM 请求且不接管原生播放器字幕；繁简双轨严禁假双语配对，手动开双语候选不含中文且默认切为 en-US", async () => {
    const { state, clipState } = await import("../../apps/extension/src/core/state.js");
    const secondary = await import("../../apps/extension/src/reader/secondary-subtitle.js");
    const interpret = await import("../../apps/extension/src/live/player-interpret.js");
    const { isMonolingualNativeTracks, resolveTargetLangBcp47 } = await import("../../apps/extension/src/subtitle/selection.js");

    const playerHost = document.createElement("div");
    playerHost.className = "bpx-player-container";
    const nativeSubWrap = document.createElement("div");
    nativeSubWrap.className = "bpx-player-subtitle-wrap";
    playerHost.appendChild(nativeSubWrap);
    document.body.appendChild(playerHost);

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: false, liveInterpretTargetLang: "zh" });
    clipState.setBvid("BV1zhOnly0000");
    clipState.setCid("202");
    clipState.setSubtitles([ZH_HANS_TRACK, ZH_HANT_TRACK] as never);
    clipState.setSelectedSubtitleId(ZH_HANS_TRACK.id);
    clipState.setSelectedSubtitleUrl(ZH_HANS_TRACK.subtitleUrl);
    clipState.setSelectedSubtitleLang(ZH_HANS_TRACK.lanDoc);
    clipState.setSubtitleBody(ZH_MANUAL_SHIFTED_BODY as never);
    clipState.setSubtitleFetchState("ready");

    interpret.syncPlayerInterpretQuickAction();

    expect(mockRuntime.llmCalls).toHaveLength(0);
    expect(playerHost.hasAttribute("data-biliscript-subtitle-takeover")).toBe(false);
    expect(isMonolingualNativeTracks([ZH_HANS_TRACK, ZH_HANT_TRACK])).toBe(true);

    const view = secondary.resolveBilingualPickerView();
    expect(view.mode).toBe("translation");
    expect(view.translationOptions.map((item) => item.value)).not.toContain("zh");
    expect(view.selectedValue).toBe("en");
    expect(resolveTargetLangBcp47(ZH_HANS_TRACK.lan, state.settings.liveInterpretTargetLang)).toBe("en-US");
  });
});

describe("4. 矩阵场景 3（场景 A）：同时有人工 en-US + 人工 zh-CN", () => {
  it("开启双语默认零 LLM 请求直接配对原生双轨，面板与播放器统一通过时间交集对齐错位句", async () => {
    const { state, clipState } = await import("../../apps/extension/src/core/state.js");
    const { acceptSubtitle, acceptSecondarySubtitle } = await import("../../apps/extension/src/subtitle/commit.js");
    const { secondaryContentFor } = await import("../../apps/extension/src/subtitle/alignment.js");
    const { createInterpretSessionController } = await import(
      "../../apps/extension/src/live/interpret-session-controller.js"
    );

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true, secondarySubtitleLang: "en-US" });
    clipState.setBvid("BV1manualPair");
    clipState.setCid("303");
    clipState.setFetchRunId(2);
    clipState.setSubtitles([EN_CC_TRACK, ZH_CC_TRACK] as never);
    await acceptSubtitle({
      body: EN_BODY,
      selectedSubtitleId: EN_CC_TRACK.id,
      selectedSubtitleUrl: EN_CC_TRACK.subtitleUrl,
      selectedSubtitleLang: EN_CC_TRACK.lanDoc,
      skipHotComments: true
    });

    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 3.0, writable: true, configurable: true });
    const setSubtitle = vi.fn();
    const resolveProviderSpy = vi.fn(async () => {
      throw new Error("严禁在原生人工双轨配对时检查或调用翻译平台");
    });

    const controller = createInterpretSessionController({
      video: { getElement: () => video },
      overlay: { setSubtitle, clear: vi.fn() },
      media: {
        resolveTranslateProvider: resolveProviderSpy,
        loadNativeSecondaryTrack: async (target) => {
          mockRuntime.loadedSecondaryCalls.push(target);
          await acceptSecondarySubtitle({
            body: ZH_MANUAL_SHIFTED_BODY,
            subtitleId: target.id,
            subtitleUrl: target.url
          });
        }
      }
    });

    const started = await controller.start();
    expect(started).toBe(true);
    expect(resolveProviderSpy).not.toHaveBeenCalled();
    expect(mockRuntime.llmCalls).toHaveLength(0);
    expect(mockRuntime.loadedSecondaryCalls).toEqual([
      { id: ZH_CC_TRACK.id, url: ZH_CC_TRACK.subtitleUrl, lang: ZH_CC_TRACK.lanDoc, origin: "bilibili" }
    ]);

    expect(secondaryContentFor(EN_BODY[1])).toBe("欢迎来到 GPU 架构课，下面来看线程束调度。");
    expect(setSubtitle).toHaveBeenLastCalledWith(
      "Let us inspect warp scheduling.",
      "欢迎来到 GPU 架构课，下面来看线程束调度。",
      expect.any(Number)
    );
    await controller.stop();
  });
});

describe("5. 矩阵场景 4（场景 C）：同时有人工 en-US + 机器 ai-zh", () => {
  it("混源标注（B 站 AI），一键切至基于 en-US 源轨的 AI 精翻并切换主轨、生成独立缓存键", async () => {
    const { state, clipState } = await import("../../apps/extension/src/core/state.js");
    const { acceptSubtitle } = await import("../../apps/extension/src/subtitle/commit.js");
    const { formatSubtitleTrackOptionLabel, shouldMarkAiSubtitleTracks } = await import(
      "../../apps/extension/src/subtitle/labels.js"
    );
    const subtitleAsr = await import("../../apps/extension/src/subtitle/asr-translation.js");
    const cache = await import("../../apps/extension/src/subtitle/cache.js");
    const { createInterpretSessionController } = await import(
      "../../apps/extension/src/live/interpret-session-controller.js"
    );

    const tracks = [AI_ZH_TRACK, EN_CC_TRACK];
    const marked = shouldMarkAiSubtitleTracks(tracks);
    expect(marked).toBe(true);
    expect(formatSubtitleTrackOptionLabel(AI_ZH_TRACK, marked)).toBe("中文（B 站 AI）");
    expect(formatSubtitleTrackOptionLabel(EN_CC_TRACK, marked)).toBe("English");

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
    clipState.setBvid("BV1mixedAiZh0");
    clipState.setCid("404");
    clipState.setFetchRunId(3);
    clipState.setSubtitles(tracks as never);
    await acceptSubtitle({
      body: AI_ZH_INFERIOR_BODY,
      selectedSubtitleId: AI_ZH_TRACK.id,
      selectedSubtitleUrl: AI_ZH_TRACK.subtitleUrl,
      selectedSubtitleLang: AI_ZH_TRACK.lanDoc,
      skipHotComments: true
    });

    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
    const setSubtitle = vi.fn();

    const controller = createInterpretSessionController({
      video: { getElement: () => video },
      overlay: { setSubtitle, clear: vi.fn() },
      storage: { saveSettings: vi.fn() },
      media: {
        loadNativePrimaryTrack: async (target) => {
          mockRuntime.loadedPrimaryCalls.push(target);
          await acceptSubtitle({
            body: EN_BODY,
            selectedSubtitleId: target.id,
            selectedSubtitleUrl: target.url,
            selectedSubtitleLang: target.lang,
            skipHotComments: true
          });
        }
      }
    });

    const ok = await controller.applyMode({ kind: "ai-refine", refineMode: "foreign-refine" });
    expect(ok).toBe(true);
    expect(mockRuntime.loadedPrimaryCalls).toEqual([
      { id: EN_CC_TRACK.id, url: EN_CC_TRACK.subtitleUrl, lang: EN_CC_TRACK.lanDoc, origin: "bilibili" }
    ]);
    await vi.waitFor(() => expect(mockRuntime.llmCalls).toHaveLength(1));
    expect(mockRuntime.llmCalls[0].selectedSubtitleId).toBe("cc-en");
    expect(mockRuntime.llmCalls[0].targetLang).toBe("zh");
    expect(state.clip.selectedSubtitleId).toBe("cc-en");

    const independentKey = cache.getSubtitleCacheKey({
      bvid: "BV1mixedAiZh0",
      cid: "404",
      identity: { kind: "track-translated", sourceKey: "id_cc-en", targetLang: "zh-CN" }
    });
    const nativeAiZhKey = cache.getSubtitleCacheKey({
      bvid: "BV1mixedAiZh0",
      cid: "404",
      identity: { kind: "track", trackId: AI_ZH_TRACK.id }
    });
    expect(independentKey).not.toBe(nativeAiZhKey);
    await vi.waitFor(async () => {
      const saved = await cache.loadSubtitleFromCache(independentKey);
      expect(saved).toHaveLength(2);
    });

    clipState.clearSecondarySubtitle();
    const callCountBeforePanel = mockRuntime.llmCalls.length;
    const panelRes = await subtitleAsr.ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 3
    });
    expect(panelRes.kind).toBe("done");
    expect(mockRuntime.llmCalls).toHaveLength(callCountBeforePanel);
    expect(clipState.secondarySubtitle.id).toBe("id_cc-en_translate-zh-CN");
    await controller.stop();
  });
});

describe("6. 双层互斥接管与 bilingualDisplayOrder 三端语序统一", () => {
  it("开启叠层挂接管属性、关闭立即恢复；original-first 与 translation-first 同步控制浮层、面板与导出", async () => {
    const { state, clipState } = await import("../../apps/extension/src/core/state.js");
    const core = await import("../../apps/extension/src/subtitle/core.js");
    const { buildReadingSubtitleItemHtml } = await import("../../apps/extension/src/reader/batched-render.js");
    const { getMainLineText, replaceMainLineContent } = await import(
      "../../apps/extension/src/reader/subtitle-item-dom.js"
    );
    const {
      createInterpretSubtitleOverlay,
      syncNativePlayerSubtitleTakeover
    } = await import("../../apps/extension/src/live/player-interpret.js");

    const playerHost = document.createElement("div");
    playerHost.className = "bpx-player-container";
    document.body.appendChild(playerHost);

    syncNativePlayerSubtitleTakeover(true, playerHost);
    expect(playerHost.getAttribute("data-biliscript-subtitle-takeover")).toBe("true");
    syncNativePlayerSubtitleTakeover(false, playerHost);
    expect(playerHost.hasAttribute("data-biliscript-subtitle-takeover")).toBe(false);

    state.setSettings({
      ...DEFAULT_SETTINGS,
      bilingualSubtitles: true,
      bilingualDisplayOrder: "translation-first"
    });
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "Original line" }] as never);
    clipState.applySecondarySubtitle({
      id: "sub-zh",
      url: "https://sub.test/zh.json",
      body: [{ from: 0, to: 4, content: "译文在上" }] as never
    });

    const overlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getTargetLang: () => "zh",
      getDisplayMode: () => "bilingual",
      getDisplayOrder: () => state.settings.bilingualDisplayOrder
    });
    overlay.setSubtitle("Original line", "译文在上");
    const overlayRoot = overlay.getElement()!;
    expect(overlayRoot.firstElementChild?.className).toBe("biliscript-interpret-subtitle-translation");
    expect(overlayRoot.lastElementChild?.className).toBe("biliscript-interpret-subtitle-original");

    const listWrap = document.createElement("div");
    listWrap.innerHTML = buildReadingSubtitleItemHtml(
      { index: 0, from: 0, to: 4, content: "Original line" },
      false
    );
    const itemEl = listWrap.firstElementChild as HTMLElement;
    const textSpan = itemEl.querySelector(".biliscript-reading-text")!;
    expect((textSpan.firstChild as HTMLElement).className).toBe("biliscript-reading-subtext");
    expect(getMainLineText(itemEl)).toBe("Original line");

    const rewritten = document.createDocumentFragment();
    rewritten.appendChild(document.createTextNode("Highlighted original"));
    replaceMainLineContent(itemEl, rewritten);
    expect((textSpan.firstChild as HTMLElement).className).toBe("biliscript-reading-subtext");
    expect(getMainLineText(itemEl)).toBe("Highlighted original");

    core.ensureDerivedContent();
    expect(state.clip.txt).toBe("0:00 译文在上\n  Original line");
    expect(state.clip.markdown).toBe("## 字幕\n\n`0:00` 译文在上\n  Original line");
    expect(state.clip.srt).toBe("1\n00:00:00,000 --> 00:00:04,000\n译文在上\nOriginal line");

    state.setSettings({ ...state.settings, bilingualDisplayOrder: "original-first" });
    core.ensureDerivedContent();
    expect(state.clip.txt).toBe("0:00 Original line\n  译文在上");
    expect(state.clip.srt).toBe("1\n00:00:00,000 --> 00:00:04,000\nOriginal line\n译文在上");
    overlay.dispose();
  });
});
