import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@biliscript/core/bilibili/video-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@biliscript/core/bilibili/video-api")>();
  const meta = {
    title: "测试视频",
    author: "UP主",
    uploadDate: "2026-01-01",
    aid: "42",
    description: "",
    defaultCid: "101",
    defaultDuration: 600,
    pages: [{ cid: "101", page: 1, part: "P1", duration: 600 }],
    tags: [],
    tagsStatus: "empty" as const
  };
  return {
    ...actual,
    fetchBiliTargetUnit: vi.fn(async (_transport, target, opts) =>
      actual.resolveBiliTargetUnit(target, meta, opts)
    ),
    fetchSubtitleBundle: vi.fn(async () => ({
      tracks: [
        { id: "sub-1", subtitleUrl: "https://s.example.com/1.json", lan: "zh-CN", lanDoc: "中文", source: "player-wbi-v2" }
      ],
      chapters: [
        { title: "开场", from: 0, to: 60, source: "player-view-points" },
        { title: "正文", from: 60, to: 600, source: "player-view-points" }
      ]
    }))
  };
});

vi.mock("../../apps/extension/src/bilibili/bg-transport.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/bg-transport.js")>();
  return {
    ...actual,
    bgFetchJson: vi.fn(async () => ({ body: [{ from: 0, to: 200, content: "第一句" }] }))
  };
});

vi.mock("../../apps/extension/src/core/settings-store.js", () => ({
  getMergedSettings: vi.fn(async () => ({ includeTimestampInBody: false }))
}));

vi.mock("../../apps/extension/src/subtitle/cache.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/subtitle/cache.js")>();
  return {
    ...actual,
    getSubtitleCacheKey: vi.fn(() => "subtitle-cache-key"),
    loadSubtitleFromCache: vi.fn(async () => null),
    saveSubtitleToCache: vi.fn(async () => ({ ok: true }))
  };
});

import { buildMessages } from "@biliscript/core/ai/context";
import { resolveAiConversationContext } from "../../apps/extension/src/ai/context-resolver.js";
import { fetchSubtitleBundle, type Chapter } from "@biliscript/core/bilibili/video-api";
import { bgFetchJson } from "../../apps/extension/src/bilibili/bg-transport.js";
import { saveSubtitleToCache } from "../../apps/extension/src/subtitle/cache.js";

const CONTEXT_REF = {
  title: "入口标题",
  url: "https://www.bilibili.com/video/BV1chapters/",
  bvid: "BV1chapters"
};

beforeEach(() => {
  vi.mocked(fetchSubtitleBundle).mockClear();
  vi.mocked(bgFetchJson).mockReset().mockResolvedValue({ body: [{ from: 0, to: 200, content: "第一句" }] });
  vi.mocked(saveSubtitleToCache).mockClear();
});

describe("resolveAiConversationContext chapters 透传与取体健壮性", () => {
  it("返回值携带字幕 bundle 的章节，并在未命中缓存时回写缓存", async () => {
    const result = await resolveAiConversationContext(CONTEXT_REF);

    expect(result.isVideoContext).toBe(true);
    expect(result.bvid).toBe("BV1chapters");
    expect(result.chapters).toEqual([
      { title: "开场", from: 0, to: 60, source: "player-view-points" },
      { title: "正文", from: 60, to: 600, source: "player-view-points" }
    ]);
    expect(fetchSubtitleBundle).toHaveBeenCalledTimes(1);
    expect(result.subtitleBody).toEqual([{ from: 0, to: 200, content: "第一句" }]);
    expect(result.videoDuration).toBe(600);
    expect("includeTimestampInBody" in result).toBe(false);
    expect(saveSubtitleToCache).toHaveBeenCalledWith("subtitle-cache-key", [{ from: 0, to: 200, content: "第一句" }]);

    const messages = buildMessages({ context: result, userPrompt: "请总结" });
    expect(messages[0]?.content).toContain("timestampsReliable=true");
    expect(messages[0]?.content).toContain("- `0:00` 开场");
    expect(messages[0]?.content).toContain("`0:00` 第一句");
  });

  it("首选轨时长不匹配时回退次选候选轨", async () => {
    vi.mocked(fetchSubtitleBundle).mockResolvedValueOnce({
      tracks: [
        { id: "sub-1", subtitleUrl: "https://s.example.com/1.json", lan: "zh-CN", lanDoc: "中文", source: "player-wbi-v2" },
        { id: "sub-2", subtitleUrl: "https://s.example.com/2.json", lan: "en-US", lanDoc: "English", source: "player-wbi-v2" }
      ],
      chapters: []
    });
    vi.mocked(bgFetchJson)
      .mockResolvedValueOnce({ body: [{ from: 0, to: 5, content: "过短首轨" }] })
      .mockResolvedValueOnce({ body: [{ from: 0, to: 250, content: "合规模板次轨" }] });

    const result = await resolveAiConversationContext(CONTEXT_REF);

    expect(result.selectedSubtitleId).toBe("sub-2");
    expect(result.subtitleLang).toBe("English");
    expect(result.subtitleBody).toEqual([{ from: 0, to: 250, content: "合规模板次轨" }]);
  });

  it("bundle 无章节 → chapters 为空数组（非 undefined）", async () => {
    vi.mocked(fetchSubtitleBundle).mockResolvedValueOnce({
      tracks: [{ id: "sub-1", subtitleUrl: "https://s.example.com/1.json", lan: "zh-CN", lanDoc: "中文", source: "player-wbi-v2" }],
      chapters: []
    });

    const result = await resolveAiConversationContext(CONTEXT_REF);
    expect(result.chapters).toEqual([]);
  });

  it("bundle 章节为脏值（非数组）→ chapters 回落空数组", async () => {
    vi.mocked(fetchSubtitleBundle).mockResolvedValueOnce({
      tracks: [{ id: "sub-1", subtitleUrl: "https://s.example.com/1.json", lan: "zh-CN", lanDoc: "中文", source: "player-wbi-v2" }],
      chapters: undefined as unknown as Chapter[]
    });

    const result = await resolveAiConversationContext(CONTEXT_REF);
    expect(result.chapters).toEqual([]);
  });

  it("原视频无原生字幕时回退读取 IDB rawTracks 中的 ASR 字幕", async () => {
    vi.mocked(fetchSubtitleBundle).mockResolvedValueOnce({
      tracks: [],
      chapters: [{ title: "章节", from: 0, to: 600, source: "player-view-points" }]
    });
    const asrItems = [{ from: 0, to: 420, content: "转写字幕" }];
    const getPageRecord = vi.fn(async () => ({
      bvid: "BV1chapters",
      cid: "101",
      rawTracks: {
        "asr_p1_m1_zh": {
          trackKey: "asr_p1_m1_zh",
          kind: "asr" as const,
          lang: "zh",
          items: asrItems,
          updatedAt: 100
        }
      }
    }));
    const getRawTrack = vi.fn(async () => asrItems);

    const result = await resolveAiConversationContext(CONTEXT_REF, {
      resolveSubtitleStore: () => ({
        getPageRecord,
        getRawTrack,
        getSegmentedTrack: vi.fn(async () => null),
        listAiArtifactsByFamilyBvid: vi.fn(async () => [])
      })
    });

    expect(getPageRecord).toHaveBeenCalledWith("BV1chapters", "101");
    expect(getRawTrack).toHaveBeenCalledWith("BV1chapters", "101", "asr_p1_m1_zh");
    expect(result.subtitleBody).toEqual(asrItems);
    expect(result.subtitleLang).toBe("zh");
    expect(result.subtitleOptions).toEqual([
      {
        id: "asr_p1_m1_zh",
        lan: "zh",
        lanDoc: "zh",
        subtitleUrl: "",
        site: "bilibili",
        origin: "asr",
        source: "asr"
      }
    ]);
    expect(result.chapters).toEqual([{ title: "章节", from: 0, to: 600, source: "player-view-points" }]);
  });
});
