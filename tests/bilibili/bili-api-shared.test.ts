import { describe, expect, it } from "vitest";
import { mergeHotCommentsFromPayload } from "../../extension/bilibili/bili-api-shared.js";
import { hotCommentsText, parseChapterOutline } from "../../extension/shared/chapter-outline.js";

const pinnedReply = {
  rpid: 315310607649,
  member: { uname: "硅谷101" },
  like: 520,
  content: { message: "00:00 开场\n05:12 正题" }
};

const normalReplies = [
  { rpid: 111, member: { uname: "观众甲" }, like: 12, content: { message: "第一条" } },
  { rpid: 222, member: { uname: "观众乙" }, like: 7, content: { message: "第二条" } },
  { rpid: 333, member: { uname: "观众丙" }, like: 3, content: { message: "第三条" } }
];

function mainPayload(data: Record<string, unknown> = {}) {
  return {
    code: 0,
    data: {
      replies: normalReplies,
      top: { upper: pinnedReply },
      top_replies: [pinnedReply],
      upper: { mid: 1001 },
      ...data
    }
  };
}

describe("mergeHotCommentsFromPayload：置顶评论合并", () => {
  it("置顶条在 top_replies、不在 replies：合并后置于结果首位（实跑回归）", () => {
    const comments = mergeHotCommentsFromPayload(mainPayload());

    expect(comments.map((item) => item.message)).toEqual([
      "00:00 开场\n05:12 正题",
      "第一条",
      "第二条",
      "第三条"
    ]);
    expect(comments[0]).toEqual({
      uname: "硅谷101",
      like: 520,
      message: "00:00 开场\n05:12 正题",
      pinned: true
    });
  });

  it("data.top.upper 为单条对象（top_replies 为空）：也收，且排在普通评论之前", () => {
    const comments = mergeHotCommentsFromPayload(
      mainPayload({ top: { upper: pinnedReply }, top_replies: [] })
    );

    expect(comments.map((item) => item.message)).toEqual([
      "00:00 开场\n05:12 正题",
      "第一条",
      "第二条",
      "第三条"
    ]);
    expect(comments[0].pinned).toBe(true);
  });

  it("data.upper.top 与直接 data.top 置顶对象均兼容提取并标记 pinned", () => {
    const fromUpperTop = mergeHotCommentsFromPayload({
      code: 0,
      data: {
        replies: normalReplies,
        upper: { mid: 1001, top: { rpid: 7001, member: { uname: "UP甲" }, like: 8, content: { message: "来自 upper.top 的置顶" } } }
      }
    });
    expect(fromUpperTop[0]).toEqual({
      uname: "UP甲",
      like: 8,
      message: "来自 upper.top 的置顶",
      pinned: true
    });

    const fromDirectTop = mergeHotCommentsFromPayload({
      code: 0,
      data: {
        replies: normalReplies,
        top: { rpid: 7002, member: { uname: "UP乙" }, like: 9, content: { message: "直接挂在 data.top 的置顶" } }
      }
    });
    expect(fromDirectTop[0]).toEqual({
      uname: "UP乙",
      like: 9,
      message: "直接挂在 data.top 的置顶",
      pinned: true
    });
  });

  it("data.top.upper 与 top_replies 同时存在不同置顶时均收且置于 replies 前", () => {
    const upperPinned = { rpid: 999, member: { uname: "UP主" }, like: 1, content: { message: "UP 置顶" } };
    const comments = mergeHotCommentsFromPayload(
      mainPayload({ top: { upper: upperPinned }, top_replies: [] })
    );

    expect(comments.map((item) => item.message)).toEqual(["UP 置顶", "第一条", "第二条", "第三条"]);
    expect(comments[0].pinned).toBe(true);
  });

  it("replies 与 top_replies 含同 rpid：只留一条（置顶来源前置，保留置顶那份）", () => {
    const repliesCopy = { ...pinnedReply, like: 1, content: { message: "replies 里的同一置顶条" } };
    const comments = mergeHotCommentsFromPayload(
      mainPayload({ top: null, top_replies: [pinnedReply], replies: [...normalReplies, repliesCopy] })
    );

    expect(comments).toHaveLength(4);
    expect(comments[0]).toEqual({
      uname: "硅谷101",
      like: 520,
      message: "00:00 开场\n05:12 正题",
      pinned: true
    });
    expect(comments.filter((item) => item.message === "replies 里的同一置顶条")).toEqual([]);
  });

  it("缺省 rpid 时按归一化文本兜底去重", () => {
    const comments = mergeHotCommentsFromPayload({
      code: 0,
      data: {
        top: { upper: { member: { uname: "UP主" }, like: 99, content: { message: "  源码   仓库地址  " } } },
        replies: [
          { rpid: 501, member: { uname: "UP主" }, like: 99, content: { message: "源码 仓库地址" } },
          { rpid: 502, member: { uname: "观众甲" }, like: 10, content: { message: "普通评论" } }
        ]
      }
    });

    expect(comments).toHaveLength(2);
    expect(comments[0]).toEqual({
      uname: "UP主",
      like: 99,
      message: "源码   仓库地址",
      pinned: true,
      highSignal: true
    });
    expect(comments[1]).toEqual({ uname: "观众甲", like: 10, message: "普通评论" });
  });

  it("top.upper 与 top_replies 同 rpid：只留一条", () => {
    const comments = mergeHotCommentsFromPayload(
      mainPayload({ top: { upper: pinnedReply }, top_replies: [pinnedReply] })
    );

    expect(comments).toHaveLength(4);
    expect(comments.filter((item) => item.message === "00:00 开场\n05:12 正题")).toHaveLength(1);
  });

  it("置顶评论不占用热评配额：1 条置顶 + 20 条热评完整保留 21 条", () => {
    const twentyReplies = Array.from({ length: 22 }, (_, index) => ({
      rpid: 1000 + index,
      member: { uname: `观众${index + 1}` },
      like: 100 - index,
      content: { message: `热评第 ${index + 1} 条` }
    }));
    const comments = mergeHotCommentsFromPayload(
      mainPayload({ top: { upper: pinnedReply }, top_replies: [pinnedReply], replies: [pinnedReply, ...twentyReplies] }),
      20
    );

    expect(comments).toHaveLength(21);
    expect(comments[0]).toMatchObject({ uname: "硅谷101", pinned: true });
    expect(comments.slice(1)).toHaveLength(20);
    expect(comments.slice(1).every((item) => item.pinned === undefined)).toBe(true);
  });

  it("排序遵循「置顶 → Top 3 高赞 → 高信号关键词命中 → 其余按点赞降序」且保留完整热评池", () => {
    const replies = [
      { rpid: 1, member: { uname: "低赞普通" }, like: 5, content: { message: "哈哈哈太逗了" } },
      { rpid: 2, member: { uname: "高赞二" }, like: 800, content: { message: "讲得非常清晰" } },
      { rpid: 3, member: { uname: "勘误低赞" }, like: 15, content: { message: "勘误：第 3 分钟参数写反了" } },
      { rpid: 4, member: { uname: "高赞一" }, like: 1200, content: { message: "三连支持" } },
      { rpid: 5, member: { uname: "源码中赞" }, like: 45, content: { message: "源码和仓库链接在这里 https://github.com/org/repo" } },
      { rpid: 6, member: { uname: "高赞三" }, like: 500, content: { message: "实测有效，感谢分享" } },
      { rpid: 7, member: { uname: "中赞普通" }, like: 300, content: { message: "前排围观" } },
      { rpid: 8, member: { uname: "报错低赞" }, like: 28, content: { message: "注意：新版本更新后这里会报错" } }
    ];
    const comments = mergeHotCommentsFromPayload(
      mainPayload({
        top: { upper: { rpid: 99, member: { uname: "UP主" }, like: 2, content: { message: "置顶公告" } } },
        top_replies: [],
        replies
      }),
      20
    );

    expect(comments.map((item) => item.uname)).toEqual([
      "UP主",
      "高赞一",
      "高赞二",
      "高赞三",
      "源码中赞",
      "报错低赞",
      "勘误低赞",
      "中赞普通",
      "低赞普通"
    ]);
    expect(comments[0].pinned).toBe(true);
    expect(comments[3].highSignal).toBe(true);
    expect(comments[4].highSignal).toBe(true);
    expect(comments[5].highSignal).toBe(true);
    expect(comments[6].highSignal).toBe(true);
    expect(comments[7].highSignal).toBeUndefined();
    expect(comments[8].highSignal).toBeUndefined();
  });

  it("字段缺失/类型不对：不抛错，返回空列表", () => {
    expect(mergeHotCommentsFromPayload(null)).toEqual([]);
    expect(mergeHotCommentsFromPayload(undefined)).toEqual([]);
    expect(mergeHotCommentsFromPayload({})).toEqual([]);
    expect(mergeHotCommentsFromPayload({ data: null })).toEqual([]);
    expect(mergeHotCommentsFromPayload({ data: "oops" })).toEqual([]);
    expect(mergeHotCommentsFromPayload({ data: { replies: "oops", top_replies: 42, top: "x", upper: 5 } })).toEqual([]);
    expect(mergeHotCommentsFromPayload({ data: { replies: [] } })).toEqual([]);
    expect(mergeHotCommentsFromPayload({ data: { top: [], upper: { mid: 1 } } })).toEqual([]);
  });

  it("数组里混入 null/非对象/无 message 项：跳过，不产生空条目", () => {
    const comments = mergeHotCommentsFromPayload({
      data: {
        top_replies: [null, "oops", 7, {}, { rpid: 1, member: {}, content: {} }],
        replies: [{ rpid: 2, member: { uname: "有效用户" }, like: "9", content: { message: "  有效评论  " } }]
      }
    });

    expect(comments).toEqual([{ uname: "有效用户", like: 9, message: "有效评论" }]);
  });
});

describe("热评全文通道：不截断", () => {
  const head = Array.from({ length: 9 }, (_, i) => `0${i}:00 小节${i}：${"甲".repeat(43)}`).join("\n");
  const longMessage = `${head}\n25:00 核心原则：智能体设计的五个层次\n30:00 尾声`;

  function longPinnedPayload() {
    return {
      data: {
        replies: [],
        top: null,
        top_replies: [{ rpid: 1, member: { uname: "硅谷101" }, like: 520, content: { message: longMessage } }],
        upper: { mid: 1001 }
      }
    };
  }

  it("超 500 字符的置顶目录评论：全文保留，不截断", () => {
    const comments = mergeHotCommentsFromPayload(longPinnedPayload());

    expect(longMessage.length).toBeGreaterThan(500);
    expect(comments[0].message).toBe(longMessage);
  });

  it("目录解析拿到全文：500 字符之后的章节行（25:00/30:00）全部识别", () => {
    const comments = mergeHotCommentsFromPayload(longPinnedPayload());
    const chapters = parseChapterOutline(hotCommentsText(comments));

    expect(chapters).toHaveLength(11);
    expect(chapters[9]).toEqual({ seconds: 25 * 60, title: "核心原则：智能体设计的五个层次" });
    expect(chapters[10]).toEqual({ seconds: 30 * 60, title: "尾声" });
  });
});
