// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { state, clipState, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import { acceptSecondarySubtitle, acceptSubtitle } from "../../apps/extension/src/subtitle/commit.js";
import {
  buildTranslationSignature,
  configureSubtitleCacheStoreForTests,
  getSubtitleCacheKey,
  loadSubtitleFromCache,
  loadTranslatedSubtitleTrack,
  saveSubtitleToCache,
  saveTranslatedSubtitleTrack
} from "../../apps/extension/src/subtitle/cache.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  createInterpretSessionController,
  PAUSE_TIMEOUT_MS,
  type InterpretMediaPort,
  type InterpretOverlayPort,
  type InterpretStoragePort
} from "../../apps/extension/src/live/interpret-session-controller.js";
import type { SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import { runAsrPipeline, type RunAsrPipelineArgs } from "../../apps/extension/src/asr/pipeline.js";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
  SILICONFLOW_MANUAL_CONFIRM_TITLE
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { resolveAsrProvider } from "../../apps/extension/src/entry/offscreen-asr.js";
import type {
  TranslateSubtitleTrackResult,
  translateSubtitleTrack
} from "../../apps/extension/src/ai/subtitle-translate.js";
import type { LiveInterpretTargetLang } from "@biliscript/core/settings/interpret-subtitle-preferences";
import { createAsrPseudoTrack } from "@biliscript/core/subtitle/selection";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import { subscribeReaderPresenter } from "../../apps/extension/src/reader/event-bus.js";

type OnCueReady = NonNullable<Parameters<typeof translateSubtitleTrack>[0]["onCueReady"]>;

function asTrackResult(
  translations: SubtitleBodyItem[],
  items: SubtitleBodyItem[] = translations
): TranslateSubtitleTrackResult {
  return { mode: "boundary-v3", items, translations };
}

beforeEach(() => {
  resetModuleState();
  vi.useRealTimers();
  state.setSettings({ ...DEFAULT_SETTINGS });
  clipState.setBvid("BV1test000000");
  clipState.setCid("123456");
  clipState.setVideoDuration(300);
  clipState.setRawSubtitleBody([]);
  clipState.setAsrPartial(null);
  clipState.setSubtitleBody([]);
  clipState.setAiSubtitleBody([]);
  clipState.setSelectedSubtitleId("");
  clipState.setSelectedSubtitleUrl("");
  clipState.setSelectedSubtitleLang("");
  clipState.setSubtitleFetchState("idle");
  clipState.clearSecondarySubtitle();
  clipState.setSubtitles([]);
});

afterEach(() => {
  configureSubtitleCacheStoreForTests(null);
  vi.restoreAllMocks();
});

describe("InterpretSessionController (深化命令接口与 4 端口)", () => {
  function setupTest(overrides: {
    runAsr?: InterpretMediaPort["runAsr"];
    translateTrack?: InterpretMediaPort["translateTrack"];
    loadCache?: (key: string) => Promise<SubtitleBodyItem[] | null>;
    saveCache?: InterpretStoragePort["saveCache"];
    clearTranslatedCache?: InterpretStoragePort["clearTranslatedCache"];
    resolveTranslateProvider?: InterpretMediaPort["resolveTranslateProvider"];
    loadAsrProviders?: InterpretMediaPort["loadAsrProviders"];
    probeYoutubeAudioTrack?: InterpretMediaPort["probeYoutubeAudioTrack"];
    loadNativePrimaryTrack?: (track: { id: string; url: string; lang: string }) => Promise<void>;
    loadNativeSecondaryTrack?: InterpretMediaPort["loadNativeSecondaryTrack"];
    confirmDialog?: InterpretOverlayPort["confirmDialog"];
    currentTime?: number;
    paused?: boolean;
  } = {}) {
    const video = document.createElement("video");
    let currentTimeVal = overrides.currentTime ?? 0;
    Object.defineProperty(video, "currentTime", {
      get: () => currentTimeVal,
      set: (v: number) => {
        currentTimeVal = v;
      },
      configurable: true
    });
    let pausedVal = overrides.paused ?? false;
    Object.defineProperty(video, "paused", {
      get: () => pausedVal,
      set: (v: boolean) => {
        pausedVal = v;
      },
      configurable: true
    });

    const showNotice = vi.fn();
    const setSubtitle = vi.fn();
    const setSubtitleCue = vi.fn();
    const clear = vi.fn();
    const clearForSeek = vi.fn();
    const syncAppearance = vi.fn();
    const setSessionGeneration = vi.fn();
    const onStateChange = vi.fn();
    const onAvailabilityChange = vi.fn();
    const saveSettings = vi.fn();

    const runAsr = overrides.runAsr || vi.fn(async () => []);
    const translateTrack = vi.fn(
      overrides.translateTrack ||
        (async ({ items, targetLang }) => {
          const list = items || [];
          return asTrackResult(
            list.map((it) => ({
              from: it.from,
              to: it.to,
              content: targetLang && targetLang !== "zh" ? `[${targetLang}] ${it.content}` : `译: ${it.content}`
            })),
            list
          );
        })
    );
    const cacheStorage = new Map<string, unknown[]>();
    const loadCache =
      overrides.loadCache ||
      vi.fn(async (key: string) => (cacheStorage.get(key) as SubtitleBodyItem[] | undefined) || null);
    const saveCache =
      overrides.saveCache ||
      vi.fn(async (key: string, body: unknown[]) => {
        cacheStorage.set(key, body);
        return { ok: true as const };
      });
    const clearTranslatedCache = overrides.clearTranslatedCache || vi.fn(async () => []);
    const resolveTranslateProvider =
      overrides.resolveTranslateProvider ||
      vi.fn(async () => ({
        provider: {
          id: "test-ai",
          name: "Test AI",
          baseUrl: "https://api.test",
          models: ["m1"],
          enabled: true,
          hasSavedKey: true
        },
        apiKey: "sk-test",
        baseUrl: "https://api.test",
        model: "m1",
        presetId: "custom",
        isFallback: false
      }));
    const loadAsrProviders =
      overrides.loadAsrProviders ||
      vi.fn(async () => [
        { id: "mock-asr", name: "Mock ASR", enabled: true, hasSavedKey: true, model: "whisper-1" }
      ]);

    const controller = createInterpretSessionController({
      video: { getElement: () => video },
      overlay: {
        setSubtitleCue,
        setSubtitle,
        clear,
        clearForSeek,
        showNotice,
        ...(overrides.confirmDialog !== undefined ? { confirmDialog: overrides.confirmDialog } : {}),
        syncAppearance,
        setSessionGeneration,
        onStateChange,
        onAvailabilityChange
      },
      storage: {
        loadCache,
        saveCache,
        clearTranslatedCache,
        saveSettings
      },
      media: {
        runAsr,
        translateTrack,
        resolveTranslateProvider,
        loadAsrProviders,
        ...(overrides.probeYoutubeAudioTrack !== undefined
          ? { probeYoutubeAudioTrack: overrides.probeYoutubeAudioTrack }
          : {}),
        ...(overrides.loadNativePrimaryTrack !== undefined ? { loadNativePrimaryTrack: overrides.loadNativePrimaryTrack } : {}),
        ...(overrides.loadNativeSecondaryTrack !== undefined ? { loadNativeSecondaryTrack: overrides.loadNativeSecondaryTrack } : {})
      }
    });

    const startTranslate = (
      targetLang: LiveInterpretTargetLang = "zh",
      displayMode: "bilingual" | "translation" = "bilingual"
    ) => controller.applyMode({ kind: "translate", displayMode, targetLang });

    return {
      controller,
      startTranslate,
      video,
      setPaused: (v: boolean) => {
        pausedVal = v;
      },
      showNotice,
      setSubtitle,
      setSubtitleCue,
      clear,
      clearForSeek,
      syncAppearance,
      setSessionGeneration,
      onStateChange,
      onAvailabilityChange,
      saveSettings,
      runAsr,
      translateItems: translateTrack,
      loadCache,
      saveCache,
      clearTranslatedCache,
      resolveTranslateProvider,
      cacheStorage
    };
  }

  describe("可用性检查 refreshAvailability", () => {
    it("AI 翻译平台异常时返回错误", async () => {
      const { controller } = setupTest({
        resolveTranslateProvider: vi.fn(async () => {
          throw new Error("未配置 AI 平台");
        })
      });

      const res = await controller.refreshAvailability();
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("未配置 AI 平台");
      }
    });

    it("内存已有主轨时跳过 ASR 平台检查", async () => {
      clipState.setSubtitleBody([{ from: 0, to: 5, content: "原文" }]);
      clipState.setSubtitleFetchState("ready");

      const { controller } = setupTest();
      const res = await controller.refreshAvailability();
      expect(res.ok).toBe(true);
    });

    it("零 API Key 新用户默认走免 Key Index-Translate 通过可用性检查；切回未填 Key 自定义平台时提示配置", async () => {
      clipState.setSubtitleBody([{ from: 0, to: 5, content: "Hello" }]);
      clipState.setSubtitleFetchState("ready");

      const { resolveSubtitleTranslateProvider } = await import("../../apps/extension/src/ai/subtitle-translate.js");
      let settingsState: Record<string, unknown> = {};
      const customProviders = [
        {
          id: "deepseek",
          name: "DeepSeek",
          baseUrl: "https://api.deepseek.com/v1",
          models: ["deepseek-chat"],
          requiresKey: true,
          hasSavedKey: false,
          enabled: true
        }
      ];

      const { controller } = setupTest({
        resolveTranslateProvider: () =>
          resolveSubtitleTranslateProvider({
            getSettings: async () => settingsState,
            loadProviders: async () => customProviders,
            loadKeys: async () => ({})
          })
      });

      const defaultRes = await controller.refreshAvailability();
      expect(defaultRes).toEqual({ ok: true });

      settingsState = { subtitleTranslateProviderId: "deepseek", subtitleTranslateModel: "deepseek-chat" };
      const customMissingKeyRes = await controller.refreshAvailability();
      expect(customMissingKeyRes.ok).toBe(false);
      if (!customMissingKeyRes.ok) {
        expect(customMissingKeyRes.error).toContain("该平台 API Key 未配置");
      }
    });

    it("缺省依赖下通过 SW asr-providers-list 与 get-settings 解析 ASR 平台，不直读 chrome.storage 密钥", async () => {
      const storageLocalGetSpy = vi.spyOn(chrome.storage.local, "get");
      const storageSyncGetSpy = vi.spyOn(chrome.storage.sync, "get");
      type SendMessageImpl = (message: unknown, callback?: (res: unknown) => void) => unknown;
      const sendMessageMock = chrome.runtime.sendMessage as unknown as {
        mockImplementation: (fn: SendMessageImpl) => unknown;
        getMockImplementation: () => SendMessageImpl | undefined;
      };
      const originalSendMessage = sendMessageMock.getMockImplementation();
      sendMessageMock.mockImplementation(
        (message: unknown, callback?: (res: unknown) => void) => {
          const msg = message as { type?: string } | null;
          if (msg?.type === "resolve-subtitle-translate-provider") {
            callback?.({
              ok: true,
              provider: { id: "mock-ai", name: "Mock AI", baseUrl: "https://api.mock", models: ["m1"], enabled: true },
              apiKey: "sk-mock",
              model: "m1",
              isFallback: false
            });
            return undefined;
          }
          if (msg?.type === "asr-providers-list") {
            callback?.({
              ok: true,
              providers: [
                { id: "asr-1", name: "ASR 1", enabled: true, hasSavedKey: false, model: "whisper-1" },
                { id: "asr-2", name: "ASR 2", enabled: true, hasSavedKey: true, model: "whisper-2" }
              ]
            });
            return undefined;
          }
          if (msg?.type === "get-settings") {
            callback?.({
              ok: true,
              settings: { activeAsrProviderId: "asr-2", asrLanguage: "en" }
            });
            return undefined;
          }
          callback?.({ ok: true });
          return undefined;
        }
      );

      try {
        const controller = createInterpretSessionController();
        const res = await controller.refreshAvailability();
        expect(res).toEqual({ ok: true });
        expect(storageLocalGetSpy).not.toHaveBeenCalled();
        expect(storageSyncGetSpy).not.toHaveBeenCalled();
        controller.dispose();
      } finally {
        if (originalSendMessage) {
          sendMessageMock.mockImplementation(originalSendMessage);
        }
      }
    });
  });

  describe("模式切换、重启编排与跨视频自动复位", () => {
    it("原生双语 -> AI 精翻 -> 返回原生双语，以及跨视频自动复位 aiRefineMode", async () => {
      const enTrack = {
        id: "cc-en",
        lan: "en-US",
        lanDoc: "English",
        subtitleUrl: "https://sub.test/en.json",
        source: "player" as const
      };
      const zhTrack = {
        id: "cc-zh",
        lan: "zh-CN",
        lanDoc: "中文（简体）",
        subtitleUrl: "https://sub.test/zh.json",
        source: "player" as const
      };
      clipState.setSubtitles([enTrack, zhTrack]);
      await acceptSubtitle({
        body: [{ from: 0, to: 10, content: "Hello world" }],
        selectedSubtitleId: enTrack.id,
        selectedSubtitleUrl: enTrack.subtitleUrl,
        selectedSubtitleLang: enTrack.lanDoc,
        skipHotComments: true
      });

      const { controller, translateItems, setSubtitle } = setupTest({
        currentTime: 2,
        loadNativeSecondaryTrack: async () => [{ from: 0, to: 10, content: "原生中文" }]
      });

      expect(controller.getSnapshot().nativePairAvailable).toBe(true);
      expect(controller.getSnapshot().aiRefineMode).toBe("off");

      expect(await controller.applyMode("native-bilingual")).toBe(true);
      expect(controller.getSnapshot().state).toBe("connected");
      expect(translateItems).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenLastCalledWith("Hello world", "原生中文", expect.any(Number));
      expect(state.clip.secondarySubtitle.state).toBe("idle");
      expect(controller.getActiveSecondaryItems?.()).toEqual([
        { from: 0, to: 10, content: "原生中文" }
      ]);

      expect(await controller.applyMode({ kind: "ai-refine", refineMode: "manual-refine" })).toBe(true);
      expect(controller.getSnapshot().aiRefineMode).toBe("manual-refine");
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
      await vi.waitFor(() =>
        expect(setSubtitle).toHaveBeenLastCalledWith("Hello world", "译: Hello world", expect.any(Number))
      );

      clipState.setBvid("BV1nextVideo00");
      contentEventBus.emit("host:url-change", { url: location.href });
      expect(controller.getSnapshot().state).toBe("idle");
      expect(controller.getSnapshot().aiRefineMode).toBe("off");
    });

    it("转写原稿作为可单独显示的源字幕轨，可从翻译会话直接切回仅原文", async () => {
      clipState.setSubtitles([createAsrPseudoTrack("语音转写", "asr-zh")]);
      clipState.setSelectedSubtitleId("asr");
      clipState.setSelectedSubtitleUrl("");
      clipState.setSelectedSubtitleLang("语音转写");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "中文原稿" }]);
      clipState.setSubtitleFetchState("ready");
      state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });

      const { controller, translateItems, setSubtitle } = setupTest({ currentTime: 2 });
      try {
        expect(controller.getSnapshot().asrTrackLabel).toBe("语音转写（中文）");
        expect(
          await controller.applyMode({
            kind: "translate",
            displayMode: "translation",
            targetLang: "en"
          })
        ).toBe(true);
        await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
        expect(controller.getSnapshot().translationSkipped).toBe(false);

        expect(await controller.applyMode({ kind: "asr-single" })).toBe(true);
        expect(controller.getSnapshot()).toMatchObject({
          state: "connected",
          sessionKind: "asr",
          translationSkipped: true,
          asrTrackLabel: "语音转写（中文）"
        });
        expect(setSubtitle).toHaveBeenLastCalledWith("中文原稿", "", expect.any(Number));
      } finally {
        controller.dispose();
      }
    });

    it("同语种切 displayMode 仅触发 syncAppearance 不重启；切换目标语种自动重启翻译", async () => {
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Hello" }]);
      clipState.setSubtitleFetchState("ready");

      const { controller, startTranslate, syncAppearance, translateItems } = setupTest({ currentTime: 2 });

      expect(await startTranslate("zh", "bilingual")).toBe(true);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
      const genAfterStart = controller.getSnapshot().generation;

      await controller.applyMode({ kind: "translate", displayMode: "translation", targetLang: "zh" });
      expect(syncAppearance).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().generation).toBe(genAfterStart);
      expect(translateItems).toHaveBeenCalledTimes(1);

      await controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "ja" });
      expect(controller.getSnapshot().generation).toBeGreaterThan(genAfterStart);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(2));
      expect(translateItems.mock.calls[1]?.[0]).toMatchObject({ targetLang: "ja" });
    });
  });

  describe("缓存命中短路与签名重查", () => {
    it("主轨与副轨全命中时零网络请求挂载并渲染", async () => {
      const primaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "Hello chunk 0" },
        { from: 65, to: 75, content: "Hello chunk 1" }
      ];
      const secondaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "你好 分片 0" },
        { from: 65, to: 75, content: "你好 分片 1" }
      ];

      const { controller, startTranslate, runAsr, translateItems, setSubtitle } = setupTest({
        loadCache: vi.fn(async (key: string) => {
          if (key.includes("id_asr:")) return primaryMock;
          if (key.includes("translate-")) return secondaryMock;
          return null;
        }),
        currentTime: 5
      });

      const started = await startTranslate("zh", "bilingual");
      expect(started).toBe(true);
      expect(controller.getSnapshot().state).toBe("connected");
      expect(runAsr).not.toHaveBeenCalled();
      expect(translateItems).not.toHaveBeenCalled();

      expect(state.clip.subtitleBody).toEqual(primaryMock);
      expect(state.clip.secondarySubtitle.body).toEqual([]);
      expect(controller.getActiveSecondaryItems?.()).toEqual(secondaryMock);
      expect(state.clip.selectedSubtitleId).toBe("asr");
      expect(setSubtitle).toHaveBeenCalledWith("Hello chunk 0", "你好 分片 0", expect.any(Number));
    });

    it("ASR 主轨部分命中且翻译器加载后签名变化时，自动重查精确签名缓存跳过重复翻译", async () => {
      const idbStore = createSubtitleIdbStore({ indexedDB: null });
      configureSubtitleCacheStoreForTests(idbStore);

      const primaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "Chunk 0 line." },
        { from: 65, to: 75, content: "Chunk 1 line." }
      ];
      clipState.setSubtitleBody(primaryMock);
      clipState.setSubtitleFetchState("ready");

      const sourceText = primaryMock.map((i) => i.content).join("\n");
      const oldSig = buildTranslationSignature({
        model: "m1",
        protocolVersion: "boundary-v3",
        targetLang: "zh-CN",
        sourceText
      });
      const newSig = buildTranslationSignature({
        model: "m1",
        protocolVersion: "cc-json",
        targetLang: "zh-CN",
        sourceText
      });

      await idbStore.upsertTranslatedTrack({
        bvid: "BV1test000000",
        cid: "123456",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: oldSig,
        mode: "boundary-v3",
        items: [{ from: 0, to: 10, content: "旧签名仅分片0" }]
      });
      await idbStore.upsertTranslatedTrack({
        bvid: "BV1test000000",
        cid: "123456",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: newSig,
        mode: "cc-json",
        items: [
          { from: 0, to: 10, content: "新签名分片0" },
          { from: 65, to: 75, content: "新签名分片1" }
        ]
      });

      const translateSpy = vi.fn();
      vi.doMock("../../apps/extension/src/ai/subtitle-translate.js", async () => {
        const actual = await vi.importActual<typeof import("../../apps/extension/src/ai/subtitle-translate.js")>(
          "../../apps/extension/src/ai/subtitle-translate.js"
        );
        return {
          ...actual,
          resolveSubtitleTranslateProtocolMode: () => "cc-json" as const,
          translateSubtitleTrack: translateSpy
        };
      });

      try {
        vi.resetModules();
        const freshCache = await import("../../apps/extension/src/subtitle/cache.js");
        const freshState = await import("@biliscript/reader/state/page-state");
        const freshCtrl = await import("../../apps/extension/src/live/interpret-session-controller.js");
        freshCache.configureSubtitleCacheStoreForTests(idbStore);
        freshState.state.setSettings({ ...DEFAULT_SETTINGS });
        freshState.clipState.setBvid("BV1test000000");
        freshState.clipState.setCid("123456");
        freshState.clipState.setSubtitleBody(primaryMock);
        freshState.clipState.setSubtitleFetchState("ready");

        const video = document.createElement("video");
        Object.defineProperty(video, "currentTime", { value: 68, writable: true, configurable: true });
        const setSubtitle = vi.fn();

        const controller = freshCtrl.createInterpretSessionController({
          video: { getElement: () => video },
          overlay: { setSubtitle, clear: vi.fn() },
          storage: { saveSettings: vi.fn() },
          media: {
            resolveTranslateProvider: vi.fn(async () => ({
              provider: {
                id: "test-ai",
                name: "Test AI",
                baseUrl: "https://api.test",
                models: ["m1"],
                enabled: true,
                hasSavedKey: true
              },
              apiKey: "sk-test",
              baseUrl: "https://api.test",
              model: "m1",
              presetId: "custom",
              isFallback: false
            })),
            loadAsrProviders: vi.fn(async () => [
              { id: "mock-asr", name: "Mock ASR", enabled: true, hasSavedKey: true, model: "whisper-1" }
            ])
          }
        });

        expect(
          await controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "zh" })
        ).toBe(true);
        expect(translateSpy).not.toHaveBeenCalled();
        expect(setSubtitle).toHaveBeenCalledWith("Chunk 1 line.", "新签名分片1", expect.any(Number));
        controller.dispose();
      } finally {
        vi.doUnmock("../../apps/extension/src/ai/subtitle-translate.js");
      }
    });

    it("主轨已就绪仅缺译文时跳过 ASR，按窗口调度 LLM 翻译", async () => {
      const primaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "Sentence 1" },
        { from: 65, to: 75, content: "Sentence 2" }
      ];
      clipState.setSubtitleBody(primaryMock);
      clipState.setSubtitleFetchState("ready");

      const { startTranslate, runAsr, translateItems } = setupTest({ currentTime: 0 });

      expect(await startTranslate("zh", "bilingual")).toBe(true);
      expect(runAsr).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(2));
      expect(translateItems).toHaveBeenCalledWith(
        expect.objectContaining({ fallbackToOriginal: false })
      );
    });
  });

  describe("游标窗口推进与 Seek 重排", () => {
    it("Seek 到新分片时若已完成则零延迟立即渲染", async () => {
      const primaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "P0" },
        { from: 130, to: 140, content: "P2" }
      ];
      const secondaryMock: SubtitleBodyItem[] = [
        { from: 0, to: 10, content: "S0" },
        { from: 130, to: 140, content: "S2" }
      ];

      const { startTranslate, video, setSubtitle, clearForSeek } = setupTest({
        loadCache: vi.fn(async (key: string) => {
          if (key.includes("id_asr:")) return primaryMock;
          if (key.includes("translate-")) return secondaryMock;
          return null;
        }),
        currentTime: 0
      });

      await startTranslate("zh", "bilingual");
      expect(setSubtitle).toHaveBeenCalledWith("P0", "S0", expect.any(Number));

      video.currentTime = 135;
      video.dispatchEvent(new Event("seeking"));

      expect(clearForSeek).toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("P2", "S2", expect.any(Number));
    });

    it("Seek 到未就绪分片时给出轻量提示并推进调度", async () => {
      clipState.setSubtitleBody([
        { from: 0, to: 10, content: "P0" },
        { from: 250, to: 260, content: "P4" }
      ]);
      clipState.setSubtitleFetchState("ready");

      const { controller, startTranslate, video, showNotice, translateItems } = setupTest({ currentTime: 0 });

      await startTranslate("zh", "bilingual");
      translateItems.mockClear();

      video.currentTime = 255;
      video.dispatchEvent(new Event("seeking"));

      expect(showNotice).toHaveBeenCalledWith("正在转写并翻译字幕...", 2000);
      expect(translateItems).toHaveBeenCalled();
      controller.dispose();
    });

    it("openai-transcriptions 首片 15s + 后续 60s 非均匀分片：跨越 0-15s/15-75s/75-135s 与 Seek 严格对齐真实时间窗", async () => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const translatedRanges: Array<{ from?: number; to?: number }> = [];
      const { controller, startTranslate, video, setSubtitle, showNotice } = setupTest({
        currentTime: 0,
        loadAsrProviders: vi.fn(async () => [
          {
            id: "openai-asr",
            name: "OpenAI ASR",
            type: "openai-transcriptions",
            enabled: true,
            hasSavedKey: true,
            model: "whisper-1"
          }
        ]),
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
        }),
        translateTrack: async ({ items, chunkFromSec, chunkToSec }) => {
          translatedRanges.push({
            ...(chunkFromSec !== undefined ? { from: chunkFromSec } : {}),
            ...(chunkToSec !== undefined ? { to: chunkToSec } : {})
          });
          const list = items || [];
          return asTrackResult(
            list.map((it) => ({ from: it.from, to: it.to, content: `译: ${it.content}` })),
            list
          );
        }
      });

      await startTranslate("zh", "bilingual");
      expect(streamCb).toBeDefined();

      await streamCb!({
        type: "chunk-result",
        record: { index: 0, startSec: 0, durationSec: 14.2, result: { text: "Chunk 0" } },
        items: [{ from: 2, to: 12, content: "Chunk 0" }]
      });
      expect(translatedRanges[0]).toEqual({ from: 0, to: 14.2 });

      showNotice.mockClear();
      setSubtitle.mockClear();
      video.currentTime = 10;
      video.dispatchEvent(new Event("seeking"));
      expect(showNotice).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("Chunk 0", "译: Chunk 0", expect.any(Number));

      showNotice.mockClear();
      video.currentTime = 20;
      video.dispatchEvent(new Event("seeking"));
      expect(showNotice).toHaveBeenCalledWith("正在转写并翻译字幕...", 2000);

      await streamCb!({
        type: "chunk-result",
        record: { index: 2, startSec: 73.6, durationSec: 60, result: { text: "Chunk 2" } },
        items: [{ from: 74, to: 80, content: "Chunk 2" }]
      });
      video.currentTime = 74;
      video.dispatchEvent(new Event("seeking"));
      await vi.waitFor(() => {
        expect(translatedRanges).toContainEqual({ from: 73.6, to: 133.6 });
      });

      showNotice.mockClear();
      setSubtitle.mockClear();
      video.currentTime = 74;
      video.dispatchEvent(new Event("seeking"));
      expect(showNotice).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("Chunk 2", "译: Chunk 2", expect.any(Number));

      showNotice.mockClear();
      video.currentTime = 140;
      video.dispatchEvent(new Event("seeking"));
      expect(showNotice).toHaveBeenCalledWith("正在转写并翻译字幕...", 2000);
      controller.dispose();
    });

    it("deepseek-asr 25s 均匀分片：Seek 到 30s 命中未完成 chunk 1 而非误命中 chunk 0", async () => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const { controller, startTranslate, video, showNotice } = setupTest({
        currentTime: 0,
        loadAsrProviders: vi.fn(async () => [
          {
            id: "ds-asr",
            name: "DeepSeek ASR",
            type: "deepseek-asr",
            enabled: true,
            hasSavedKey: true,
            model: ""
          }
        ]),
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
        })
      });

      await startTranslate("zh", "bilingual");
      await streamCb!({
        type: "chunk-result",
        record: { index: 0, startSec: 0, durationSec: 25, result: { text: "DS 0" } },
        items: [{ from: 1, to: 20, content: "DS 0" }]
      });

      showNotice.mockClear();
      video.currentTime = 30;
      video.dispatchEvent(new Event("seeking"));
      expect(showNotice).toHaveBeenCalledWith("正在转写并翻译字幕...", 2000);
      controller.dispose();
    });
  });

  describe("增量主/副轨合并与热评防重", () => {
    it("播放器转写的中间结果不作为完整主轨缓存，失败时保留补片入口", async () => {
      state.patchSettings({ asrLanguage: "zh" });
      const record = { index: 0, startSec: 0, durationSec: 15, result: { text: "第一片" } };
      const { startTranslate, cacheStorage, controller } = setupTest({
        runAsr: async ({ onStreamEvent, onAttemptOutcome }) => {
          await onStreamEvent?.({
            type: "chunk-result", record, items: [{ from: 0, to: 15, content: "第一片" }]
          });
          onAttemptOutcome?.({
            totalChunks: 2, failedChunks: 1, elapsedMs: 8000,
            retry: { records: [record], chunks: [{ index: 1, startSec: 15, durationSec: 60 }] }
          });
        }
      });
      await startTranslate("zh");
      await vi.waitFor(() => expect(clipState.asrPartial?.failedChunks).toBe(1));
      expect(clipState.subtitleBody[0]?.content).toBe("第一片");
      expect([...cacheStorage.keys()]).not.toContain(clipState.asrPartial?.local?.cacheKey);
      expect(clipState.asrPartial?.local?.cacheKey).toBeTruthy();
      controller.dispose();
    });

    it("后续分片修订前片时同步更新主副轨，新 ASR 主轨仅清理一次旧译文缓存", async ({ onTestFinished }) => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const callOrder: string[] = [];
      const saveCache = vi.fn(async () => {
        callOrder.push("saveCache");
        return { ok: true as const };
      });
      const clearTranslatedCache = vi.fn(async () => {
        callOrder.push("clearTranslatedCache");
        return [];
      });
      const { controller, startTranslate, runAsr } = setupTest({
        saveCache,
        clearTranslatedCache,
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
        })
      });
      onTestFinished(() => controller.dispose());

      await startTranslate("zh", "bilingual");
      expect(runAsr).toHaveBeenCalled();
      expect(streamCb).toBeDefined();

      await streamCb!({
        type: "chunk-result",
        record: { index: 0, startSec: 0, durationSec: 60, result: { text: "Chunk 0 ASR" } },
        items: [{ from: 0, to: 10, content: "Chunk 0 ASR" }]
      });

      expect(state.clip.subtitleBody).toEqual([{ from: 0, to: 10, content: "Chunk 0 ASR" }]);
      expect(state.clip.secondarySubtitle.body).toEqual([]);
      expect(controller.getActiveSecondaryItems?.()).toEqual([
        { from: 0, to: 10, content: "译: Chunk 0 ASR" }
      ]);
      expect(saveCache).toHaveBeenCalledTimes(2);
      expect(clearTranslatedCache).toHaveBeenCalledTimes(1);
      expect(clearTranslatedCache).toHaveBeenCalledWith({
        bvid: "BV1test000000",
        cid: "123456",
        site: "bilibili",
        sourceTrackKey: "asr"
      });
      expect(callOrder).toEqual(["saveCache", "clearTranslatedCache", "saveCache"]);

      const revised = { from: 0, to: 10, content: "Chunk 0 revised" };
      const next = { from: 60, to: 70, content: "Chunk 1 ASR" };
      await streamCb!({
        type: "chunk-result",
        record: { index: 1, startSec: 60, durationSec: 60, result: { text: "Chunk 1 ASR" } },
        items: [next],
        snapshot: {
          mergedItems: [revised, next],
          islands: [],
          completedChunkIndices: [0, 1],
          updatedChunkIndices: [0, 1],
          chunkItems: new Map([[0, [revised]], [1, [next]]])
        }
      });
      expect(controller.getActivePrimaryItems?.()).toEqual([revised, next]);
      expect(controller.getActiveSecondaryItems?.()).toEqual([
        { ...revised, content: "译: Chunk 0 revised" },
        { ...next, content: "译: Chunk 1 ASR" }
      ]);
      expect(clearTranslatedCache).toHaveBeenCalledTimes(1);
    });

    it("主轨已存在（只走翻译路径）时不失效其他语言的译文缓存", async () => {
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Existing ASR" }]);
      clipState.setSubtitleFetchState("ready");
      const { startTranslate, clearTranslatedCache, saveCache } = setupTest();

      await startTranslate("ja", "bilingual");
      await vi.waitFor(() => expect(saveCache).toHaveBeenCalled());
      expect(clearTranslatedCache).not.toHaveBeenCalled();
    });
  });

  describe("中止与清理", () => {
    it("applyMode('off') 清理浮层与监听，保留已有缓存", async () => {
      const { controller, startTranslate, clear, setSubtitle, onStateChange } = setupTest();
      await startTranslate("zh", "bilingual");
      expect(controller.getSnapshot().state).toBe("connected");

      await controller.applyMode("off");
      expect(controller.getSnapshot().state).toBe("idle");
      expect(clear).toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("", "", expect.any(Number));
      expect(onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ state: "idle" }));
    });

    it("暂停超过 5 分钟自动关闭并提示", async () => {
      vi.useFakeTimers();
      const { controller, startTranslate, video, setPaused, showNotice } = setupTest();
      await startTranslate("zh", "bilingual");

      setPaused(true);
      video.dispatchEvent(new Event("pause"));

      vi.advanceTimersByTime(PAUSE_TIMEOUT_MS - 1000);
      expect(controller.getSnapshot().state).toBe("connected");

      vi.advanceTimersByTime(2000);
      expect(controller.getSnapshot().state).toBe("idle");
      expect(showNotice).toHaveBeenCalledWith("视频暂停超过 5 分钟，实时翻译已自动关闭", 6000);
    });

    it("页面切换/URL 改变自动中止当前会话", async () => {
      const { controller, startTranslate } = setupTest();
      await startTranslate("zh", "bilingual");
      expect(controller.getSnapshot().state).toBe("connected");

      clipState.setBvid("BV1newVideo999");
      contentEventBus.emit("host:url-change", { url: location.href });

      expect(controller.getSnapshot().state).toBe("idle");
    });

    it("单片非 429 翻译失败后进入 4s 冷却期并提示，期间不重复重试，冷却到期后自动重试恢复", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-15T00:00:00Z"));
      clipState.setSubtitleBody([{ from: 0, to: 5, content: "Hello" }]);
      clipState.setSubtitleFetchState("ready");

      let calls = 0;
      const { startTranslate, video, showNotice, translateItems } = setupTest({
        translateTrack: async ({ items }) => {
          calls += 1;
          if (calls === 1) throw new Error("500 upstream error");
          const list = items || [];
          return asTrackResult(
            list.map((it) => ({ ...it, content: `译: ${it.content}` })),
            list
          );
        }
      });

      await startTranslate("zh", "bilingual");
      await vi.waitFor(() =>
        expect(showNotice).toHaveBeenCalledWith("当前片段字幕翻译失败，将保留原文", 3000)
      );
      expect(translateItems).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      video.currentTime = 1;
      video.dispatchEvent(new Event("timeupdate"));
      await Promise.resolve();
      expect(translateItems).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_500);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(2));
    });

    it("单片遇到 429 限流时走轻量退避快速重试，不直接落入失败冷却提示", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-15T00:00:00Z"));
      clipState.setSubtitleBody([{ from: 0, to: 5, content: "Hello" }]);
      clipState.setSubtitleFetchState("ready");

      let calls = 0;
      const { startTranslate, showNotice, translateItems } = setupTest({
        translateTrack: async ({ items }) => {
          calls += 1;
          if (calls === 1) throw new Error("429 rate limit");
          const list = items || [];
          return asTrackResult(
            list.map((it) => ({ ...it, content: `译: ${it.content}` })),
            list
          );
        }
      });

      await startTranslate("zh", "bilingual");
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(0);
      expect(showNotice).not.toHaveBeenCalledWith("当前片段字幕翻译失败，将保留原文", 3000);

      await vi.advanceTimersByTimeAsync(1_100);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(2));
      expect(showNotice).not.toHaveBeenCalledWith("当前片段字幕翻译失败，将保留原文", 3000);
    });

    it("空间隙期间无主轨时节流每 2s 至多提示一次", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-15T00:00:00Z"));

      const { startTranslate, video, showNotice } = setupTest({
        runAsr: async () => new Promise(() => {})
      });
      await startTranslate("zh", "bilingual");
      showNotice.mockClear();

      video.currentTime = 1;
      video.dispatchEvent(new Event("timeupdate"));
      video.currentTime = 2;
      video.dispatchEvent(new Event("timeupdate"));
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith("正在转写并翻译字幕...", 2000);

      vi.advanceTimersByTime(2500);
      video.currentTime = 3;
      video.dispatchEvent(new Event("timeupdate"));
      expect(showNotice).toHaveBeenCalledTimes(2);
    });
  });

  describe("流式逐句上屏与浮层防闪烁校验", () => {
    it("当前分片流式 cue 命中播放激活项时立即局部刷新浮层，后台预载分片返回不触发浮层闪烁", async () => {
      clipState.setSubtitleBody([
        { from: 0, to: 10, content: "P0-first" },
        { from: 12, to: 20, content: "P0-second" },
        { from: 65, to: 75, content: "P1-preload" }
      ]);
      clipState.setSubtitleFetchState("ready");

      const chunkResolvers = new Map<number, (result: TranslateSubtitleTrackResult) => void>();
      const cueEmitters = new Map<number, OnCueReady>();

      const { controller, startTranslate, setSubtitle } = setupTest({
        currentTime: 5,
        translateTrack: ({ items, onCueReady }) => {
          const chunkIdx = Math.floor((items[0]?.from || 0) / 60);
          if (onCueReady) cueEmitters.set(chunkIdx, onCueReady);
          return new Promise<TranslateSubtitleTrackResult>((resolve) => {
            chunkResolvers.set(chunkIdx, resolve);
          });
        }
      });

      await startTranslate("zh", "bilingual");
      await vi.waitFor(() => {
        expect(cueEmitters.has(0)).toBe(true);
        expect(cueEmitters.has(1)).toBe(true);
      });
      expect(setSubtitle).toHaveBeenLastCalledWith("P0-first", "", expect.any(Number));
      setSubtitle.mockClear();

      cueEmitters.get(0)!({
        startIndex: 1,
        endIndex: 1,
        from: 12,
        to: 20,
        text: "P0-second",
        translation: "流式译文0-后句"
      });
      expect(setSubtitle).not.toHaveBeenCalled();

      cueEmitters.get(0)!({
        startIndex: 0,
        endIndex: 0,
        from: 0,
        to: 10,
        text: "P0-first",
        translation: "流式译文0-首句"
      });
      expect(setSubtitle).toHaveBeenCalledTimes(1);
      expect(setSubtitle).toHaveBeenLastCalledWith("P0-first", "流式译文0-首句", expect.any(Number));
      setSubtitle.mockClear();

      chunkResolvers.get(0)!(
        asTrackResult([
          { from: 0, to: 10, content: "流式译文0-首句" },
          { from: 12, to: 20, content: "流式译文0-后句" }
        ])
      );
      setSubtitle.mockClear();

      cueEmitters.get(1)!({
        startIndex: 0,
        endIndex: 0,
        from: 65,
        to: 75,
        text: "P1-preload",
        translation: "流式译文1-预载"
      });
      expect(setSubtitle).not.toHaveBeenCalled();

      chunkResolvers.get(1)!(asTrackResult([{ from: 65, to: 75, content: "流式译文1-预载" }]));
      await controller.flush();
      await controller.applyMode("off");
      expect(setSubtitle).not.toHaveBeenCalledWith("P0-first", "流式译文1-预载", expect.any(Number));
    });

    it("同一 cue 流式文本更新复用 cue 边界，相邻 cue 文本完全相同仍触发新边界", async () => {
      clipState.setSubtitleBody([
        { from: 0, to: 10, content: "Same line" },
        { from: 12, to: 20, content: "Same line" }
      ]);
      clipState.setSubtitleFetchState("ready");

      const chunkResolvers = new Map<number, (result: TranslateSubtitleTrackResult) => void>();
      const cueEmitters = new Map<number, OnCueReady>();

      const { controller, startTranslate, video, setSubtitle, setSubtitleCue } = setupTest({
        currentTime: 5,
        translateTrack: ({ items, onCueReady }) => {
          const chunkIdx = Math.floor((items[0]?.from || 0) / 60);
          if (onCueReady) cueEmitters.set(chunkIdx, onCueReady);
          return new Promise<TranslateSubtitleTrackResult>((resolve) => {
            chunkResolvers.set(chunkIdx, resolve);
          });
        }
      });

      await startTranslate("zh", "bilingual");
      await vi.waitFor(() => expect(cueEmitters.has(0)).toBe(true));
      expect(setSubtitleCue).toHaveBeenLastCalledWith("primary:0:0:10");
      setSubtitle.mockClear();
      setSubtitleCue.mockClear();

      cueEmitters.get(0)!({
        startIndex: 0,
        endIndex: 0,
        from: 0,
        to: 10,
        text: "Same line",
        translation: "同一译文"
      });
      expect(setSubtitleCue).toHaveBeenLastCalledWith("primary:0:0:10");
      expect(setSubtitle).toHaveBeenLastCalledWith(
        "Same line",
        "同一译文",
        expect.any(Number)
      );

      setSubtitle.mockClear();
      setSubtitleCue.mockClear();
      cueEmitters.get(0)!({
        startIndex: 0,
        endIndex: 0,
        from: 0,
        to: 10,
        text: "Same line",
        translation: "同一译文增补"
      });
      expect(setSubtitleCue).toHaveBeenLastCalledWith("primary:0:0:10");
      expect(setSubtitle).toHaveBeenLastCalledWith(
        "Same line",
        "同一译文增补",
        expect.any(Number)
      );

      setSubtitle.mockClear();
      setSubtitleCue.mockClear();
      cueEmitters.get(0)!({
        startIndex: 1,
        endIndex: 1,
        from: 12,
        to: 20,
        text: "Same line",
        translation: "同一译文增补"
      });
      expect(setSubtitle).not.toHaveBeenCalled();
      expect(setSubtitleCue).not.toHaveBeenCalled();

      setSubtitle.mockClear();
      setSubtitleCue.mockClear();
      video.currentTime = 13;
      video.dispatchEvent(new Event("timeupdate"));
      expect(setSubtitleCue).toHaveBeenLastCalledWith("primary:1:12:20");
      expect(setSubtitle).toHaveBeenLastCalledWith(
        "Same line",
        "同一译文增补",
        expect.any(Number)
      );

      chunkResolvers.get(0)?.(
        asTrackResult([
          { from: 0, to: 10, content: "同一译文增补" },
          { from: 12, to: 20, content: "同一译文增补" }
        ])
      );
      await controller.applyMode("off");
    });

    it("会话 applyMode('off') 推进代次后，迟到的流式 onCueReady 回调被拦截，不污染浮层或副轨槽", async () => {
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "P0" }]);
      clipState.setSubtitleFetchState("ready");

      let staleOnCueReady: OnCueReady | undefined;
      let releaseChunk!: (result: TranslateSubtitleTrackResult) => void;

      const { controller, startTranslate, setSubtitle } = setupTest({
        currentTime: 5,
        translateTrack: ({ onCueReady }) => {
          staleOnCueReady = onCueReady;
          return new Promise<TranslateSubtitleTrackResult>((resolve) => {
            releaseChunk = resolve;
          });
        }
      });

      await startTranslate("zh", "bilingual");
      await vi.waitFor(() => expect(staleOnCueReady).toBeDefined());

      await controller.applyMode("off");
      setSubtitle.mockClear();

      staleOnCueReady!({
        startIndex: 0,
        endIndex: 0,
        from: 0,
        to: 10,
        text: "P0",
        translation: "过期译文"
      });
      releaseChunk(asTrackResult([{ from: 0, to: 10, content: "过期译文" }]));
      await Promise.resolve();

      expect(setSubtitle).not.toHaveBeenCalled();
      expect(state.clip.secondarySubtitle.state).toBe("idle");
    });

    it("YouTube 无目标原生轨且不可自动翻译时，直接走扩展 AI 翻译链路", async () => {
      clipState.setSite("youtube");
      clipState.setBvid("ytDemo01234");
      clipState.setCid("yt");
      clipState.setSubtitles([
        {
          id: "yt-auto-a.en",
          lan: "en",
          lanDoc: "English",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&kind=asr",
          origin: "youtube",
          kind: "asr",
          source: "youtube-auto",
          site: "youtube"
        },
        {
          id: "yt-cc-.ja",
          lan: "ja",
          lanDoc: "日本語",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=ja",
          origin: "youtube",
          source: "youtube-cc",
          site: "youtube"
        }
      ]);
      clipState.setSelectedSubtitleId("yt-auto-a.en");
      clipState.setSelectedSubtitleUrl(
        "https://www.youtube.com/api/timedtext?v=ytDemo01234&lang=en&kind=asr"
      );
      clipState.setSelectedSubtitleLang("English");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Hello YouTube" }]);
      clipState.setSubtitleFetchState("ready");

      const { startTranslate, translateItems, setSubtitle } = setupTest({ currentTime: 2 });

      expect(await startTranslate("zh", "bilingual")).toBe(true);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalled());
      expect(translateItems.mock.calls[0]?.[0]).toMatchObject({
        targetLang: "zh",
        origin: "youtube",
        kind: "asr",
        source: "youtube-auto"
      });
      await vi.waitFor(() =>
        expect(setSubtitle).toHaveBeenCalledWith("Hello YouTube", "译: Hello YouTube", expect.any(Number))
      );
    });

    it("YouTube 优先复用目标语言原生轨，支持仅译文与双语叠层切换，零 AI 调用", async () => {
      clipState.setSite("youtube");
      clipState.setBvid("ytNative001");
      clipState.setCid("yt");
      clipState.setSubtitles([
        {
          id: "yt-cc-.en",
          lan: "en",
          lanDoc: "English",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytNative001&lang=en",
          origin: "youtube",
          source: "youtube-cc",
          isTranslatable: true,
          site: "youtube"
        },
        {
          id: "yt-cc-.zh-Hans",
          lan: "zh-Hans",
          lanDoc: "中文（简体）",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytNative001&lang=zh-Hans",
          origin: "youtube",
          source: "youtube-cc",
          isTranslatable: true,
          site: "youtube"
        }
      ]);
      clipState.setSelectedSubtitleId("yt-cc-.en");
      clipState.setSelectedSubtitleUrl("https://www.youtube.com/api/timedtext?v=ytNative001&lang=en");
      clipState.setSelectedSubtitleLang("English");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Hello world" }]);
      clipState.setSubtitleFetchState("ready");

      const loadNativeSecondaryTrack = vi.fn(async () => [
        { from: 0, to: 10, content: "你好世界（官方原生中文）" }
      ]);

      const { controller, startTranslate, translateItems, setSubtitle, syncAppearance } = setupTest({
        currentTime: 2,
        loadNativeSecondaryTrack
      });

      expect(controller.getSnapshot()).toMatchObject({
        nativePairAvailable: false,
        youtubeOfficialAvailable: true,
        youtubeOfficialKind: "native"
      });

      expect(await startTranslate("zh", "bilingual")).toBe(true);
      expect(loadNativeSecondaryTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "yt-cc-.zh-Hans",
          url: "https://www.youtube.com/api/timedtext?v=ytNative001&lang=zh-Hans"
        })
      );
      expect(translateItems).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith(
        "Hello world",
        "你好世界（官方原生中文）",
        expect.any(Number)
      );

      await controller.applyMode({ kind: "translate", displayMode: "translation", targetLang: "zh" });
      expect(syncAppearance).toHaveBeenCalled();
      expect(loadNativeSecondaryTrack).toHaveBeenCalledTimes(1);
    });

    it("YouTube 无目标原生轨但 isTranslatable=true 时，优先走 tlang 自动翻译，支持切 AI 精翻与返回", async () => {
      clipState.setSite("youtube");
      clipState.setBvid("ytTlang0001");
      clipState.setCid("yt");
      clipState.setSubtitles([
        {
          id: "yt-auto-a.en",
          lan: "en",
          lanDoc: "English",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytTlang0001&lang=en&kind=asr",
          origin: "youtube",
          kind: "asr",
          source: "youtube-auto",
          isTranslatable: true,
          site: "youtube"
        }
      ]);
      clipState.setSelectedSubtitleId("yt-auto-a.en");
      clipState.setSelectedSubtitleUrl(
        "https://www.youtube.com/api/timedtext?v=ytTlang0001&lang=en&kind=asr"
      );
      clipState.setSelectedSubtitleLang("English");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Welcome back" }]);
      clipState.setSubtitleFetchState("ready");

      const loadNativeSecondaryTrack = vi.fn(async () => [
        { from: 0, to: 10, content: "欢迎回来（YouTube 自动翻译）" }
      ]);

      const { controller, startTranslate, translateItems, setSubtitle } = setupTest({
        currentTime: 2,
        loadNativeSecondaryTrack
      });

      expect(controller.getSnapshot()).toMatchObject({
        youtubeOfficialAvailable: true,
        youtubeOfficialKind: "tlang"
      });

      expect(await startTranslate("zh", "translation")).toBe(true);
      expect(loadNativeSecondaryTrack).toHaveBeenCalledWith({
        id: "yt-tlang-yt-auto-a.en-zh-Hans",
        url: "https://www.youtube.com/api/timedtext?v=ytTlang0001&lang=en&kind=asr&tlang=zh-Hans",
        lang: "zh",
        origin: "youtube"
      });
      expect(translateItems).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith(
        "Welcome back",
        "欢迎回来（YouTube 自动翻译）",
        expect.any(Number)
      );

      await controller.applyMode({ kind: "ai-refine", refineMode: "manual-refine" });
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
      expect(controller.getSnapshot().aiRefineMode).toBe("manual-refine");

      await controller.applyMode("native-bilingual");
      expect(controller.getSnapshot().aiRefineMode).toBe("off");
      expect(loadNativeSecondaryTrack).toHaveBeenCalledTimes(2);
    });

    it("YouTube tlang 自动翻译失败时，自动无缝降级到扩展 AI 翻译并提示", async () => {
      clipState.setSite("youtube");
      clipState.setBvid("ytTlangFail");
      clipState.setCid("yt");
      clipState.setSubtitles([
        {
          id: "yt-cc-.en",
          lan: "en",
          lanDoc: "English",
          subtitleUrl: "https://www.youtube.com/api/timedtext?v=ytTlangFail&lang=en",
          origin: "youtube",
          source: "youtube-cc",
          isTranslatable: true,
          site: "youtube"
        }
      ]);
      clipState.setSelectedSubtitleId("yt-cc-.en");
      clipState.setSelectedSubtitleUrl("https://www.youtube.com/api/timedtext?v=ytTlangFail&lang=en");
      clipState.setSelectedSubtitleLang("English");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Fallback test" }]);
      clipState.setSubtitleFetchState("ready");

      const loadNativeSecondaryTrack = vi.fn(async () => {
        throw new Error("HTTP 429");
      });

      const { startTranslate, translateItems, setSubtitle, showNotice } = setupTest({
        currentTime: 2,
        loadNativeSecondaryTrack
      });

      expect(await startTranslate("zh", "bilingual")).toBe(true);
      expect(loadNativeSecondaryTrack).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith("YouTube 自动翻译暂不可用，已切换扩展 AI 翻译", 3500);
      await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
      await vi.waitFor(() =>
        expect(setSubtitle).toHaveBeenCalledWith("Fallback test", "译: Fallback test", expect.any(Number))
      );
    });

    it("原生单轨模式零 AI/ASR 依赖，直接加载并单行渲染所选原生字幕轨", async () => {
      clipState.setSite("bilibili");
      clipState.setBvid("BV1nativeSingle");
      clipState.setCid("3001");
      clipState.setSubtitles([
        {
          id: "cc-en",
          lan: "en-US",
          lanDoc: "English",
          subtitleUrl: "https://sub.test/en.json",
          source: "player"
        },
        {
          id: "cc-zh",
          lan: "zh-CN",
          lanDoc: "中文（简体）",
          subtitleUrl: "https://sub.test/zh.json",
          source: "player"
        }
      ]);
      clipState.setSubtitleFetchState("ready");

      const loadNativePrimaryTrack = vi.fn(async (target: { id: string; url: string; lang: string }) => {
        clipState.setSelectedSubtitleId(target.id);
        clipState.setSelectedSubtitleUrl(target.url);
        clipState.setSelectedSubtitleLang(target.lang);
        clipState.setSubtitleBody([
          { from: 0, to: 10, content: target.id === "cc-zh" ? "原版中文字幕" : "Original English" }
        ]);
      });

      const { controller, translateItems, setSubtitle } = setupTest({
        currentTime: 2,
        resolveTranslateProvider: async () => {
          throw new Error("未配置 AI 翻译");
        },
        loadNativePrimaryTrack
      });

      expect(await controller.applyMode({ kind: "native-single", trackId: "cc-zh" })).toBe(true);
      expect(controller.getSnapshot().sessionKind).toBe("native-single");
      expect(controller.getSnapshot().activeNativePrimaryId).toBe("cc-zh");
      expect(loadNativePrimaryTrack).toHaveBeenCalledWith(
        expect.objectContaining({ id: "cc-zh" })
      );
      expect(translateItems).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("原版中文字幕", "", expect.any(Number));
    });

    it("双轨优先加载指定主副轨，切回单轨时保留主轨并清除副轨", async ({ onTestFinished }) => {
      clipState.setSite("bilibili");
      clipState.setSubtitles([
        { id: "en", lan: "en", lanDoc: "English", subtitleUrl: "https://sub.test/en", source: "player" },
        { id: "zh", lan: "zh", lanDoc: "中文", subtitleUrl: "https://sub.test/zh", source: "player" },
        { id: "ja", lan: "ja", lanDoc: "日本語", subtitleUrl: "https://sub.test/ja", source: "player" }
      ]);
      clipState.setSelectedSubtitleId("en");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Old" }]);
      clipState.setSubtitleFetchState("ready");
      const { controller, setSubtitle } = setupTest({
        currentTime: 2,
        loadNativePrimaryTrack: async ({ id, url, lang }) => {
          await acceptSubtitle({
            body: [{ from: 0, to: 10, content: id }],
            selectedSubtitleId: id,
            selectedSubtitleUrl: url,
            selectedSubtitleLang: lang,
            skipHotComments: true
          });
        },
        loadNativeSecondaryTrack: async ({ id }) => [{ from: 0, to: 10, content: id }]
      });
      onTestFinished(() => controller.dispose());

      expect(await controller.applyMode({
        kind: "native-bilingual",
        primaryTrackId: "ja",
        secondaryTrackId: "en"
      })).toBe(true);
      expect(setSubtitle).toHaveBeenLastCalledWith("ja", "en", expect.any(Number));

      expect(await controller.applyMode({ kind: "native-single" })).toBe(true);
      expect(setSubtitle).toHaveBeenLastCalledWith("ja", "", expect.any(Number));
      expect(controller.getSnapshot().activeNativeSecondaryId).toBe("");
      expect(controller.getActiveSecondaryItems?.()).toEqual([]);
    });

    it("原生单轨模式拖动进度时直接同步字幕，不弹出转写或翻译提示", async () => {
      clipState.setSite("bilibili");
      clipState.setBvid("BV1nativeSingleSeek");
      clipState.setCid("3002");
      clipState.setSubtitles([
        {
          id: "cc-zh",
          lan: "zh-CN",
          lanDoc: "中文（简体）",
          subtitleUrl: "https://sub.test/zh.json",
          source: "player"
        }
      ]);
      clipState.setSelectedSubtitleId("cc-zh");
      clipState.setSelectedSubtitleUrl("https://sub.test/zh.json");
      clipState.setSelectedSubtitleLang("中文（简体）");
      clipState.setSubtitleBody([
        { from: 0, to: 10, content: "开场字幕" },
        { from: 250, to: 260, content: "跳转后的中文字幕" }
      ]);
      clipState.setSubtitleFetchState("ready");

      const { controller, video, setSubtitle, showNotice, translateItems } = setupTest({
        currentTime: 2
      });

      expect(await controller.applyMode({ kind: "native-single", trackId: "cc-zh" })).toBe(true);
      showNotice.mockClear();
      setSubtitle.mockClear();

      video.currentTime = 255;
      video.dispatchEvent(new Event("seeking"));

      expect(showNotice).not.toHaveBeenCalled();
      expect(translateItems).not.toHaveBeenCalled();
      expect(setSubtitle).toHaveBeenCalledWith("跳转后的中文字幕", "", expect.any(Number));
    });

    it("YouTube 无字幕实时翻译：透传 site 与 audioTrackId 缓存键、自动装配 SABR streamSource，且仅清理旧 ASR 变体与 ASR 译文", async () => {
      const idbStore = createSubtitleIdbStore({ indexedDB: null });
      configureSubtitleCacheStoreForTests(idbStore);
      vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
        (message: unknown, callback?: (res: unknown) => void) => {
          const msg = message as { type?: string } | null;
          if (msg?.type === "get-settings") {
            callback?.({
              ok: true,
              settings: { activeAsrProviderId: "mock-asr", asrLanguage: "auto" }
            });
            return undefined;
          }
          callback?.({ ok: true });
          return undefined;
        }
      );

      clipState.setSite("youtube");
      clipState.setBvid("ytNoSubAsr1");
      clipState.setCid("yt");
      clipState.setSubtitles([]);
      clipState.setSubtitleBody([]);
      clipState.setSubtitleFetchState("idle");

      const staleYoutubeAsrKey = getSubtitleCacheKey({
        site: "youtube",
        bvid: "ytNoSubAsr1",
        cid: "yt",
        identity: {
          kind: "asr",
          providerId: "old-asr",
          model: "whisper-old",
          lang: "auto",
          audioTrackId: "en.4"
        }
      });
      await saveSubtitleToCache(staleYoutubeAsrKey, [{ from: 0, to: 5, content: "Stale YT ASR" }]);
      await saveTranslatedSubtitleTrack({
        site: "youtube",
        bvid: "ytNoSubAsr1",
        cid: "yt",
        sourceTrackKey: "asr",
        targetLang: "zh-CN",
        translationSig: "old-asr-sig",
        mode: "boundary-v3",
        items: [{ from: 0, to: 5, content: "旧 ASR 译文" }]
      });
      await saveTranslatedSubtitleTrack({
        site: "youtube",
        bvid: "ytNoSubAsr1",
        cid: "yt",
        sourceTrackKey: "id_yt-cc-.en",
        targetLang: "zh-CN",
        translationSig: "cc-sig",
        mode: "boundary-v3",
        items: [{ from: 0, to: 5, content: "原生 CC 译文应保留" }]
      });

      const fakeStreamSource = vi.fn(async function* () {});
      const resolveStreamSource = vi.fn(async () => fakeStreamSource);
      const sourceTransport = vi.fn(async () => {
        throw new Error("YouTube 实时翻译严禁请求 B 站 playurl");
      });
      const probeYoutubeAudioTrack = vi.fn(async () => ({ audioTrackId: "en.4" }));

      const video = document.createElement("video");
      Object.defineProperty(video, "currentTime", { value: 2, writable: true, configurable: true });
      const setSubtitle = vi.fn();

      const controller = createInterpretSessionController({
        video: { getElement: () => video },
        overlay: { setSubtitle, clear: vi.fn() },
        storage: { saveSettings: vi.fn() },
        media: {
          resolveTranslateProvider: vi.fn(async () => ({
            provider: {
              id: "test-ai",
              name: "Test AI",
              baseUrl: "https://api.test",
              models: ["m1"],
              enabled: true,
              hasSavedKey: true
            },
            apiKey: "sk-test",
            baseUrl: "https://api.test",
            model: "m1",
            presetId: "custom",
            isFallback: false
          })),
          loadAsrProviders: vi.fn(async () => [
            { id: "mock-asr", name: "Mock ASR", enabled: true, hasSavedKey: true, model: "whisper-1" }
          ]),
          probeYoutubeAudioTrack,
          runAsr: (args) =>
            runAsrPipeline({
              ...args,
              resolveStreamSource,
              sourceTransport,
              chunkHost: async ({ sourceMode, streamSource, onStreamEvent }) => {
                expect(args.site).toBe("youtube");
                expect(sourceMode).toBe("stream");
                expect(streamSource).toBe(fakeStreamSource);
                const rec0 = {
                  index: 0,
                  startSec: 0,
                  durationSec: 60,
                  result: {
                    text: "Hello YouTube live ASR",
                    segments: [{ start: 0, end: 8, text: "Hello YouTube live ASR" }]
                  }
                };
                onStreamEvent?.({ type: "chunk-result", record: rec0 });
                return { results: [rec0], totalChunks: 1, skippedSegments: 0, failedChunks: 0 };
              }
            }),
          translateTrack: vi.fn<typeof translateSubtitleTrack>(async ({ items }) =>
            asTrackResult(
              items.map((it) => ({ ...it, content: `译: ${it.content}` })),
              items
            )
          )
        }
      });

      try {
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "zh" })
        ).toBe(true);

        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenCalledWith(
            "Hello YouTube live ASR",
            "译: Hello YouTube live ASR",
            expect.any(Number)
          )
        );
        await controller.flush();

        expect(probeYoutubeAudioTrack).toHaveBeenCalledWith("ytNoSubAsr1");
        expect(resolveStreamSource).toHaveBeenCalledWith(
          expect.objectContaining({ site: "youtube", bvid: "ytNoSubAsr1" })
        );
        expect(sourceTransport).not.toHaveBeenCalled();

        const expectedPrimaryKey = getSubtitleCacheKey({
          site: "youtube",
          bvid: "ytNoSubAsr1",
          cid: "yt",
          identity: {
            kind: "asr",
            providerId: "mock-asr",
            model: "whisper-1",
            lang: "auto",
            audioTrackId: "en.4"
          }
        });
        await expect(loadSubtitleFromCache(expectedPrimaryKey)).resolves.toEqual([
          { from: 0, to: 8, content: "Hello YouTube live ASR" }
        ]);
        await expect(loadSubtitleFromCache(staleYoutubeAsrKey)).resolves.toBeNull();

        await expect(
          loadTranslatedSubtitleTrack({
            site: "youtube",
            bvid: "ytNoSubAsr1",
            cid: "yt",
            sourceTrackKey: "asr",
            targetLang: "zh-CN",
            translationSig: "old-asr-sig"
          })
        ).resolves.toBeNull();
        await expect(
          loadTranslatedSubtitleTrack({
            site: "youtube",
            bvid: "ytNoSubAsr1",
            cid: "yt",
            sourceTrackKey: "id_yt-cc-.en",
            targetLang: "zh-CN",
            translationSig: "cc-sig"
          })
        ).resolves.toEqual([{ from: 0, to: 5, content: "原生 CC 译文应保留" }]);
      } finally {
        controller.dispose();
      }
    });
  });

  describe("无字幕视频按需手动 ASR 触发（#155）", () => {
    beforeEach(() => {
      clipState.setSite("bilibili");
    });

    function mockSettingsMessage(settings: Record<string, unknown>) {
      return vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(
        (message: unknown, callback?: (res: unknown) => void) => {
          const msg = message as { type?: string } | null;
          if (msg?.type === "get-settings") {
            callback?.({ ok: true, settings });
            return undefined;
          }
          callback?.({ ok: true });
          return undefined;
        }
      );
    }

    it("asrAutoFallback=on-demand 时点击单语与双语 AI 字幕均按 trigger=on-demand 执行 ASR 转写与流式翻译，不报自动回退未开启", async () => {
      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });
      clipState.setSubtitleFetchState("empty");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);
      mockSettingsMessage({
        asrAutoFallback: "on-demand",
        activeAsrProviderId: "mock-asr",
        asrLanguage: "auto"
      });

      const observedTriggers: Array<string | undefined> = [];
      const { controller, setSubtitle, showNotice, cacheStorage } = setupTest({
        currentTime: 2,
        runAsr: (args) =>
          runAsrPipeline({
            ...args,
            sourceTransport: vi.fn(async () => ({
              code: 0,
              data: {
                dash: {
                  audio: [{ baseUrl: "https://cdn.example.com/audio.m4s", backupUrl: [], bandwidth: 64000 }]
                }
              }
            })),
            chunkHost: async (hostArgs) => {
              observedTriggers.push(hostArgs.trigger);
              const resolved = resolveAsrProvider(
                {
                  asrAutoFallback: "on-demand",
                  activeAsrProviderId: "mock-asr",
                  activeKey: "sk-asr-test",
                  asrLanguage: "auto",
                  providers: [
                    {
                      id: "mock-asr",
                      presetId: "custom",
                      name: "Mock ASR",
                      type: "openai-transcriptions",
                      baseUrl: "https://asr.example.com/v1",
                      model: "whisper-1",
                      supportsTimestamps: true,
                      enabled: true
                    }
                  ]
                },
                hostArgs.trigger ? { trigger: hostArgs.trigger } : {}
              );
              expect(resolved.id).toBe("mock-asr");
              const rec0 = {
                index: 0,
                startSec: 0,
                durationSec: 15,
                result: {
                  text: "Manual trigger chunk",
                  segments: [{ start: 0, end: 8, text: "Manual trigger chunk" }]
                }
              };
              hostArgs.onStreamEvent?.({ type: "chunk-result", record: rec0 });
              return { results: [rec0], totalChunks: 1, skippedSegments: 0, failedChunks: 0 };
            }
          })
      });

      try {
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "translation", targetLang: "zh" })
        ).toBe(true);
        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenCalledWith(
            "Manual trigger chunk",
            "译: Manual trigger chunk",
            expect.any(Number)
          )
        );
        expect(observedTriggers).toEqual(["on-demand"]);
        expect(
          showNotice.mock.calls.some(([msg]) => String(msg).includes("ASR 自动回退未开启"))
        ).toBe(false);

        await controller.applyMode("off");
        cacheStorage.clear();
        clipState.setSubtitleFetchState("empty");
        clipState.setSubtitleBody([]);
        clipState.setSubtitles([]);
        setSubtitle.mockClear();

        expect(
          await controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "ja" })
        ).toBe(true);
        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenCalledWith(
            "Manual trigger chunk",
            "[ja] Manual trigger chunk",
            expect.any(Number)
          )
        );
        expect(observedTriggers).toEqual(["on-demand", "on-demand"]);
      } finally {
        controller.dispose();
      }
    });

    it("asrAutoFallback=manual 且无缓存时点击单语或双语 AI 字幕均阻断并提示，不自动触发 ASR", async () => {
      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "manual" });
      clipState.setSubtitleFetchState("empty");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);
      mockSettingsMessage({
        asrAutoFallback: "manual",
        activeAsrProviderId: "mock-asr",
        asrLanguage: "auto"
      });

      const runAsr = vi.fn(async () => []);
      const { controller, showNotice } = setupTest({
        currentTime: 2,
        runAsr
      });

      try {
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "translation", targetLang: "zh" })
        ).toBe(false);
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "ja" })
        ).toBe(false);
        expect(runAsr).not.toHaveBeenCalled();
        expect(showNotice).toHaveBeenCalledWith(
          expect.stringContaining("从不自动"),
          6000
        );
      } finally {
        controller.dispose();
      }
    });

    it("asrAutoFallback=manual 且无字幕视频已有 ASR 缓存时，点击 AI 字幕优先复用缓存直接翻译且不触发 ASR", async () => {
      vi.spyOn(Date, "now").mockReturnValue(SILICONFLOW_BILLING_CUTOFF_MS + 1000);
      state.setSettings({
        ...DEFAULT_SETTINGS,
        asrAutoFallback: "manual",
        asrSiliconFlowPaidConfirmed: false
      });
      clipState.setSubtitleFetchState("empty");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);
      mockSettingsMessage({
        asrAutoFallback: "manual",
        activeAsrProviderId: "p-sf",
        asrLanguage: "auto",
        asrSiliconFlowPaidConfirmed: false
      });

      const cachedAsrItems: SubtitleBodyItem[] = [{ from: 0, to: 10, content: "Cached ASR line" }];
      const expectedKey = getSubtitleCacheKey({
        site: "bilibili",
        bvid: "BV1test000000",
        cid: "123456",
        identity: {
          kind: "asr",
          providerId: "p-sf",
          model: "XingChenAGI/XingChenASR-V3.2",
          lang: "auto"
        }
      });

      const runAsr = vi.fn(async () => []);
      const { controller, translateItems, setSubtitle, showNotice } = setupTest({
        currentTime: 3,
        loadAsrProviders: vi.fn(async () => [
          {
            id: "p-sf",
            presetId: "siliconflow",
            name: "硅基流动",
            type: "openai-transcriptions",
            baseUrl: "https://api.siliconflow.cn/v1",
            model: "XingChenAGI/XingChenASR-V3.2",
            enabled: true,
            hasSavedKey: true
          }
        ]),
        loadCache: vi.fn(async (key: string) => (key === expectedKey ? cachedAsrItems : null)),
        runAsr
      });

      try {
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "translation", targetLang: "zh" })
        ).toBe(true);
        expect(runAsr).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenCalledWith(
            "Cached ASR line",
            "译: Cached ASR line",
            expect.any(Number)
          )
        );
        expect(
          showNotice.mock.calls.some(([msg]) => String(msg).includes("按量计费"))
        ).toBe(false);
      } finally {
        controller.dispose();
      }
    });

    it("未配置 ASR 平台或未填 API Key 时点击播放器 AI 字幕阻断并提示，不调用 runAsr", async () => {
      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });
      clipState.setSubtitleFetchState("empty");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);

      const noProviderRunAsr = vi.fn(async () => []);
      const noProviderCase = setupTest({
        loadAsrProviders: vi.fn(async () => []),
        runAsr: noProviderRunAsr
      });
      try {
        expect(
          await noProviderCase.controller.applyMode({
            kind: "translate",
            displayMode: "translation",
            targetLang: "zh"
          })
        ).toBe(false);
        expect(noProviderRunAsr).not.toHaveBeenCalled();
        expect(noProviderCase.showNotice).toHaveBeenCalledWith(
          "未配置语音识别 (ASR) 平台，请先在设置中添加平台并填写 API Key",
          6000
        );
      } finally {
        noProviderCase.controller.dispose();
      }

      const missingKeyRunAsr = vi.fn(async () => []);
      const missingKeyCase = setupTest({
        loadAsrProviders: vi.fn(async () => [
          {
            id: "asr-no-key",
            name: "No Key ASR",
            type: "openai-transcriptions",
            enabled: true,
            hasSavedKey: false,
            model: "whisper-1"
          }
        ]),
        runAsr: missingKeyRunAsr
      });
      try {
        expect(
          await missingKeyCase.controller.applyMode({
            kind: "translate",
            displayMode: "bilingual",
            targetLang: "zh"
          })
        ).toBe(false);
        expect(missingKeyRunAsr).not.toHaveBeenCalled();
        expect(missingKeyCase.showNotice).toHaveBeenCalledWith(
          "未配置语音识别 (ASR) 密钥，请先在设置中填写 API Key",
          6000
        );
      } finally {
        missingKeyCase.controller.dispose();
      }
    });

    it("硅基流动按量计费生效后未确认时弹出宿主页轻 DOM 确认框：Escape 取消中止且不扣费，全屏态确认持久化并立即启动转写", async () => {
      vi.spyOn(Date, "now").mockReturnValue(SILICONFLOW_BILLING_CUTOFF_MS + 1000);
      state.setSettings({
        ...DEFAULT_SETTINGS,
        asrAutoFallback: "on-demand",
        asrSiliconFlowPaidConfirmed: false
      });
      clipState.setSubtitleFetchState("empty");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);

      mockSettingsMessage({
        asrAutoFallback: "on-demand",
        activeAsrProviderId: "p-sf",
        asrLanguage: "auto",
        asrSiliconFlowPaidConfirmed: false
      });

      const runAsr = vi.fn(async () => []);
      const { controller, saveSettings } = setupTest({
        loadAsrProviders: vi.fn(async () => [
          {
            id: "p-sf",
            presetId: "siliconflow",
            name: "硅基流动",
            type: "openai-transcriptions",
            baseUrl: "https://api.siliconflow.cn/v1",
            model: "XingChenAGI/XingChenASR-V3.2",
            enabled: true,
            hasSavedKey: true
          }
        ]),
        runAsr
      });

      const player = document.createElement("div");
      player.className = "bpx-player-container";
      document.body.appendChild(player);

      try {
        const cancelPromise = controller.applyMode({
          kind: "translate",
          displayMode: "translation",
          targetLang: "zh"
        });

        await vi.waitFor(() => {
          expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
        });
        const cancelPortal = document.getElementById("biliscript-host-confirm-portal")!;
        expect(cancelPortal.shadowRoot).toBeNull();
        expect(cancelPortal.querySelector(".confirm-dialog-title")?.textContent).toBe(
          SILICONFLOW_MANUAL_CONFIRM_TITLE
        );
        expect(cancelPortal.querySelector(".confirm-dialog-message")?.textContent).toBe(
          SILICONFLOW_MANUAL_CONFIRM_MESSAGE
        );

        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
        expect(await cancelPromise).toBe(false);
        expect(runAsr).not.toHaveBeenCalled();
        expect(controller.getSnapshot().state).toBe("idle");
        expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(false);
        expect(saveSettings).not.toHaveBeenCalledWith({ asrSiliconFlowPaidConfirmed: true });
        expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();

        Object.defineProperty(document, "fullscreenElement", {
          configurable: true,
          get: () => player
        });

        const confirmPromise = controller.applyMode({
          kind: "translate",
          displayMode: "bilingual",
          targetLang: "zh"
        });

        await vi.waitFor(() => {
          expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
        });
        const fsPortal = document.getElementById("biliscript-host-confirm-portal")!;
        expect(fsPortal.parentElement).toBe(player);
        const cancelBtn = fsPortal.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!;
        const confirmBtn = fsPortal.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!;
        expect(document.activeElement).toBe(cancelBtn);
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })
        );
        expect(document.activeElement).toBe(confirmBtn);

        confirmBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        expect(await confirmPromise).toBe(true);
        expect(saveSettings).toHaveBeenCalledWith({ asrSiliconFlowPaidConfirmed: true });
        expect(state.settings.asrSiliconFlowPaidConfirmed).toBe(true);
        expect(runAsr).toHaveBeenCalledWith(expect.objectContaining({ trigger: "on-demand" }));
        expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
      } finally {
        Object.defineProperty(document, "fullscreenElement", {
          configurable: true,
          get: () => null
        });
        player.remove();
        controller.dispose();
      }
    });
  });

  describe("播放器独立副轨槽位与文摘面板双语完全隔离（#192）", () => {
    it("播放器运行中文实时翻译时不覆盖/不清空文摘副轨、不触发面板重绘；文摘切换语种触发 processing-switch 也不中断播放器，且双方共享 IDB 译文缓存", async () => {
      const idbStore = createSubtitleIdbStore({ indexedDB: null });
      configureSubtitleCacheStoreForTests(idbStore);

      clipState.setSubtitles([
        {
          id: "cc-en",
          lan: "en-US",
          lanDoc: "English",
          subtitleUrl: "https://sub.test/en.json",
          source: "player"
        }
      ]);
      clipState.setSelectedSubtitleId("cc-en");
      clipState.setSelectedSubtitleUrl("https://sub.test/en.json");
      clipState.setSelectedSubtitleLang("English");
      clipState.setSubtitleBody([{ from: 0, to: 10, content: "Hello world" }]);
      clipState.setSubtitleFetchState("ready");

      await acceptSecondarySubtitle({
        body: [{ from: 0, to: 10, content: "Reader Japanese Line" }],
        subtitleId: "reader-ja",
        subtitleUrl: ""
      });

      const presenterEvents: string[] = [];
      const unsubscribePresenter = subscribeReaderPresenter((event) => {
        presenterEvents.push(event.kind);
      });

      const { controller, startTranslate, translateItems, setSubtitle, video } = setupTest({
        currentTime: 2
      });

      try {
        expect(await startTranslate("zh", "bilingual")).toBe(true);
        await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenCalledWith("Hello world", "译: Hello world", expect.any(Number))
        );

        expect(state.clip.secondarySubtitle.id).toBe("reader-ja");
        expect(state.clip.secondarySubtitle.body).toEqual([
          { from: 0, to: 10, content: "Reader Japanese Line" }
        ]);
        expect(presenterEvents).toEqual([]);
        expect(controller.getActiveSecondaryItems?.()).toEqual([
          { from: 0, to: 10, content: "译: Hello world" }
        ]);

        const genBeforeReaderSwitch = controller.getSnapshot().generation;
        await triggerSubtitleSessionBoundary("processing-switch");
        await acceptSecondarySubtitle({
          body: [{ from: 0, to: 10, content: "Reader French Line" }],
          subtitleId: "reader-fr",
          subtitleUrl: ""
        });

        expect(controller.getSnapshot().state).toBe("connected");
        expect(controller.getSnapshot().generation).toBe(genBeforeReaderSwitch);
        expect(controller.getSnapshot().targetLang).toBe("zh");
        expect(translateItems).toHaveBeenCalledTimes(1);
        expect(controller.getActiveSecondaryItems?.()).toEqual([
          { from: 0, to: 10, content: "译: Hello world" }
        ]);

        video.currentTime = 3;
        video.dispatchEvent(new Event("timeupdate"));
        expect(setSubtitle).toHaveBeenLastCalledWith("Hello world", "译: Hello world", expect.any(Number));

        await controller.applyMode("off");
        expect(state.clip.secondarySubtitle.id).toBe("reader-fr");
        expect(state.clip.secondarySubtitle.body).toEqual([
          { from: 0, to: 10, content: "Reader French Line" }
        ]);

        const cachedInIdb = await loadTranslatedSubtitleTrack({
          bvid: "BV1test000000",
          cid: "123456",
          sourceTrackKey: "id_cc-en",
          targetLang: "zh-CN"
        });
        expect(cachedInIdb).toEqual([{ from: 0, to: 10, content: "译: Hello world" }]);
      } finally {
        unsubscribePresenter();
        controller.dispose();
      }
    });

    it("流式语音转写分片增量在写入播放器主轨与下游翻译前经过与文摘面板一致的规则重断句，同时缓存保留原始词级条目", async () => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const persistedPrimaryBatches: unknown[][] = [];
      const translatedInputs: SubtitleBodyItem[][] = [];
      const rawChunkItems = [
        {
          from: 0,
          to: 4.5,
          content: "Welcome back to the channel. I just wanted to show you this.",
          words: [
            { word: "Welcome", start: 0.0, end: 0.4 },
            { word: "back", start: 0.45, end: 0.7 },
            { word: "to", start: 0.75, end: 0.9 },
            { word: "the", start: 0.92, end: 1.05 },
            { word: "channel", start: 1.08, end: 1.6 },
            { word: "I", start: 2.2, end: 2.35 },
            { word: "just", start: 2.38, end: 2.65 },
            { word: "wanted", start: 2.68, end: 3.1 },
            { word: "to", start: 3.12, end: 3.28 },
            { word: "show", start: 3.3, end: 3.65 },
            { word: "you", start: 3.68, end: 3.9 },
            { word: "this", start: 3.95, end: 4.4 }
          ]
        }
      ];

      const { controller, startTranslate, setSubtitle } = setupTest({
        currentTime: 0.5,
        saveCache: vi.fn(async (_key: string, items: unknown[]) => {
          persistedPrimaryBatches.push(items);
          return { ok: true as const };
        }),
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
        }),
        translateTrack: vi.fn<typeof translateSubtitleTrack>(async ({ items }) => {
          translatedInputs.push(items);
          return asTrackResult(
            items.map((it) => ({ ...it, content: `译: ${it.content}` })),
            items
          );
        })
      });

      try {
        expect(await startTranslate("zh", "bilingual")).toBe(true);
        expect(streamCb).toBeDefined();

        await streamCb!({
          type: "chunk-result",
          record: {
            index: 0,
            startSec: 0,
            durationSec: 10,
            result: { text: rawChunkItems[0]!.content }
          },
          items: rawChunkItems
        });

        await vi.waitFor(() => expect(translatedInputs.length).toBeGreaterThanOrEqual(1));

        const expectedSegmentedTexts = [
          "Welcome back to the channel.",
          "I just wanted to show you this."
        ];
        expect(translatedInputs[0]?.map((it) => it.content)).toEqual(expectedSegmentedTexts);
        expect(state.clip.subtitleBody.map((it) => it.content)).toEqual(expectedSegmentedTexts);
        expect(state.clip.rawSubtitleBody[0]?.words).toHaveLength(12);
        const hasPersistedWords = persistedPrimaryBatches.some((batch) => {
          const first = batch[0];
          return (
            typeof first === "object" &&
            first !== null &&
            "words" in first &&
            Array.isArray(first.words) &&
            first.words.length === 12
          );
        });
        expect(hasPersistedWords).toBe(true);
        expect(setSubtitle).toHaveBeenLastCalledWith(
          "Welcome back to the channel.",
          "译: Welcome back to the channel.",
          expect.any(Number)
        );
      } finally {
        controller.dispose();
      }
    });

    it("中文无字幕视频默认 auto + 目标中文：首片识别为中文后零翻译请求，逐句展示断句后中文原文；切外语后正常启动跨语种翻译", async () => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      let finishAsr!: () => void;
      const asrDone = new Promise<void>((resolve) => {
        finishAsr = resolve;
      });
      const translateCalls: Array<{ targetLang: string; texts: string[] }> = [];

      const { controller, startTranslate, setSubtitle, onStateChange } = setupTest({
        currentTime: 0.5,
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
          await asrDone;
        }),
        translateTrack: vi.fn<typeof translateSubtitleTrack>(async ({ items, targetLang }) => {
          translateCalls.push({
            targetLang: String(targetLang || ""),
            texts: items.map((it) => it.content)
          });
          return asTrackResult(
            items.map((it) => ({ ...it, content: `[${targetLang}] ${it.content}` })),
            items
          );
        })
      });

      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "auto", targetLang: "zh" })
        ).toBe(true);
        expect(streamCb).toBeDefined();

        await streamCb!({
          type: "chunk-result",
          record: {
            index: 0,
            startSec: 0,
            durationSec: 15,
            result: { text: "大家好，今天我们来聊聊系统架构设计。这一节非常实用。" }
          },
          items: [
            { from: 0, to: 4, content: "大家好，今天我们来聊聊系统架构设计。" },
            { from: 4.5, to: 8, content: "这一节非常实用。" }
          ]
        });

        expect(translateCalls).toHaveLength(0);
        expect(controller.getSnapshot().sourceLan).toBe("asr-zh");
        expect(controller.getSnapshot().translationSkipped).toBe(true);
        expect(state.clip.subtitles[0]?.lan).toBe("asr-zh");
        expect(state.clip.subtitleBody.map((it) => it.content)).toEqual([
          "大家好，今天我们来聊聊系统架构设计。",
          "这一节非常实用。"
        ]);
        expect(setSubtitle).toHaveBeenLastCalledWith(
          "大家好，今天我们来聊聊系统架构设计。",
          "",
          expect.any(Number)
        );
        expect(onStateChange).toHaveBeenCalledWith(
          expect.objectContaining({ sourceLan: "asr-zh", translationSkipped: true })
        );

        await streamCb!({
          type: "chunk-result",
          record: {
            index: 1,
            startSec: 15,
            durationSec: 15,
            result: { text: "接下来我们看第二个核心模块。" }
          },
          items: [{ from: 15, to: 20, content: "接下来我们看第二个核心模块。" }]
        });
        expect(translateCalls).toHaveLength(0);
        expect(state.clip.subtitleBody).toHaveLength(3);

        expect(
          await controller.applyMode({
            kind: "translate",
            displayMode: "bilingual",
            targetLang: "en"
          })
        ).toBe(true);
        expect(controller.getSnapshot().translationSkipped).toBe(false);
        await vi.waitFor(() => expect(translateCalls.length).toBeGreaterThanOrEqual(1));
        expect(translateCalls[0]?.targetLang).toBe("en");
        await vi.waitFor(() =>
          expect(setSubtitle).toHaveBeenLastCalledWith(
            "大家好，今天我们来聊聊系统架构设计。",
            "[en] 大家好，今天我们来聊聊系统架构设计。",
            expect.any(Number)
          )
        );

        await streamCb!({
          type: "chunk-result",
          record: {
            index: 2,
            startSec: 30,
            durationSec: 15,
            result: { text: "最后总结一下完整流程。" }
          },
          items: [{ from: 30, to: 35, content: "最后总结一下完整流程。" }]
        });
        await vi.waitFor(() =>
          expect(translateCalls.some((call) => call.texts.includes("最后总结一下完整流程。"))).toBe(true)
        );
      } finally {
        finishAsr();
        controller.dispose();
      }
    });

    it("命中本地中文 ASR 缓存且默认目标中文时零翻译请求直接原文字幕；外语无字幕视频默认 auto + 目标中文正常流式翻译", async () => {
      const cachedChinese: SubtitleBodyItem[] = [
        { from: 0, to: 5, content: "欢迎来到本期中文技术分享。" },
        { from: 6, to: 10, content: "下面直接开始演示。" }
      ];
      const { controller, translateItems, setSubtitle, runAsr } = setupTest({
        currentTime: 2,
        loadCache: vi.fn(async (key: string) => (key.includes("id_asr:") ? cachedChinese : null))
      });

      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "auto", targetLang: "zh" })
        ).toBe(true);
        expect(runAsr).not.toHaveBeenCalled();
        expect(translateItems).not.toHaveBeenCalled();
        expect(controller.getSnapshot().sourceLan).toBe("asr-zh");
        expect(controller.getSnapshot().translationSkipped).toBe(true);
        expect(setSubtitle).toHaveBeenLastCalledWith("欢迎来到本期中文技术分享。", "", expect.any(Number));

        expect(
          await controller.applyMode({
            kind: "translate",
            displayMode: "translation",
            targetLang: "en"
          })
        ).toBe(true);
        expect(controller.getSnapshot().translationSkipped).toBe(false);
        await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
        expect(translateItems.mock.calls[0]?.[0]).toMatchObject({ targetLang: "en" });
      } finally {
        controller.dispose();
      }

      clipState.setBvid("BV1enAsr00000");
      clipState.setCid("654321");
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);
      clipState.setSubtitleFetchState("idle");

      let enStreamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const enEnv = setupTest({
        currentTime: 1,
        runAsr: vi.fn(async (args) => {
          enStreamCb = args.onStreamEvent;
        })
      });
      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await enEnv.controller.applyMode({ kind: "translate", displayMode: "auto", targetLang: "zh" })
        ).toBe(true);
        await enStreamCb!({
          type: "chunk-result",
          record: {
            index: 0,
            startSec: 0,
            durationSec: 15,
            result: { text: "Hello everyone, welcome back to the show." }
          },
          items: [{ from: 0, to: 5, content: "Hello everyone, welcome back to the show." }]
        });
        expect(enEnv.controller.getSnapshot().sourceLan).toBe("asr-en");
        expect(enEnv.controller.getSnapshot().translationSkipped).toBe(false);
        await vi.waitFor(() => expect(enEnv.translateItems).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
          expect(enEnv.setSubtitle).toHaveBeenLastCalledWith(
            "Hello everyone, welcome back to the show.",
            "译: Hello everyone, welcome back to the show.",
            expect.any(Number)
          )
        );
      } finally {
        enEnv.controller.dispose();
      }
    });

    it("流式 ASR 一旦收敛到具体语种即锁定：外语后续单片汉字噪音不误熔断，中文短路后续拉丁词不反转", async () => {
      let enStreamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const enTranslateCalls: Array<{ trackLan?: string; texts: string[] }> = [];
      const enEnv = setupTest({
        currentTime: 1,
        runAsr: vi.fn(async (args) => {
          enStreamCb = args.onStreamEvent;
        }),
        translateTrack: vi.fn<typeof translateSubtitleTrack>(async ({ items, trackLan }) => {
          enTranslateCalls.push({
            ...(trackLan !== undefined ? { trackLan } : {}),
            texts: items.map((it) => it.content)
          });
          return asTrackResult(
            items.map((it) => ({ ...it, content: `译: ${it.content}` })),
            items
          );
        })
      });

      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await enEnv.controller.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "zh" })
        ).toBe(true);

        await enStreamCb!({
          type: "chunk-result",
          record: { index: 0, startSec: 0, durationSec: 8, result: { text: "Hello everyone, welcome back." } },
          items: [{ from: 0, to: 5, content: "Hello everyone, welcome back." }]
        });
        expect(enEnv.controller.getSnapshot().sourceLan).toBe("asr-en");
        expect(enEnv.controller.getSnapshot().translationSkipped).toBe(false);

        await enStreamCb!({
          type: "chunk-result",
          record: { index: 1, startSec: 8, durationSec: 8, result: { text: "字幕组" } },
          items: [{ from: 8, to: 12, content: "字幕组" }]
        });
        await vi.waitFor(() => expect(enTranslateCalls).toHaveLength(2));
        expect(enEnv.controller.getSnapshot().sourceLan).toBe("asr-en");
        expect(enEnv.controller.getSnapshot().translationSkipped).toBe(false);
        expect(enTranslateCalls.map((c) => c.trackLan)).toEqual(["asr-en", "asr-en"]);
      } finally {
        enEnv.controller.dispose();
      }

      clipState.setBvid("BV1zhLock0000");
      clipState.setCid("222333");
      clipState.setRawSubtitleBody([]);
      clipState.setSubtitleBody([]);
      clipState.setSubtitles([]);
      clipState.setSubtitleFetchState("idle");

      let zhStreamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const zhEnv = setupTest({
        currentTime: 1,
        runAsr: vi.fn(async (args) => {
          zhStreamCb = args.onStreamEvent;
        })
      });
      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await zhEnv.controller.applyMode({ kind: "translate", displayMode: "auto", targetLang: "zh" })
        ).toBe(true);

        await zhStreamCb!({
          type: "chunk-result",
          record: { index: 0, startSec: 0, durationSec: 8, result: { text: "大家好，今天讲解架构设计。" } },
          items: [{ from: 0, to: 5, content: "大家好，今天讲解架构设计。" }]
        });
        expect(zhEnv.controller.getSnapshot().sourceLan).toBe("asr-zh");
        expect(zhEnv.controller.getSnapshot().translationSkipped).toBe(true);

        await zhStreamCb!({
          type: "chunk-result",
          record: { index: 1, startSec: 8, durationSec: 8, result: { text: "TypeScript API React" } },
          items: [{ from: 8, to: 12, content: "TypeScript API React" }]
        });
        expect(zhEnv.controller.getSnapshot().sourceLan).toBe("asr-zh");
        expect(zhEnv.controller.getSnapshot().translationSkipped).toBe(true);
        expect(zhEnv.translateItems).not.toHaveBeenCalled();
      } finally {
        zhEnv.controller.dispose();
      }
    });

    it("短 VAD 分片短路态中途升级跨语种翻译：按 chunkTimeRanges 真实时间窗全量调度，且升级异步窗口内新片对账不丢片", async () => {
      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      let finishAsr!: () => void;
      const asrDone = new Promise<void>((resolve) => {
        finishAsr = resolve;
      });
      let resolveHydrateGate!: () => void;
      const hydrateGate = new Promise<void>((resolve) => {
        resolveHydrateGate = resolve;
      });
      const loadCacheMock = vi.fn(async () => null as SubtitleBodyItem[] | null);
      const translateCalls: Array<{
        chunkFromSec?: number;
        chunkToSec?: number;
        trackLan?: string;
        texts: string[];
      }> = [];

      const { controller } = setupTest({
        currentTime: 2,
        loadCache: loadCacheMock,
        runAsr: vi.fn(async (args) => {
          streamCb = args.onStreamEvent;
          await asrDone;
        }),
        translateTrack: vi.fn<typeof translateSubtitleTrack>(
          async ({ items, chunkFromSec, chunkToSec, trackLan }) => {
            translateCalls.push({
              ...(chunkFromSec !== undefined ? { chunkFromSec } : {}),
              ...(chunkToSec !== undefined ? { chunkToSec } : {}),
              ...(trackLan !== undefined ? { trackLan } : {}),
              texts: items.map((it) => it.content)
            });
            return asTrackResult(
              items.map((it) => ({ ...it, content: `[en] ${it.content}` })),
              items
            );
          }
        )
      });

      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await controller.applyMode({ kind: "translate", displayMode: "auto", targetLang: "zh" })
        ).toBe(true);

        const initialVadChunks = [
          { index: 0, startSec: 0, durationSec: 5, text: "第一段中文短片。" },
          { index: 1, startSec: 5, durationSec: 5, text: "第二段中文短片。" },
          { index: 2, startSec: 10, durationSec: 5, text: "第三段中文短片。" },
          { index: 3, startSec: 15, durationSec: 5, text: "第四段中文短片。" },
          { index: 4, startSec: 20, durationSec: 5, text: "第五段中文短片。" }
        ];
        await initialVadChunks.reduce(
          (chain, chunk) =>
            chain.then(() =>
              streamCb!({
                type: "chunk-result",
                record: {
                  index: chunk.index,
                  startSec: chunk.startSec,
                  durationSec: chunk.durationSec,
                  result: { text: chunk.text }
                },
                items: [{ from: chunk.startSec, to: chunk.startSec + chunk.durationSec, content: chunk.text }]
              })
            ),
          Promise.resolve()
        );
        expect(translateCalls).toHaveLength(0);
        expect(controller.getActivePrimaryItems?.()).toHaveLength(5);

        let hydrateEntered = false;
        loadCacheMock.mockImplementationOnce(async () => {
          hydrateEntered = true;
          await hydrateGate;
          return null;
        });
        const upgradePromise = controller.applyMode({
          kind: "translate",
          displayMode: "bilingual",
          targetLang: "en"
        });
        await vi.waitFor(() => expect(hydrateEntered).toBe(true));

        await streamCb!({
          type: "chunk-result",
          record: { index: 5, startSec: 25, durationSec: 5, result: { text: "升级窗口内到达第六段。" } },
          items: [{ from: 25, to: 30, content: "升级窗口内到达第六段。" }],
          snapshot: {
            mergedItems: [],
            islands: [],
            completedChunkIndices: [0, 1, 2, 3, 4, 5],
            updatedChunkIndices: [4, 5],
            chunkItems: new Map([
              [4, [{ from: 20, to: 25, content: "第五段中文短片已修订。" }]],
              [5, [{ from: 25, to: 30, content: "升级窗口内到达第六段。" }]]
            ])
          }
        });
        expect(translateCalls).toHaveLength(0);

        resolveHydrateGate();
        expect(await upgradePromise).toBe(true);

        await vi.waitFor(() => expect(translateCalls).toHaveLength(6));
        const rangesSorted = translateCalls
          .map((c) => [c.chunkFromSec, c.chunkToSec, c.trackLan, c.texts[0]])
          .sort((a, b) => Number(a[0]) - Number(b[0]));
        expect(rangesSorted).toEqual([
          [0, 5, "asr-zh", "第一段中文短片。"],
          [5, 10, "asr-zh", "第二段中文短片。"],
          [10, 15, "asr-zh", "第三段中文短片。"],
          [15, 20, "asr-zh", "第四段中文短片。"],
          [20, 25, "asr-zh", "第五段中文短片已修订。"],
          [25, 30, "asr-zh", "升级窗口内到达第六段。"]
        ]);
      } finally {
        finishAsr();
        controller.dispose();
      }
    });

    it("从已就绪内存 ASR 字幕启动翻译时保留 rawSubtitleBody 与词级时间戳，不被二次断句覆写", async () => {
      const rawAsrWithWords: SubtitleBodyItem[] = [
        {
          from: 0,
          to: 4.5,
          content: "Welcome back to the channel. I just wanted to show you this.",
          words: [
            { word: "Welcome", start: 0, end: 0.4 },
            { word: "back", start: 0.42, end: 0.7 },
            { word: "to", start: 0.72, end: 0.85 },
            { word: "the", start: 0.86, end: 1.0 },
            { word: "channel.", start: 1.02, end: 1.55 },
            { word: "I", start: 2.25, end: 2.35 },
            { word: "just", start: 2.38, end: 2.65 },
            { word: "wanted", start: 2.68, end: 3.1 },
            { word: "to", start: 3.12, end: 3.28 },
            { word: "show", start: 3.3, end: 3.65 },
            { word: "you", start: 3.68, end: 3.9 },
            { word: "this.", start: 3.95, end: 4.4 }
          ]
        }
      ];
      clipState.setSubtitles([
        { id: "asr", lan: "asr-en", lanDoc: "语音转写", subtitleUrl: "", origin: "asr" }
      ]);
      await acceptSubtitle({
        body: rawAsrWithWords,
        selectedSubtitleId: "asr",
        selectedSubtitleUrl: "",
        selectedSubtitleLang: "语音转写",
        skipHotComments: true
      });
      expect(state.clip.subtitleBody).toHaveLength(2);
      expect(state.clip.rawSubtitleBody[0]?.words).toHaveLength(12);

      const { controller, startTranslate, translateItems } = setupTest({ currentTime: 0.5 });
      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(await startTranslate("zh", "bilingual")).toBe(true);
        await vi.waitFor(() => expect(translateItems).toHaveBeenCalledTimes(1));
        await controller.flush();

        expect(state.clip.rawSubtitleBody[0]?.words).toHaveLength(12);
        expect(state.clip.subtitleBody.map((it) => it.content)).toEqual([
          "Welcome back to the channel.",
          "I just wanted to show you this."
        ]);
      } finally {
        controller.dispose();
      }
    });

    it("冷启动 ASR 按真实首片与收敛 trackLan 校准协议签名，重开会话直接命中 IDB 缓存零重译", async () => {
      const idbStore = createSubtitleIdbStore({ indexedDB: null });
      configureSubtitleCacheStoreForTests(idbStore);
      clipState.setBvid("BV1coldSig001");
      clipState.setCid("998877");

      const video = document.createElement("video");
      Object.defineProperty(video, "currentTime", { value: 1, writable: true, configurable: true });
      Object.defineProperty(video, "paused", { value: false, writable: true, configurable: true });
      const providerRes = {
        provider: {
          id: "test-ai",
          name: "Test AI",
          baseUrl: "https://api.test",
          models: ["m1"],
          enabled: true,
          hasSavedKey: true
        },
        apiKey: "sk-test",
        baseUrl: "https://api.test",
        model: "m1",
        presetId: "custom",
        isFallback: false
      };
      const loadAsrProviders = async () => [
        { id: "mock-asr", name: "Mock ASR", enabled: true, hasSavedKey: true, model: "whisper-1" }
      ];

      let streamCb: RunAsrPipelineArgs["onStreamEvent"] | undefined;
      const firstTranslateCalls: Array<{ trackLan?: string }> = [];
      const firstController = createInterpretSessionController({
        video: { getElement: () => video },
        overlay: { setSubtitle: vi.fn(), clear: vi.fn() },
        storage: { saveSettings: vi.fn() },
        media: {
          resolveTranslateProvider: async () => providerRes,
          loadAsrProviders,
          runAsr: async (args) => {
            streamCb = args.onStreamEvent;
          },
          translateTrack: vi.fn<typeof translateSubtitleTrack>(async ({ items, trackLan }) => {
            firstTranslateCalls.push({ ...(trackLan !== undefined ? { trackLan } : {}) });
            return {
              mode: "cc-json",
              items,
              translations: items.map((it) => ({ ...it, content: `译: ${it.content}` }))
            };
          })
        }
      });

      try {
        state.patchSettings({ asrLanguage: "auto", liveInterpretTargetLang: "zh" });
        expect(
          await firstController.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "zh" })
        ).toBe(true);
        await streamCb!({
          type: "chunk-result",
          record: {
            index: 0,
            startSec: 0,
            durationSec: 10,
            result: { text: "Welcome back to the channel. I just wanted to show you this." }
          },
          items: [
            { from: 0, to: 4, content: "Welcome back to the channel." },
            { from: 4, to: 8, content: "I just wanted to show you this." }
          ]
        });
        await vi.waitFor(() => expect(firstTranslateCalls).toHaveLength(1));
        expect(firstTranslateCalls[0]?.trackLan).toBe("asr-en");
        await firstController.flush();
      } finally {
        firstController.dispose();
      }

      const expectedSig = buildTranslationSignature({
        model: "m1",
        protocolVersion: "cc-json",
        targetLang: "zh-CN"
      });
      await expect(
        loadTranslatedSubtitleTrack({
          bvid: "BV1coldSig001",
          cid: "998877",
          sourceTrackKey: "asr",
          targetLang: "zh-CN",
          translationSig: expectedSig
        })
      ).resolves.toEqual([
        { from: 0, to: 4, content: "译: Welcome back to the channel." },
        { from: 4, to: 8, content: "译: I just wanted to show you this." }
      ]);

      const secondTranslateTrack = vi.fn<typeof translateSubtitleTrack>(async ({ items }) => ({
        mode: "cc-json",
        items,
        translations: items.map((it) => ({ ...it, content: `不应重译: ${it.content}` }))
      }));
      const secondSetSubtitle = vi.fn();
      const secondController = createInterpretSessionController({
        video: { getElement: () => video },
        overlay: { setSubtitle: secondSetSubtitle, clear: vi.fn() },
        storage: { saveSettings: vi.fn() },
        media: {
          resolveTranslateProvider: async () => providerRes,
          loadAsrProviders,
          translateTrack: secondTranslateTrack
        }
      });
      try {
        expect(
          await secondController.applyMode({ kind: "translate", displayMode: "bilingual", targetLang: "zh" })
        ).toBe(true);
        expect(secondTranslateTrack).not.toHaveBeenCalled();
        expect(secondSetSubtitle).toHaveBeenLastCalledWith(
          "Welcome back to the channel.",
          "译: Welcome back to the channel.",
          expect.any(Number)
        );
      } finally {
        secondController.dispose();
      }
    });
  });
});
