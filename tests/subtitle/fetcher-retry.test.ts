// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi, type MockedObject } from "vitest";
import { resetModuleState } from "../setup.js";
import type { ReaderPresenterEvent } from "../../apps/extension/src/reader/event-bus.js";

vi.mock("../../apps/extension/src/bilibili/gateway.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/gateway.js")>();
  return {
    ...actual,
    fetchVideoMeta: vi.fn(),
    fetchSubtitleBundle: vi.fn(),
    fetchHotComments: vi.fn(async () => []),
    contentFetchJson: vi.fn(),
    readRuntimeVideoDuration: vi.fn(() => 300)
  };
});

const oldTrack = { id: "sub-1", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://i0.hdslb.com/sub-old.json", source: "player-wbi-v2" };
const freshTrack = { id: "sub-1", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://i0.hdslb.com/sub-fresh.json?auth_key=new", source: "player-wbi-v2" };
const goodBody = [{ from: 0, to: 200, content: "hello" }];

let fetcher: typeof import("../../apps/extension/src/subtitle/fetcher.js");
let state: (typeof import("@biliscript/reader/state/page-state"))["state"];
let gateway: MockedObject<typeof import("../../apps/extension/src/bilibili/gateway.js")>;
let presenterEvents: ReaderPresenterEvent[];

async function importEpoch() {
  fetcher = await import("../../apps/extension/src/subtitle/fetcher.js");
  state = (await import("@biliscript/reader/state/page-state")).state;
  const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
  gateway = vi.mocked(await import("../../apps/extension/src/bilibili/gateway.js"));

  presenterEvents = [];
  readerBus.subscribeReaderPresenter((event) => {
    presenterEvents.push(event);
  });

  gateway.fetchVideoMeta.mockReset();
  gateway.fetchSubtitleBundle.mockReset();
  gateway.fetchHotComments.mockReset().mockResolvedValue([]);
  gateway.contentFetchJson.mockReset();
  gateway.readRuntimeVideoDuration.mockReset().mockReturnValue(300);

  gateway.fetchVideoMeta.mockResolvedValue({
    aid: "123",
    title: "测试标题",
    author: "测试作者",
    description: "测试简介",
    uploadDate: "2026-01-01",
    defaultCid: "101",
    defaultDuration: 300,
    pages: [{ cid: "101", page: 1, part: "P1", duration: 300 }],
    tags: [],
    tagsStatus: "empty"
  });
}

beforeEach(async () => {
  resetModuleState();
  await importEpoch();
});

describe("retryWithFreshBundle：签名 URL 失效重试链（经 refreshClip 驱动）", () => {
  it("HTTP 403 触发：重取 bundle → 按原偏好重选同 id 轨 → 用新签名 URL 重试一次后成功", async () => {
    gateway.fetchSubtitleBundle
      .mockResolvedValueOnce({ tracks: [oldTrack], chapters: [] })
      .mockResolvedValueOnce({ tracks: [freshTrack], chapters: [] });
    gateway.contentFetchJson
      .mockRejectedValueOnce(new Error("HTTP 403"))
      .mockResolvedValueOnce({ body: goodBody });

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();

    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledTimes(2);
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(2);
    expect(gateway.fetchSubtitleBundle).toHaveBeenLastCalledWith(
      gateway.contentFetchJson,
      expect.objectContaining({ bvid: "BV1test000000", cid: "101", aid: "123" }),
      expect.any(Function)
    );
    expect(gateway.contentFetchJson.mock.calls[0][0]).toBe(oldTrack.subtitleUrl);
    expect(gateway.contentFetchJson.mock.calls[1][0]).toBe(freshTrack.subtitleUrl);
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual(goodBody);
    expect(state.clip.selectedSubtitleId).toBe("sub-1");
    expect(state.clip.selectedSubtitleUrl).toBe(freshTrack.subtitleUrl);
    expect(state.clip.selectedSubtitleLang).toBe("中文");
    expect(presenterEvents).toContainEqual({ kind: "subtitle-ready" });
  });

  it("SUBTITLE_DURATION_MISMATCH 触发：时长不匹配的 body 落到重试，新 bundle 重载成功", async () => {
    gateway.fetchSubtitleBundle
      .mockResolvedValueOnce({ tracks: [oldTrack], chapters: [] })
      .mockResolvedValueOnce({ tracks: [freshTrack], chapters: [] });
    gateway.contentFetchJson
      .mockResolvedValueOnce({ body: [{ from: 0, to: 10, content: "short" }] })
      .mockResolvedValueOnce({ body: goodBody });

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();

    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledTimes(2);
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(2);
    expect(state.clip.subtitleFetchState).toBe("ready");
    expect(state.clip.subtitleBody).toEqual(goodBody);
    expect(state.clip.selectedSubtitleUrl).toBe(freshTrack.subtitleUrl);
    expect(presenterEvents).toContainEqual({ kind: "subtitle-ready" });
  });

  it("重试仍失败：只重试一次，原始错误上抛并由 refreshClip 错误路径收尾", async () => {
    gateway.fetchSubtitleBundle.mockResolvedValue({ tracks: [oldTrack], chapters: [] });
    gateway.contentFetchJson.mockRejectedValue(new Error("HTTP 403"));

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();

    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledTimes(2);
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(2);
    expect(state.ui.statusText).toBe("抓取失败：HTTP 403");
    expect(state.clip.subtitleFetchState).toBe("error");
    expect(state.clip.noSubtitleReason).toBe(null);
    expect(presenterEvents).toContainEqual({ kind: "reset" });
  });

  it("重抓 bundle 无任何轨道：无合适轨，抛触发重试的原始错误，不再尝试加载 body", async () => {
    gateway.fetchSubtitleBundle
      .mockResolvedValueOnce({ tracks: [oldTrack], chapters: [] })
      .mockResolvedValueOnce({ tracks: [], chapters: [] });
    gateway.contentFetchJson.mockRejectedValue(new Error("HTTP 403"));

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();

    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledTimes(2);
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(1);
    expect(state.ui.statusText).toBe("抓取失败：HTTP 403");
    expect(state.clip.subtitleFetchState).toBe("error");
    expect(presenterEvents).toContainEqual({ kind: "reset" });
  });

  it("非重试类错误（无 HTTP 特征）不走重试链：bundle 只抓一次直接进错误路径", async () => {
    gateway.fetchSubtitleBundle.mockResolvedValue({ tracks: [oldTrack], chapters: [] });
    gateway.contentFetchJson.mockRejectedValue(new Error("字幕文件为空。"));

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();

    expect(gateway.fetchSubtitleBundle).toHaveBeenCalledTimes(1);
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(1);
    expect(state.ui.statusText).toBe("抓取失败：字幕文件为空。");
    expect(state.clip.subtitleFetchState).toBe("error");
    expect(presenterEvents).toContainEqual({ kind: "reset" });
  });

  it("refreshClip 默认命中本地字幕缓存；显式 forceRefresh: true 才绕过缓存走网络", async () => {
    gateway.fetchSubtitleBundle.mockResolvedValue({ tracks: [oldTrack], chapters: [] });
    gateway.contentFetchJson.mockResolvedValue({ body: goodBody });

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(1);

    await expect(fetcher.refreshClip()).resolves.toBeUndefined();
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(1);

    await expect(fetcher.refreshClip({ forceRefresh: true })).resolves.toBeUndefined();
    expect(gateway.contentFetchJson).toHaveBeenCalledTimes(2);
  });
});
