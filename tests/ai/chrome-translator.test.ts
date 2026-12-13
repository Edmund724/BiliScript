import { describe, expect, it, vi } from "vitest";
import {
  CHROME_TRANSLATOR_UNSUPPORTED_MESSAGE,
  clearChromeTranslatorCache,
  createChromeTranslatorPool,
  inferLanguageFromSubtitleText,
  isChromeBuiltInTranslatorSupported,
  normalizeChromeTranslatorLang,
  resolveChromeTranslatorSourceLanguage,
  translateSubtitleItemsWithChromeTranslator,
  type ChromeLanguageDetectorStatic,
  type ChromeTranslatorDownloadProgress,
  type ChromeTranslatorInstance,
  type ChromeTranslatorMonitor,
  type ChromeTranslatorStatic
} from "../../apps/extension/src/ai/chrome-translator.js";
import {
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_PROVIDER_ID,
  resolveSubtitleTranslateProvider,
  resolveSubtitleTranslateProviderConfig
} from "../../apps/extension/src/ai/subtitle-translate-config.js";

function createMockTranslatorApi(options: {
  availability?: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<string> | string;
  create?: (
    opts: {
      sourceLanguage: string;
      targetLanguage: string;
      signal?: AbortSignal;
      monitor?: (monitor: ChromeTranslatorMonitor) => void;
    }
  ) => Promise<ChromeTranslatorInstance>;
} = {}) {
  const destroyedPairs: string[] = [];
  const availability = vi.fn(async (opts: { sourceLanguage: string; targetLanguage: string }) => {
    if (options.availability) {
      return options.availability(opts);
    }
    return "available";
  });
  const create = vi.fn(
    async (opts: {
      sourceLanguage: string;
      targetLanguage: string;
      signal?: AbortSignal;
      monitor?: (monitor: ChromeTranslatorMonitor) => void;
    }) => {
      if (options.create) {
        return options.create(opts);
      }
      const pair = `${opts.sourceLanguage}->${opts.targetLanguage}`;
      const instance: ChromeTranslatorInstance = {
        sourceLanguage: opts.sourceLanguage,
        targetLanguage: opts.targetLanguage,
        translate: vi.fn(async (text: string) => `[${pair}] ${text}`),
        destroy: vi.fn(() => {
          destroyedPairs.push(pair);
        })
      };
      return instance;
    }
  );
  const api: ChromeTranslatorStatic = { availability, create };
  return { api, availability, create, destroyedPairs };
}

describe("Chrome Built-in Translator 可用性检测", () => {
  it("仅当对象同时具备 availability 与 create 函数时返回 true", () => {
    expect(isChromeBuiltInTranslatorSupported(null)).toBe(false);
    expect(isChromeBuiltInTranslatorSupported({})).toBe(false);
    expect(isChromeBuiltInTranslatorSupported({ Translator: {} })).toBe(false);
    expect(isChromeBuiltInTranslatorSupported({ Translator: { availability: () => {} } })).toBe(false);
    expect(isChromeBuiltInTranslatorSupported({ Translator: { create: () => {} } })).toBe(false);
    expect(
      isChromeBuiltInTranslatorSupported({
        Translator: { availability: async () => "available", create: async () => ({}) }
      })
    ).toBe(true);
  });
});

describe("BCP-47 语种规范化与源语种推断", () => {
  it("规范化常见 BiliScript 内部语种码与显示标签为 BCP-47", () => {
    expect(normalizeChromeTranslatorLang("zh")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("zh-CN")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("zh_CN")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("ai-zh")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("asr-zh")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("中文（自动生成）")).toBe("zh-Hans");
    expect(normalizeChromeTranslatorLang("zh-TW")).toBe("zh-Hant");
    expect(normalizeChromeTranslatorLang("zh-HK")).toBe("zh-Hant");
    expect(normalizeChromeTranslatorLang("繁体中文")).toBe("zh-Hant");
    expect(normalizeChromeTranslatorLang("en-US")).toBe("en");
    expect(normalizeChromeTranslatorLang("ai-en")).toBe("en");
    expect(normalizeChromeTranslatorLang("英语")).toBe("en");
    expect(normalizeChromeTranslatorLang("ja-JP")).toBe("ja");
    expect(normalizeChromeTranslatorLang("ko-KR")).toBe("ko");
    expect(normalizeChromeTranslatorLang("de-DE")).toBe("de");
    expect(normalizeChromeTranslatorLang("fr-FR")).toBe("fr");
    expect(normalizeChromeTranslatorLang("pt-BR")).toBe("pt");
    expect(normalizeChromeTranslatorLang("auto")).toBe("");
    expect(normalizeChromeTranslatorLang("unknown")).toBe("");
    expect(normalizeChromeTranslatorLang("asr-auto")).toBe("");
    expect(normalizeChromeTranslatorLang("asr-und")).toBe("");
    expect(normalizeChromeTranslatorLang("ai-auto")).toBe("");
    expect(normalizeChromeTranslatorLang("")).toBe("");
  });

  it("轻量脚本启发式委托核心推断，可区分中日韩俄希英欧语种并忽略 URL 与音效标记", () => {
    expect(inferLanguageFromSubtitleText("これはテスト字幕です")).toBe("ja");
    expect(inferLanguageFromSubtitleText("안녕하세요 반갑습니다")).toBe("ko");
    expect(inferLanguageFromSubtitleText("这是一段简体中文字幕")).toBe("zh-Hans");
    expect(inferLanguageFromSubtitleText("今天讲解 React 和 TypeScript 的状态管理方案")).toBe("zh-Hans");
    expect(inferLanguageFromSubtitleText("Привет мир это тест")).toBe("ru");
    expect(inferLanguageFromSubtitleText("Γεια σου κόσμε δοκιμή")).toBe("el");
    expect(inferLanguageFromSubtitleText("Hello world this is a test")).toBe("en");
    expect(
      inferLanguageFromSubtitleText("Bonjour tout le monde, c'est une vidéo pour vous aujourd'hui.")
    ).toBe("fr");
    expect(inferLanguageFromSubtitleText("[音乐] ♪ https://example.com/watch")).toBe("");
  });

  it("未知源语种或 ASR 伪标签优先调用 LanguageDetector 并释放实例", async () => {
    const destroy = vi.fn();
    const detectorApi: ChromeLanguageDetectorStatic = {
      availability: vi.fn(async () => "available"),
      create: vi.fn(async () => ({
        detect: vi.fn(async () => [
          { detectedLanguage: "und", confidence: 0.99 },
          { detectedLanguage: "fr", confidence: 0.91 }
        ]),
        destroy
      }))
    };

    const resolved = await resolveChromeTranslatorSourceLanguage({
      targetLanguage: "zh-Hans",
      trackLan: "asr-zh",
      items: [{ from: 0, to: 2, content: "Bonjour tout le monde" }],
      scope: { LanguageDetector: detectorApi }
    });

    expect(resolved).toEqual({ sourceLanguage: "fr", isSameLanguage: false });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("无 LanguageDetector 时回退文本启发式推断，且非中文 ASR 不被展示名或伪标签误判为 zh-Hans", async () => {
    const resolved = await resolveChromeTranslatorSourceLanguage({
      targetLanguage: "zh-Hans",
      trackLan: "asr-zh",
      items: [{ from: 0, to: 2, content: "こんにちは、今日はいい天気ですね" }],
      scope: {}
    });
    expect(resolved).toEqual({ sourceLanguage: "ja", isSameLanguage: false });

    const autoEnAsr = await resolveChromeTranslatorSourceLanguage({
      targetLanguage: "en",
      trackLan: "asr-auto",
      selectedSubtitleLang: "自配平台转写（中文）",
      items: [{ from: 0, to: 2, content: "Hello everyone, welcome back to the show." }],
      scope: {}
    });
    expect(autoEnAsr).toEqual({ sourceLanguage: "en", isSameLanguage: true });

    const convergedEnHint = await resolveChromeTranslatorSourceLanguage({
      targetLanguage: "zh-Hans",
      trackLan: "asr-en",
      selectedSubtitleLang: "自配平台转写（中文）",
      items: [{ from: 0, to: 2, content: "OK" }],
      scope: {}
    });
    expect(convergedEnHint).toEqual({ sourceLanguage: "en", isSameLanguage: false });
  });
});

describe("批量翻译、进度透出、AbortSignal 中断与缓存生命周期", () => {
  it("逐条 1:1 翻译保持时间轴严格对齐，跳过非语音段并逐条回调 onCueReady", async () => {
    const { api, create } = createMockTranslatorApi();
    const scope = { Translator: api };
    const pool = createChromeTranslatorPool({ scope });
    const readyCues: Array<{ startIndex: number; endIndex: number; translation: string }> = [];

    const result = await translateSubtitleItemsWithChromeTranslator({
      items: [
        { from: 0, to: 2.5, content: "Hello world" },
        { from: 2.5, to: 4.0, content: "[Music]" },
        { from: 4.0, to: 6.5, content: "Welcome to BiliScript" }
      ],
      sourceLang: "en-US",
      targetLang: "zh-CN",
      pool,
      scope,
      onCueReady: (cue) => {
        readyCues.push({
          startIndex: cue.startIndex,
          endIndex: cue.endIndex,
          translation: cue.translation
        });
      }
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(result.mode).toBe("cc-json");
    expect(result.sourceLanguage).toBe("en");
    expect(result.targetLanguage).toBe("zh-Hans");
    expect(result.translations).toEqual([
      { from: 0, to: 2.5, content: "[en->zh-Hans] Hello world" },
      { from: 2.5, to: 4.0, content: "[Music]" },
      { from: 4.0, to: 6.5, content: "[en->zh-Hans] Welcome to BiliScript" }
    ]);
    expect(readyCues).toEqual([
      { startIndex: 0, endIndex: 0, translation: "[en->zh-Hans] Hello world" },
      { startIndex: 1, endIndex: 1, translation: "[Music]" },
      { startIndex: 2, endIndex: 2, translation: "[en->zh-Hans] Welcome to BiliScript" }
    ]);

    pool.clear();
  });

  it("availability 为 downloadable 时正常调用 create 并透出 downloadprogress 下载进度", async () => {
    const progressEvents: ChromeTranslatorDownloadProgress[] = [];
    const { api } = createMockTranslatorApi({
      availability: async () => "downloadable",
      create: async (opts) => {
        const listeners: Array<(event: { loaded?: number; total?: number }) => void> = [];
        opts.monitor?.({
          addEventListener(_type, listener) {
            listeners.push(listener);
          }
        });
        listeners.forEach((fn) => fn({ loaded: 0.4, total: 1 }));
        listeners.forEach((fn) => fn({ loaded: 1, total: 1 }));
        return {
          translate: async (text) => `译:${text}`,
          destroy: vi.fn()
        };
      }
    });
    const scope = { Translator: api };
    const pool = createChromeTranslatorPool({ scope });

    const result = await translateSubtitleItemsWithChromeTranslator({
      items: [{ from: 0, to: 2, content: "Test download" }],
      sourceLang: "en",
      targetLang: "zh",
      pool,
      scope,
      onDownloadProgress: (progress) => progressEvents.push(progress)
    });

    expect(result.translations[0]?.content).toBe("译:Test download");
    expect(progressEvents.map((e) => [e.status, e.progress])).toEqual([
      ["downloadable", 0],
      ["downloading", 0.4],
      ["downloading", 1],
      ["available", 1]
    ]);

    pool.clear();
  });

  it("availability 返回 unavailable 时给出清晰中文错误提示", async () => {
    const { api, create } = createMockTranslatorApi({
      availability: async () => "unavailable"
    });
    const scope = { Translator: api };
    const pool = createChromeTranslatorPool({ scope });

    await expect(
      translateSubtitleItemsWithChromeTranslator({
        items: [{ from: 0, to: 1, content: "Hello" }],
        sourceLang: "en",
        targetLang: "ms",
        pool,
        scope
      })
    ).rejects.toThrow("Chrome 内置翻译暂不支持 en → ms 语种对（availability: unavailable）");
    expect(create).not.toHaveBeenCalled();
  });

  it("支持 AbortSignal 在逐条翻译中途立即取消", async () => {
    const controller = new AbortController();
    let callCount = 0;
    const { api } = createMockTranslatorApi({
      create: async () => ({
        translate: async (text) => {
          callCount += 1;
          if (callCount === 1) {
            controller.abort();
          }
          return `译:${text}`;
        },
        destroy: vi.fn()
      })
    });
    const scope = { Translator: api };
    const pool = createChromeTranslatorPool({ scope });

    await expect(
      translateSubtitleItemsWithChromeTranslator({
        items: [
          { from: 0, to: 1, content: "Line 1" },
          { from: 1, to: 2, content: "Line 2" }
        ],
        sourceLang: "en",
        targetLang: "zh",
        signal: controller.signal,
        pool,
        scope
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(callCount).toBe(1);
    pool.clear();
  });

  it("按 (sourceLanguage, targetLanguage) 复用实例，切换多语对超限时自动 destroy 驱逐并支持显式清理", async () => {
    const { api, create, destroyedPairs } = createMockTranslatorApi();
    const scope = { Translator: api };
    const pool = createChromeTranslatorPool({ maxCachedPairs: 2, scope });

    await translateSubtitleItemsWithChromeTranslator({
      items: [{ from: 0, to: 1, content: "One" }],
      sourceLang: "en",
      targetLang: "zh",
      pool,
      scope
    });
    await translateSubtitleItemsWithChromeTranslator({
      items: [{ from: 1, to: 2, content: "Two" }],
      sourceLang: "en",
      targetLang: "zh",
      pool,
      scope
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(pool.size()).toBe(1);

    await translateSubtitleItemsWithChromeTranslator({
      items: [{ from: 0, to: 1, content: "こんにちは" }],
      sourceLang: "ja",
      targetLang: "zh",
      pool,
      scope
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(pool.size()).toBe(2);

    await translateSubtitleItemsWithChromeTranslator({
      items: [{ from: 0, to: 1, content: "안녕하세요" }],
      sourceLang: "ko",
      targetLang: "zh",
      pool,
      scope
    });
    expect(create).toHaveBeenCalledTimes(3);
    expect(pool.size()).toBe(2);
    expect(destroyedPairs).toEqual(["en->zh-Hans"]);

    pool.destroy("ja", "zh-Hans");
    expect(destroyedPairs).toEqual(["en->zh-Hans", "ja->zh-Hans"]);
    expect(pool.size()).toBe(1);

    pool.clear();
    expect(destroyedPairs).toEqual(["en->zh-Hans", "ja->zh-Hans", "ko->zh-Hans"]);
    expect(pool.size()).toBe(0);
  });

  it("不可用环境抛出可读中文错误，配置解析支持安全回退至 Index-Translate", async () => {
    clearChromeTranslatorCache();
    await expect(
      translateSubtitleItemsWithChromeTranslator({
        items: [{ from: 0, to: 1, content: "Hello" }],
        sourceLang: "en",
        targetLang: "zh",
        scope: {}
      })
    ).rejects.toThrow(CHROME_TRANSLATOR_UNSUPPORTED_MESSAGE);

    const directResolution = resolveSubtitleTranslateProviderConfig(
      [],
      {},
      { subtitleTranslateProviderId: CHROME_TRANSLATOR_PROVIDER_ID },
      { chromeTranslatorSupported: true }
    );
    expect(directResolution.isFallback).toBe(false);
    expect(directResolution.provider.id).toBe(CHROME_TRANSLATOR_PROVIDER_ID);
    expect(directResolution.model).toBe(CHROME_TRANSLATOR_DEFAULT_MODEL);

    const fallbackResolution = resolveSubtitleTranslateProviderConfig(
      [],
      {},
      { subtitleTranslateProviderId: CHROME_TRANSLATOR_PROVIDER_ID },
      { chromeTranslatorSupported: false }
    );
    expect(fallbackResolution.isFallback).toBe(true);
    expect(fallbackResolution.provider.id).toBe(INDEX_TRANSLATE_PROVIDER_ID);
    expect(fallbackResolution.model).toBe(INDEX_TRANSLATE_DEFAULT_MODEL);

    const asyncFallback = await resolveSubtitleTranslateProvider({
      getSettings: async () => ({ subtitleTranslateProviderId: CHROME_TRANSLATOR_PROVIDER_ID }),
      loadProviders: async () => [],
      loadKeys: async () => ({}),
      isChromeTranslatorSupported: () => false
    });
    expect(asyncFallback.isFallback).toBe(true);
    expect(asyncFallback.provider.id).toBe(INDEX_TRANSLATE_PROVIDER_ID);
  });
});
