import { describe, expect, it } from "vitest";
import { fetchHotCommentsResultJson } from "@biliscript/core/bilibili/hot-comments";
import { formatCommunityCommentsForPrompt } from "@biliscript/core/shared/community-prompt";
import { serializeHotComments } from "@biliscript/core/ai/tool-loop";

const hot = { rpid: 1, like: 99, ctime: 1700000000, content: { message: "大家都在问" } };
const recent = { rpid: 2, like: 0, ctime: 1700172800, content: { message: "新版已失效" } };
const pinned = { rpid: 3, content: { message: "置顶说明" } };
const correction = { mid: 9, ctime: 1700086400, content: { message: "勘误：改为 v3" } };

function comments(hotPayload: unknown, latestPayload: unknown, subReplies: unknown[] = []) {
  const replies = new Map<string, unknown>([
    ["3", hotPayload], ["2", latestPayload], ["1", { code: 0, data: { replies: subReplies } }]
  ]);
  return fetchHotCommentsResultJson(async (input) => {
    const { searchParams } = new URL(input);
    if (searchParams.get("oid") !== "1123456789012345678") throw new Error("oid 精度丢失");
    return replies.get(searchParams.get("mode") ?? searchParams.get("root") ?? "");
  }, "1123456789012345678", 20, { includeHighLikedReplies: true, authorMid: 9 });
}

describe("评论按热度与时间互补", () => {
  it("保留置顶，按评论 ID 去重，标明热评、时间序与作者补充的实际发布时间", async () => {
    const result = await comments(
      { code: 0, data: { top: { upper: pinned }, replies: [hot] } },
      { code: 0, data: { replies: [pinned, hot, recent] } },
      [correction]
    );
    expect(result.comments).toMatchObject([
      { pinned: true, message: "置顶说明" },
      { source: "hot", publishedAt: hot.ctime, subReplies: [{ isAuthor: true, publishedAt: correction.ctime }] },
      { source: "latest", publishedAt: recent.ctime, message: "新版已失效" }
    ]);
    expect(result.comments[0]).not.toHaveProperty("publishedAt");
    const prompt = formatCommunityCommentsForPrompt(result.comments);
    expect(prompt).toMatch(/热评.*2023-11-14/);
    expect(prompt).toMatch(/最新.*2023-11-16.*新版已失效/);
    expect(prompt).toMatch(/UP 主回复.*2023-11-15.*改为 v3/);
    const tool = serializeHotComments(result);
    expect(tool).toContain('"source":"latest"');
    expect(tool).toContain('"publishedAt":1700086400');
  });

  it("热评受限时保留最新流中的置顶，合并不同字段的重复项", async () => {
    const result = await comments({ code: -352 }, {
      code: 0, data: { upper: { top: pinned }, top: hot, replies: [pinned, recent] }
    });
    expect(result.comments).toMatchObject([
      { message: "置顶说明", pinned: true },
      { message: "大家都在问", pinned: true },
      { message: "新版已失效", source: "latest" }
    ]);
  });

  it("热评受限时仅用最新，按发布时间降序，保留真实错误与评论区关闭的区别", async () => {
    const result = await comments({ code: -352 }, { code: 0, data: { replies: [hot, recent] } });
    expect(result.status).toBe("present");
    expect(result.comments).toMatchObject([
      { source: "latest", message: "新版已失效" },
      { source: "latest", message: "大家都在问" }
    ]);
    await expect(comments({ code: -352 }, { code: -352 })).resolves.toMatchObject({ status: "fetch_failed" });
    await expect(comments({ code: 12002 }, { code: 12002 })).resolves.toEqual({ status: "empty", disabled: true, comments: [] });
  });

  it("满额热评与超长楼中楼仍为最新勘误保留预算", async () => {
    const popular = Array.from({ length: 20 }, (_, index) => ({
      ...hot, rpid: index + 10, content: { message: "热".repeat(1200) },
      replies: [{ ...correction, content: { message: "补".repeat(1000) } }]
    }));
    const result = await comments(
      { code: 0, data: { top: { upper: pinned }, replies: popular } },
      { code: 0, data: { replies: [recent] } }
    );
    expect(result.comments.filter((comment) => comment.source === "hot")).toHaveLength(19);
    expect(formatCommunityCommentsForPrompt(result.comments, { maxChars: 400 })).toContain("新版已失效");
    expect(serializeHotComments(result).length).toBeLessThanOrEqual(12000);
    expect(serializeHotComments(result)).toContain("新版已失效");
  });

  it("两条长置顶及章节续篇不挤掉热评、作者回复和最新勘误", async () => {
    const member = { uname: "用户".repeat(24) };
    const replies = ["10:00", "20:00", "30:00"].map(time => ({
      ...correction, member, content: { message: `${time} 章节续篇\n`.padEnd(1024, "补") }
    }));
    const thread = { member, replies, content: { message: "章".repeat(2048) } };
    const result = await comments(
      { code: 0, data: {
        top_replies: [{ ...thread, rpid: 3 }, { ...thread, rpid: 4 }],
        replies: [{ ...hot, ...thread }]
      } },
      { code: 0, data: { replies: [{ ...recent, member, replies }] } }
    );
    expect(result.comments).toMatchObject([
      { pinned: true }, { pinned: true }, { source: "hot" }, { source: "latest", message: "新版已失效" }
    ]);
    expect(result.comments[0]?.subMessages).toEqual(replies.map(reply => reply.content.message));
    expect(result.comments[2]?.subReplies?.[0]).toMatchObject({ isAuthor: true, publishedAt: correction.ctime });
    expect(serializeHotComments(result)).toContain("新版已失效");
    const text = result.comments.flatMap(item => [
      item.message, item.uname, ...(item.subMessages ?? []),
      ...(item.subReplies ?? []).flatMap(reply => [reply.message, reply.uname])
    ]).join("");
    expect(text.length).toBeLessThanOrEqual(16000);
  });

  it("长楼层截断时仍保留作者、最新勘误，单路失败不丢热评", async () => {
    const noise = Array.from({ length: 20 }, (_, index) => ({
      content: { message: String(index) + "啊".repeat(4000) }
    }));
    const popular = { code: 0, data: { replies: [{ ...hot, replies: [correction] }] } };
    const result = await comments(popular, { code: 0, data: { replies: [recent] } }, noise);
    expect(result.comments[0]?.subReplies).toHaveLength(3);
    expect(result.comments[0]?.subReplies?.[0]).toMatchObject({ isAuthor: true });
    expect(serializeHotComments(result)).toContain("新版已失效");
    expect(formatCommunityCommentsForPrompt(result.comments)).toContain("新版已失效");
    expect(JSON.stringify(result.comments).length).toBeLessThan(3000);
    await expect(comments(popular, { code: -352 })).resolves.toMatchObject({ status: "present", comments: [{ source: "hot" }] });
  });

  it("提取 B 站评论配图元数据并过滤非 hdslb 域名，提示词与工具输出仅暴露图片 ID 不暴露 URL", async () => {
    const withPics = {
      rpid: 101,
      like: 88,
      member: { uname: "图解君" },
      content: {
        message: "实测对比见图",
        pictures: [
          { img_src: "http://i0.hdslb.com/bfs/new_dyn/a.png", img_width: 1791, img_height: 985 },
          { img_src: "//i1.hdslb.com/bfs/new_dyn/b.jpg", img_width: 800, img_height: 600 },
          { img_src: "https://evil.example.com/x.png", img_width: 100, img_height: 100 },
          { img_src: "https://i0.hdslb.com/bfs/new_dyn/c.png", img_width: 600, img_height: 400 },
          { img_src: "https://i0.hdslb.com/bfs/new_dyn/d.png", img_width: 600, img_height: 400 }
        ]
      }
    };
    const imageOnly = {
      rpid: 102,
      like: 42,
      member: { uname: "省流图" },
      content: {
        message: "",
        pictures: [{ img_src: "https://i0.hdslb.com/bfs/new_dyn/only.png", img_width: 1080, img_height: 1920 }]
      }
    };
    const result = await comments(
      { code: 0, data: { replies: [withPics, imageOnly] } },
      { code: 0, data: { replies: [] } }
    );
    expect(result.comments).toHaveLength(2);
    expect(result.comments[0]?.images).toEqual([
      { id: "c1_1", url: "https://i0.hdslb.com/bfs/new_dyn/a.png", width: 1791, height: 985 },
      { id: "c1_2", url: "https://i1.hdslb.com/bfs/new_dyn/b.jpg", width: 800, height: 600 },
      { id: "c1_3", url: "https://i0.hdslb.com/bfs/new_dyn/c.png", width: 600, height: 400 }
    ]);
    expect(result.comments[1]?.message).toBe("[图片]");
    expect(result.comments[1]?.images).toEqual([
      { id: "c2_1", url: "https://i0.hdslb.com/bfs/new_dyn/only.png", width: 1080, height: 1920 }
    ]);

    const prompt = formatCommunityCommentsForPrompt(result.comments);
    expect(prompt).toContain("[附3图: c1_1(1791x985), c1_2(800x600), c1_3(600x400)]");
    expect(prompt).toContain("[附1图: c2_1(1080x1920)]");
    expect(prompt).not.toContain("hdslb.com");

    const serialized = serializeHotComments(result);
    expect(serialized).toContain('"id":"c1_1"');
    expect(serialized).toContain('"width":1791');
    expect(serialized).not.toContain("hdslb.com");
  });
});
