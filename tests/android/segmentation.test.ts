import { afterEach, describe, expect, it, vi } from "vitest";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { segmentSubtitles } from "@biliscript/core/subtitle/segmentation";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { createHttpPort } from "../../apps/android/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../apps/android/src/core-worker/public-reader";
import { createSettings } from "../../apps/android/src/core-worker/settings";
import { createStoragePort } from "../../apps/android/src/core-worker/storage";

afterEach(() => vi.unstubAllGlobals());

const VIDEO = "BV1seg000001";

function createAndroidEnv(nativeTracks: unknown[], nativeBody: unknown[] = []) {
  const values = new Map<string, string>();
  const meta = new Map<
    string,
    { key: string; family: string; clipKey: string; updatedAtMs: number; lastUsedAtMs: number; bytes: number }
  >();
  let clock = 1000;
  vi.stubGlobal("__bsStorage", {
    lockCache() {},
    unlockCache() {},
    acquireClip() {},
    releaseClip() {},
    touch() {},
    activeClips: () => "[]",
    keys: (scope: string) =>
      JSON.stringify(
        Array.from(values.keys())
          .filter((k) => k.startsWith(scope))
          .map((k) => k.slice(scope.length))
      ),
    metadata: () => JSON.stringify(Array.from(meta.values())),
    totalBytes: () => 0,
    read: (scope: string, key: string) => values.get(scope + key),
    write(scope: string, data: string) {
      const rows: Array<{
        key: string;
        json: string;
        family?: string;
        clipKey?: string;
        updatedAtMs?: number;
        lastUsedAtMs?: number;
        bytes?: number;
      }> = JSON.parse(data);
      for (const row of rows) {
        values.set(scope + row.key, row.json);
        if (scope === "cache" && row.family) {
          clock += 1;
          meta.set(row.key, {
            key: row.key,
            family: row.family,
            clipKey: row.clipKey ?? "",
            bytes: row.bytes ?? row.json.length,
            updatedAtMs: row.updatedAtMs ?? clock,
            lastUsedAtMs: row.lastUsedAtMs ?? clock
          });
        }
      }
    }
  });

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
  const storage = createStoragePort();
  const settings = createSettings(storage, http);
  return { http, storage, settings, reader: () => createPublicReader(http, storage), values };
}

describe("Android 阅读器与桌面共享规则断句及在线策略切换", () => {
  it("无字幕 ASR 落盘保留原始词级条目，返回与桌面一致的规则断句阅读轨，切换 off/auto 即时重算", async () => {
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
    const saved = await saveAsr(env.storage, opened.clipKey, opened.clip, {
      sourceKey,
      body: rawAsr,
      language: "en"
    });
    expect(saved.subtitleBody).toEqual(expectedDesktopSegmented);

    const reopened = await env.reader().open(VIDEO);
    expect(reopened.clip.subtitleBody).toEqual(expectedDesktopSegmented);

    await env.settings.saveSettings({ subtitleSegmentationStrategy: "off" });
    const offLoaded = await reader.loadSubtitles(opened.clipKey, "asr");
    expect(offLoaded.body).toHaveLength(1);
    expect(offLoaded.body[0]?.content).toBe(rawAsr[0]?.content);
    const cachedRaw = await env.storage.get(
      "cache",
      `${SUBTITLE_CACHE_KEY_PREFIX}${opened.clip.bvid}_${opened.clip.cid}_${sourceKey}`
    );
    expect(cachedRaw).toMatchObject([{ content: rawAsr[0]?.content, words: expect.any(Array) }]);

    await env.settings.saveSettings({ subtitleSegmentationStrategy: "auto" });
    const autoLoaded = await reader.loadSubtitles(opened.clipKey, "asr");
    expect(autoLoaded.body).toEqual(expectedDesktopSegmented);
  });

  it("B 站平台自动字幕（ai-en）在 auto 下自动应用规则断句，切换 off 返回原始碎句", async () => {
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
    expect(offTrack.body).toEqual(rawAi);
  });

  it("切换断句策略后 loadSubtitles 不返回旧策略译文，切回已缓存策略时自动恢复对应副轨", async () => {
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
    const offLoaded = await reader.loadSubtitles(opened.clipKey, "ai-1");
    expect(offLoaded.body).toEqual(rawAi);
    expect(offLoaded.secondary).toBeUndefined();

    await env.settings.saveSettings({ subtitleSegmentationStrategy: "auto" });
    const autoLoaded = await reader.loadSubtitles(opened.clipKey, "ai-1");
    expect(autoLoaded.secondary).toEqual(autoSecondary);
  });
});
