import { afterEach, describe, expect, it, vi } from "vitest";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { segmentSubtitles } from "@biliscript/core/subtitle/segmentation";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../packages/mobile-core/src/core-worker/public-reader";
import { createSettings } from "../../packages/mobile-core/src/core-worker/settings";
import { installWorkerStorage } from "../helpers/android-cache-storage";

afterEach(() => vi.unstubAllGlobals());

const VIDEO = "BV1seg000001";

function createAndroidEnv(nativeTracks: unknown[], nativeBody: unknown[] = []) {
  const { cache } = installWorkerStorage();

  const replies = new Map<string, unknown>([
    ["/x/web-interface/view", { code: 0, data: { aid: 77, bvid: VIDEO, pages: [{ page: 1, cid: 202, duration: 15 }] } }],
    ["/x/tag/archive/tags", { code: 0, data: [] }],
    ["/x/player/wbi/v2", { code: 0, data: { subtitle: { subtitles: nativeTracks } } }],
    ["/ai-en", { body: nativeBody }]
  ]);
  const chunks = new Map<string, Uint8Array[]>();
  let next = 0;
  vi.stubGlobal("__httpReserve", () => String(++next));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const { url } = JSON.parse(options);
    const reply = replies.get(new URL(url).pathname);
    if (!reply) throw new Error(`unexpected url: ${url}`);
    chunks.set(id, [new TextEncoder().encode(JSON.stringify(reply))]);
    return JSON.stringify({ status: 200, url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => chunks.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => chunks.delete(id));

  const http = createHttpPort();
  const settings = createSettings(http);
  return { http, settings, reader: () => createPublicReader(http), cache };
}

describe("Android 阅读器与桌面共享规则断句", () => {
  it("无字幕 ASR 落盘保留原始词级条目，返回与桌面一致的规则断句阅读轨", async () => {
    const env = createAndroidEnv([]);
    const reader = env.reader();
    const opened = await reader.open(VIDEO);
    expect(opened.asrEligible).toBe(true);

    const rawAsr = [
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

    const expectedDesktopSegmented = segmentSubtitles(rawAsr, {
      strategy: "auto",
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "en",
      trackLan: "asr-en",
      origin: "asr"
    });

    const sourceKey = subtitleSourceKey({ kind: "asr", providerId: "bailian", model: "paraformer-v2", lang: "en" });
    const saved = await saveAsr(opened.clipKey, opened.clip, {
      sourceKey,
      body: rawAsr,
      language: "en"
    });
    expect(saved.subtitleBody).toEqual(expectedDesktopSegmented);

    const reopened = await env.reader().open(VIDEO);
    expect(reopened.clip.subtitleBody).toEqual(expectedDesktopSegmented);

    const cachedRaw = JSON.parse(env.cache.get(`${SUBTITLE_CACHE_KEY_PREFIX}${opened.clip.bvid}_${opened.clip.cid}_${sourceKey}`)!.json);
    expect(cachedRaw).toMatchObject([{ content: rawAsr[0]?.content, words: expect.any(Array) }]);

    const autoLoaded = await reader.loadSubtitles(opened.clipKey, "asr");
    expect(autoLoaded.body).toEqual(expectedDesktopSegmented);
    expect(autoLoaded.timestampsReliable).toBe(true);
  });

  it("B 站平台自动字幕（ai-en）在 auto 下自动应用规则断句", async () => {
    const rawAi = [
      { from: 0.2, to: 0.8, content: "Hello everyone" },
      { from: 0.9, to: 1.5, content: "welcome back." },
      { from: 1.6, to: 2.2, content: "Next line." }
    ];
    const env = createAndroidEnv(
      [{ id_str: "ai-1", lan: "ai-en", lan_doc: "English (AI)", subtitle_url: "//aisubtitle.hdslb.com/ai-en" }],
      rawAi
    );
    const reader = env.reader();
    const opened = await reader.open(VIDEO);
    expect(opened.clip.subtitleBody).toEqual([
      { from: 0.2, to: 1.5, content: "Hello everyone welcome back." },
      { from: 1.6, to: 2.2, content: "Next line." }
    ]);

    await env.settings.saveSettings({ subtitleSegmentationStrategy: "off" });
    const offTrack = await reader.loadSubtitles(opened.clipKey, "ai-1");
    expect(offTrack.body).toEqual(opened.clip.subtitleBody);
    expect(opened.clip.timestampsReliable).toBe(true);
    expect(offTrack.timestampsReliable).toBe(true);
  });

  it("旧端断句设置不会改变自动断句或使译文缓存失效", async () => {
    const rawAi = [
      { from: 0.2, to: 0.8, content: "Hello everyone" },
      { from: 0.9, to: 1.5, content: "welcome back." },
      { from: 1.6, to: 2.2, content: "Next line." }
    ];
    const env = createAndroidEnv(
      [{ id_str: "ai-1", lan: "ai-en", lan_doc: "English (AI)", subtitle_url: "//aisubtitle.hdslb.com/ai-en" }],
      rawAi
    );
    await env.settings.saveSettings({ readerBilingualTargetLang: "zh" });
    const reader = env.reader();
    const opened = await reader.open(VIDEO);

    await reader.prepareTranslation(opened.clipKey, "ai-1", "zh");
    const autoSecondary = {
      trackId: "index-translate:ai-1:zh",
      language: "zh",
      body: [
        { from: 0.2, to: 1.5, content: "大家好，欢迎回来。" },
        { from: 1.6, to: 2.2, content: "下一句。" }
      ]
    };
    await reader.finishTranslation(opened.clipKey, autoSecondary);

    await env.settings.saveSettings({ subtitleSegmentationStrategy: "off" });
    const autoLoaded = await reader.loadSubtitles(opened.clipKey, "ai-1");
    expect(autoLoaded.secondary).toEqual(autoSecondary);
  });
});
