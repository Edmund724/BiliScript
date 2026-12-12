// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi, type MockedObject } from "vitest";
import { resetModuleState, setLocationUrl } from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";

vi.mock("../../apps/extension/src/bilibili/gateway.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/gateway.js")>();
  return {
    ...actual,
    fetchVideoMeta: vi.fn(),
    fetchBiliTargetMeta: vi.fn(),
    fetchSubtitleBundle: vi.fn(),
    fetchHotComments: vi.fn(async () => []),
    contentFetchJson: vi.fn(),
    readRuntimeVideoDuration: vi.fn(() => 0)
  };
});

let fetcher: typeof import("../../apps/extension/src/subtitle/fetcher.js");
let state: (typeof import("../../apps/extension/src/core/state.js"))["state"];
let gateway: MockedObject<typeof import("../../apps/extension/src/bilibili/gateway.js")>;
let cache: typeof import("../../apps/extension/src/subtitle/cache.js");
let sourceKey: typeof import("../../apps/extension/src/subtitle/source-key.js");

beforeEach(async () => {
  resetModuleState();
  installChromeHost();
  document.body.innerHTML = "";
  delete (window as unknown as Record<string, unknown>).__INITIAL_STATE__;

  fetcher = await import("../../apps/extension/src/subtitle/fetcher.js");
  state = (await import("../../apps/extension/src/core/state.js")).state;
  gateway = vi.mocked(await import("../../apps/extension/src/bilibili/gateway.js"));
  cache = await import("../../apps/extension/src/subtitle/cache.js");
  sourceKey = await import("../../apps/extension/src/subtitle/source-key.js");

  gateway.fetchVideoMeta.mockReset();
  gateway.fetchBiliTargetMeta.mockReset();
  gateway.fetchSubtitleBundle.mockReset();
  gateway.contentFetchJson.mockReset();
  gateway.readRuntimeVideoDuration.mockReset().mockReturnValue(0);
});

describe("fetcher 多形态 B 站路由支持（av / bangumi / cheese / medialist）", () => {
  it("/video/av<aid>：无宿主 BV 时走 fetchBiliTargetMeta 消解为权威 BV，绝不存 av~", async () => {
    setLocationUrl("https://www.bilibili.com/video/av170001/?p=1");
    gateway.fetchBiliTargetMeta.mockResolvedValue({
      aid: "170001",
      bvid: "BV17x411w7KC",
      storageBvid: "BV17x411w7KC",
      contentKind: "ugc",
      title: "旧 av 视频",
      author: "老UP",
      description: "",
      uploadDate: "2020-01-01",
      defaultCid: "279786",
      defaultDuration: 300,
      pages: [{ cid: "279786", page: 1, part: "P1", duration: 300 }],
      tags: ["怀旧"],
      tagsStatus: "present"
    });
    gateway.fetchSubtitleBundle.mockResolvedValue({
      tracks: [
        {
          id: "sub-av",
          lan: "zh-CN",
          lanDoc: "中文",
          subtitleUrl: "https://i0.hdslb.com/av.json",
          source: "player-wbi-v2"
        }
      ],
      chapters: []
    });
    gateway.contentFetchJson.mockResolvedValue({ body: [{ from: 0, to: 280, content: "老视频字幕" }] });

    await fetcher.refreshClip();

    expect(gateway.fetchBiliTargetMeta).toHaveBeenCalledWith(
      gateway.contentFetchJson,
      { kind: "ugc-av", aid: "170001" }
    );
    expect(state.clip.bvid).toBe("BV17x411w7KC");
    expect(state.clip.aid).toBe("170001");
    expect(state.clip.contentKind).toBe("ugc");
    expect(state.clip.currentClipSignature).toBe("av170001|1");
    expect(state.clip.subtitleFetchState).toBe("ready");
  });

  it("/bangumi/play/ss<id>：读取 __NEXT_DATA__ 活动剧集提示并写入 pgc~<epId> 与签名", async () => {
    setLocationUrl("https://www.bilibili.com/bangumi/play/ss28228738");
    const nextScript = document.createElement("script");
    nextScript.id = "__NEXT_DATA__";
    nextScript.type = "application/json";
    nextScript.textContent = JSON.stringify({
      props: {
        pageProps: {
          epInfo: { id: 30002, cid: 60002 }
        }
      }
    });
    document.body.appendChild(nextScript);

    gateway.fetchBiliTargetMeta.mockResolvedValue({
      aid: "50002",
      bvid: "BV1pgc000002",
      storageBvid: "pgc~30002",
      contentKind: "bangumi",
      epId: "30002",
      seasonId: "28228738",
      seasonTitle: "某科学的超电磁炮",
      title: "某科学的超电磁炮 · 第2话",
      author: "哔哩哔哩番剧",
      description: "",
      uploadDate: "2024-05-01",
      defaultCid: "60002",
      defaultDuration: 1440,
      pages: [
        { cid: "60001", page: 1, part: "第1话", duration: 1440, epId: "30001", aid: "50001" },
        { cid: "60002", page: 2, part: "第2话", duration: 1440, epId: "30002", aid: "50002" }
      ],
      tags: [],
      tagsStatus: "unsupported"
    });
    gateway.fetchSubtitleBundle.mockResolvedValue({
      tracks: [
        {
          id: "sub-pgc",
          lan: "zh-CN",
          lanDoc: "中文",
          subtitleUrl: "https://i0.hdslb.com/pgc.json",
          source: "player-wbi-v2"
        }
      ],
      chapters: []
    });
    gateway.contentFetchJson.mockResolvedValue({ body: [{ from: 0, to: 1400, content: "番剧字幕" }] });

    await fetcher.refreshClip();

    expect(gateway.fetchBiliTargetMeta).toHaveBeenCalledWith(
      gateway.contentFetchJson,
      { kind: "bangumi", targetType: "ss", id: "28228738" },
      { activeEpId: "30002", activeCid: "60002" }
    );
    expect(state.clip.bvid).toBe("pgc~30002");
    expect(state.clip.contentKind).toBe("bangumi");
    expect(state.clip.epId).toBe("30002");
    expect(state.clip.seasonId).toBe("28228738");
    expect(state.clip.cid).toBe("60002");
    expect(state.clip.pageIndex).toBe(2);
    expect(state.clip.currentClipSignature).toBe("bangumi|ss|28228738|30002|60002");
    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledWith(gateway.contentFetchJson, {
      bvid: "BV1pgc000002",
      cid: "60002",
      aid: "50002",
      epId: "30002"
    });
  });

  it("/cheese/play/ep<id> 试看课时：透传 epId，不把试看字幕写入 (cheese~epId, cid) 缓存槽", async () => {
    setLocationUrl("https://www.bilibili.com/cheese/play/ep88002");
    gateway.fetchBiliTargetMeta.mockResolvedValue({
      aid: "77002",
      bvid: "",
      storageBvid: "cheese~88002",
      contentKind: "cheese",
      epId: "88002",
      seasonId: "9527",
      seasonTitle: "TypeScript 工程实践课",
      isPreview: true,
      title: "TypeScript 工程实践课 · 第2讲",
      author: "架构讲师",
      description: "",
      uploadDate: "",
      defaultCid: "99002",
      defaultDuration: 600,
      pages: [{ cid: "99002", page: 2, part: "第2讲", duration: 600, epId: "88002", aid: "77002", isPreview: true }],
      tags: [],
      tagsStatus: "unsupported"
    });
    const subUrl = "https://i0.hdslb.com/cheese-preview.json";
    gateway.fetchSubtitleBundle.mockResolvedValue({
      tracks: [
        {
          id: "sub-cheese",
          lan: "zh-CN",
          lanDoc: "中文",
          subtitleUrl: subUrl,
          source: "player-wbi-v2"
        }
      ],
      chapters: []
    });
    gateway.contentFetchJson.mockResolvedValue({ body: [{ from: 0, to: 580, content: "试看字幕" }] });

    await fetcher.refreshClip();

    expect(state.clip.bvid).toBe("cheese~88002");
    expect(state.clip.contentKind).toBe("cheese");
    expect(state.clip.isPreview).toBe(true);
    expect(state.clip.subtitleFetchState).toBe("ready");

    const cacheKey = cache.getSubtitleCacheKey({
      bvid: "cheese~88002",
      cid: "99002",
      identity: sourceKey.trackIdentity("sub-cheese", subUrl, "中文")
    });
    expect(await cache.loadSubtitleFromCache(cacheKey)).toBeNull();

    fetcher.resetClipState();
    expect(state.clip.contentKind).toBe("ugc");
    expect(state.clip.epId).toBe("");
    expect(state.clip.seasonId).toBe("");
    expect(state.clip.isPreview).toBe(false);
  });

  it("无单集参数的 /medialist/play/watchlater：给出友好错误且不发起元数据请求", async () => {
    setLocationUrl("https://www.bilibili.com/medialist/play/watchlater");

    await fetcher.refreshClip();

    expect(gateway.fetchVideoMeta).not.toHaveBeenCalled();
    expect(gateway.fetchBiliTargetMeta).not.toHaveBeenCalled();
    expect(state.clip.subtitleFetchState).toBe("error");
  });
});
