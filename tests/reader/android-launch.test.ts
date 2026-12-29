import { afterEach, expect, it, vi } from "vitest";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../packages/mobile-core/src/core-worker/public-reader";
import { installWorkerStorage } from "../helpers/android-cache-storage";

const VIDEO_ID = "BV1abcdefghj";
const VIDEO_URL = `https://www.bilibili.com/video/${VIDEO_ID}/`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function createLaunchEnv(handler: (url: string) => { status?: number; body: string }) {
  const { assets, cache } = installWorkerStorage();
  const replies = new Map<string, Uint8Array[]>();
  let nextId = 1;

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

  const reader = createPublicReader(createHttpPort());
  return { assets, cache, reader };
}

it("打开视频只返回站点快照，不建立第二份历史或读取本地书架标记", async () => {
  const { reader, assets, cache } = createLaunchEnv((url) => {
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
  expect(opened).not.toHaveProperty("highlights");
  assets.set(`androidHighlights:${opened.clipKey}`, JSON.stringify([{ id: "h1", text: "第一句字幕" }]));
  const legacyKey = `androidDraft:${opened.clipKey}`;
  assets.set(legacyKey, JSON.stringify("复盘草稿"));

  const reopened = await reader.open(VIDEO_URL);
  expect(reopened).not.toHaveProperty("noteDraft");
  expect([...cache.keys()].filter(key => key.startsWith("androidHistory:"))).toEqual([]);
  expect(JSON.parse(assets.get(legacyKey)!)).toBe("复盘草稿");
  expect(reopened).not.toHaveProperty("highlights");
  expect(reopened).not.toHaveProperty("overview");
});

it("字幕受访问限制或请求失败时分别标记状态并禁止误触发语音转写", async () => {
  let mode: "login" | "error" | "empty" = "login";
  const { reader } = createLaunchEnv((url) => {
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

  await saveAsr(empty.clipKey, empty.clip, {
    sourceKey: subtitleSourceKey({ kind: "asr", providerId: "groq", model: "whisper", lang: "zh" }),
    language: "zh",
    body: [{ from: 0, to: 3, content: "转写成稿" }]
  });
  const afterAsr = await reader.open(VIDEO_URL);
  expect(afterAsr.clip.subtitleFetchState).toBe("ready");
  expect(afterAsr.clip.subtitleBody?.[0]?.content).toBe("转写成稿");
  expect(afterAsr.asrEligible).toBe(false);
});
