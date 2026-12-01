import { describe, expect, it, vi } from "vitest";
import {
  fetchHotCommentsWithLedger,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  fetchVideoMeta,
  isBiliUrl,
  resolveVideoPageFromMeta
} from "../../extension/bilibili/gateway.js";
import { resolveBiliSubtitleAccessBlocker } from "../../extension/bilibili/video-api.js";
import { clipState } from "../../extension/core/state.js";
import { formatLocalDate } from "../../extension/shared/utils.js";
import type { HotComment } from "../../extension/bilibili/bili-api-shared.js";

function fakeTransport(routes: [match: string, handler: unknown][]) {
  const calls: string[] = [];
  const transport = vi.fn(async (url: string) => {
    calls.push(url);
    const route = routes.find(([match]) => url.includes(match));
    if (!route) {
      throw new Error(`unexpected url: ${url}`);
    }
    const handler = route[1];
    return typeof handler === "function" ? (handler as (u: string) => unknown)(url) : handler;
  });
  return Object.assign(transport, { calls });
}

const wbiMatch = "x/player/wbi/v2";
const v2Match = "x/player/v2";

function subtitlePayload(subtitles: unknown[], viewPoints: unknown[] = []) {
  return { code: 0, data: { subtitle: { subtitles }, view_points: viewPoints } };
}

function track(id: number | string, url: string) {
  return { id, lan: "zh-CN", lan_doc: "中文", subtitle_url: url };
}

const viewPoints = [
  { content: "开场", from: 0, to: 30 },
  { content: "正题", from: 30, to: 60 }
];

const withAid = { bvid: "BV1abcDEFghi", cid: "42", aid: "123" };
const noAid = { bvid: "BV1abcDEFghi", cid: "42" };

describe("fetchSubtitleBundle：主备源回退三形态", () => {
  it("形态1 主来源成功且有字幕：直接返回主来源轨道与章节，不请求次来源", async () => {
    const transport = fakeTransport([
      [wbiMatch, subtitlePayload([track(9, "//i0.hdslb.com/bfs/a.json")], viewPoints)]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.calls[0]).toContain(wbiMatch);
    expect(result.tracks).toEqual([
      { id: "9", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://i0.hdslb.com/bfs/a.json", source: "player-wbi-v2", origin: "bilibili" }
    ]);
    expect(result.chapters).toEqual([
      { title: "开场", from: 0, to: 30, source: "player-view-points" },
      { title: "正题", from: 30, to: 60, source: "player-view-points" }
    ]);
  });

  it("形态2 主来源成功但无字幕：直接判定无字幕（tracks 空），不跨源兜底", async () => {
    const transport = fakeTransport([
      [wbiMatch, subtitlePayload([], viewPoints)],
      [v2Match, subtitlePayload([track(8, "//i0.hdslb.com/bfs/b.json")])]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.calls[0]).toContain(wbiMatch);
    expect(result.tracks).toEqual([]);
    expect(result.chapters).toEqual([
      { title: "开场", from: 0, to: 30, source: "player-view-points" },
      { title: "正题", from: 30, to: 60, source: "player-view-points" }
    ]);
  });

  it("形态3 主来源请求失败：落次来源（player-v2），轨道 source 标记为次来源", async () => {
    const transport = fakeTransport([
      [wbiMatch, () => Promise.reject(new Error("HTTP 412"))],
      [v2Match, subtitlePayload([track(8, "//i0.hdslb.com/bfs/b.json")], viewPoints)]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.calls[0]).toContain(wbiMatch);
    expect(transport.calls[1]).toContain(v2Match);
    expect(result.tracks).toEqual([
      { id: "8", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://i0.hdslb.com/bfs/b.json", source: "player-v2", origin: "bilibili" }
    ]);
    expect(result.chapters.map((c) => c.title)).toEqual(["开场", "正题"]);
  });

  it("形态3 变体：主来源返回业务错误码（code!=0）同样触发次来源兜底", async () => {
    const transport = fakeTransport([
      [wbiMatch, { code: -404, message: "啥都木有" }],
      [v2Match, subtitlePayload([track(8, "//i0.hdslb.com/bfs/b.json")])]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].source).toBe("player-v2");
  });

  it("主败落次但次来源也无字幕：返回空轨道与次来源章节", async () => {
    const transport = fakeTransport([
      [wbiMatch, () => Promise.reject(new Error("HTTP 412"))],
      [v2Match, subtitlePayload([], viewPoints)]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(2);
    expect(result.tracks).toEqual([]);
    expect(result.chapters.map((c) => c.title)).toEqual(["开场", "正题"]);
  });

  it("主败且无次来源（无 aid 时仅 player-v2 一个请求）：原样上抛主来源错误", async () => {
    const transport = fakeTransport([
      [v2Match, () => Promise.reject(new Error("HTTP 502"))]
    ]);

    await expect(fetchSubtitleBundle(transport, noAid)).rejects.toThrow("HTTP 502");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("主败且次来源也失败：上抛次来源错误", async () => {
    const transport = fakeTransport([
      [wbiMatch, () => Promise.reject(new Error("primary down"))],
      [v2Match, () => Promise.reject(new Error("secondary down"))]
    ]);

    await expect(fetchSubtitleBundle(transport, withAid)).rejects.toThrow("secondary down");
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("主来源有字幕但 subtitleUrl 全空（withUrl 过滤后为空）：按无字幕处理且不跨源", async () => {
    const transport = fakeTransport([
      [wbiMatch, subtitlePayload([track(9, "")], [])],
      [v2Match, subtitlePayload([track(8, "//i0.hdslb.com/bfs/b.json")])]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(result.tracks).toEqual([]);
  });

  it("充电专属且未充电（is_upower_exclusive=true, is_upower_play=false）：返回 upowerBlocked=true", async () => {
    const transport = fakeTransport([
      [
        wbiMatch,
        {
          code: 0,
          data: {
            is_upower_exclusive: true,
            is_upower_play: false,
            subtitle: { subtitles: [] },
            view_points: []
          }
        }
      ]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(result.tracks).toEqual([]);
    expect(result.upowerBlocked).toBe(true);
  });

  it("未登录判定：login_mid=0 或 need_login_subtitle=true 时返回 loginRequired=true；已登录则缺省", async () => {
    const anonymousTransport = fakeTransport([
      [
        wbiMatch,
        {
          code: 0,
          data: {
            login_mid: 0,
            need_login_subtitle: false,
            subtitle: { subtitles: [] },
            view_points: []
          }
        }
      ]
    ]);
    const anonymousResult = await fetchSubtitleBundle(anonymousTransport, withAid);
    expect(anonymousResult.loginRequired).toBe(true);

    const needLoginTransport = fakeTransport([
      [
        wbiMatch,
        {
          code: 0,
          data: {
            login_mid: 12345,
            need_login_subtitle: true,
            subtitle: { subtitles: [] },
            view_points: []
          }
        }
      ]
    ]);
    const needLoginResult = await fetchSubtitleBundle(needLoginTransport, withAid);
    expect(needLoginResult.loginRequired).toBe(true);

    const loggedInTransport = fakeTransport([
      [
        wbiMatch,
        {
          code: 0,
          data: {
            login_mid: 12345,
            need_login_subtitle: false,
            subtitle: { subtitles: [] },
            view_points: []
          }
        }
      ]
    ]);
    const loggedInResult = await fetchSubtitleBundle(loggedInTransport, withAid);
    expect(loggedInResult.loginRequired).toBeUndefined();
  });
});

describe("fetchVideoMeta：字段映射", () => {
  it("code=0：并行拉取主信息与投稿标签，映射 aid/标题/作者/描述/cid/duration/pages/tags", async () => {
    const transport = fakeTransport([
      [
        "x/web-interface/view",
        {
          code: 0,
          data: {
            aid: 999,
            title: "  测试标题  ",
            owner: { name: "UP主" },
            desc: "视频简介",
            pubdate: 1767225600,
            cid: 777,
            duration: 321,
            pages: [
              { cid: 111, page: 1, part: "第一P  ", duration: 100 },
              { cid: 222, page: 2, part: "第二P", duration: 221 }
            ]
          }
        }
      ],
      [
        "x/tag/archive/tags",
        {
          code: 0,
          data: [
            { tag_id: 1, tag_name: "  TypeScript  " },
            { tag_id: 2, tag_name: "typescript" },
            { tag_id: 3, tag_name: "前端\n  工程化" },
            { tag_id: 4, tag_name: "   " },
            { tag_id: 5, tag_name: "Vitest" }
          ]
        }
      ]
    ]);

    const meta = await fetchVideoMeta(transport, "BV1abcDEFghi");

    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.calls[0]).toBe("https://api.bilibili.com/x/web-interface/view?bvid=BV1abcDEFghi");
    expect(transport.calls[1]).toBe("https://api.bilibili.com/x/tag/archive/tags?bvid=BV1abcDEFghi");
    expect(meta.aid).toBe("999");
    expect(meta.title).toBe("  测试标题  ");
    expect(meta.author).toBe("UP主");
    expect(meta.description).toBe("视频简介");
    expect(meta.defaultCid).toBe("777");
    expect(meta.defaultDuration).toBe(321);
    expect(meta.uploadDate).toBe(formatLocalDate(1767225600 * 1000));
    expect(meta.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.pages).toEqual([
      { cid: "111", page: 1, part: "第一P", duration: 100 },
      { cid: "222", page: 2, part: "第二P", duration: 221 }
    ]);
    expect(meta.tags).toEqual(["TypeScript", "前端 工程化", "Vitest"]);
    expect(meta.tagsStatus).toBe("present");
  });

  it("投稿标签：真正并行发起、空标签与超 15 个截断语义准确", async () => {
    let resolveView!: (value: unknown) => void;
    let resolveTags!: (value: unknown) => void;
    const parallelCalls: string[] = [];
    const parallelTransport = vi.fn((url: string) => {
      parallelCalls.push(url);
      if (url.includes("x/web-interface/view")) {
        return new Promise((resolve) => {
          resolveView = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveTags = resolve;
      });
    });

    const pendingMeta = fetchVideoMeta(parallelTransport, "BV1parallel");
    expect(parallelCalls).toEqual([
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1parallel",
      "https://api.bilibili.com/x/tag/archive/tags?bvid=BV1parallel"
    ]);
    resolveView({ code: 0, data: { aid: 10, title: "并行测试" } });
    resolveTags({
      code: 0,
      data: [
        { tag_name: "   " },
        ...Array.from({ length: 18 }, (_, index) => ({ tag_name: ` 标签 ${index + 1} ` })),
        { tag_name: "标签 1" }
      ]
    });
    const truncatedMeta = await pendingMeta;
    expect(truncatedMeta.tagsStatus).toBe("present");
    expect(truncatedMeta.tags).toHaveLength(15);
    expect(truncatedMeta.tags[0]).toBe("标签 1");
    expect(truncatedMeta.tags[14]).toBe("标签 15");

    const emptyArrayTransport = fakeTransport([
      ["x/web-interface/view", { code: 0, data: { aid: 11 } }],
      ["x/tag/archive/tags", { code: 0, data: [{ tag_name: "  " }] }]
    ]);
    const emptyArrayMeta = await fetchVideoMeta(emptyArrayTransport, "BV1empty1");
    expect(emptyArrayMeta.tags).toEqual([]);
    expect(emptyArrayMeta.tagsStatus).toBe("empty");

    const nullDataTransport = fakeTransport([
      ["x/web-interface/view", { code: 0, data: { aid: 12 } }],
      ["x/tag/archive/tags", { code: 0, data: null }]
    ]);
    const nullDataMeta = await fetchVideoMeta(nullDataTransport, "BV1empty2");
    expect(nullDataMeta.tags).toEqual([]);
    expect(nullDataMeta.tagsStatus).toBe("empty");
  });

  it("投稿标签接口风控/异常/独立短超时时降级为 fetch_failed，不阻塞主信息返回", async () => {
    const riskTransport = fakeTransport([
      ["x/web-interface/view", { code: 0, data: { aid: 21, title: "主信息正常" } }],
      ["x/tag/archive/tags", { code: -412, message: "风控拦截" }]
    ]);
    const riskMeta = await fetchVideoMeta(riskTransport, "BV1risk");
    expect(riskMeta.title).toBe("主信息正常");
    expect(riskMeta.tags).toEqual([]);
    expect(riskMeta.tagsStatus).toBe("fetch_failed");

    const throwTransport = fakeTransport([
      ["x/web-interface/view", { code: 0, data: { aid: 22, title: "网络异常兜底" } }],
      ["x/tag/archive/tags", () => Promise.reject(new Error("network down"))]
    ]);
    const throwMeta = await fetchVideoMeta(throwTransport, "BV1throw");
    expect(throwMeta.title).toBe("网络异常兜底");
    expect(throwMeta.tags).toEqual([]);
    expect(throwMeta.tagsStatus).toBe("fetch_failed");

    vi.useFakeTimers();
    try {
      const slowTransport = vi.fn((url: string) => {
        if (url.includes("x/web-interface/view")) {
          return Promise.resolve({ code: 0, data: { aid: 23, title: "超时兜底" } });
        }
        return new Promise(() => {});
      });
      const pending = fetchVideoMeta(slowTransport, "BV1slow", { tagsTimeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(50);
      const timedOutMeta = await pending;
      expect(timedOutMeta.title).toBe("超时兜底");
      expect(timedOutMeta.tags).toEqual([]);
      expect(timedOutMeta.tagsStatus).toBe("fetch_failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pubdate 缺失/为 0：uploadDate 落空串", async () => {
    const transport = fakeTransport([["x/web-interface/view", { code: 0, data: { aid: 1 } }]]);

    const meta = await fetchVideoMeta(transport, "BV1x");

    expect(meta.uploadDate).toBe("");
    expect(meta.defaultCid).toBe("");
    expect(meta.pages).toEqual([]);
    expect(meta.upowerBlocked).toBeUndefined();
  });

  it("充电专属判定：is_upower_exclusive=true 且 is_upower_play=false 时 upowerBlocked=true；已充电则缺省", async () => {
    const blockedTransport = fakeTransport([
      [
        "x/web-interface/view",
        { code: 0, data: { aid: 1, is_upower_exclusive: true, is_upower_play: false } }
      ]
    ]);
    const blockedMeta = await fetchVideoMeta(blockedTransport, "BV1x");
    expect(blockedMeta.upowerBlocked).toBe(true);

    const paidTransport = fakeTransport([
      [
        "x/web-interface/view",
        { code: 0, data: { aid: 1, is_upower_exclusive: true, is_upower_play: true } }
      ]
    ]);
    const paidMeta = await fetchVideoMeta(paidTransport, "BV1x");
    expect(paidMeta.upowerBlocked).toBeUndefined();
  });

  it("code!=0：抛出接口 message，message 缺失时回落「无法获取视频信息」", async () => {
    const transport = fakeTransport([["x/web-interface/view", { code: -404, message: "稿件不可见" }]]);
    await expect(fetchVideoMeta(transport, "BV1x")).rejects.toThrow("稿件不可见");

    const silentTransport = fakeTransport([["x/web-interface/view", { code: -400 }]]);
    await expect(fetchVideoMeta(silentTransport, "BV1x")).rejects.toThrow("无法获取视频信息");
  });
});

describe("isBiliUrl 边界", () => {
  it("B 站 API 域与 hdslb 子域为 true", () => {
    expect(isBiliUrl("https://api.bilibili.com/x/player/v2?bvid=BV1x")).toBe(true);
    expect(isBiliUrl("https://i0.hdslb.com/bfs/subtitle/a.json")).toBe(true);
  });

  it("非字符串与空输入为 false（不抛错）", () => {
    expect(isBiliUrl(null)).toBe(false);
    expect(isBiliUrl(undefined)).toBe(false);
    expect(isBiliUrl(123)).toBe(false);
    expect(isBiliUrl({})).toBe(false);
    expect(isBiliUrl("")).toBe(false);
  });

  it("带端口的 B 站域仍按 hostname 判定为 true（端口不参与 hostname）", () => {
    expect(isBiliUrl("https://api.bilibili.com:8080/x/player/v2")).toBe(true);
    expect(isBiliUrl("https://i0.hdslb.com:443/bfs/a.json")).toBe(true);
  });

  it("伪装域与非法串为 false", () => {
    expect(isBiliUrl("https://evil.com/api.bilibili.com/x")).toBe(false);
    expect(isBiliUrl("https://api.bilibili.com.evil.com/x")).toBe(false);
    expect(isBiliUrl("https://bilibili.com/x")).toBe(false);
    expect(isBiliUrl("not a url")).toBe(false);
    expect(isBiliUrl("//i0.hdslb.com/a.json")).toBe(false);
  });
});

describe("fetchHotCommentsWithLedger：热评编排单源", () => {
  function makeDeps({
    aid = 100,
    comments = [],
    fetchError = null
  }: { aid?: number; comments?: HotComment[]; fetchError?: Error | null } = {}) {
    const ledger = { setHotComments: vi.fn() };
    const deps = {
      clipState: ledger,
      getCurrentAid: vi.fn(() => aid),
      fetchHotComments: vi.fn(async () => {
        if (fetchError) throw fetchError;
        return comments;
      })
    };
    return { ledger, deps };
  }

  it("有 aid：fetchHotComments(20) 拉取 + 落账 comments + 返回 {comments, status}（无 note）", async () => {
    const comments = [{ uname: "u", like: 0, message: "m" }];
    const { ledger, deps } = makeDeps({ comments });

    const outcome = await fetchHotCommentsWithLedger(deps);

    expect(deps.fetchHotComments).toHaveBeenCalledWith(20);
    expect(ledger.setHotComments).toHaveBeenCalledWith(comments);
    expect(outcome).toEqual({ comments, status: "present" });
  });

  it("有 aid 且无评论：落账清空 + 返回 status=empty（无 note）", async () => {
    const { ledger, deps } = makeDeps({ comments: [] });

    const outcome = await fetchHotCommentsWithLedger(deps);

    expect(ledger.setHotComments).toHaveBeenCalledWith([]);
    expect(outcome).toEqual({ comments: [], status: "empty" });
  });

  it("无 aid：不拉取，落账清空 + 空列表 + status=fetch_failed + note「无法获取视频 aid」", async () => {
    const { ledger, deps } = makeDeps({ aid: 0 });

    const outcome = await fetchHotCommentsWithLedger(deps);

    expect(deps.fetchHotComments).not.toHaveBeenCalled();
    expect(ledger.setHotComments).toHaveBeenCalledWith([]);
    expect(outcome).toEqual({ comments: [], status: "fetch_failed", note: "无法获取视频 aid" });
  });

  it("拉取失败：落账清空 + 空列表 + status=fetch_failed + note 带错误 message（不抛错）", async () => {
    const { ledger, deps } = makeDeps({ fetchError: new Error("网络错误") });

    const outcome = await fetchHotCommentsWithLedger(deps);

    expect(ledger.setHotComments).toHaveBeenCalledWith([]);
    expect(outcome.comments).toEqual([]);
    expect(outcome.status).toBe("fetch_failed");
    expect(outcome.note).toContain("网络错误");
  });

  it("缺省 deps：落账接线到 core/state 的 clipState", async () => {
    const spy = vi.spyOn(clipState, "setHotComments").mockImplementation(() => {});
    const statusSpy = vi.spyOn(clipState, "setHotCommentsStatus").mockImplementation(() => {});
    try {
      const comments = [{ uname: "u", like: 0, message: "m" }];
      const outcome = await fetchHotCommentsWithLedger({
        getCurrentAid: () => 100,
        fetchHotComments: async () => comments
      });
      expect(spy).toHaveBeenCalledWith(comments);
      expect(statusSpy).toHaveBeenCalledWith("present");
      expect(outcome).toEqual({ comments, status: "present" });
    } finally {
      spy.mockRestore();
      statusSpy.mockRestore();
    }
  });
});

describe("fetchSubtitleBodyJson 与 resolveVideoPageFromMeta 单源辅助函数", () => {
  it("fetchSubtitleBodyJson 提取 body 数组，非数组或缺失回落空数组", async () => {
    const okTransport = vi.fn(async () => ({ body: [{ from: 0, to: 2, content: "hi" }] }));
    await expect(fetchSubtitleBodyJson(okTransport, "https://i0.hdslb.com/sub.json")).resolves.toEqual([
      { from: 0, to: 2, content: "hi" }
    ]);

    const badTransport = vi.fn(async () => ({ body: "invalid" }));
    await expect(fetchSubtitleBodyJson(badTransport, "https://i0.hdslb.com/sub.json")).resolves.toEqual([]);
  });

  it("resolveVideoPageFromMeta 支持 cid 匹配、page === pageIndex 与 pages[pageIndex - 1] 回退", () => {
    const meta = {
      defaultCid: "100",
      defaultDuration: 60,
      pages: [
        { cid: "200", page: 2, part: "乱序第二P", duration: 120 },
        { cid: "100", page: 1, part: "乱序第一P", duration: 90 }
      ]
    };

    expect(resolveVideoPageFromMeta(meta, { cid: "200", pageIndex: 1 })).toMatchObject({
      cid: "200",
      pageIndex: 2,
      pageTitle: "乱序第二P",
      duration: 120,
      pageCount: 2
    });

    expect(resolveVideoPageFromMeta(meta, { pageIndex: 1 })).toMatchObject({
      cid: "100",
      pageIndex: 1,
      pageTitle: "乱序第一P",
      duration: 90
    });

    const sparseMeta = {
      defaultCid: "100",
      defaultDuration: 60,
      pages: [
        { cid: "100", page: 1, part: "P1", duration: 80 },
        { cid: "300", page: 3, part: "位置2", duration: 150 }
      ]
    };
    expect(resolveVideoPageFromMeta(sparseMeta, { pageIndex: 2 })).toMatchObject({
      cid: "300",
      pageIndex: 3,
      pageTitle: "位置2",
      duration: 150
    });

    expect(resolveVideoPageFromMeta({ defaultCid: "999", defaultDuration: 45, pages: [] }, { pageIndex: 2 })).toMatchObject({
      page: null,
      cid: "999",
      pageIndex: 2,
      pageTitle: "",
      duration: 45,
      pageCount: 0
    });
  });

  it("resolveBiliSubtitleAccessBlocker 按优先级裁定 upower-exclusive > bili-login-required > null", () => {
    expect(resolveBiliSubtitleAccessBlocker({ upowerBlocked: true }, { loginRequired: true })).toBe("upower-exclusive");
    expect(resolveBiliSubtitleAccessBlocker({}, { upowerBlocked: true, loginRequired: true })).toBe("upower-exclusive");
    expect(resolveBiliSubtitleAccessBlocker({ upowerBlocked: true }, {})).toBe("upower-exclusive");
    expect(resolveBiliSubtitleAccessBlocker({}, { loginRequired: true })).toBe("bili-login-required");
    expect(resolveBiliSubtitleAccessBlocker({}, {})).toBeNull();
    expect(resolveBiliSubtitleAccessBlocker(null, undefined)).toBeNull();
  });
});
