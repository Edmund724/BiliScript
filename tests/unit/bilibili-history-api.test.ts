import { describe, expect, it, vi } from "vitest";
import { BILI_LOGIN_REQUIRED_ERROR } from "@biliscript/core/bilibili/collections-api";
import { queryBiliWatchHistory } from "@biliscript/core/bilibili/history-api";

describe("queryBiliWatchHistory", () => {
  it("解析 archive 与 pgc 条目并过滤 live/article/cheese/失效条目", async () => {
    const requestedUrls: string[] = [];
    const transport = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      return {
        code: 0,
        message: "0",
        data: {
          cursor: {
            max: 9001,
            view_at: 1710000100,
            business: "archive",
            ps: 20
          },
          list: [
            {
              title: "TypeScript 架构实战",
              author_name: "硬核讲师",
              author_mid: 12345,
              duration: 620,
              cover: "https://i0.hdslb.com/video.jpg",
              progress: 145,
              view_at: 1710000900,
              history: {
                oid: 170001,
                bvid: "BV17x411w7KC",
                cid: 88001,
                part: "第一章",
                business: "archive"
              }
            },
            {
              title: "无 BV 仅有 av 的老视频",
              author_name: "复古作者",
              duration: 180,
              progress: -1,
              view_at: 1710000800,
              history: {
                oid: 223344,
                cid: 88002,
                business: "archive"
              }
            },
            {
              title: "葬送的芙莉莲",
              show_title: "第1话 冒险的终点",
              author_name: "哔哩哔哩番剧",
              duration: 1440,
              cover: "//i0.hdslb.com/episode.jpg",
              progress: 300,
              view_at: 1710000700,
              uri: "https://www.bilibili.com/bangumi/play/ep778899",
              history: {
                epid: 778899,
                bvid: "BV1xx411c7mD",
                cid: 88003,
                business: "pgc"
              }
            },
            {
              title: "经典纪录片",
              show_title: "第2集",
              uri: "https://www.bilibili.com/bangumi/play/ep665544?from=history",
              duration: 2400,
              view_at: 1710000600,
              history: {
                cid: 88004,
                business: "pgc"
              }
            },
            {
              title: "无 epid 但有 bvid 的影视条目",
              duration: 900,
              view_at: 1710000550,
              history: {
                bvid: "BV1oi4y1x7j3",
                business: "pgc"
              }
            },
            {
              title: "正在直播间",
              author_name: "主播",
              view_at: 1710000500,
              history: { oid: 999, business: "live" }
            },
            {
              title: "专栏文章",
              author_name: "专栏作者",
              view_at: 1710000400,
              history: { oid: 888, business: "article" }
            },
            {
              title: "文集",
              author_name: "专栏作者",
              view_at: 1710000350,
              history: { oid: 889, business: "article-list" }
            },
            {
              title: "付费课程",
              author_name: "讲师",
              view_at: 1710000300,
              history: { oid: 777, business: "cheese" }
            },
            {
              title: "已失效视频",
              author_name: "未知",
              view_at: 1710000200,
              history: { oid: 666, bvid: "BV1ab411c7mD", business: "archive" }
            },
            {
              title: "无标识的番剧",
              view_at: 1710000150,
              history: { business: "pgc" }
            }
          ]
        }
      };
    });

    const page = await queryBiliWatchHistory(transport, { pageSize: 50, business: "archive" });

    expect(requestedUrls).toHaveLength(1);
    const reqUrl = new URL(requestedUrls[0] ?? "https://api.bilibili.com/");
    expect(reqUrl.pathname).toBe("/x/web-interface/history/cursor");
    expect(reqUrl.searchParams.get("max")).toBe("0");
    expect(reqUrl.searchParams.get("view_at")).toBe("0");
    expect(reqUrl.searchParams.get("ps")).toBe("30");
    expect(reqUrl.searchParams.get("business")).toBe("archive");

    expect(page.hasMore).toBe(true);
    expect(page.cursor).toEqual({ max: 9001, viewAt: 1710000100, business: "archive" });
    expect(page.items).toEqual([
      {
        bvid: "BV17x411w7KC",
        aid: 170001,
        cid: 88001,
        business: "archive",
        title: "TypeScript 架构实战",
        author: "硬核讲师",
        authorMid: 12345,
        durationSec: 620,
        coverUrl: "https://i0.hdslb.com/video.jpg",
        progressSec: 145,
        viewAt: 1710000900,
        partTitle: "第一章",
        input: "https://www.bilibili.com/video/BV17x411w7KC"
      },
      {
        bvid: "av223344",
        aid: 223344,
        cid: 88002,
        business: "archive",
        title: "无 BV 仅有 av 的老视频",
        author: "复古作者",
        durationSec: 180,
        progressSec: 180,
        viewAt: 1710000800,
        input: "https://www.bilibili.com/video/av223344"
      },
      {
        bvid: "BV1xx411c7mD",
        epId: 778899,
        cid: 88003,
        business: "pgc",
        title: "葬送的芙莉莲 · 第1话 冒险的终点",
        author: "哔哩哔哩番剧",
        durationSec: 1440,
        coverUrl: "//i0.hdslb.com/episode.jpg",
        progressSec: 300,
        viewAt: 1710000700,
        input: "https://www.bilibili.com/bangumi/play/ep778899"
      },
      {
        bvid: "",
        epId: 665544,
        cid: 88004,
        business: "pgc",
        title: "经典纪录片 · 第2集",
        author: "",
        durationSec: 2400,
        viewAt: 1710000600,
        input: "https://www.bilibili.com/bangumi/play/ep665544"
      },
      {
        bvid: "BV1oi4y1x7j3",
        business: "pgc",
        title: "无 epid 但有 bvid 的影视条目",
        author: "",
        durationSec: 900,
        viewAt: 1710000550,
        input: "https://www.bilibili.com/video/BV1oi4y1x7j3"
      }
    ]);
  });

  it("当前页全部被过滤为非视频且存在有效游标时自动向后翻页最多再拉 2 次", async () => {
    let callCount = 0;
    const transport = vi.fn(async (url: string) => {
      callCount += 1;
      const parsed = new URL(url);
      if (callCount === 1) {
        expect(parsed.searchParams.get("max")).toBe("0");
        expect(parsed.searchParams.get("business")).toBeNull();
        return {
          code: 0,
          data: {
            cursor: { max: 500, view_at: 1710000500, business: "live" },
            list: [{ title: "直播1", history: { oid: 1, business: "live" } }]
          }
        };
      }
      if (callCount === 2) {
        expect(parsed.searchParams.get("max")).toBe("500");
        expect(parsed.searchParams.get("view_at")).toBe("1710000500");
        expect(parsed.searchParams.get("business")).toBe("live");
        return {
          code: 0,
          data: {
            cursor: { max: 400, view_at: 1710000400, business: "article" },
            list: [{ title: "专栏1", history: { oid: 2, business: "article" } }]
          }
        };
      }
      expect(parsed.searchParams.get("max")).toBe("400");
      expect(parsed.searchParams.get("business")).toBe("article");
      return {
        code: 0,
        data: {
          cursor: { max: 300, view_at: 1710000300, business: "archive" },
          list: [
            {
              title: "第三页视频",
              author_name: "作者A",
              duration: 120,
              view_at: 1710000300,
              history: { oid: 10, bvid: "BV17x411w7KC", business: "archive" }
            }
          ]
        }
      };
    });

    const page = await queryBiliWatchHistory(transport);
    expect(callCount).toBe(3);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.title).toBe("第三页视频");
    expect(page.cursor).toEqual({ max: 300, viewAt: 1710000300, business: "archive" });
    expect(page.hasMore).toBe(true);

    let emptyPagesCalls = 0;
    const allLiveTransport = vi.fn(async () => {
      emptyPagesCalls += 1;
      return {
        code: 0,
        data: {
          cursor: { max: 1000 - emptyPagesCalls * 10, view_at: 1710000000 - emptyPagesCalls, business: "live" },
          list: [{ title: `直播${emptyPagesCalls}`, history: { oid: emptyPagesCalls, business: "live" } }]
        }
      };
    });

    const emptyPage = await queryBiliWatchHistory(allLiveTransport);
    expect(emptyPagesCalls).toBe(3);
    expect(emptyPage.items).toEqual([]);
    expect(emptyPage.hasMore).toBe(true);
    expect(emptyPage.cursor).toEqual({ max: 970, viewAt: 1709999997, business: "live" });
  });

  it("响应 -101 抛出未登录错误，其他非 0 错误码抛出含 message 的中文错误", async () => {
    await expect(
      queryBiliWatchHistory(async () => ({ code: -101, message: "账号未登录" }))
    ).rejects.toThrow(BILI_LOGIN_REQUIRED_ERROR);

    await expect(
      queryBiliWatchHistory(async () => ({ code: -400, message: "请求参数错误" }))
    ).rejects.toThrow(/获取观看历史失败.*请求参数错误/);
  });

  it("按 keyword 对 title/author/partTitle/bvid 做不区分大小写筛选", async () => {
    const transport = async () => ({
      code: 0,
      data: {
        cursor: { max: 100, view_at: 1710000100, business: "archive" },
        list: [
          {
            title: "Rust 并发模型详解",
            author_name: "AliceDev",
            duration: 600,
            view_at: 1710000200,
            history: { oid: 1, bvid: "BV17x411w7KC", part: "Async Runtime", business: "archive" }
          },
          {
            title: "日常 Vlog",
            author_name: "Bob",
            duration: 300,
            view_at: 1710000100,
            history: { oid: 2, bvid: "BV1xx411c7mD", part: "早餐", business: "archive" }
          }
        ]
      }
    });

    const byTitle = await queryBiliWatchHistory(transport, { keyword: "rust" });
    expect(byTitle.items.map((item) => item.bvid)).toEqual(["BV17x411w7KC"]);

    const byAuthor = await queryBiliWatchHistory(transport, { keyword: "alicedev" });
    expect(byAuthor.items.map((item) => item.bvid)).toEqual(["BV17x411w7KC"]);

    const byPart = await queryBiliWatchHistory(transport, { keyword: "async runtime" });
    expect(byPart.items.map((item) => item.bvid)).toEqual(["BV17x411w7KC"]);

    const byBvid = await queryBiliWatchHistory(transport, { keyword: "bv1xx411c7md" });
    expect(byBvid.items.map((item) => item.bvid)).toEqual(["BV1xx411c7mD"]);
  });

  it("当远端列表为空或游标归零时判定 hasMore=false 且 cursor=null", async () => {
    const emptyListPage = await queryBiliWatchHistory(async () => ({
      code: 0,
      data: {
        cursor: { max: 123, view_at: 1710000000, business: "archive" },
        list: []
      }
    }));
    expect(emptyListPage).toEqual({ items: [], hasMore: false, cursor: null });

    const zeroCursorPage = await queryBiliWatchHistory(async () => ({
      code: 0,
      data: {
        cursor: { max: 0, view_at: 0, business: "" },
        list: [
          {
            title: "最后一条视频",
            author_name: "作者",
            duration: 90,
            view_at: 1710000000,
            history: { oid: 3, bvid: "BV17x411w7KC", business: "archive" }
          }
        ]
      }
    }));
    expect(zeroCursorPage.items).toHaveLength(1);
    expect(zeroCursorPage.hasMore).toBe(false);
    expect(zeroCursorPage.cursor).toBeNull();
  });
});
