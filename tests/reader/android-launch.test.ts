import { afterEach, expect, it, vi } from "vitest";
import type { CacheEntryMetadata } from "@biliscript/core/ports/storage";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../packages/mobile-core/src/core-worker/public-reader";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

const VIDEO_ID = "BV1abcdefghj";
const VIDEO_URL = `https://www.bilibili.com/video/${VIDEO_ID}/`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function createLaunchEnv(handler: (url: string) => { status?: number; body: string }) {
  const scopes = new Map<string, Map<string, string>>();
  const meta = new Map<string, CacheEntryMetadata>();
  const activeClips: string[] = [];
  const replies = new Map<string, Uint8Array[]>();
  let nextId = 1;

  function table(scope: string) {
    let map = scopes.get(scope);
    if (!map) {
      map = new Map<string, string>();
      scopes.set(scope, map);
    }
    return map;
  }

  vi.stubGlobal("__bsStorage", {
    lockCache() {},
    unlockCache() {},
    acquireClip(clipKey: string) {
      activeClips.push(clipKey);
    },
    releaseClip(clipKey: string) {
      const idx = activeClips.indexOf(clipKey);
      if (idx >= 0) activeClips.splice(idx, 1);
    },
    activeClips: () => JSON.stringify(activeClips),
    totalBytes: () => [...meta.values()].reduce((sum, entry) => sum + entry.bytes, 0),
    metadata: () => JSON.stringify([...meta.values()]),
    touch(key: string, nowMs: number) {
      const entry = meta.get(key);
      if (entry) meta.set(key, { ...entry, lastUsedAtMs: Math.max(entry.lastUsedAtMs, nowMs) });
    },
    keys: (scope: string) => JSON.stringify([...table(scope).keys()].sort()),
    read: (scope: string, key: string) => table(scope).get(key) ?? null,
    write(scope: string, json: string, evictedJson = "[]") {
      const entries: Array<{ key: string; json: string } & Partial<CacheEntryMetadata>> = JSON.parse(json);
      const map = table(scope);
      for (const item of entries) {
        map.set(item.key, item.json);
        if (scope === "cache") {
          meta.set(item.key, {
            key: item.key,
            family: item.family ?? "default",
            clipKey: item.clipKey ?? item.key,
            bytes: item.bytes ?? item.json.length,
            updatedAtMs: item.updatedAtMs ?? 1,
            lastUsedAtMs: item.lastUsedAtMs ?? 1
          });
        }
      }
      const evicted: string[] = JSON.parse(evictedJson);
      for (const key of evicted) {
        table("cache").delete(key);
        meta.delete(key);
      }
    },
    remove(scope: string, keysJson: string) {
      const keys: string[] = JSON.parse(keysJson);
      const map = table(scope);
      for (const key of keys) {
        map.delete(key);
        if (scope === "cache") meta.delete(key);
      }
    }
  });

  vi.stubGlobal("__httpReserve", () => String(nextId++));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const request: { url: string } = JSON.parse(options);
    const response = handler(request.url);
    replies.set(id, [new TextEncoder().encode(response.body)]);
    return JSON.stringify({ status: response.status ?? 200, url: request.url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => replies.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => {
    replies.delete(id);
  });

  const storage = createStoragePort();
  const reader = createPublicReader(createHttpPort(), storage);
  return { storage, reader };
}

it("打开视频返回规范快照，高亮摘录随 user-asset 持久化并在重新打开时恢复", async () => {
  const { reader, storage } = createLaunchEnv((url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/view") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            aid: 10,
            bvid: VIDEO_ID,
            title: "原生伴读示例",
            owner: { name: "作者" },
            pages: [{ page: 1, cid: 101, part: "上集", duration: 60 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/tag/archive/tags") {
      return { body: JSON.stringify({ code: 0, data: [] }) };
    }
    if (parsed.pathname.startsWith("/x/player/")) {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                { id_str: "11", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/zh" }
              ]
            }
          }
        })
      };
    }
    if (parsed.hostname === "aisubtitle.hdslb.com") {
      return { body: JSON.stringify({ body: [{ from: 1, to: 4, content: "第一句字幕" }] }) };
    }
    return { status: 404, body: "{}" };
  });

  const opened = await reader.open(VIDEO_URL);
  expect(opened.clipKey).toBe(`bilibili|${VIDEO_ID}|101`);
  expect(opened.clip.title).toBe("原生伴读示例");
  expect(opened.highlights).toEqual([]);

  await reader.history.saveHighlights(opened.clipKey, [
    { id: "h1", text: "第一句字幕", from: 1, source: "subtitle", subtitleIndex: 0, createdAt: 100 }
  ]);
  const legacyKey = `androidDraft:${opened.clipKey}`;
  await storage.set("user-asset", legacyKey, "复盘草稿");

  const reopened = await reader.open(VIDEO_URL);
  expect(reopened).not.toHaveProperty("noteDraft");
  expect(await reader.history.list("复盘草稿")).toEqual([]);
  expect(await storage.get("user-asset", legacyKey)).toBe("复盘草稿");
  expect(reopened.highlights).toEqual([
    { id: "h1", text: "第一句字幕", from: 1, source: "subtitle", subtitleIndex: 0, createdAt: 100 }
  ]);
});

it("字幕受访问限制或请求失败时分别标记状态并禁止误触发语音转写", async () => {
  let mode: "login" | "error" | "empty" = "login";
  const { reader, storage } = createLaunchEnv((url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/view") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            aid: 11,
            bvid: VIDEO_ID,
            title: "限制测试",
            owner: { name: "作者" },
            pages: [{ page: 1, cid: 202, part: "正片", duration: 90 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/tag/archive/tags") {
      return { body: JSON.stringify({ code: 0, data: [] }) };
    }
    if (parsed.pathname.startsWith("/x/player/")) {
      if (mode === "error") return { status: 500, body: "{}" };
      if (mode === "login") {
        return {
          body: JSON.stringify({
            code: 0,
            data: { need_login_subtitle: true, subtitle: { subtitles: [] } }
          })
        };
      }
      return { body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }) };
    }
    return { status: 404, body: "{}" };
  });

  const loginGated = await reader.open(VIDEO_URL);
  expect(loginGated.clip.noSubtitleReason).toBe("bili-login-required");
  expect(loginGated.asrEligible).toBe(false);

  mode = "error";
  const errored = await reader.open(VIDEO_URL);
  expect(errored.clip.subtitleFetchState).toBe("error");
  expect(errored.asrEligible).toBe(false);

  mode = "empty";
  const empty = await reader.open(VIDEO_URL);
  expect(empty.clip.subtitleFetchState).toBe("empty");
  expect(empty.asrEligible).toBe(true);

  await saveAsr(storage, empty.clipKey, empty.clip, {
    sourceKey: subtitleSourceKey({ kind: "asr", providerId: "groq", model: "whisper", lang: "zh" }),
    language: "zh",
    body: [{ from: 0, to: 3, content: "转写成稿" }]
  });
  const afterAsr = await reader.open(VIDEO_URL);
  expect(afterAsr.clip.subtitleFetchState).toBe("ready");
  expect(afterAsr.clip.subtitleBody?.[0]?.content).toBe("转写成稿");
  expect(afterAsr.asrEligible).toBe(false);
});
