import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

vi.mock("../../apps/extension/src/core/site-video-probe.js", () => ({
  getSiteRuntimeVideoElement: () => null
}));
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { makeHostPermissionGateError } from "../../apps/extension/src/core/host-permissions.js";
import {
  makeChromeTranslatorError,
  probeChromeTranslatorPairAvailability
} from "../../apps/extension/src/ai/chrome-translator.js";
import {
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
  SILICONFLOW_TRANSLATE_DEFAULT_MODEL,
  SILICONFLOW_TRANSLATE_BASE_URL,
  createChromeTranslatorResolution,
  createIndexTranslateResolution,
  type SubtitleTranslateProviderResolution
} from "../../apps/extension/src/ai/subtitle-translate-config.js";
import {
  shouldFallbackSubtitleTranslateError,
  resolveNextFreeFallbackProvider
} from "../../apps/extension/src/ai/subtitle-translate-fallback.js";
import type { SubtitleBodyItem } from "../../apps/extension/src/ai/types.js";
import type { SubtitleIdbStore } from "../../apps/extension/src/subtitle/cache.js";
import type { TranslatedTrackTranslateInput } from "../../apps/extension/src/subtitle/translated-track-session.js";

function makeCustomAiResolution(model = "gpt-4o-mini"): SubtitleTranslateProviderResolution {
  return {
    provider: {
      id: "openai-custom",
      presetId: "openai",
      name: "OpenAI Custom",
      baseUrl: "https://api.openai.com/v1",
      models: [model],
      model,
      requiresKey: true,
      hasSavedKey: true,
      enabled: true,
      protocol: "openai"
    },
    apiKey: "sk-test-key",
    baseUrl: "https://api.openai.com/v1",
    model,
    presetId: "openai",
    protocol: "openai",
    isFallback: false
  };
}

function makeSiliconFlowResolution(): SubtitleTranslateProviderResolution {
  return {
    provider: {
      ...SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
      hasSavedKey: true
    },
    apiKey: "sk-sf-key",
    baseUrl: SILICONFLOW_TRANSLATE_BASE_URL,
    model: SILICONFLOW_TRANSLATE_DEFAULT_MODEL,
    presetId: "siliconflow",
    protocol: "openai",
    isFallback: false
  };
}

function makeHttpError(status: number, message = `HTTP ${status}`): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

const TWO_CHUNK_BODY: SubtitleBodyItem[] = [
  { from: 0, to: 5, content: "Chunk one line." },
  { from: 65, to: 70, content: "Chunk two line." }
];

const CC_EN_TRACK = {
  id: "cc-en",
  lan: "en-US",
  lanDoc: "English",
  subtitleUrl: "https://sub.test/cc-en.json",
  source: "player-wbi-v2"
};

let idbStore: SubtitleIdbStore;
let state: (typeof import("../../apps/extension/src/core/state.js"))["state"];
let clipState: (typeof import("../../apps/extension/src/core/state.js"))["clipState"];
let buildTranslationSignature: (typeof import("../../apps/extension/src/subtitle/cache.js"))["buildTranslationSignature"];
let configureSubtitleCacheStoreForTests: (typeof import("../../apps/extension/src/subtitle/cache.js"))["configureSubtitleCacheStoreForTests"];
let loadTranslatedSubtitleTrack: (typeof import("../../apps/extension/src/subtitle/cache.js"))["loadTranslatedSubtitleTrack"];
let ensureAsrSecondarySubtitle: (typeof import("../../apps/extension/src/subtitle/asr-translation.js"))["ensureAsrSecondarySubtitle"];

function seedClip(options?: { bvid?: string; cid?: string; body?: SubtitleBodyItem[]; track?: typeof CC_EN_TRACK }) {
  const bvid = options?.bvid ?? "BV1fallback01";
  const cid = options?.cid ?? "101";
  const track = options?.track ?? CC_EN_TRACK;
  const body = options?.body ?? TWO_CHUNK_BODY;
  clipState.setSite("bilibili");
  clipState.setBvid(bvid);
  clipState.setCid(cid);
  clipState.setSubtitles([track] as never);
  clipState.setSelectedSubtitleId(track.id);
  clipState.setSelectedSubtitleUrl(track.subtitleUrl);
  clipState.setSelectedSubtitleLang(track.lanDoc);
  clipState.setSubtitleBody(body as never);
  clipState.setFetchRunId(1);
  clipState.clearSecondarySubtitle();
}

beforeEach(async () => {
  resetModuleState();
  const stateMod = await import("../../apps/extension/src/core/state.js");
  const cacheMod = await import("../../apps/extension/src/subtitle/cache.js");
  const idbStoreMod = await import("../../apps/extension/src/subtitle/idb-store.js");
  const asrMod = await import("../../apps/extension/src/subtitle/asr-translation.js");
  state = stateMod.state;
  clipState = stateMod.clipState;
  buildTranslationSignature = cacheMod.buildTranslationSignature;
  configureSubtitleCacheStoreForTests = cacheMod.configureSubtitleCacheStoreForTests;
  loadTranslatedSubtitleTrack = cacheMod.loadTranslatedSubtitleTrack;
  ensureAsrSecondarySubtitle = asrMod.ensureAsrSecondarySubtitle;

  idbStore = idbStoreMod.createSubtitleIdbStore({ indexedDB: null });
  configureSubtitleCacheStoreForTests(idbStore);
  state.setSettings({
    ...DEFAULT_SETTINGS,
    bilingualSubtitles: true,
    subtitleTranslateProviderId: "openai-custom",
    subtitleTranslateModel: "gpt-4o-mini"
  });
  seedClip();
});

afterEach(() => {
  configureSubtitleCacheStoreForTests(null);
  vi.restoreAllMocks();
});

describe("字幕翻译运行期免密钥单向回落与跨源缓存隔离", () => {
  it("Chrome 内置翻译遇到 unavailable 时整轨自动回落 Index-Translate、仅提示 1 次、写入其专属 translationSig 槽，且下次同语种命中缓存免重复请求", async () => {
    const chromeRes = createChromeTranslatorResolution();
    state.setSettings({
      ...DEFAULT_SETTINGS,
      bilingualSubtitles: true,
      subtitleTranslateProviderId: CHROME_TRANSLATOR_PROVIDER_ID,
      subtitleTranslateModel: CHROME_TRANSLATOR_DEFAULT_MODEL
    });

    const notices: string[] = [];
    const calledProviders: string[] = [];
    const translateTrack = vi.fn(async (input: TranslatedTrackTranslateInput) => {
      const providerId = input.providerResolution?.provider.id ?? "unknown";
      calledProviders.push(providerId);
      if (providerId === CHROME_TRANSLATOR_PROVIDER_ID) {
        throw makeChromeTranslatorError(
          "unavailable",
          "Chrome 内置翻译暂不支持 tr → zh-Hans 语种对（availability: unavailable）"
        );
      }
      const translations = input.items.map((item) => ({
        ...item,
        content: `[Index] ${item.content}`
      }));
      return { mode: "cc-json" as const, items: input.items, translations };
    });

    const firstRun = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      onNotice: (text) => notices.push(text),
      deps: {
        resolveProvider: async () => chromeRes,
        translateTrack,
        resolveProtocolMode: () => "cc-json",
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1
      }
    });

    expect(firstRun.kind).toBe("done");
    expect(firstRun.failed).toBe(0);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Index-Translate");
    expect(calledProviders).toEqual([
      CHROME_TRANSLATOR_PROVIDER_ID,
      INDEX_TRANSLATE_PROVIDER_ID,
      INDEX_TRANSLATE_PROVIDER_ID
    ]);
    expect(clipState.secondarySubtitle.body.map((i) => i.content)).toEqual([
      "[Index] Chunk one line.",
      "[Index] Chunk two line."
    ]);

    const sourceText = TWO_CHUNK_BODY.map((item) => item.content).join("\n");
    const chromeSig = buildTranslationSignature({
      model: CHROME_TRANSLATOR_DEFAULT_MODEL,
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      sourceText
    });
    const indexSig = buildTranslationSignature({
      model: INDEX_TRANSLATE_DEFAULT_MODEL,
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      sourceText
    });

    const chromeSlot = await loadTranslatedSubtitleTrack({
      bvid: "BV1fallback01",
      cid: "101",
      sourceTrackKey: "id_cc-en",
      targetLang: "zh-CN",
      translationSig: chromeSig
    });
    const indexSlot = await loadTranslatedSubtitleTrack({
      bvid: "BV1fallback01",
      cid: "101",
      sourceTrackKey: "id_cc-en",
      targetLang: "zh-CN",
      translationSig: indexSig
    });
    expect(chromeSlot).toBeNull();
    expect(indexSlot?.map((i) => i.content)).toEqual([
      "[Index] Chunk one line.",
      "[Index] Chunk two line."
    ]);

    clipState.clearSecondarySubtitle();
    translateTrack.mockClear();
    const secondRunNotices: string[] = [];
    const secondRun = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      onNotice: (text) => secondRunNotices.push(text),
      deps: {
        resolveProvider: async () => chromeRes,
        translateTrack,
        resolveProtocolMode: () => "cc-json",
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1
      }
    });

    expect(secondRun.kind).toBe("done");
    expect(secondRunNotices).toHaveLength(1);
    expect(translateTrack).toHaveBeenCalledTimes(1);
    expect(translateTrack.mock.calls[0]?.[0]?.providerResolution?.provider.id).toBe(
      CHROME_TRANSLATOR_PROVIDER_ID
    );
    expect(clipState.secondarySubtitle.body.map((i) => i.content)).toEqual([
      "[Index] Chunk one line.",
      "[Index] Chunk two line."
    ]);
  });

  it("自定义 AI 第 1 块成功、第 2 块 429 重试耗尽后由 Chrome 内置翻译补齐上屏、仅提示 1 次，且原 primarySig 缓存槽不被污染，重试/换片后复位重新优先主选源", async () => {
    const customAi = makeCustomAiResolution("gpt-4o-mini");
    const notices: string[] = [];
    let chunk2RateLimitCalls = 0;
    const providerTrace: Array<{ chunkFrom: number; providerId: string }> = [];

    const translateTrack = vi.fn(async (input: TranslatedTrackTranslateInput) => {
      const providerId = input.providerResolution?.provider.id ?? "unknown";
      const chunkFrom = input.chunkFromSec ?? 0;
      providerTrace.push({ chunkFrom, providerId });

      if (providerId === "openai-custom" && chunkFrom >= 60) {
        chunk2RateLimitCalls += 1;
        throw makeHttpError(429, "HTTP 429 Too Many Requests");
      }

      const tag = providerId === "openai-custom" ? "[CustomAI]" : "[ChromeFallback]";
      const translations = input.items.map((item) => ({
        ...item,
        content: `${tag} ${item.content}`
      }));
      for (let i = 0; i < translations.length; i += 1) {
        const cue = translations[i]!;
        input.onCueReady?.({
          startIndex: i,
          endIndex: i,
          from: cue.from,
          to: cue.to,
          text: input.items[i]!.content,
          translation: cue.content
        });
      }
      return { mode: "cc-json" as const, items: input.items, translations };
    });

    const res = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      onNotice: (text) => notices.push(text),
      deps: {
        resolveProvider: async () => customAi,
        translateTrack,
        resolveProtocolMode: () => "cc-json",
        probeChromeAvailability: async () => ({
          available: true,
          availability: "available",
          sourceLanguage: "en",
          targetLanguage: "zh-Hans"
        }),
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1
      }
    });

    expect(res.kind).toBe("done");
    expect(res.failed).toBe(0);
    expect(chunk2RateLimitCalls).toBe(3);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Chrome 内置翻译");
    expect(clipState.secondarySubtitle.body.map((i) => i.content)).toEqual([
      "[CustomAI] Chunk one line.",
      "[ChromeFallback] Chunk two line."
    ]);
    expect(state.settings.subtitleTranslateProviderId).toBe("openai-custom");

    const primarySig = buildTranslationSignature({
      model: "gpt-4o-mini",
      protocolVersion: "cc-json",
      targetLang: "zh-CN",
      sourceText: TWO_CHUNK_BODY.map((item) => item.content).join("\n")
    });
    const persistedPrimary = await loadTranslatedSubtitleTrack({
      bvid: "BV1fallback01",
      cid: "101",
      sourceTrackKey: "id_cc-en",
      targetLang: "zh-CN",
      translationSig: primarySig
    });
    expect(persistedPrimary?.map((i) => i.content)).toEqual(["[CustomAI] Chunk one line."]);

    seedClip({ bvid: "BV1fallback02", cid: "202" });
    const retryProviders: string[] = [];
    await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      deps: {
        resolveProvider: async () => customAi,
        resolveProtocolMode: () => "cc-json",
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1,
        translateTrack: async (input) => {
          retryProviders.push(input.providerResolution?.provider.id ?? "unknown");
          return {
            mode: "cc-json",
            items: input.items,
            translations: input.items.map((item) => ({
              ...item,
              content: `[CustomAI-Retry] ${item.content}`
            }))
          };
        }
      }
    });
    expect(retryProviders).toEqual(["openai-custom", "openai-custom"]);
  });

  it("桌面端 Firefox（无 Translator API）下，硅基流动第 2 块 402/5xx 失败时跳过内置翻译直达 Index-Translate", async () => {
    const sfRes = makeSiliconFlowResolution();
    const notices: string[] = [];
    const calledProviders: string[] = [];

    const firefoxScope = {};
    const firefoxProbe = await probeChromeTranslatorPairAvailability({
      items: TWO_CHUNK_BODY,
      targetLang: "zh",
      trackLan: "en-US",
      scope: firefoxScope
    });
    expect(firefoxProbe).toEqual({ available: false, reason: "unsupported" });

    const nextFallback = await resolveNextFreeFallbackProvider({
      currentProvider: sfRes,
      items: TWO_CHUNK_BODY,
      targetLang: "zh",
      trackLan: "en-US",
      scope: firefoxScope
    });
    expect(nextFallback?.provider.id).toBe(INDEX_TRANSLATE_PROVIDER_ID);
    expect(nextFallback?.isFallback).toBe(true);

    const res = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      onNotice: (text) => notices.push(text),
      deps: {
        resolveProvider: async () => sfRes,
        resolveProtocolMode: () => "cc-json",
        probeChromeAvailability: (input) =>
          probeChromeTranslatorPairAvailability({ ...input, scope: firefoxScope }),
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1,
        translateTrack: async (input) => {
          const providerId = input.providerResolution?.provider.id ?? "unknown";
          calledProviders.push(providerId);
          if (providerId === sfRes.provider.id && (input.chunkFromSec ?? 0) >= 60) {
            throw makeHttpError(402, "HTTP 402 Insufficient Balance");
          }
          return {
            mode: "cc-json",
            items: input.items,
            translations: input.items.map((item) => ({
              ...item,
              content: `[${providerId}] ${item.content}`
            }))
          };
        }
      }
    });

    expect(res.kind).toBe("done");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Index-Translate");
    expect(calledProviders).toEqual([
      sfRes.provider.id,
      sfRes.provider.id,
      INDEX_TRANSLATE_PROVIDER_ID
    ]);
    expect(clipState.secondarySubtitle.body.map((i) => i.content)).toEqual([
      `[${sfRes.provider.id}] Chunk one line.`,
      `[${INDEX_TRANSLATE_PROVIDER_ID}] Chunk two line.`
    ]);
  });

  it("故障分流守卫精准区分触发回落（429/402/404/5xx/中途403/Chrome失败）与禁止回落（首块401/403、宿主权限denied、AbortError、Index-Translate自身）", () => {
    const customAi = makeCustomAiResolution();
    const chromeRes = createChromeTranslatorResolution();
    const indexRes = createIndexTranslateResolution();

    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(429),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(true);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(402),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(true);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(404),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(true);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(503),
        currentProvider: customAi,
        hasPrimaryCommittedCues: true
      }).fallback
    ).toBe(true);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(403, "HTTP 403 Quota Exceeded"),
        currentProvider: customAi,
        hasPrimaryCommittedCues: true
      }).fallback
    ).toBe(true);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeChromeTranslatorError("create-failed", "Chrome 内置翻译实例创建失败"),
        currentProvider: chromeRes,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(true);

    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(401, "HTTP 401 Invalid API Key"),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(false);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(403, "HTTP 403 Forbidden"),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(false);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHostPermissionGateError("denied"),
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(false);
    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(
      shouldFallbackSubtitleTranslateError({
        error: abortErr,
        currentProvider: customAi,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(false);
    expect(
      shouldFallbackSubtitleTranslateError({
        error: makeHttpError(502),
        currentProvider: indexRes,
        hasPrimaryCommittedCues: false
      }).fallback
    ).toBe(false);
  });

  it("首块 401/403、宿主权限 denied、AbortError 以及主选 Index-Translate 自身失败时原样报错不回落", async () => {
    const customAi = makeCustomAiResolution();
    const indexRes = createIndexTranslateResolution();

    const cases: Array<{
      name: string;
      provider: SubtitleTranslateProviderResolution;
      error: Error;
      expectAborted?: boolean;
    }> = [
      {
        name: "首块 401 密钥无效",
        provider: customAi,
        error: makeHttpError(401, "HTTP 401 Invalid API Key")
      },
      {
        name: "首块 403 配置错误",
        provider: customAi,
        error: makeHttpError(403, "HTTP 403 Forbidden")
      },
      {
        name: "宿主权限 denied",
        provider: customAi,
        error: makeHostPermissionGateError("denied")
      },
      {
        name: "主选 Index-Translate 自身 502 失败",
        provider: indexRes,
        error: makeHttpError(502, "Bilibili Index-Translate 服务暂时不可用（HTTP 502）")
      }
    ];

    for (const tc of cases) {
      seedClip({ bvid: `BV1err_${tc.name.length}`, cid: "301" });
      const notices: string[] = [];
      const calledProviders: string[] = [];

      await expect(
        ensureAsrSecondarySubtitle({
          mode: "translate",
          targetLang: "zh",
          runId: 1,
          onNotice: (text) => notices.push(text),
          deps: {
            resolveProvider: async () => tc.provider,
            resolveProtocolMode: () => "cc-json",
            backgroundJitterRangeMs: [0, 0],
            rateLimitBaseDelayMs: 1,
            translateTrack: async (input) => {
              calledProviders.push(input.providerResolution?.provider.id ?? "unknown");
              throw tc.error;
            }
          }
        })
      ).rejects.toThrow(tc.error.message);

      expect(notices).toHaveLength(0);
      expect(new Set(calledProviders)).toEqual(new Set([tc.provider.provider.id]));
      expect(clipState.secondarySubtitle.state).toBe("error");
    }

    seedClip({ bvid: "BV1abort01", cid: "302" });
    const abortController = new AbortController();
    const abortNotices: string[] = [];
    const abortCalledProviders: string[] = [];
    const abortResult = await ensureAsrSecondarySubtitle({
      mode: "translate",
      targetLang: "zh",
      runId: 1,
      signal: abortController.signal,
      onNotice: (text) => abortNotices.push(text),
      deps: {
        resolveProvider: async () => customAi,
        resolveProtocolMode: () => "cc-json",
        backgroundJitterRangeMs: [0, 0],
        rateLimitBaseDelayMs: 1,
        translateTrack: async (input) => {
          abortCalledProviders.push(input.providerResolution?.provider.id ?? "unknown");
          abortController.abort();
          throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
        }
      }
    });

    expect(abortResult.kind).toBe("aborted");
    expect(abortNotices).toHaveLength(0);
    expect(abortCalledProviders).toEqual(["openai-custom"]);
  });
});
