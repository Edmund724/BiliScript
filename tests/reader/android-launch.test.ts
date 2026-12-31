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
  const { assets, cache, readings } = installWorkerStorage();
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

  const reopen = () => createPublicReader(createHttpPort());
  return { assets, cache, readings, reader: reopen(), reopen };
}

function publicVideo() {
  let mode: "online" | "offline" | "forbidden" | "removed" | "exclusive" | "login" | "changed" | "member" | "tracks-failed" = "online";
  const env = createLaunchEnv((url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/view") {
      if (mode === "offline") throw new Error("测试网络断开");
      if (mode === "forbidden") return { status: 403, body: "{}" };
      if (mode === "removed") return { body: JSON.stringify({ code: -404, message: "稿件不存在" }) };
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            aid: 10,
            is_upower_exclusive: mode === "exclusive",
            bvid: VIDEO_ID,
            title: "原生伴读示例",
            pic: "https://i0.hdslb.com/bfs/archive/cover.jpg?sign=fixture-only#image",
            owner: { name: "作者" },
            pages: [
              { page: 1, cid: mode === "changed" ? 303 : 101, part: "上集", duration: 60 },
              { page: 2, cid: 202, part: "下集", duration: 60 }
            ]
          }
        })
      };
    }
    if (parsed.pathname === "/x/tag/archive/tags") {
      return { body: JSON.stringify({ code: 0, data: [] }) };
    }
    if (parsed.pathname.startsWith("/x/player/")) {
      if (mode === "changed" || mode === "tracks-failed") throw new Error("轨道暂时不可用");
      if (mode === "login") {
        return { body: JSON.stringify({ code: 0, data: { need_login_subtitle: true, subtitle: { subtitles: [] } } }) };
      }
      if (mode === "exclusive") return { body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }) };
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            login_mid: mode === "member" ? 233 : 0,
            subtitle: {
              subtitles: [
                { id_str: "11", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/zh?sign=fixture-only" }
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
  return { ...env, setMode(next: typeof mode) { mode = next; } };
}

it("打开视频只返回站点快照，不建立第二份历史或读取本地书架标记", async () => {
  const { reader, assets, cache } = publicVideo();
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

it("重建阅读器离线恢复已读分 P 和字幕，禁止自动转写，不保存字幕和封面签名", async () => {
  const env = publicVideo();
  const opened = await env.reader.open(VIDEO_URL);
  expect([...env.readings.values()].join("")).not.toContain("fixture-only");
  expect(opened.clip.coverUrl).toBe("https://i0.hdslb.com/bfs/archive/cover.jpg");
  expect(opened.clip.subtitleBody).toMatchObject([{ content: "第一句字幕" }]);
  env.setMode("offline");
  const reader = env.reopen();
  const restored = await reader.open(VIDEO_ID);
  expect(restored).toMatchObject({
    offline: true, asrEligible: false, clipKey: opened.clipKey, pages: opened.pages,
    clip: { title: "原生伴读示例", selectedSubtitleId: "11", subtitleBody: opened.clip.subtitleBody }
  });
  expect((await reader.loadSubtitles(restored.clipKey, "11")).body).toEqual(opened.clip.subtitleBody);
  await expect(reader.open(VIDEO_URL + "?p=2")).rejects.toThrow("测试网络断开");
  await expect(reader.open("BV17x411w7KC")).rejects.toThrow("测试网络断开");
});

it.each([["forbidden", "HTTP 403"], ["removed", "稿件不存在"]] as const)("站点明确拒绝访问时清除离线快照（%s）", async (mode, message) => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  expect(env.readings.size).toBe(1);
  env.setMode(mode);
  await expect(env.reader.open(VIDEO_URL)).rejects.toThrow(message);
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
  expect(env.readings.size).toBe(0);
});

it("另一个阅读器撤销访问后，已打开的离线阅读器不能继续切轨读取缓存", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  env.setMode("offline");
  const offline = env.reopen();
  const opened = await offline.open(VIDEO_URL);
  env.setMode("forbidden");
  await expect(env.reader.open(VIDEO_URL)).rejects.toThrow("HTTP 403");
  await expect(offline.loadSubtitles(opened.clipKey, "11")).rejects.toThrow("请联网后重新打开");
});

it("已读视频变为充电专属后不能恢复原离线快照", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  expect(env.readings.size).toBe(1);
  env.setMode("exclusive");
  expect((await env.reader.open(VIDEO_URL)).clip.noSubtitleReason).toBe("upower-exclusive");
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
  expect(env.readings.size).toBe(0);
});

it("站点要求登录且匿名字幕请求失败时清除旧快照", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  expect(env.readings.size).toBe(1);
  env.setMode("login");
  expect((await env.reader.open(VIDEO_URL)).clip.noSubtitleReason).toBe("bili-login-required");
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
  expect(env.readings.size).toBe(0);
});

it("登录获得的字幕不会在退出后恢复为匿名离线内容", async () => {
  const env = publicVideo();
  env.setMode("member");
  expect((await env.reader.open(VIDEO_URL)).clip.subtitleBody).toMatchObject([{ content: "第一句字幕" }]);
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
  expect(env.readings.size).toBe(0);
});

it("存在登录会话时不从匿名离线目录打开视频", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  env.setMode("offline");
  vi.stubGlobal("__httpHasBiliSession", () => true);
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
});

it("站点拒绝访问整稿时撤销同一 BV 的其他分 P 离线目录", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  await env.reader.open(VIDEO_URL + "?p=2");
  expect(env.readings.size).toBe(2);
  env.setMode("forbidden");
  await expect(env.reader.open(VIDEO_URL)).rejects.toThrow("HTTP 403");
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL + "?p=2")).rejects.toThrow("测试网络断开");
});

it("分享公开视频可以读取字幕，但不建立离线目录", async () => {
  const env = publicVideo();
  const shared = await env.reader.readForShare(VIDEO_URL);
  expect(shared.clip.subtitleBody).toMatchObject([{ content: "第一句字幕" }]);
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
});

it("分享时发现充电专属，撤销先前打开的匿名目录", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  env.setMode("exclusive");
  await env.reader.readForShare(VIDEO_URL);
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
});

it("同一分 P 的 cid 未变且轨道请求暂时失败时保留可恢复的离线目录", async () => {
  const env = publicVideo();
  const opened = await env.reader.open(VIDEO_URL);
  env.setMode("tracks-failed");
  expect((await env.reader.open(VIDEO_URL)).clip.subtitleFetchState).toBe("error");
  env.setMode("offline");
  expect(await env.reopen().open(VIDEO_URL)).toMatchObject({
    offline: true, clipKey: opened.clipKey, clip: { subtitleBody: opened.clip.subtitleBody }
  });
});

it("分 P 对应的 cid 改变且新轨道请求失败时不再恢复原片段", async () => {
  const env = publicVideo();
  await env.reader.open(VIDEO_URL);
  env.setMode("changed");
  expect((await env.reader.open(VIDEO_URL)).clip.subtitleFetchState).toBe("error");
  env.setMode("offline");
  await expect(env.reopen().open(VIDEO_URL)).rejects.toThrow("测试网络断开");
});

function previewCourse() {
  return createLaunchEnv(url => {
    if (new URL(url).pathname === "/pugv/view/web/season") {
      return { body: JSON.stringify({ code: 0, data: {
        season_id: 9527, title: "试看", user_status: { payed: 0 },
        episodes: [{ id: 88002, aid: 77002, cid: 99002, title: "第 2 讲", duration: 1800, status: 2 }]
      } }) };
    }
    return { body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }) };
  });
}

it("课堂试看不能建立公开稿件的离线快照", async () => {
  const { reader, readings } = previewCourse();
  const preview = await reader.open("https://www.bilibili.com/cheese/play/ep88002");
  expect(preview.clip.noSubtitleReason).toBe("bili-preview-only");
  expect(preview.asrEligible).toBe(false);
  expect(readings.size).toBe(0);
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
