import { describe, expect, it } from "vitest";
import { fetchBiliOfficialSummary } from "@biliscript/core/bilibili/official-summary";

const target = { bvid: "BV1q9he6seYx", cid: 123, authorMid: "321", duration: 110 };
const nav = { code: 0, data: { wbi_img: {
  img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
  sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
} } };

describe("B 站官方 AI 概览", () => {
  it("用 WBI 签名读取当前分 P，保留要点、按时间排序，并丢弃越界、缺时间和重复章节", async () => {
    const urls: URL[] = [];
    const responses = [nav, { code: 0, data: { code: 0, model_result: {
      result_type: 2,
      summary: "视频概述",
      outline: [
        { title: "结论", timestamp: 75 },
        { title: "要点", timestamp: 0, part_outline: [
          { timestamp: 2, content: "要点甲" },
          { timestamp: 10, content: "要点乙" }
        ] },
        { title: "无时间" }, { title: "重复", timestamp: 75 }, { title: "越界", timestamp: 120 }
      ],
      subtitle: [{ part_subtitle: [{ content: "不读取字幕" }] }]
    } } }];
    const result = await fetchBiliOfficialSummary(async (url) => {
      urls.push(new URL(url));
      return responses.shift();
    }, target);
    expect(urls.map((url) => url.pathname)).toEqual(["/x/web-interface/nav", "/x/web-interface/view/conclusion/get"]);
    expect(Object.fromEntries(urls[1]!.searchParams)).toMatchObject({
      bvid: target.bvid, cid: "123", up_mid: "321", w_rid: expect.stringMatching(/^[a-f0-9]{32}$/), wts: expect.stringMatching(/^\d+$/)
    });
    expect(result).toEqual({ summary: "视频概述", chapters: [
      { from: 0, to: 75, title: "要点", summary: "要点甲\n要点乙" },
      { from: 75, to: 110, title: "结论", summary: "" }
    ] });
  });

  it("摘要无章节也可读，复用宿主签名不会重复查导航接口", async () => {
    const requests: string[] = [];
    const result = await fetchBiliOfficialSummary(async (url) => {
      requests.push(new URL(url).pathname);
      return { code: 0, data: { code: 0, model_result: { result_type: 1, summary: "摘要" } } };
    }, target, { signWbiUrl: async (url) => url + "&w_rid=sample&wts=100" });
    expect(requests).toEqual(["/x/web-interface/view/conclusion/get"]);
    expect(result).toEqual({ summary: "摘要", chapters: [] });
  });

  it.each([
    { code: -101 }, { code: -352 }, { code: 0, data: { code: 1 } },
    { code: 0, data: { code: 0, model_result: { result_type: 0, summary: "未能总结" } } }
  ])("账号、风控或摘要不可用时静默跳过 %#", async (response) => {
    const responses = [nav, response];
    await expect(fetchBiliOfficialSummary(async () => responses.shift(), target)).resolves.toBeNull();
  });

  it("缺签名或被取消时不发送后续请求", async () => {
    const requests: string[] = [];
    const controller = new AbortController();
    const transport = async (url: string) => {
      requests.push(new URL(url).pathname);
      controller.abort();
      return nav;
    };
    await expect(fetchBiliOfficialSummary(transport, target, { signal: controller.signal })).resolves.toBeNull();
    await expect(fetchBiliOfficialSummary(transport, target, { signWbiUrl: async (url) => url })).resolves.toBeNull();
    expect(requests).toEqual(["/x/web-interface/nav"]);
    await expect(fetchBiliOfficialSummary(async () => { throw new Error("连接失败"); }, target)).resolves.toBeNull();
  });
});
