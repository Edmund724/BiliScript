import { afterEach, expect, it, vi } from "vitest";
import { createHttpPort } from "../../apps/android/src/core-worker/http";
import { createPublicReader } from "../../apps/android/src/core-worker/public-reader";
import { createSettings } from "../../apps/android/src/core-worker/settings";
import { createStoragePort } from "../../apps/android/src/core-worker/storage";

afterEach(() => vi.unstubAllGlobals());

const video = "BV1mAam6tEL8";
const body = [{ from: 0, to: 5, content: "公开字幕" }];
const japanese = { language: "ja", body: [{ from: 0, to: 5, content: "公開字幕" }] };

function nativeBindings() {
  const values = new Map<string, string>();
  vi.stubGlobal("__bsStorage", {
    lockCache() {}, unlockCache() {}, acquireClip() {}, releaseClip() {}, touch() {},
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
