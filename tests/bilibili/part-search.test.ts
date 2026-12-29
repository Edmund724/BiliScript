import { describe, expect, it } from "vitest";
import { fetchBiliPartDirectory } from "@biliscript/core/bilibili/part-directory";
import { searchBiliPartSubtitles } from "@biliscript/core/bilibili/part-search";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import sample from "../fixtures/bilibili/part-search.json";

const { video, keyword, bodies, titleKeyword } = sample;
const { bvid, aid, duration, title } = video;
const first = { bvid, aid, title, duration };
const second = { bvid: "BV17x411w7KC", aid: 170002, title: "案例", duration: 80 };
const series = { kind: "series", mid: "41", seriesId: "52" } as const;
const bodyUrl = "https://aisubtitle.hdslb.com/bfs/subtitle/example.json";
const track = { lan: "zh-CN", id: "22", subtitle_url: bodyUrl };
const response = (data: unknown) => ({ code: 0, data });
const player = (subtitles: unknown[]) => response({ subtitle: { subtitles } });
const readCached = async () => null;
const directoryOf = () => fetchBiliPartDirectory(async () => response(video), { kind: "video", bvid });

function seriesPage(num: number, archives: unknown[], total: number) {
  return response({ archives, page: { num, total } });
}

function responses(items: unknown[], requests: URL[]): JsonTransport {
  return async url => {
    requests.push(new URL(url));
    return items.shift();
  };
}

function barrier() {
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release };
}

function heldNetwork() {
  const started = barrier();
  const finish = barrier();
  const calls: string[] = [];
  const get: JsonTransport = async (url, options) => {
    const cid = new URL(url).searchParams.get("cid");
    calls.push(cid ?? url);
    if (calls.length === 4) started.release();
    await finish.pending;
    options?.signal?.throwIfAborted();
    return player([]);
  };
  return { get, calls, started: started.pending, finish: finish.release };
}

describe("B 站分 P 和合集目录", () => {
  it("按合集分区顺序展开多 P，去重相同 BV 和 cid，保留目录序号及视频内页码", async () => {
    const single = { ...second, cid: 51, arc: { duration: 80 }, page: { page: 1, cid: 51, duration: 80 } };
    const ugc_season = { ep_count: 2, sections: [{ episodes: [single] }, { episodes: [video, single] }] };
    const requests: URL[] = [];
    const get = responses([response({ ...video, ugc_season })], requests);
    const directory = await fetchBiliPartDirectory(get, { kind: "season", bvid });
    expect(directory.totalDuration).toBe(230);
    expect(directory.entries).toHaveLength(6);
    expect(directory.entries[0]).toMatchObject({ index: 1, pageIndex: 1, cid: "51" });
    expect(directory.entries[5]).toMatchObject({ index: 2, pageIndex: 5, cid: "15", title: "入门课程 · AI 进阶" });
    expect(requests.map(url => url.pathname)).toEqual(["/x/web-interface/view"]);
  });

  it("内嵌合集缺集时从详情分页补齐，标题筛选后只展开候选 BV", async () => {
    const ugc_season = { mid: 7, id: 8, ep_count: 2, sections: [{ episodes: [video] }] };
    const requests: URL[] = [];
    const get = responses([
      response({ ...video, ugc_season }),
      response({ archives: [second], page: { total: 2, page_num: 1 } }),
      response({ archives: [first], page: { total: 2, page_num: 2 } }),
      response(video)
    ], requests);
    const directory = await fetchBiliPartDirectory(get, { kind: "season", bvid });
    expect(directory.totalDuration).toBe(230);
    expect(requests).toHaveLength(3);
    expect(requests[1]?.pathname).toBe("/x/polymer/web-space/seasons_archives_list");
    expect(requests[2]?.search).toBe("?mid=7&season_id=8&page_num=2&page_size=30");
    const results = await searchBiliPartSubtitles(get, {
      directory, keyword, titleKeyword: "入门", readCached: async () => bodies["11"]
    });
    expect(requests).toHaveLength(4);
    expect(requests[3]?.searchParams.get("bvid")).toBe(bvid);
    expect(results[0]).toMatchObject({ status: "filtered", entry: { bvid: second.bvid } });
    expect(results[5]).toMatchObject({ status: "covered", entry: { index: 2, pageIndex: 5, cid: "15" } });
  });

  it("系列超过 100 条继续分页，不重复计入相邻页重叠的视频", async () => {
    const archive = (id: number) => ({ ...first, aid: id, bvid: "BV" + String(id).padStart(10, "0") });
    const pages = Array.from({ length: 6 }, (_, i) =>
      seriesPage(i + 1, Array.from({ length: i === 5 ? 2 : 20 }, (_, j) => archive(Math.min(i * 20, 99) + j + 1)), 101)
    );
    const requests: URL[] = [];
    const directory = await fetchBiliPartDirectory(responses(pages, requests), series);
    expect(requests[5]?.pathname).toBe("/x/series/archives");
    expect(requests[5]?.search).toBe("?mid=41&series_id=52&pn=6&ps=20");
    expect(directory.entries).toHaveLength(101);
    expect(directory.entries[100]).toEqual({ ...archive(101), index: 101, aid: "101" });
    expect(directory.totalDuration).toBe(101 * duration);
  });

  it("内嵌合集的分 P 明细缺失时回落详情，受限视频不再请求或读取本地字幕", async () => {
    const incomplete = { ...first, arc: { videos: 5 }, pages: video.pages.slice(0, 1) };
    const ugc_season = { mid: 7, id: 8, ep_count: 1, sections: [{ episodes: [incomplete] }] };
    const requests: URL[] = [];
    const get = responses([
      response({ ...video, ugc_season }),
      response({ archives: [{ ...first, is_upower_exclusive: true }], page: { total: 1, page_num: 1 } }),
      response(video)
    ], requests);
    const directory = await fetchBiliPartDirectory(get, { kind: "season", bvid });
    const reads: string[] = [];
    const results = await searchBiliPartSubtitles(get, {
      directory, keyword,
      readCached: async (_bv, cid) => { reads.push(cid); return bodies["11"]; }
    });
    expect(results).toMatchObject([{ entry: { bvid }, status: "blocked" }]);
    expect(reads).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("系列目录明确标记试看时，不查视频详情，也不接受已有缓存作为全文", async () => {
    const requests: URL[] = [];
    const get = responses([seriesPage(1, [{ ...first, is_ugc_pay_preview: true }], 1), response(video)], requests);
    const directory = await fetchBiliPartDirectory(get, series);
    const results = await searchBiliPartSubtitles(get, {
      directory, keyword, readCached: async () => bodies["11"]
    });
    expect(results).toMatchObject([{ entry: { bvid }, status: "blocked" }]);
    expect(requests).toHaveLength(1);
  });

  it.each([seriesPage(2, [], 2), seriesPage(2, [first], 2), seriesPage(1, [second], 2)])(
    "空页、整页重复或错页拒绝作为完整目录 %#", async page => {
      const requests: URL[] = [];
      const get = responses([seriesPage(1, [first], 2), page], requests);
      await expect(fetchBiliPartDirectory(get, series)).rejects.toThrow("目录");
      expect(requests).toHaveLength(2);
    }
  );
});

describe("跨分 P 字幕检索", () => {
  it("字幕列表明确需要登录且不能匿名回退时，区分受限和无字幕", async () => {
    const directory = await directoryOf();
    const result = await searchBiliPartSubtitles(async () =>
      response({ need_login_subtitle: true, login_mid: 9, subtitle: { subtitles: [] } }),
      { directory, keyword, titleKeyword: "答疑", readCached }
    );
    expect(result[3]?.status).toBe("blocked");
  });

  it("按 BV 与 cid 命中缓存，筛标题后只下载未缓存字幕，区分无字幕和无命中", async () => {
    const directory = await directoryOf();
    expect(directory.totalDuration).toBe(150);
    const cache = new Map([
      [bvid + ":11", bodies["11"]], [bvid + ":15", bodies["15"]],
      [bvid + ":12", [{ from: 600, to: 601, content: "过期字幕" }]]
    ]);
    const calls: string[] = [];
    const reads: string[] = [];
    const results = await searchBiliPartSubtitles(async url => {
      const target = new URL(url).searchParams.get("cid") ?? url;
      calls.push(target);
      return new Map<string, unknown>([
        ["12", player([track])], ["13", player([])], [bodyUrl, { body: bodies["12"] }]
      ]).get(target);
    }, {
      directory, keyword, titleKeyword,
      readCached: async (bv, cid) => { reads.push(cid); return cache.get(bv + ":" + cid); }
    });
    expect(reads).toEqual(["11", "12", "13", "15"]);
    expect(calls).toEqual(["12", "13", bodyUrl]);
    expect(results).toEqual(sample.expected);
  });

  it("请求失败、列表字段缺失、受限与错误的字幕地址不误报无字幕，不触发转写", async () => {
    const directory = await directoryOf();
    const requests: string[] = [];
    const records = new Map<string, unknown>([
      ["11", { code: -352 }], ["12", response({})], ["13", response({ is_upower_exclusive: true })],
      ["14", player([{ ...track, subtitle_url: "https://example.org/unknown" }])], ["15", player([])]
    ]);
    const result = await searchBiliPartSubtitles(async url => {
      const req = new URL(url);
      requests.push(req.pathname);
      return records.get(req.searchParams.get("cid") ?? "");
    }, { directory, keyword, readCached });
    expect(result.map(row => row.status)).toEqual(["failed", "failed", "blocked", "failed", "no-subtitles"]);
    expect([...new Set(requests)]).toEqual(["/x/player/wbi/v2", "/x/player/v2"]);
  });

  it("仅四个并发，释放后继续拉取并按目录返回", async () => {
    const directory = await directoryOf();
    const network = heldNetwork();
    const task = searchBiliPartSubtitles(network.get, { directory, keyword, readCached });
    await network.started;
    expect(network.calls).toEqual(["11", "12", "13", "14"]);
    network.finish();
    const results = await task;
    expect(network.calls).toEqual(["11", "12", "13", "14", "15"]);
    expect(results.map(row => row.entry.index)).toEqual([1, 2, 3, 4, 5]);
  });

  it("在途请求尚未响应就可取消，迟到失败不启动重试或排队中的分 P", async () => {
    const directory = await directoryOf();
    const network = heldNetwork();
    const controller = new AbortController();
    const options = { directory, keyword, readCached, signal: controller.signal };
    const task = searchBiliPartSubtitles(network.get, options);
    await network.started;
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    network.finish();
    await expect(searchBiliPartSubtitles(network.get, options)).rejects.toMatchObject({ name: "AbortError" });
    expect(network.calls).toEqual(["11", "12", "13", "14"]);
  });

  it("命中缓存时取消也不再交付结果，空关键词不读缓存", async () => {
    const directory = await directoryOf();
    const controller = new AbortController();
    const reads: string[] = [];
    const requests: URL[] = [];
    const input = {
      directory, keyword, signal: controller.signal,
      readCached: async (_bv: string, cid: string) => {
        reads.push(cid);
        controller.abort();
        return bodies["11"];
      }
    };
    const get = responses([], requests);
    await expect(searchBiliPartSubtitles(get, { ...input, keyword: " " })).rejects.toThrow("关键词");
    expect(reads).toEqual([]);
    await expect(searchBiliPartSubtitles(get, input)).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toEqual(["11"]);
    expect(requests).toEqual([]);
  });
});
