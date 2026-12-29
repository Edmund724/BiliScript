import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fetchHotCommentsJson, fetchHotCommentsResultJson } from "../../apps/extension/src/bilibili/gateway.js";

const REAL_MAIN = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/bilibili/bv1q9he6seyx-reply-main.json"), "utf8")
);
const REAL_SUB = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/bilibili/bv1q9he6seyx-reply-reply.json"), "utf8")
);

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

const pinnedRoot = {
  rpid: 315310607649,
  member: { uname: "硅谷101" },
  like: 520,
  content: { message: "00:00 开场\n05:12 正题\n10:00 深入" }
};
const plainRoot = {
  rpid: 222,
  member: { uname: "观众乙" },
  like: 7,
  content: { message: "讲得真好，没有任何目录" }
};

function mainPayload() {
  return {
    code: 0,
    data: {
      replies: [plainRoot],
      top: { upper: pinnedRoot },
      top_replies: [pinnedRoot],
      upper: { mid: 1001 }
    }
  };
}

function subReplyPayload() {
  return {
    code: 0,
    data: {
      replies: [
        {
          rpid: 9001,
          member: { uname: "硅谷101" },
          like: 10,
          content: { message: "25:00 核心原则\n30:00 尾声" }
        }
      ]
    }
  };
}

const mainMatch = "x/v2/reply/main";
const subMatch = "x/v2/reply/reply";

describe("fetchHotCommentsJson：楼中楼续篇补抓", () => {
  it("正文含时间戳行的顶层评论：补抓其楼中楼，续篇正文挂到 subMessages", async () => {
    const transport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);

    const comments = await fetchHotCommentsJson(transport, 123, 20);

    expect(comments[0]).toEqual({
      uname: "硅谷101",
      like: 520,
      message: "00:00 开场\n05:12 正题\n10:00 深入",
      subMessages: ["25:00 核心原则\n30:00 尾声"],
      subReplies: [{ uname: "硅谷101", message: "25:00 核心原则\n30:00 尾声" }],
      pinned: true
    });
  });

  it("只对含时间戳行的顶层评论发楼中楼请求：普通评论零请求", async () => {
    const transport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);

    await fetchHotCommentsJson(transport, 123, 20);

    const subCalls = transport.calls.filter((url) => url.includes(subMatch));
    expect(subCalls).toHaveLength(1);
    expect(subCalls[0]).toContain("root=315310607649");
    expect(subCalls[0]).toContain("oid=123");
    expect(subCalls[0]).toContain("type=1");
  });

  it("无时间戳行的评论区：一个楼中楼请求都不发", async () => {
    const transport = fakeTransport([
      [
        mainMatch,
        { code: 0, data: { replies: [plainRoot], top: null, top_replies: [], upper: { mid: 1001 } } }
      ],
      [subMatch, subReplyPayload()]
    ]);

    const comments = await fetchHotCommentsJson(transport, 123, 20);

    expect(transport.calls.filter((url) => url.includes(subMatch))).toHaveLength(0);
    expect(comments[0].subMessages).toBeUndefined();
  });

  it("楼中楼拉取失败：顶层评论照常返回，只是没有续篇（不抛错）", async () => {
    const transport = fakeTransport([
      [mainMatch, mainPayload()],
      [
        subMatch,
        () => {
          throw new Error("接口挂了");
        }
      ]
    ]);

    const comments = await fetchHotCommentsJson(transport, 123, 20);

    expect(comments[0]).toEqual({
      uname: "硅谷101",
      like: 520,
      message: "00:00 开场\n05:12 正题\n10:00 深入",
      pinned: true
    });
    expect(comments).toHaveLength(2);
  });

  it("Agent 模式按点赞数补抓高赞楼中楼，不要求正文含时间戳", async () => {
    const transport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);

    await fetchHotCommentsJson(transport, 123, 20, { includeHighLikedReplies: true });

    const roots = transport.calls
      .filter((url) => url.includes(subMatch))
      .map((url) => new URL(url).searchParams.get("root"));
    expect(roots).toEqual(["315310607649", "222"]);
  });

  it("多条楼中楼：全部续篇正文按序收进 subMessages", async () => {
    const transport = fakeTransport([
      [mainMatch, mainPayload()],
      [
        subMatch,
        {
          code: 0,
          data: {
            replies: [
              { rpid: 9001, member: { uname: "硅谷101" }, like: 10, content: { message: "25:00 核心原则" } },
              { rpid: 9002, member: { uname: "硅谷101" }, like: 4, content: { message: "30:00 尾声" } }
            ]
          }
        }
      ]
    ]);

    const comments = await fetchHotCommentsJson(transport, 123, 20);

    expect(comments[0].subMessages).toEqual(["25:00 核心原则", "30:00 尾声"]);
  });
});

describe("fetchHotCommentsJson：真 payload 形状（fixture 回放）", () => {
  const AID = REAL_MAIN._provenance.video.aid;
  const PINNED_MESSAGE = REAL_MAIN.data.top_replies[0].content.message;
  const SUB_MESSAGE = REAL_SUB.data.replies[0].content.message;

  it("纳入最新评论后，置顶内联的目录续篇仍能用于分章", async () => {
    const transport = fakeTransport([[mainMatch, REAL_MAIN], [subMatch, REAL_SUB]]);
    const comments = await fetchHotCommentsJson(transport, AID, 20, { includeHighLikedReplies: true });
    expect(comments[0]?.subMessages).toContain(SUB_MESSAGE);
  });

  it("置顶目录在 data.top.upper：容器 data.top 不当评论，正文全文 + 楼中楼续篇照挂", async () => {
    const transport = fakeTransport([
      [mainMatch, REAL_MAIN],
      [subMatch, REAL_SUB]
    ]);

    const comments = await fetchHotCommentsJson(transport, AID, 20);

    expect(comments[0]).toMatchObject({ uname: "ChHsich", like: 3, message: PINNED_MESSAGE });
    expect(comments[0].message.length).toBe(906);
    expect(comments[0].subMessages).toEqual([SUB_MESSAGE]);
    expect(comments).toHaveLength(4);
    expect(transport.calls.filter((url) => url.includes(subMatch))).toHaveLength(1);
  });

  it("top_replies 消失：仍从 data.top.upper 取到置顶目录（不再整段丢）", async () => {
    const withoutTopReplies = {
      ...REAL_MAIN,
      data: { ...REAL_MAIN.data, top_replies: [] }
    };
    const transport = fakeTransport([
      [mainMatch, withoutTopReplies],
      [subMatch, REAL_SUB]
    ]);

    const comments = await fetchHotCommentsJson(transport, AID, 20);

    expect(comments[0].message).toBe(PINNED_MESSAGE);
    expect(comments[0].subMessages).toEqual([SUB_MESSAGE]);
  });
});

describe("fetchHotCommentsJson：拉不到必须出声，不静默折成空评论区", () => {
  it("-352 风控：抛人话错误（带 code），不是 []", async () => {
    const transport = fakeTransport([[mainMatch, { code: -352, message: "-352" }]]);

    await expect(fetchHotCommentsJson(transport, 123, 20)).rejects.toThrow(
      "B 站风控校验失败（-352），拿不到热评目录"
    );
  });

  it("-404：抛人话错误", async () => {
    const transport = fakeTransport([[mainMatch, { code: -404, message: "啥都木有" }]]);

    await expect(fetchHotCommentsJson(transport, 123, 20)).rejects.toThrow("评论不存在或已关闭（-404）");
  });

  it("传输失败：抛错（降级动作交给调用方，语义可见）", async () => {
    const transport = fakeTransport([
      [
        mainMatch,
        () => {
          throw new Error("network down");
        }
      ]
    ]);

    await expect(fetchHotCommentsJson(transport, 123, 20)).rejects.toThrow("热评请求失败：network down");
  });

  it("code 0 的空评论区：照常返回 []（正常态，不是错误）", async () => {
    const transport = fakeTransport([
      [mainMatch, { code: 0, data: { replies: [], top: null, top_replies: [], upper: { mid: 1 } } }]
    ]);

    await expect(fetchHotCommentsJson(transport, 123, 20)).resolves.toEqual([]);
  });

  it("fetchHotCommentsResultJson 返回显式三态（present / empty / fetch_failed）", async () => {
    const presentTransport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);
    const present = await fetchHotCommentsResultJson(presentTransport, 123, 20);
    expect(present.status).toBe("present");
    expect(present.error).toBeUndefined();
    expect(present.comments[0]).toMatchObject({ uname: "硅谷101", pinned: true });

    const emptyTransport = fakeTransport([
      [mainMatch, { code: 0, data: { replies: [], top: null, top_replies: [], upper: { mid: 1 } } }]
    ]);
    const empty = await fetchHotCommentsResultJson(emptyTransport, 123, 20);
    expect(empty).toEqual({ comments: [], status: "empty" });

    const failedTransport = fakeTransport([[mainMatch, { code: -352, message: "-352" }]]);
    const failed = await fetchHotCommentsResultJson(failedTransport, 123, 20);
    expect(failed.status).toBe("fetch_failed");
    expect(failed.comments).toEqual([]);
    expect(failed.error).toContain("-352");

    const missingAid = await fetchHotCommentsResultJson(emptyTransport, 0, 20);
    expect(missingAid.status).toBe("fetch_failed");
    expect(missingAid.error).toContain("aid");
  });

  it("热评路由契约：课堂传 replyType=33 时主评与楼中楼均发 type=33&oid=<epId>，番剧保持 type=1&oid=<aid>", async () => {
    const cheeseTransport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);
    const cheeseComments = await fetchHotCommentsJson(cheeseTransport, 88002, 20, { replyType: 33 });
    expect(cheeseComments[0]?.subMessages).toEqual(["25:00 核心原则\n30:00 尾声"]);
    expect(cheeseTransport.calls[0]).toContain("type=33&oid=88002");
    expect(cheeseTransport.calls[1]).toContain("oid=88002&type=33&root=315310607649");

    const bangumiTransport = fakeTransport([
      [mainMatch, mainPayload()],
      [subMatch, subReplyPayload()]
    ]);
    await fetchHotCommentsResultJson(bangumiTransport, 50001, 20, { replyType: 1 });
    expect(bangumiTransport.calls[0]).toContain("type=1&oid=50001");
    expect(bangumiTransport.calls[1]).toContain("oid=50001&type=1&root=315310607649");

    const missingCheeseEp = await fetchHotCommentsResultJson(cheeseTransport, 0, 20, { replyType: 33 });
    expect(missingCheeseEp.status).toBe("fetch_failed");
    expect(missingCheeseEp.error).toContain("epId");
  });
});
