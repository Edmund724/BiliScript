// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

type StateModule = typeof import("../../packages/reader/src/core/state.js");
type SubtitleInHandModule = typeof import("../../apps/extension/src/subtitle/subtitle-in-hand.js");

const CURRENT_BVID = "BV1test000000";

let state: StateModule["state"];
let isSubtitleInHandOrInFlight: SubtitleInHandModule["isSubtitleInHandOrInFlight"];

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(NORMAL_PAGE_URL);
  state = (await import("../../packages/reader/src/core/state.js")).state;
  isSubtitleInHandOrInFlight = (await import("../../apps/extension/src/subtitle/subtitle-in-hand.js"))
    .isSubtitleInHandOrInFlight;
});

describe("isSubtitleInHandOrInFlight：本视频字幕在手或在飞", () => {
  it("字幕体非空（在手）→ true", () => {
    state.clip.setBvid(CURRENT_BVID);
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "第一条" }]);
    expect(isSubtitleInHandOrInFlight()).toBe(true);
  });

  it("fetchState 为 loading（抓取在飞）→ true", () => {
    state.clip.setBvid(CURRENT_BVID);
    state.clip.setSubtitleFetchState("loading");
    expect(isSubtitleInHandOrInFlight()).toBe(true);
  });

  it("fetchState 为 ready（已接受）→ true", () => {
    state.clip.setBvid(CURRENT_BVID);
    state.clip.setSubtitleFetchState("ready");
    expect(isSubtitleInHandOrInFlight()).toBe(true);
  });

  it("字幕体空且 idle → false", () => {
    state.clip.setBvid(CURRENT_BVID);
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });

  it("clip.bvid 为空 → false（不拿空身份当同一视频）", () => {
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "残留字幕" }]);
    state.clip.setSubtitleFetchState("ready");
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });

  it("clip.bvid 与地址不一致（SPA 换片逃逸 URL 监听的残留态）→ false", () => {
    state.clip.setBvid("BV1stale00000");
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "上一个视频的字幕" }]);
    state.clip.setSubtitleFetchState("ready");
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });

  it("同 BV 切分 P 时不复用上一页字幕 → false", () => {
    setLocationUrl(`${NORMAL_PAGE_URL}?p=2`);
    state.clip.setBvid(CURRENT_BVID);
    state.clip.setPageIndex(1);
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "P1 字幕" }]);
    state.clip.setSubtitleFetchState("ready");
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });

  it("地址取不出 bvid 时身份不成立 → false", () => {
    setLocationUrl("https://www.bilibili.com/");
    state.clip.setBvid(CURRENT_BVID);
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "第一条" }]);
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });

  it("YouTube 视频页按 YoutubeVideoId 严格匹配且忽略分 P 差异，跨站或换片返回 false", () => {
    const prevLocation = Object.getOwnPropertyDescriptor(window, "location");
    Object.defineProperty(window, "location", {
      value: new URL("https://www.youtube.com/watch?v=_a_b-C12_34"),
      configurable: true
    });
    try {
      state.clip.setSite("youtube");
      state.clip.setBvid("_a_b-C12_34");
      state.clip.setPageIndex(2);
      state.clip.setSubtitleBody([{ from: 0, to: 5, content: "YT line" }]);
      expect(isSubtitleInHandOrInFlight()).toBe(true);

      state.clip.setBvid("dQw4w9WgXcQ");
      expect(isSubtitleInHandOrInFlight()).toBe(false);

      state.clip.setSite("bilibili");
      state.clip.setBvid("_a_b-C12_34");
      expect(isSubtitleInHandOrInFlight()).toBe(false);
    } finally {
      if (prevLocation) {
        Object.defineProperty(window, "location", prevLocation);
      }
    }
  });

  it("番剧/课堂 ep 与 ss 路由以及 /video/av<aid> 准确匹配且跨形态不误判", () => {
    setLocationUrl("https://www.bilibili.com/bangumi/play/ep30001");
    state.clip.setSite("bilibili");
    state.clip.setContentKind("bangumi");
    state.clip.setBvid("pgc~30001");
    state.clip.setEpId("30001");
    state.clip.setSeasonId("28228738");
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "番剧台词" }]);
    expect(isSubtitleInHandOrInFlight()).toBe(true);

    setLocationUrl("https://www.bilibili.com/bangumi/play/ss28228738");
    expect(isSubtitleInHandOrInFlight()).toBe(true);

    setLocationUrl("https://www.bilibili.com/cheese/play/ep30001");
    expect(isSubtitleInHandOrInFlight()).toBe(false);

    state.clip.setContentKind("cheese");
    state.clip.setBvid("cheese~30001");
    state.clip.setSeasonId("9527");
    expect(isSubtitleInHandOrInFlight()).toBe(true);

    setLocationUrl("https://www.bilibili.com/cheese/play/ss9527");
    expect(isSubtitleInHandOrInFlight()).toBe(true);

    setLocationUrl("https://www.bilibili.com/video/av170001?p=2");
    state.clip.setContentKind("ugc");
    state.clip.setBvid("BV17x411w7KC");
    state.clip.setAid("170001");
    state.clip.setPageIndex(2);
    expect(isSubtitleInHandOrInFlight()).toBe(true);

    state.clip.setPageIndex(1);
    expect(isSubtitleInHandOrInFlight()).toBe(false);
  });
});
