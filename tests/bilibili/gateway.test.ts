import { describe, expect, it, vi } from "vitest";
import {
  fetchBiliTargetMeta,
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  fetchVideoMeta,
  fetchVideoMetaByAid,
  formatBiliSubtitleAccessBlockerMessage,
  resolveBiliTargetUnit,
  resolveCurrentHotCommentTarget,
  resolveVideoPageFromMeta
} from "../../apps/extension/src/bilibili/gateway.js";
import { buildSubtitleInfoRequests } from "@biliscript/core/bilibili/bili-api-shared";
import { inspectBiliSubtitles } from "@biliscript/core/bilibili/subtitle-inspection";
import {
  normalizeBiliCoverUrl,
  resolveBiliSubtitleAccessBlocker
} from "@biliscript/core/bilibili/video-api";
import { clipState } from "@biliscript/reader/state/page-state";
import { formatLocalDate } from "@biliscript/core/shared/utils";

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
const dmMatch = "x/v2/dm/view";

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

it.each([
  { name: "两次都返回空列表", data: subtitlePayload([]).data, anonymous: subtitlePayload([]), failed: false, eligible: true },
  { name: "播放器轨道缺少地址", data: subtitlePayload([{ id_str: "1" }]).data, anonymous: subtitlePayload([]), failed: false, eligible: false },
  { name: "匿名字幕接口失败", data: subtitlePayload([]).data, anonymous: { code: -1 }, failed: true, eligible: false },
  { name: "匿名结果缺少字幕列表", data: subtitlePayload([]).data, anonymous: { code: 0, data: {} }, failed: false, eligible: false }
])("未登录时按两次字幕响应判断转写资格：$name", async ({ data, anonymous, failed, eligible }) => {
  const transport = fakeTransport([[wbiMatch, { code: 0, data: { ...data, login_mid: 0 } }], [dmMatch, anonymous]]);
  const result = await inspectBiliSubtitles({ subtitleBundleParams: withAid, isPreview: false, meta: {} }, transport);
  expect(result).toMatchObject({ failed, asrEligible: eligible });
});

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

    const retries: unknown[] = [];
    const result = await fetchSubtitleBundle(transport, withAid, error => retries.push(error));

    expect(retries).toEqual([expect.objectContaining({ message: "HTTP 412" })]);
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
            login_mid: 0,
            subtitle: { subtitles: [] },
            view_points: []
          }
        }
      ]
    ]);

    const result = await fetchSubtitleBundle(transport, withAid);

    expect(result.tracks).toEqual([]);
    expect(result.upowerBlocked).toBe(true);
    expect(transport.calls).toHaveLength(1);
  });

  it("备用播放器返回未登录空轨，匿名接口失败时保留章节和登录提示", async () => {
    const player = subtitlePayload([], viewPoints);
    const transport = fakeTransport([
      [wbiMatch, { code: -400 }],
      [v2Match, { code: 0, data: { ...player.data, login_mid: "0" } }],
      [dmMatch, () => Promise.reject(new Error("HTTP 503"))]
    ]);
    const bundle = await fetchSubtitleBundle(transport, withAid);
    expect(transport.calls.map(url => new URL(url).pathname)).toEqual([
      "/x/player/wbi/v2", "/x/player/v2", "/x/v2/dm/view"
    ]);
    expect(bundle.tracks).toEqual([]);
    expect(bundle.loginRequired).toBe(true);
    expect(bundle.chapters.map(chapter => chapter.title)).toEqual(["开场", "正题"]);
  });

  it("稿件元信息标记充电受限或指定剧集时，播放器未登录空轨也不补抓", async () => {
    const transport = fakeTransport([
      ["/x/web-interface/view", { code: 0, data: {
        ...withAid, is_upower_exclusive: true, is_upower_play: false
      } }],
      ["/x/tag/archive/tags", { code: 0, data: [] }],
      [wbiMatch, { code: 0, data: { login_mid: 0, subtitle: { subtitles: [] } } }]
    ]);
    const unit = await fetchBiliTargetUnit(transport, { kind: "ugc", bvid: withAid.bvid });
    const bundle = await fetchSubtitleBundle(transport, unit.subtitleBundleParams);
    expect(resolveBiliSubtitleAccessBlocker(unit.meta, bundle)).toBe("upower-exclusive");
    await fetchSubtitleBundle(transport, { ...withAid, epId: "9" });
    expect(transport.calls.filter(url => url.includes(dmMatch))).toEqual([]);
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
      ],
      [dmMatch, { code: 0, data: {} }]
    ]);
    const anonymousResult = await fetchSubtitleBundle(anonymousTransport, withAid);
    expect(anonymousResult.loginRequired).toBe(true);
    expect(anonymousTransport.calls[1]).toContain(dmMatch);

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
    expect(needLoginTransport.calls).toHaveLength(1);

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
      const onCancel = vi.fn();
      const slowTransport = (url: string, options?: { signal?: AbortSignal }) => {
        if (url.includes("x/web-interface/view")) {
          return Promise.resolve({ code: 0, data: { aid: 23, title: "超时兜底" } });
        }
        options?.signal?.addEventListener("abort", onCancel, { once: true });
        return new Promise(() => {});
      };
      const pending = fetchVideoMeta(slowTransport, "BV1slow", { tagsTimeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(50);
      const timedOutMeta = await pending;
      expect(onCancel).toHaveBeenCalledOnce();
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

describe("resolveBiliTargetUnit / fetchBiliTargetUnit / formatBiliSubtitleAccessBlockerMessage：单源目标单元解析", () => {
  it("ugc-av 消解为权威 BV（绝不产出 av~），并生成规范 subtitleBundleParams", async () => {
    const transport = fakeTransport([
      [
        "/x/web-interface/view?aid=170001",
        {
          code: 0,
          data: {
            aid: 170001,
            bvid: "BV17x411w7KC",
            title: "av 权威解析测试",
            owner: { name: "UP", mid: 99 },
            desc: "",
            pubdate: 1700000000,
            cid: 279786,
            duration: 180,
            pages: [{ cid: 279786, page: 1, part: "P1", duration: 180 }]
          }
        }
      ],
      ["/x/tag/archive/tags?aid=170001", { code: 0, data: [] }]
    ]);

    const unit = await fetchBiliTargetUnit(transport, { kind: "ugc-av", aid: "170001" });
    expect(unit.contentKind).toBe("ugc");
    expect(unit.storageBvid).toBe("BV17x411w7KC");
    expect(unit.realBvid).toBe("BV17x411w7KC");
    expect(unit.cid).toBe("279786");
    expect(unit.aid).toBe("170001");
    expect(unit.isPreview).toBe(false);
    expect(unit.subtitleBundleParams).toEqual({
      bvid: "BV17x411w7KC",
      cid: "279786",
      aid: "170001"
    });
  });

  it("bangumi/cheese 推导 pgc~/cheese~ 存储键、isPreview 与无 BV 时的 subtitleBundleParams", () => {
    const bangumiUnit = resolveBiliTargetUnit(
      { kind: "bangumi", targetType: "ss", id: "28228738" },
      {
        aid: "50002",
        bvid: "BV1pgc000002",
        storageBvid: "pgc~30002",
        contentKind: "bangumi",
        epId: "30002",
        seasonId: "28228738",
        title: "番剧 · 第2话",
        author: "官方",
        description: "",
        uploadDate: "",
        defaultCid: "60002",
        defaultDuration: 1440,
        pages: [
          { cid: "60001", page: 1, part: "第1话", duration: 1440, epId: "30001", aid: "50001" },
          {
            cid: "60002",
            page: 2,
            part: "第2话",
            duration: 1440,
            epId: "30002",
            aid: "50002",
            bvid: "BV1pgc000002",
            isPreview: true
          }
        ],
        tags: [],
        tagsStatus: "unsupported"
      }
    );
    expect(bangumiUnit.storageBvid).toBe("pgc~30002");
    expect(bangumiUnit.realBvid).toBe("BV1pgc000002");
    expect(bangumiUnit.epId).toBe("30002");
    expect(bangumiUnit.seasonId).toBe("28228738");
    expect(bangumiUnit.isPreview).toBe(true);
    expect(bangumiUnit.subtitleBundleParams).toEqual({
      bvid: "BV1pgc000002",
      cid: "60002",
      aid: "50002",
      epId: "30002"
    });

    const cheeseUnit = resolveBiliTargetUnit(
      { kind: "cheese", targetType: "ep", id: "88002" },
      {
        aid: "77002",
        bvid: "",
        storageBvid: "cheese~88002",
        contentKind: "cheese",
        epId: "88002",
        seasonId: "9527",
        isPreview: true,
        title: "课程 · 第2讲",
        author: "讲师",
        description: "",
        uploadDate: "",
        defaultCid: "99002",
        defaultDuration: 600,
        pages: [{ cid: "99002", page: 2, part: "第2讲", duration: 600, epId: "88002", aid: "77002", isPreview: true }],
        tags: [],
        tagsStatus: "unsupported"
      }
    );
    expect(cheeseUnit.storageBvid).toBe("cheese~88002");
    expect(cheeseUnit.realBvid).toBe("");
    expect(cheeseUnit.isPreview).toBe(true);
    expect(cheeseUnit.subtitleBundleParams).toEqual({
      cid: "99002",
      aid: "77002",
      epId: "88002"
    });
  });

  it("fetchBiliTargetUnit 缺失 cid 或 ugc-av 无法解析权威 BV 时显式报错", async () => {
    const noCidTransport = fakeTransport([
      [
        "/x/web-interface/view?bvid=BV1nocid0000",
        {
          code: 0,
          data: { aid: 1, bvid: "BV1nocid0000", title: "无 cid", owner: { name: "UP" }, pages: [] }
        }
      ],
      ["/x/tag/archive/tags?bvid=BV1nocid0000", { code: 0, data: [] }]
    ]);
    await expect(
      fetchBiliTargetUnit(noCidTransport, { kind: "ugc", bvid: "BV1nocid0000" })
    ).rejects.toThrow(/cid/);

    const noBvTransport = fakeTransport([
      [
        "/x/web-interface/view?aid=123",
        {
          code: 0,
          data: { aid: 123, bvid: "", cid: 999, title: "无 BV", owner: { name: "UP" }, pages: [{ cid: 999, page: 1, part: "P1", duration: 60 }] }
        }
      ],
      ["/x/tag/archive/tags?aid=123", { code: 0, data: [] }]
    ]);
    await expect(
      fetchBiliTargetUnit(noBvTransport, { kind: "ugc-av", aid: "123" })
    ).rejects.toThrow(/BV/);
  });

  it("formatBiliSubtitleAccessBlockerMessage 统一两类阻断错误文案", () => {
    expect(formatBiliSubtitleAccessBlockerMessage("bili-login-required", "原视频")).toBe(
      "未登录 B 站，无法获取原视频字幕，请先在浏览器登录 B 站后重试"
    );
    expect(formatBiliSubtitleAccessBlockerMessage("upower-exclusive", "原视频")).toBe(
      "原视频为充电专属视频，无法获取完整字幕"
    );
    expect(formatBiliSubtitleAccessBlockerMessage("bili-login-required")).toContain("该视频");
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

describe("fetchBiliTargetMeta：PGC / PUGV / aid 元数据归一", () => {
  it("aid 入口：请求 /x/web-interface/view?aid= 并消解出真实 bvid，绝不引入 av~", async () => {
    const transport = fakeTransport([
      [
        "x/web-interface/view?aid=170001",
        {
          code: 0,
          data: {
            aid: 170001,
            bvid: "BV17x411w7KC",
            title: "老稿件标题",
            owner: { name: "老UP" },
            desc: "简介",
            pubdate: 1767225600,
            cid: 279786,
            duration: 180,
            pages: [{ cid: 279786, page: 1, part: "P1", duration: 180 }]
          }
        }
      ],
      [
        "x/tag/archive/tags?aid=170001",
        {
          code: 0,
          data: [{ tag_name: "怀旧" }]
        }
      ]
    ]);

    const meta = await fetchVideoMetaByAid(transport, "170001");
    expect(meta.aid).toBe("170001");
    expect(meta.bvid).toBe("BV17x411w7KC");
    expect(meta.storageBvid).toBe("BV17x411w7KC");
    expect(meta.contentKind).toBe("ugc");
    expect(meta.defaultCid).toBe("279786");
    expect(meta.tags).toEqual(["怀旧"]);
    expect(meta.tagsStatus).toBe("present");

    const viaUnified = await fetchBiliTargetMeta(transport, { kind: "ugc-av", aid: "170001" });
    expect(viaUnified.storageBvid).toBe("BV17x411w7KC");
  });

  it("番剧 PGC：解包 result，合并主列表与 section[].episodes，跳过归档标签接口", async () => {
    const bangumiPayload = {
      code: 0,
      result: {
        season_id: 28228738,
        season_title: "某科学的超电磁炮",
        evaluate: "学园都市的故事",
        up_info: { uname: "哔哩哔哩番剧" },
        publish: { pub_time: "2024-05-01 12:00:00" },
        user_status: {
          vip: 1,
          progress: { last_ep_id: 30002 }
        },
        episodes: [
          {
            id: 30001,
            aid: 50001,
            bvid: "BV1pgc000001",
            cid: 60001,
            title: "1",
            long_title: "电击使",
            duration: 1440000
          },
          {
            id: 30002,
            aid: 50002,
            bvid: "BV1pgc000002",
            cid: 60002,
            title: "2",
            long_title: "在炎热的太阳下工作",
            duration: 1450000
          }
        ],
        section: [
          {
            id: 99,
            title: "PV 与花絮",
            episodes: [
              {
                id: 30099,
                aid: 50099,
                bvid: "",
                cid: 60099,
                title: "正式PV",
                long_title: "",
                duration: 90000
              }
            ]
          }
        ]
      }
    };

    const transport = fakeTransport([["pgc/view/web/season", bangumiPayload]]);

    const pvMeta = await fetchBiliTargetMeta(transport, {
      kind: "bangumi",
      targetType: "ep",
      id: "30099"
    });
    expect(transport.calls).toEqual(["https://api.bilibili.com/pgc/view/web/season?ep_id=30099"]);
    expect(pvMeta.contentKind).toBe("bangumi");
    expect(pvMeta.epId).toBe("30099");
    expect(pvMeta.seasonId).toBe("28228738");
    expect(pvMeta.storageBvid).toBe("pgc~30099");
    expect(pvMeta.bvid).toBe("");
    expect(pvMeta.aid).toBe("50099");
    expect(pvMeta.defaultCid).toBe("60099");
    expect(pvMeta.defaultDuration).toBe(90);
    expect(pvMeta.title).toBe("某科学的超电磁炮 · 正式PV");
    expect(pvMeta.tags).toEqual([]);
    expect(pvMeta.tagsStatus).toBe("unsupported");
    expect(pvMeta.pages).toHaveLength(3);
    expect(pvMeta.pages[2]).toMatchObject({
      epId: "30099",
      cid: "60099",
      aid: "50099",
      sectionTitle: "PV 与花絮"
    });

    const ssByProgress = await fetchBiliTargetMeta(transport, {
      kind: "bangumi",
      targetType: "ss",
      id: "28228738"
    });
    expect(ssByProgress.epId).toBe("30002");
    expect(ssByProgress.storageBvid).toBe("pgc~30002");
    expect(ssByProgress.bvid).toBe("BV1pgc000002");
    expect(ssByProgress.title).toBe("某科学的超电磁炮 · 第2话 在炎热的太阳下工作");

    const ssByActiveHint = await fetchBiliTargetMeta(
      transport,
      { kind: "bangumi", targetType: "ss", id: "28228738" },
      { activeEpId: "30001" }
    );
    expect(ssByActiveHint.epId).toBe("30001");
    expect(ssByActiveHint.storageBvid).toBe("pgc~30001");
    expect(ssByActiveHint.defaultDuration).toBe(1440);
  });

  it("课堂 PUGV：解包 data，无 bvid，识别试看标记，绝不请求普通稿件详情与归档标签接口", async () => {
    const cheesePayload = {
      code: 0,
      data: {
        season_id: 9527,
        title: "TypeScript 工程实践课",
        subtitle: "系统掌握类型体操与架构",
        up_info: { uname: "架构讲师" },
        user_status: {
          payed: 0,
          user_progress: { last_ep_id: 88002 }
        },
        episodes: [
          { id: 88001, aid: 77001, cid: 99001, title: "第1讲 环境搭建", duration: 600, status: 1 },
          { id: 88002, aid: 77002, cid: 99002, title: "第2讲 类型系统精要", duration: 1800, status: 2 }
        ]
      }
    };

    const transport = fakeTransport([["pugv/view/web/season", cheesePayload]]);

    const previewMeta = await fetchBiliTargetMeta(transport, {
      kind: "cheese",
      targetType: "ep",
      id: "88002"
    });
    expect(transport.calls).toEqual(["https://api.bilibili.com/pugv/view/web/season?ep_id=88002"]);
    expect(previewMeta.contentKind).toBe("cheese");
    expect(previewMeta.epId).toBe("88002");
    expect(previewMeta.seasonId).toBe("9527");
    expect(previewMeta.storageBvid).toBe("cheese~88002");
    expect(previewMeta.bvid).toBe("");
    expect(previewMeta.aid).toBe("77002");
    expect(previewMeta.defaultCid).toBe("99002");
    expect(previewMeta.defaultDuration).toBe(1800);
    expect(previewMeta.isPreview).toBe(true);
    expect(previewMeta.title).toBe("TypeScript 工程实践课 · 第2讲 类型系统精要");
    expect(previewMeta.tags).toEqual([]);
    expect(previewMeta.tagsStatus).toBe("unsupported");

    const freeMeta = await fetchBiliTargetMeta(transport, {
      kind: "cheese",
      targetType: "ep",
      id: "88001"
    });
    expect(freeMeta.isPreview).toBeUndefined();

    const ssMeta = await fetchBiliTargetMeta(transport, {
      kind: "cheese",
      targetType: "ss",
      id: "9527"
    });
    expect(ssMeta.epId).toBe("88002");
    expect(ssMeta.storageBvid).toBe("cheese~88002");
  });
});

describe("免 bvid 字幕请求与热评路由契约", () => {
  it("bvid 为空或为 pgc~/cheese~ 存储键时：过滤 bvid= 参数，仅用 aid+cid+ep_id 拉取字幕", async () => {
    const cheeseRequests = buildSubtitleInfoRequests({
      bvid: "cheese~88002",
      cid: "99002",
      aid: "77002",
      epId: "88002"
    });
    expect(cheeseRequests[0]?.url).toBe(
      "https://api.bilibili.com/x/player/wbi/v2?aid=77002&cid=99002&ep_id=88002"
    );
    expect(cheeseRequests[1]?.url).toBe(
      "https://api.bilibili.com/x/player/v2?cid=99002&aid=77002&ep_id=88002"
    );

    const transport = fakeTransport([
      [wbiMatch, subtitlePayload([track(10, "//i0.hdslb.com/bfs/cheese-zh.json")])]
    ]);
    const bundle = await fetchSubtitleBundle(transport, {
      bvid: "",
      cid: "99002",
      aid: "77002",
      epId: "88002"
    });
    expect(transport.calls[0]).toBe(
      "https://api.bilibili.com/x/player/wbi/v2?aid=77002&cid=99002&ep_id=88002"
    );
    expect(bundle.tracks).toHaveLength(1);
  });

  it("resolveCurrentHotCommentTarget：课堂走 epId + type=33，番剧与普通稿件走 aid + type=1", () => {
    clipState.setContentKind("cheese");
    clipState.setAid("77002");
    clipState.setEpId("88002");
    clipState.setBvid("cheese~88002");
    expect(resolveCurrentHotCommentTarget()).toEqual({ oid: 88002, replyType: 33 });

    clipState.setContentKind("bangumi");
    clipState.setAid("50001");
    clipState.setEpId("30001");
    clipState.setBvid("pgc~30001");
    expect(resolveCurrentHotCommentTarget()).toEqual({ oid: 50001, replyType: 1 });

    clipState.setContentKind("ugc");
    clipState.setAid("170001");
    clipState.setEpId("");
    clipState.setBvid("BV17x411w7KC");
    expect(resolveCurrentHotCommentTarget()).toEqual({ oid: 170001, replyType: 1 });
  });

  it("视频封面 coverUrl：规范化 https 与白名单校验，兼容 UGC 与番剧/课程封面", async () => {
    expect(normalizeBiliCoverUrl("http://i0.hdslb.com/bfs/archive/a.jpg")).toBe(
      "https://i0.hdslb.com/bfs/archive/a.jpg"
    );
    expect(normalizeBiliCoverUrl("//i1.hdslb.com/bfs/archive/b.png")).toBe(
      "https://i1.hdslb.com/bfs/archive/b.png"
    );
    expect(normalizeBiliCoverUrl("https://evil.example.com/a.jpg")).toBe("");
    expect(normalizeBiliCoverUrl("https://i0.hdslb.com:8443/a.jpg")).toBe("");

    const ugcTransport = fakeTransport([
      [
        "x/web-interface/view",
        {
          code: 0,
          data: {
            aid: 101,
            bvid: "BV1cover0001",
            title: "封面稿件",
            pic: "http://i0.hdslb.com/bfs/archive/ugc.jpg",
            owner: { name: "UP" }
          }
        }
      ],
      ["x/tag/archive/tags", { code: 0, data: [] }]
    ]);
    const ugcMeta = await fetchVideoMeta(ugcTransport, "BV1cover0001");
    expect(ugcMeta.coverUrl).toBe("https://i0.hdslb.com/bfs/archive/ugc.jpg");

    const seasonTransport = fakeTransport([
      [
        "pgc/view/web/season",
        {
          code: 0,
          result: {
            season_id: 200,
            season_title: "测试番剧",
            cover: "//i0.hdslb.com/bfs/bangumi/season.jpg",
            episodes: [
              { id: 301, aid: 1, cid: 2, title: "1", cover: "http://i1.hdslb.com/bfs/bangumi/ep1.jpg" },
              { id: 302, aid: 3, cid: 4, title: "2", cover: "https://untrusted.test/x.jpg" }
            ]
          }
        }
      ]
    ]);
    const epCoverMeta = await fetchBiliTargetMeta(seasonTransport, {
      kind: "bangumi",
      targetType: "ep",
      id: "301"
    });
    expect(epCoverMeta.coverUrl).toBe("https://i1.hdslb.com/bfs/bangumi/ep1.jpg");

    const seasonFallbackMeta = await fetchBiliTargetMeta(seasonTransport, {
      kind: "bangumi",
      targetType: "ep",
      id: "302"
    });
    expect(seasonFallbackMeta.coverUrl).toBe("https://i0.hdslb.com/bfs/bangumi/season.jpg");
  });
});
