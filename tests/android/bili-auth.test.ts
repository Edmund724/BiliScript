import { afterEach, expect, it, vi } from "vitest";
import type { CacheEntryMetadata } from "@biliscript/core/ports/storage";
import {
  createBiliAuthService,
  deriveWbiMixinKey,
  extractWbiKeySegment,
  md5Hex,
  signWbiUrl
} from "../../packages/mobile-core/src/core-worker/auth";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader } from "../../packages/mobile-core/src/core-worker/public-reader";
import { createStoragePort } from "../../packages/mobile-core/src/core-worker/storage";

afterEach(() => {
  vi.unstubAllGlobals();
});

interface MockRouteResult {
  status?: number;
  body: string;
}

function createWorkerHarness(handler: (url: string) => MockRouteResult) {
  const scopes = new Map<string, Map<string, string>>();
  const meta = new Map<string, CacheEntryMetadata>();
  const activeClips: string[] = [];
  const requestedUrls: string[] = [];
  const bodies = new Map<string, Uint8Array[]>();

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

  let nextId = 0;
  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpOpen", async (id: string, options: string) => {
    const parsed = JSON.parse(options);
    const url = String(parsed.url);
    requestedUrls.push(url);
    const result = handler(url);
    bodies.set(id, [new TextEncoder().encode(result.body)]);
    return JSON.stringify({ status: result.status ?? 200, url, headers: {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => bodies.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => {
    bodies.delete(id);
  });

  const http = createHttpPort();
  const storage = createStoragePort();
  return { http, storage, requestedUrls };
}

it("MD5 实现与 RFC 1321 标准向量及 UTF-8 中文一致", () => {
  expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
  expect(md5Hex("a")).toBe("0cc175b9c0f1b6a831c399e269772661");
  expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
  expect(md5Hex("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");
  expect(md5Hex("abcdefghijklmnopqrstuvwxyz")).toBe("c3fcd3d76192e4007dfb496cca67e13b");
  expect(md5Hex("你好世界")).toBe("65396ee4aad0b4f17aacd1c6112ee364");
});

it("WBI mixinKey 与 w_rid/wts 签名符合 B 站官方规范并过滤非法字符", () => {
  const imgUrl = "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png";
  const subUrl = "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png";
  const imgKey = extractWbiKeySegment(imgUrl);
  const subKey = extractWbiKeySegment(subUrl);
  expect(imgKey).toBe("7cd084941338484aae1ad9425b84077c");
  expect(subKey).toBe("4932caff0ff746eab6f01bf08b70ac45");

  const mixinKey = deriveWbiMixinKey(imgKey, subKey);
  expect(mixinKey).toBe("ea1db124af3c7062474693fa704f4ff8");

  const signed = signWbiUrl(
    "https://api.bilibili.com/x/player/wbi/v2?cid=101&aid=42&note=hello!'()*world",
    { mixinKey },
    1702204169000
  );
  const parsed = new URL(signed);
  expect(parsed.searchParams.get("wts")).toBe("1702204169");
  expect(parsed.searchParams.get("note")).toBe("helloworld");
  expect(parsed.searchParams.get("dm_img_str")).toBe("bm8gd2ViZ2");
  expect(parsed.searchParams.get("dm_cover_img_str")).toBe("bm8gd2ViZ2wgZXh0ZW5zaW");
  expect(parsed.searchParams.get("dm_img_list")).toBe("[]");
  const expectedQuery =
    "aid=42&cid=101&dm_cover_img_str=bm8gd2ViZ2wgZXh0ZW5zaW&dm_img_list=%5B%5D&dm_img_str=bm8gd2ViZ2&note=helloworld&wts=1702204169";
  expect(parsed.searchParams.get("w_rid")).toBe(md5Hex(expectedQuery + mixinKey));

  const customSigned = signWbiUrl(
    "https://api.bilibili.com/x/player/wbi/v2?aid=42&dm_img_str=custom_img&dm_img_list=%5B1%5D",
    { mixinKey },
    1702204169000
  );
  const customParsed = new URL(customSigned);
  expect(customParsed.searchParams.get("dm_img_str")).toBe("custom_img");
  expect(customParsed.searchParams.get("dm_cover_img_str")).toBe("bm8gd2ViZ2wgZXh0ZW5zaW");
  expect(customParsed.searchParams.get("dm_img_list")).toBe("[1]");
});

it("public-reader 在获取 /x/player/wbi/v2 字幕时自动附加 WBI 签名并拉取 ai-zh 字幕", async () => {
  const { http, storage, requestedUrls } = createWorkerHarness(url => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/nav") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            isLogin: true,
            mid: 10086,
            uname: "测试读者",
            face: "https://i0.hdslb.com/bfs/face/member.jpg",
            wbi_img: {
              img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
              sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
            }
          }
        })
      };
    }
    if (parsed.pathname === "/x/web-interface/view") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            aid: 42,
            bvid: "BV1mAam6tEL8",
            title: "登录态 AI 字幕测试",
            owner: { name: "作者" },
            desc: "",
            pages: [{ page: 1, part: "P1", cid: 101, duration: 120 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/tag/archive/tags") {
      return { body: JSON.stringify({ code: 0, data: [] }) };
    }
    if (parsed.pathname === "/x/player/wbi/v2") {
      const hasSig = Boolean(parsed.searchParams.get("w_rid") && parsed.searchParams.get("wts"));
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            login_mid: 10086,
            subtitle: {
              subtitles: hasSig
                ? [
                    {
                      id_str: "99",
                      lan: "ai-zh",
                      lan_doc: "中文（自动生成）",
                      subtitle_url: "//aisubtitle.hdslb.com/ai-zh.json"
                    }
                  ]
                : []
            }
          }
        })
      };
    }
    if (parsed.hostname === "aisubtitle.hdslb.com" && parsed.pathname === "/ai-zh.json") {
      return {
        body: JSON.stringify({
          body: [{ from: 0, to: 4, content: "登录态解锁的 AI 字幕" }]
        })
      };
    }
    return { status: 404, body: "{}" };
  });

  const auth = createBiliAuthService(http, () => 1702204169000);
  const reader = createPublicReader(http, storage, url => auth.signUrl(url));
  const result = await reader.open("BV1mAam6tEL8");

  const wbiRequest = requestedUrls.find(u => u.includes("/x/player/wbi/v2"));
  expect(wbiRequest).toBeDefined();
  const wbiParsed = new URL(wbiRequest ?? "https://api.bilibili.com/");
  expect(wbiParsed.searchParams.get("wts")).toBe("1702204169");
  expect(wbiParsed.searchParams.get("w_rid")).toMatch(/^[0-9a-f]{32}$/);
  expect(wbiParsed.searchParams.get("dm_img_str")).toBe("bm8gd2ViZ2");
  expect(wbiParsed.searchParams.get("dm_cover_img_str")).toBe("bm8gd2ViZ2wgZXh0ZW5zaW");
  expect(wbiParsed.searchParams.get("dm_img_list")).toBe("[]");
  expect(result.clip.subtitleFetchState).toBe("ready");
  expect(result.clip.selectedSubtitleLang).toBe("ai-zh");
  expect(result.clip.subtitleBody?.[0]?.content).toBe("登录态解锁的AI字幕");
});

it("nav 获取 WBI 密钥失败时 public-reader 平滑降级继续请求无签名接口", async () => {
  const { http, storage, requestedUrls } = createWorkerHarness(url => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/nav") {
      return { status: 404, body: "{}" };
    }
    if (parsed.pathname === "/x/web-interface/view") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            aid: 42,
            bvid: "BV1mAam6tEL8",
            title: "降级测试",
            owner: { name: "作者" },
            desc: "",
            pages: [{ page: 1, part: "P1", cid: 101, duration: 60 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/tag/archive/tags") {
      return { body: JSON.stringify({ code: 0, data: [] }) };
    }
    if (parsed.pathname === "/x/player/wbi/v2") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                {
                  id_str: "11",
                  lan: "zh-CN",
                  lan_doc: "中文",
                  subtitle_url: "//aisubtitle.hdslb.com/zh.json"
                }
              ]
            }
          }
        })
      };
    }
    if (parsed.hostname === "aisubtitle.hdslb.com") {
      return { body: JSON.stringify({ body: [{ from: 0, to: 10, content: "公开字幕" }] }) };
    }
    return { status: 404, body: "{}" };
  });

  const auth = createBiliAuthService(http);
  const reader = createPublicReader(http, storage, url => auth.signUrl(url));
  const result = await reader.open("BV1mAam6tEL8");

  const wbiRequest = requestedUrls.find(u => u.includes("/x/player/wbi/v2"));
  expect(wbiRequest).toBeDefined();
  expect(new URL(wbiRequest ?? "https://api.bilibili.com/").searchParams.get("w_rid")).toBeNull();
  expect(result.clip.subtitleFetchState).toBe("ready");
  expect(result.clip.subtitleBody?.[0]?.content).toBe("公开字幕");
});

it("probeAccount 返回身份并在匿名态仍缓存 WBI 密钥，collections.query 支持稍后再看、收藏夹与订阅合集分页筛选", async () => {
  let loggedIn = false;
  const { http } = createWorkerHarness(url => {
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/nav") {
      return {
        body: JSON.stringify(
          loggedIn
            ? {
                code: 0,
                data: {
                  isLogin: true,
                  mid: 42001,
                  uname: "伴读读者",
                  face: "https://i0.hdslb.com/bfs/face/avatar.png",
                  wbi_img: {
                    img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                    sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
                  }
                }
              }
            : {
                code: -101,
                data: {
                  isLogin: false,
                  wbi_img: {
                    img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                    sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
                  }
                }
              }
        )
      };
    }
    if (parsed.pathname === "/x/v2/history/toview/web") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            list: [
              { bvid: "BV1aA1111111", aid: 1, title: "Kotlin 协程深入", pic: "//i0.hdslb.com/later.jpg", owner: { name: "UP甲" }, duration: 615, state: 0 },
              { bvid: "BV1bB2222222", aid: 2, title: "摄影布光基础", owner: { name: "UP乙" }, duration: 420, state: 0 },
              { bvid: "BV1cC3333333", aid: 3, title: "Kotlin Compose 布局", owner: { name: "UP丙" }, duration: 300, state: 0 }
            ]
          }
        })
      };
    }
    if (parsed.pathname === "/x/v3/fav/folder/created/list-all") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            list: [{ id: 1001, title: "技术精读", media_count: 12, attr: 0 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/v3/fav/folder/collected/list") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            count: 1,
            has_more: false,
            list: [{ id: 2002, title: "系统设计合集", media_count: 8, attr: 0, type: 21, upper: { name: "架构师" } }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/v3/fav/resource/list") {
      const pn = Number(parsed.searchParams.get("pn") ?? "1");
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            info: { id: 1001, title: "技术精读", media_count: 2 },
            has_more: pn === 1,
            medias:
              pn === 1
                ? [{ id: 11, bvid: "BV1dD4444444", title: "收藏夹第一页", upper: { name: "UP丁" }, duration: 180, attr: 0 }]
                : [{ id: 12, bvid: "BV1eE5555555", title: "收藏夹第二页", upper: { name: "UP戊" }, duration: 240, attr: 0 }]
          }
        })
      };
    }
    if (parsed.pathname === "/x/space/fav/season/list") {
      return {
        body: JSON.stringify({
          code: 0,
          data: {
            info: { id: 2002, title: "系统设计合集", media_count: 1 },
            has_more: false,
            medias: [
              { id: 21, bvid: "BV1fF6666666", title: "分布式一致性的边界", upper: { name: "架构师" }, duration: 900, attr: 0 }
            ]
          }
        })
      };
    }
    return { status: 404, body: "{}" };
  });

  const auth = createBiliAuthService(http);

  expect(await auth.probeAccount()).toEqual({ isLogin: false });
  const anonKeys = await auth.fetchWbiKeys();
  expect(anonKeys?.mixinKey).toBe("ea1db124af3c7062474693fa704f4ff8");
  await expect(auth.queryPersonalLibrary({ source: "watchlater" })).rejects.toThrow("当前未登录 B 站");

  loggedIn = true;
  expect(await auth.probeAccount()).toEqual({
    isLogin: true,
    mid: 42001,
    uname: "伴读读者",
    face: "https://i0.hdslb.com/bfs/face/avatar.png"
  });

  const watchlater = await auth.queryPersonalLibrary({
    source: "watchlater",
    keyword: "kotlin",
    page: 1,
    pageSize: 1
  });
  expect(watchlater.totalCount).toBe(2);
  expect(watchlater.items[0]?.coverUrl).toBe("//i0.hdslb.com/later.jpg");
  expect(watchlater.hasMore).toBe(true);
  expect(watchlater.items.map(item => item.bvid)).toEqual(["BV1aA1111111"]);

  const folders = await auth.queryPersonalLibrary({ source: "folders" });
  expect(folders.folders?.map(f => ({ id: f.id, kind: f.kind }))).toEqual([
    { id: "1001", kind: "created_folder" },
    { id: "2002", kind: "collected_season" }
  ]);

  const folderPage1 = await auth.queryPersonalLibrary({
    source: "folder",
    folder: "https://space.bilibili.com/favlist?fid=1001&ftype=create",
    page: 1,
    pageSize: 1
  });
  expect(folderPage1.hasMore).toBe(true);
  expect(folderPage1.items[0]?.bvid).toBe("BV1dD4444444");

  const seasonItems = await auth.queryPersonalLibrary({
    source: "folder",
    folder: "https://space.bilibili.com/favlist?season_id=2002",
    keyword: "分布式"
  });
  expect(seasonItems.items.map(item => item.bvid)).toEqual(["BV1fF6666666"]);
});

it("目录预览只请求对应首页，按原顺序展示前三个有效的不同视频", async () => {
  const { http, requestedUrls } = createWorkerHarness(() => ({
    body: JSON.stringify({
      code: 0,
      data: {
        has_more: true,
        medias: [
          { bvid: "BV1aA1111111", title: "已失效视频" },
          { bvid: "BV1bB2222222", title: "乙", cover: "//i0.hdslb.com/b.jpg" },
          { bvid: "BV1bB2222222", title: "重复" },
          { bvid: "BV1cC3333333", title: "丙" },
          { bvid: "BV1dD4444444", title: "丁" },
          { bvid: "BV1eE5555555", title: "戊" }
        ]
      }
    })
  }));
  const auth = createBiliAuthService(http);
  const folder = await auth.queryFolderPreview("102", "collected_folder");
  const season = await auth.queryFolderPreview("203", "collected_season");
  expect(folder.items.map(item => item.title)).toEqual(["乙", "丙", "丁"]);
  expect(season.items[0]?.coverUrl).toBe("//i0.hdslb.com/b.jpg");
  expect(requestedUrls).toEqual([
    expect.stringContaining("/fav/resource/list?media_id=102&pn=1"),
    expect.stringContaining("/fav/season/list?season_id=203&pn=1")
  ]);
});
