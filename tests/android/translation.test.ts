import { workerTasks } from "../helpers/android-cache-storage";
import { afterEach, expect, it, vi } from "vitest";
import { createIndexTranslateResolution } from "@biliscript/core/ai/subtitle-translate-config";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader } from "../../packages/mobile-core/src/core-worker/public-reader";
import { createSettings } from "../../packages/mobile-core/src/core-worker/settings";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";
import { translate } from "../../packages/mobile-core/src/core-worker/translation";

afterEach(() => vi.unstubAllGlobals());

const video = "BV1mAam6tEL8";
const body = [{ from: 0, to: 5, content: "公开字幕" }];
const japanese = { language: "ja", body: [{ from: 0, to: 5, content: "公開字幕" }] };

function nativeBindings() {
  const values = new Map<string, string>();
  vi.stubGlobal("__bsStorage", {
    ...workerTasks(), acquireClip() {}, releaseClip() {}, touch() {},
    activeClips: () => "[]", keys: () => "[]", metadata: () => "[]", totalBytes: () => 0,
    read: (scope: string, key: string) => values.get(scope + key),
    write(scope: string, data: string) {
      const rows: { key: string; json: string }[] = JSON.parse(data);
      rows.forEach(row => values.set(scope + row.key, row.json));
    }
  });
  const replies = new Map<string, unknown>([
    ["/x/web-interface/view", { code: 0, data: { aid: 42, bvid: video, pages: [{ page: 1, cid: 101, duration: 6 }] } }],
    ["/x/tag/archive/tags", { code: 0, data: [] }],
    ["/x/player/wbi/v2", { code: 0, data: { subtitle: { subtitles: [
      { id_str: "11", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/zh" }
    ] } } }],
    ["/zh", { body }]
  ]);
  const chunks = new Map<string, Uint8Array[]>();
  let next = 0;
  vi.stubGlobal("__httpReserve", () => String(++next));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const { url } = JSON.parse(options);
    const reply = replies.get(new URL(url).pathname);
    if (!reply) throw new Error("未配置测试响应");
    chunks.set(id, [new TextEncoder().encode(JSON.stringify(reply))]);
    return JSON.stringify({ status: 200, url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => chunks.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => chunks.delete(id));
  const http = createHttpPort();
  const storage = createStoragePort();
  return { settings: createSettings(storage, http), reader: () => createPublicReader(http, createStoragePort()) };
}

it("重新打开视频按已保存的翻译目标和平台恢复同一轨道的译文", async () => {
  const { settings, reader } = nativeBindings();
  await settings.saveSettings({ readerBilingualTargetLang: "ja" });
  const first = reader();
  const { clipKey } = await first.open(video);
  const task = await first.prepareTranslation(clipKey, "11", "ja");
  expect(task.target).toBe("ja");
  await first.finishTranslation(clipKey, japanese);
  expect((await reader().open(video)).secondary).toEqual(japanese);
  await settings.saveSettings({ readerBilingualTargetLang: "en" });
  expect((await reader().open(video)).secondary).toBeUndefined();
  await settings.saveProviders("ai", [{
    id: "custom", name: "自选模型", baseUrl: "https://ai.test/v1", models: ["a"], apiKey: "fixture"
  }]);
  await settings.saveSettings({ subtitleTranslateProviderId: "custom", readerBilingualTargetLang: "ja" });
  const alternate = reader();
  expect((await alternate.open(video)).secondary).toBeUndefined();
  await expect(alternate.prepareTranslation(clipKey, "11", "ja")).resolves.toMatchObject({
    target: "ja", provider: { model: "a" }
  });
  await alternate.finishTranslation(clipKey, null);
  await expect(alternate.prepareTranslation(clipKey, "11", "invalid")).rejects.toThrow("目标语言");
});

it("安卓固定自动断句并复用译文缓存；Index-Translate 超长合组在流式与成稿均被拆分", async () => {
  const { settings, reader } = nativeBindings();
  await settings.saveSettings({ readerBilingualTargetLang: "ja", subtitleSegmentationStrategy: "auto" });
  const first = reader();
  const { clipKey } = await first.open(video);
  const autoTask = await first.prepareTranslation(clipKey, "11", "ja");
  expect(autoTask.segmentationStrategy).toBe("auto");
  await first.finishTranslation(clipKey, japanese);
  expect((await reader().open(video)).secondary).toEqual(japanese);

  await settings.saveSettings({ subtitleSegmentationStrategy: "off" });
  const offReader = reader();
  expect((await offReader.open(video)).secondary).toEqual(japanese);
  const offTask = await offReader.prepareTranslation(clipKey, "11", "ja");
  expect(offTask.segmentationStrategy).toBe("auto");

  const streamedCues: Array<{ from: number; to: number; content: string }> = [];
  vi.stubGlobal("__translationCue", (raw: string) => {
    streamedCues.push(JSON.parse(raw) as { from: number; to: number; content: string });
  });

  const mergedPayload = JSON.stringify({
    groups: [
      {
        ids: ["0", "3"],
        translation:
          "第一句话交代了核心背景。第二句话说明了本地护栏的拆分规则，确保安卓伴读页每条译文都短小贴合。"
      }
    ]
  });
  const sseBody = `data: ${JSON.stringify({ choices: [{ delta: { content: mergedPayload } }] })}\n\ndata: [DONE]\n\n`;
  const sseChunks = new Map<string, Uint8Array[]>();
  let reqSeq = 0;
  vi.stubGlobal("__httpReserve", () => String(++reqSeq));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const { url } = JSON.parse(options) as { url: string };
    sseChunks.set(id, [new TextEncoder().encode(sseBody)]);
    return JSON.stringify({ status: 200, url, headers: { "content-type": "text/event-stream" } });
  });
  vi.stubGlobal("__httpRead", async (id: string) => sseChunks.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => sseChunks.delete(id));
  const http = createHttpPort();

  const translated = await translate(http, {
    items: [
      { from: 0, to: 2.2, content: "First part of speech" },
      { from: 2.3, to: 4.5, content: "about background context" },
      { from: 5.2, to: 7.4, content: "Second part explains the" },
      { from: 7.5, to: 9.8, content: "local subtitle split guard" }
    ],
    source: "ai-en",
    target: "zh",
    track: "ai-en",
    provider: createIndexTranslateResolution("Index-Translate-35B-A3B"),
    glossary: "",
    segmentationStrategy: "auto"
  });

  expect(streamedCues).toHaveLength(2);
  expect(translated.body).toEqual(streamedCues);
  expect(translated.body).toEqual([
    { from: 0, to: 4.5, content: "第一句话交代了核心背景。" },
    {
      from: 5.2,
      to: 9.8,
      content: "第二句话说明了本地护栏的拆分规则，确保安卓伴读页每条译文都短小贴合。"
    }
  ]);
});
