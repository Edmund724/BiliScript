import { beforeEach, describe, expect, it } from "vitest";
import { resetModuleState } from "../setup.js";
import { mapChaptersFromPlayerData, mapSubtitleTracks } from "../../apps/extension/src/bilibili/native-payload.js";
import { getSubtitleCacheKey } from "../../apps/extension/src/subtitle/cache.js";
import { trackIdentity } from "../../apps/extension/src/subtitle/source-key.js";

beforeEach(() => {
  resetModuleState();
});

const AI_ZH_RAW = {
  id: 2120476497172283400,
  id_str: "2120476497172283392",
  lan: "ai-zh",
  lan_doc: "中文",
  subtitle_url: "//aisubtitle.hdslb.com/bfs/ai_subtitle/p/zh.json"
};

describe("mapSubtitleTracks：轨道身份取 id_str（wayfinder 06 / Q11）", () => {
  it("轨道身份取 id_str：不取 JSON.parse 丢过尾数的 id", () => {
    const [zh] = mapSubtitleTracks([AI_ZH_RAW]);

    expect(zh.id).toBe("2120476497172283392");
    expect(
      getSubtitleCacheKey({ bvid: "BV1mAam6tEL8", cid: "42393338874", identity: trackIdentity(zh.id, "", "") })
    ).toContain("id_2120476497172283392");
  });

  it("无 id_str（缺失 / null / 空串）回落 id；id 与 id_str 都缺为空串", () => {
    const tracks = mapSubtitleTracks([
      { id: "9", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/a.json" },
      { id: 7, id_str: null, lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/b.json" },
      { id: 8, id_str: "", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/c.json" },
      { id_str: "5", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/d.json" },
      { lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/bfs/e.json" }
    ]);

    expect(tracks.map((item) => item.id)).toEqual(["9", "7", "8", "5", ""]);
  });

  it("忽略 null / 非对象 / 数组元素，并将畸形字段类型安全归零为空串", () => {
    const tracks = mapSubtitleTracks([
      null,
      undefined,
      "not-an-object",
      42,
      ["nested"],
      { id: NaN, lan: 123, lan_doc: {}, subtitle_url: true },
      AI_ZH_RAW
    ], "player-v2");

    expect(tracks).toEqual([
      {
        id: "",
        lan: "",
        lanDoc: "",
        subtitleUrl: "",
        source: "player-v2",
        origin: "bilibili"
      },
      {
        id: "2120476497172283392",
        lan: "ai-zh",
        lanDoc: "中文",
        subtitleUrl: "https://aisubtitle.hdslb.com/bfs/ai_subtitle/p/zh.json",
        source: "player-v2",
        origin: "bilibili"
      }
    ]);
  });

  it("mapChaptersFromPlayerData 对 null 载荷与畸形 view_points 元素不抛异常", () => {
    expect(mapChaptersFromPlayerData(null)).toEqual([]);
    expect(
      mapChaptersFromPlayerData({
        view_points: [null, "bad", { content: "开场", from: 0, to: 15 }]
      })
    ).toEqual([
      { title: "开场", from: 0, to: 15, source: "player-view-points" }
    ]);
  });
});
