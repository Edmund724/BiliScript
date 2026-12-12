import { describe, expect, it } from "vitest";
import { isAutoOpenEligible } from "../../apps/extension/src/bilibili/video-id-shared.js";

describe("isAutoOpenEligible (自动打开文摘面板判定)", () => {
  it("普通视频页面应判定为允许自动打开", () => {
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?p=2")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/av170001")).toBe(true);
  });

  it("稍后再看页面应排除", () => {
    expect(isAutoOpenEligible("https://www.bilibili.com/list/watchlater")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/list/watchlater/")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?from=watchlater")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?business=watchlater")).toBe(false);
  });

  it("收藏夹、媒体列表与活动专题页面按规则判定", () => {
    expect(isAutoOpenEligible("https://www.bilibili.com/list/ml12345678?bvid=BV1xx411c7mD")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/medialist/play/ml12345678/BV1xx411c7mD")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/medialist/play/watchlater?bvid=BV1xx411c7mD")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/medialist/play/watchlater?oid=170001")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/medialist/play/watchlater")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/festival/27kaoyanshangan")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?business=space_favlist")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?from=space_favlist")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?business=space_collection")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/video/BV1xx411c7mD/?from=space_collection")).toBe(false);
  });

  it("课堂页允许自动打开，番剧页默认不自动打开", () => {
    expect(isAutoOpenEligible("https://www.bilibili.com/cheese/play/ep123456")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/cheese/play/ss12345")).toBe(true);
    expect(isAutoOpenEligible("https://www.bilibili.com/bangumi/play/ep229832")).toBe(false);
    expect(isAutoOpenEligible("https://www.bilibili.com/bangumi/play/ss28281")).toBe(false);
  });

  it("非视频页面与外部域名应排除", () => {
    expect(isAutoOpenEligible("https://www.bilibili.com/read/cv12345")).toBe(false);
    expect(isAutoOpenEligible("https://space.bilibili.com/12345")).toBe(false);
    expect(isAutoOpenEligible("https://example.com/video/BV1xx")).toBe(false);
    expect(isAutoOpenEligible("invalid-url")).toBe(false);
  });
});
