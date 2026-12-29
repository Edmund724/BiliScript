import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { describe, expect, it, vi } from "vitest";
import {
  buildVideoDeepLink,
  parseCrossVideoTarget
} from "@biliscript/core/ai/cross-video-types";
import {
  clearWatchedLibraryVectorCacheForTests,
  searchWatchedLibrary,
  type WatchedLibraryStoreLike
} from "../../apps/extension/src/ai/watched-library-search.js";
import {
  createCrossVideoFetcher,
  type CrossVideoTabBridge
} from "../../apps/extension/src/ai/cross-video-fetcher.js";
import {
  createCrossVideoToolRuntime,
  FETCH_VIDEO_CONTEXT_TOOL_NAME,
  SEARCH_WATCHED_LIBRARY_TOOL_NAME
} from "../../apps/extension/src/ai/cross-video-tools.js";
import {
  parseTranscriptRangeArgs,
  READ_TRANSCRIPT_RANGE_TOOL_NAME,
  readTranscriptRangeFromBody
} from "@biliscript/core/ai/transcript-range-tool";
import { runToolLoop, type ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";
import type { ChatMessage } from "@biliscript/core/ai/types";
import type {
  AiArtifactRecord,
  ConversationMetaRecord,
  NoteHighlightBucketRecord,
  SubtitlePageRecord
} from "../../apps/extension/src/subtitle/idb-store.js";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { encodeVideoStorageBvid, YOUTUBE_UNIT_CID } from "@biliscript/reader/shared/site";
import { parseConversationId, parseVideoKey } from "@biliscript/core/shared/brand";
import sample from "../fixtures/bilibili/part-search.json";

function makePageRecord(
  bvid: string,
  cid: string,
  items: Array<{ from: number; to: number; content: string }>,
  lastUsed = 1000
): SubtitlePageRecord {
  return {
    id: `${bvid}:${cid}`,
    bvid,
    cid,
    rawTracks: {
      "raw:zh": {
        trackKey: "raw:zh",
        lang: "zh-CN",
        items,
        updatedAt: lastUsed
      }
    },
    segmentedTracks: {},
    translatedTracks: {},
    estimatedBytes: 1024,
    createdAt: lastUsed,
    updatedAt: lastUsed,
    lastUsed
  };
}

function makeConversationMeta(input: {
  id: string;
  site: "bilibili" | "youtube";
  bvid: string;
  cid: string;
  title: string;
  url: string;
  pageIndex?: number;
  updatedAt?: number;
}): ConversationMetaRecord {
  return {
    id: parseConversationId(input.id)!,
    kind: "chat",
    title: input.title,
    contextKey: `${input.site}:${input.bvid}:${input.cid}`,
    contextTitle: input.title,
    contextUrl: input.url,
    isVideoContext: true,
    site: input.site,
    bvid: input.bvid,
    cid: input.cid,
    contextRef: {
      title: input.title,
      url: input.url,
      bvid: input.bvid,
      cid: input.cid,
      ...(input.pageIndex ? { pageIndex: input.pageIndex } : {})
    },
    messageCount: 2,
    recordCount: 2,
    hasImages: false,
    createdAt: input.updatedAt ?? 1000,
    updatedAt: input.updatedAt ?? 1000
  };
}

function makeMemoryStore(seed: {
  pages?: SubtitlePageRecord[];
  artifacts?: AiArtifactRecord[];
  conversations?: ConversationMetaRecord[];
  highlights?: NoteHighlightBucketRecord[];
}): WatchedLibraryStoreLike & {
  getPageRecord: (bvid: string, cid: string) => Promise<SubtitlePageRecord | null>;
} {
  const pages = seed.pages ?? [];
  const artifacts = seed.artifacts ?? [];
  const conversations = seed.conversations ?? [];
  const highlights = seed.highlights ?? [];
  return {
    getPageRecord: async (bvid, cid) => pages.find((p) => p.bvid === bvid && p.cid === cid) ?? null,
    listPageRecords: async () => pages,
    listAllAiArtifacts: async () => artifacts,
    listConversationMetas: async () => conversations,
    listNoteHighlights: async () => highlights
  };
}

function makeEmptyTabBridge(overrides: Partial<CrossVideoTabBridge> = {}): CrossVideoTabBridge {
  return {
    listTabs: vi.fn(async () => []),
    getTabSubtitles: vi.fn(async () => null),
    collectYoutubeTempTab: vi.fn(async () => null),
    ...overrides
  };
}

describe("跨视频目标解析与深链构造", () => {
  it("准确解析 B 站 BV/链接/分P、YouTube 链接/ID/存储键与 tab:<id>", () => {
    expect(parseCrossVideoTarget("https://www.bilibili.com/video/BV1xx411c7mD?p=3")).toMatchObject({
      kind: "bilibili",
      bvid: "BV1xx411c7mD",
      pageIndex: 3,
      url: "https://www.bilibili.com/video/BV1xx411c7mD/?p=3"
    });
    expect(parseCrossVideoTarget("https://youtu.be/dQw4w9WgXcQ?t=42")).toMatchObject({
      kind: "youtube",
      videoId: "dQw4w9WgXcQ",
      storageBvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"),
      cid: YOUTUBE_UNIT_CID,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    });
    expect(parseCrossVideoTarget("tab:88")).toEqual({
      kind: "tab",
      tabId: 88,
      raw: "tab:88"
    });
    expect(
      parseCrossVideoTarget("P2", { site: "bilibili", bvid: "BV1xx411c7mD" })
    ).toMatchObject({
      kind: "current-bili-part",
      bvid: "BV1xx411c7mD",
      pageIndex: 2
    });
    expect(
      buildVideoDeepLink({ site: "bilibili", bvid: "BV1xx411c7mD", pageIndex: 2, fromSeconds: 95 })
    ).toBe("https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=95");
    expect(
      buildVideoDeepLink({ site: "youtube", videoId: "dQw4w9WgXcQ", fromSeconds: 125 })
    ).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=125s");
  });

  it("read_transcript_range 支持可选 video 参数并在截断续读提示中透传", () => {
    expect(parseTranscriptRangeArgs('{"from":"01:00","to":"02:00","video":"BV1xx411c7mD"}')).toEqual({
      from: 60,
      to: 120,
      video: "BV1xx411c7mD"
    });
    const dense = Array.from({ length: 12 }, (_, idx) => ({
      from: 60 + idx * 5,
      to: 64 + idx * 5,
      content: `跨片逐字稿第 ${idx + 1} 段详细推导与参数说明`.repeat(3)
    }));
    const res = readTranscriptRangeFromBody(
      dense,
      { from: 60, to: 120, video: "BV1xx411c7mD" },
      { maxChars: 340, videoLabel: "对比视频A" }
    );
    expect(res.truncated).toBe(true);
    expect(res.content).toContain("视频「对比视频A」逐字稿");
    expect(res.content).toContain('video="BV1xx411c7mD"');
  });
});

describe("search_part_subtitles 全集定位", () => {
  const { video, keyword, bodies } = sample;

  function searchWith(get: JsonTransport, signal?: AbortSignal) {
    const runtime = createCrossVideoToolRuntime({
      store: makeMemoryStore({ pages: [makePageRecord(video.bvid, "12", bodies["12"])] }),
      biliTransport: get, tabBridge: makeEmptyTabBridge(), currentSite: "bilibili", currentBvid: video.bvid,
      ...(signal ? { signal } : {})
    });
    const tool = runtime.descriptors.find(t => t.name === "search_part_subtitles")!;
    const parsedArgs = { keyword, scope: "video", titleKeyword: "应用" };
    const rawArguments = JSON.stringify(parsedArgs);
    return async () => tool.execute({
      call: { id: "parts", type: "function", function: { name: tool.name, arguments: rawArguments } },
      parsedArgs, rawArguments, hopIndex: 0, emitStatus() {}, emitNotice() {}
    });
  }

  it("按 BV 和 cid 复用缓存，引用可点击时间点，单轮不重复扫描", async () => {
    const requests: string[] = [];
    const search = searchWith(async url => {
      requests.push(url);
      return { code: 0, data: video };
    });
    const result = await search();
    expect(result.content).toContain(`[P2 · 0:03](https://www.bilibili.com/video/${video.bvid}/?p=2&t=3)`);
    expect(result.content).toContain("RELU 的输入");
    expect(result.content).toContain('"untrusted_content":true');
    expect((await search()).content).toContain("本轮已搜索");
    expect(requests).toEqual(["https://api.bilibili.com/x/web-interface/view?bvid=" + video.bvid]);
  });

  it("停止对话后未完成的目录请求不能交付结果", async () => {
    const controller = new AbortController();
    const search = searchWith(async () => {
      controller.abort();
      return { code: 0, data: video };
    }, controller.signal);
    await expect(search()).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("search_watched_library 跨视频混合检索", () => {
  it("用别名和同义词召回与原查询没有共同词的字幕", async () => {
    const store = makeMemoryStore({
      pages: [
        makePageRecord("BV1zz411c7mA", "201", [
          { from: 12, to: 18, content: "上海住宿每晚 600 元。" }
        ])
      ]
    });
    const runtime = createCrossVideoToolRuntime({ store, biliTransport: vi.fn(), tabBridge: makeEmptyTabBridge() });
    const search = runtime.descriptors.find((tool) => tool.name === SEARCH_WATCHED_LIBRARY_TOOL_NAME)!;
    const parsedArgs = { query: "魔都 酒店", expansionTerms: ["上海", "住宿"] };
    const rawArguments = JSON.stringify(parsedArgs);
    const result = await search.execute({
      call: { id: "alias", type: "function", function: { name: search.name, arguments: rawArguments } },
      rawArguments,
      parsedArgs,
      hopIndex: 0,
      emitStatus: vi.fn(),
      emitNotice: vi.fn()
    });
    expect(result.content).toContain("上海住宿每晚 600 元");
  });

  it("优先返回门牌号一致的原文，避免相似措辞和部分数字匹配干扰", async () => {
    const store = makeMemoryStore({
      pages: [
        makePageRecord("BV1zz411c7mB", "202", [
          { from: 10, to: 15, content: "魔都南京西路 188 号住酒店，一晚 900 元。" }
        ]),
        makePageRecord("BV1zz411c7mC", "203", [
          { from: 12, to: 18, content: "上海南京西路 88 号，住宿 600 元。" }
        ])
      ]
    });
    const result = await searchWatchedLibrary("魔都南京西路 88 号住酒店", store, {
      expansionTerms: ["上海", "住宿"],
      limit: 1
    });
    expect(result.hits[0]?.excerpt).toContain("88 号，住宿 600 元");
  });

  it("跨多支双站缓存视频、概览摘要与高亮批注召回相关证据并附带标题与深链", async () => {
    clearWatchedLibraryVectorCacheForTests();
    const ytBvid = encodeVideoStorageBvid("youtube", "abcDEF12345");
    const store = makeMemoryStore({
      pages: [
        makePageRecord("BV1aa411c7mA", "101", [
          { from: 12, to: 18, content: "今天讲 Rust 的所有权与借用检查器如何避免数据竞争。" },
          { from: 120, to: 130, content: "通过生命周期标注编译器在编译期保证内存安全。" }
        ], 2000),
        makePageRecord(ytBvid, YOUTUBE_UNIT_CID, [
          { from: 45, to: 55, content: "KV cache prefix locking keeps prompt caching hits stable across turns." },
          { from: 200, to: 215, content: "Static system prompts avoid invalidating prefix KV cache." }
        ], 3000)
      ],
      conversations: [
        makeConversationMeta({
          id: "conv_bili_1",
          site: "bilibili",
          bvid: "BV1aa411c7mA",
          cid: "101",
          title: "Rust 所有权深度讲解",
          url: "https://www.bilibili.com/video/BV1aa411c7mA"
        }),
        makeConversationMeta({
          id: "conv_yt_1",
          site: "youtube",
          bvid: ytBvid,
          cid: YOUTUBE_UNIT_CID,
          title: "Prompt Caching & KV Prefix Architecture",
          url: "https://www.youtube.com/watch?v=abcDEF12345"
        })
      ],
      highlights: [
        {
          videoKey: parseVideoKey("BV1aa411c7mA")!,
          site: "bilibili",
          bvid: "BV1aa411c7mA",
          updatedAt: 4000,
          items: [
            {
              id: "hl_1",
              text: "借用检查器核心规则：同一时刻只能有一个可变引用或多个不可变引用",
              from: 125,
              source: "subtitle",
              createdAt: 4000
            }
          ]
        }
      ]
    });

    const rustResult = await searchWatchedLibrary("借用检查器 可变引用 内存安全", store);
    expect(rustResult.scannedVideos).toBe(2);
    expect(rustResult.scannedHighlights).toBe(1);
    expect(rustResult.hits.some((h) => h.kind === "highlight" && h.bvid === "BV1aa411c7mA")).toBe(true);
    expect(rustResult.hits.some((h) => h.kind === "subtitle" && h.bvid === "BV1aa411c7mA")).toBe(true);
    expect(rustResult.formattedContent).toContain("Rust 所有权深度讲解");
    expect(rustResult.formattedContent).toContain("https://www.bilibili.com/video/BV1aa411c7mA/?t=");

    const ytResult = await searchWatchedLibrary("prefix KV cache prompt caching", store);
    expect(ytResult.hits[0]?.site).toBe("youtube");
    expect(ytResult.hits[0]?.title).toBe("Prompt Caching & KV Prefix Architecture");
    expect(ytResult.hits[0]?.deepLink).toContain("https://www.youtube.com/watch?v=abcDEF12345&t=");
  });
});

describe("fetch_video_context 双站未打开视频拉取与 YouTube 三级降级", () => {
  it("B 站未打开链接/分P直接走后台视频服务拉取元信息、分P与字幕", async () => {
    const biliTransport: JsonTransport = vi.fn(async (url: string) => {
      if (url.includes("/x/web-interface/view")) {
        return {
          code: 0,
          data: {
            aid: 9988,
            bvid: "BV1zz411c7mZ",
            title: "编译原理全套课程",
            owner: { name: "讲师甲" },
            desc: "简介",
            pubdate: 1700000000,
            cid: 201,
            duration: 600,
            pages: [
              { cid: 201, page: 1, part: "词法分析", duration: 300 },
              { cid: 202, page: 2, part: "语法分析", duration: 300 }
            ]
          }
        };
      }
      if (url.includes("/x/tag/archive/tags")) {
        return { code: 0, data: [] };
      }
      if (url.includes("/x/player/wbi/v2")) {
        return {
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                { id: 1, lan: "zh-CN", lan_doc: "中文", subtitle_url: "https://aisubtitle.hdslb.com/sub.json" }
              ]
            },
            view_points: [{ content: "LL(1) 分析表", from: 10, to: 180 }]
          }
        };
      }
      return {
        body: [
          { from: 10, to: 20, content: "第二P正式讲解 LL(1) 自顶向下语法分析。" },
          { from: 120, to: 135, content: "消除左递归是构造预测分析表的前提。" }
        ]
      };
    });

    const fetcher = createCrossVideoFetcher({
      store: makeMemoryStore({}),
      biliTransport,
      tabBridge: makeEmptyTabBridge(),
      currentContext: { site: "bilibili", bvid: "BV1zz411c7mZ", cid: "201" }
    });

    const { record } = await fetcher.fetchVideoContext("P2");
    expect(record.source).toBe("bilibili-api");
    expect(record.cid).toBe("202");
    expect(record.pageIndex).toBe(2);
    expect(record.pageTitle).toBe("语法分析");
    expect(record.pages).toHaveLength(2);
    expect(record.chapters[0]?.title).toBe("LL(1) 分析表");
    expect(record.subtitleItems).toHaveLength(2);
  });

  it("YouTube 未打开链接 Tier 1：官方 Gemini 原生协议优先走原生视频 URL 通道", async () => {
    const hostFetch = vi.fn();
    const tempTabCollect = vi.fn();
    const fetcher = createCrossVideoFetcher({
      store: makeMemoryStore({}),
      biliTransport: vi.fn(),
      tabBridge: makeEmptyTabBridge({ collectYoutubeTempTab: tempTabCollect }),
      hostClient: { fetchPublicVideoSubtitles: hostFetch },
      provider: {
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash"
      },
      fetchYoutubeOembed: vi.fn(async () => ({ title: "Attention Is All You Need", author: "AI Lab" }))
    });

    const { record, tiersAttempted } = await fetcher.fetchVideoContext("https://youtu.be/dQw4w9WgXcQ");
    expect(record.source).toBe("gemini-native-video");
    expect(record.nativeVideoPart).toEqual({
      fileUri: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      mode: "STATIC"
    });
    expect(record.title).toBe("Attention Is All You Need");
    expect(tiersAttempted).toContain("tier1:gemini-native-video");
    expect(hostFetch).not.toHaveBeenCalled();
    expect(tempTabCollect).not.toHaveBeenCalled();
  });

  it("YouTube 未打开链接 Tier 2：非官方 Gemini 且 Bridge 在线时委派宿主机 video.publicSubtitles", async () => {
    const tempTabCollect = vi.fn();
    const hostFetch = vi.fn(async () => ({
      site: "youtube" as const,
      video: {
        site: "youtube" as const,
        bvid: encodeVideoStorageBvid("youtube", "dQw4w9WgXcQ"),
        aid: "",
        cid: YOUTUBE_UNIT_CID,
        title: "Bridge Fetched Video",
        author: "Creator",
        description: "",
        uploadDate: "",
        duration: 210,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "unsupported" as const
      },
      pages: [],
      chapters: [{ title: "Intro", from: 0, to: 60, source: "youtube" as const }],
      subtitle: {
        source: "youtube",
        trackId: "en",
        language: "en",
        items: [{ from: 5, to: 12, content: "Fetched via host bridge public subtitles." }]
      },
      availableTracks: []
    }));

    const fetcher = createCrossVideoFetcher({
      store: makeMemoryStore({}),
      biliTransport: vi.fn(),
      tabBridge: makeEmptyTabBridge({ collectYoutubeTempTab: tempTabCollect }),
      hostClient: { fetchPublicVideoSubtitles: hostFetch },
      provider: {
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o"
      }
    });

    const { record, tiersAttempted } = await fetcher.fetchVideoContext("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(record.source).toBe("bridge-host");
    expect(record.title).toBe("Bridge Fetched Video");
    expect(record.subtitleItems[0]?.content).toContain("host bridge");
    expect(tiersAttempted).toEqual(["open-tab", "tier2:bridge-host"]);
    expect(tempTabCollect).not.toHaveBeenCalled();
  });

  it("YouTube 未打开链接 Tier 3：Bridge 离线/失败时自动降级到静音非激活临时标签页采集", async () => {
    const hostFetch = vi.fn(async () => {
      throw new Error("本地 Agent Bridge 未连接");
    });
    const tempTabCollect = vi.fn(async () => ({
      site: "youtube" as const,
      bvid: encodeVideoStorageBvid("youtube", "xyz12345678"),
      cid: YOUTUBE_UNIT_CID,
      pageIndex: 1,
      video: {
        site: "youtube" as const,
        bvid: encodeVideoStorageBvid("youtube", "xyz12345678"),
        aid: "",
        cid: YOUTUBE_UNIT_CID,
        title: "Temp Tab Collected Video",
        author: "YT Author",
        description: "",
        uploadDate: "",
        duration: 420,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "unsupported" as const
      },
      chapters: [],
      subtitle: {
        source: "youtube",
        trackId: "zh",
        language: "中文",
        items: [{ from: 30, to: 40, content: "通过静音临时后台标签页主世界采集器获得的字幕。" }]
      }
    }));

    const fetcher = createCrossVideoFetcher({
      store: makeMemoryStore({}),
      biliTransport: vi.fn(),
      tabBridge: makeEmptyTabBridge({ collectYoutubeTempTab: tempTabCollect }),
      hostClient: { fetchPublicVideoSubtitles: hostFetch },
      provider: {
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o"
      }
    });

    const { record, tiersAttempted } = await fetcher.fetchVideoContext("https://www.youtube.com/watch?v=xyz12345678");
    expect(record.source).toBe("youtube-temp-tab");
    expect(record.title).toBe("Temp Tab Collected Video");
    expect(record.subtitleItems[0]?.content).toContain("静音临时后台标签页");
    expect(tiersAttempted).toEqual(["open-tab", "tier2:bridge-host", "tier3:youtube-temp-tab"]);
    expect(tempTabCollect).toHaveBeenCalledWith(
      "https://www.youtube.com/watch?v=xyz12345678",
      expect.objectContaining({ timeoutMs: expect.any(Number) })
    );
  });
});

describe("runToolLoop 跨视频工具链闭环", () => {
  it("免批执行 search_watched_library -> fetch_video_context -> read_transcript_range(video)", async () => {
    const store = makeMemoryStore({
      pages: [
        makePageRecord("BV1other12345", "555", [
          { from: 10, to: 20, content: "对比视频里的基准测试耗时 12 毫秒。" },
          { from: 180, to: 195, content: "关键细节：开启零拷贝后吞吐量提升 3.4 倍。" }
        ], 5000)
      ],
      conversations: [
        makeConversationMeta({
          id: "conv_other",
          site: "bilibili",
          bvid: "BV1other12345",
          cid: "555",
          title: "零拷贝性能优化实测",
          url: "https://www.bilibili.com/video/BV1other12345"
        })
      ]
    });

    const runtime = createCrossVideoToolRuntime({
      store,
      biliTransport: vi.fn(),
      tabBridge: makeEmptyTabBridge(),
      currentSite: "bilibili",
      currentBvid: "BV1main123456",
      currentCid: "111",
      currentSubtitleBody: [{ from: 0, to: 10, content: "主视频字幕内容。" }]
    });

    const statuses: ToolStatusPayload[] = [];
    const seenMessages: ChatMessage[][] = [];
    const responses = [
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: {
                    name: SEARCH_WATCHED_LIBRARY_TOOL_NAME,
                    arguments: JSON.stringify({ query: "零拷贝 吞吐量" })
                  }
                }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "c2",
                  type: "function",
                  function: {
                    name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
                    arguments: JSON.stringify({ target: "BV1other12345" })
                  }
                },
                {
                  id: "c3",
                  type: "function",
                  function: {
                    name: READ_TRANSCRIPT_RANGE_TOOL_NAME,
                    arguments: JSON.stringify({ from: 175, to: 200, video: "BV1other12345" })
                  }
                }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: "对比完成：开启零拷贝后吞吐量提升 3.4 倍。"
            }
          }
        ]
      }
    ];
    let turnIdx = 0;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || "{}")) as { messages: ChatMessage[] };
      seenMessages.push(parsed.messages);
      const payload = responses[turnIdx++]!;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const approvalSpy = vi.fn();
    const answer = await runToolLoop({
      requestProfile: {
        provider: { protocol: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-4o" },
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl: fetchImpl as unknown as typeof fetch })
      },
      messages: [
        { role: "system", content: "系统提示" },
        { role: "user", content: "对比我之前看过的零拷贝视频" }
      ],
      maxToolCalls: 0,
      executeSearch: vi.fn(),
      readTranscriptRange: runtime.readTranscriptRange,
      extraTools: runtime.descriptors,
      requestApproval: approvalSpy,
      onToolStatus: (p) => statuses.push(p)
    });

    expect(answer).toBe("对比完成：开启零拷贝后吞吐量提升 3.4 倍。");
    expect(approvalSpy).not.toHaveBeenCalled();
    expect(statuses.some((s) => s.tool === "custom_tool" && s.toolName === SEARCH_WATCHED_LIBRARY_TOOL_NAME && s.status === "done")).toBe(true);
    expect(statuses.some((s) => s.tool === "custom_tool" && s.toolName === FETCH_VIDEO_CONTEXT_TOOL_NAME && s.status === "done")).toBe(true);
    expect(statuses.some((s) => s.tool === "read_transcript_range" && s.status === "done")).toBe(true);

    const lastCallMsgs = seenMessages[2] ?? [];
    const rangeToolMsg = lastCallMsgs.find((m) => m.role === "tool" && m.tool_call_id === "c3");
    expect(rangeToolMsg?.content).toContain("开启零拷贝后吞吐量提升 3.4 倍");
  });

  it("当前位于 B 站 P2 时显式查询或精读 P1 不会误命中本地 P2 缓存与主视频字幕", async () => {
    const p2Body = [{ from: 10, to: 18, content: "这是 P2 缓存里的字幕内容" }];
    const p1Body = [{ from: 10, to: 18, content: "这是 P1 后台直拉的新字幕" }];
    const store = makeMemoryStore({
      pages: [makePageRecord("BV1multi12345", "222", p2Body, 5000)],
      conversations: [
        makeConversationMeta({
          id: "conv_p2",
          site: "bilibili",
          bvid: "BV1multi12345",
          cid: "222",
          title: "多P课程",
          url: "https://www.bilibili.com/video/BV1multi12345?p=2",
          pageIndex: 2,
          updatedAt: 5000
        })
      ]
    });

    const p1RouteEntries: Array<[string, unknown]> = [
      [
        "/x/web-interface/view",
        {
          code: 0,
          data: {
            bvid: "BV1multi12345",
            aid: 778899,
            cid: 111,
            title: "多P课程",
            owner: { name: "讲师" },
            duration: 300,
            pages: [
              { cid: 111, page: 1, part: "第一章 基础", duration: 150 },
              { cid: 222, page: 2, part: "第二章 进阶", duration: 150 }
            ]
          }
        }
      ],
      [
        "/x/player/wbi/v2",
        {
          code: 0,
          data: {
            subtitle: {
              subtitles: [{ lan: "zh-CN", lan_doc: "中文", subtitle_url: "https://i0.hdslb.com/p1.json" }]
            }
          }
        }
      ],
      ["p1.json", { body: p1Body }]
    ];
    const biliTransport = vi.fn(async (url: string) => {
      const matched = p1RouteEntries.find(([needle]) => url.includes(needle));
      return matched ? matched[1] : { code: -1 };
    });

    const runtime = createCrossVideoToolRuntime({
      store,
      biliTransport,
      tabBridge: makeEmptyTabBridge(),
      currentSite: "bilibili",
      currentBvid: "BV1multi12345",
      currentCid: "222",
      currentUrl: "https://www.bilibili.com/video/BV1multi12345?p=2",
      currentPageIndex: 2,
      currentSubtitleBody: p2Body
    });

    const p1Range = await runtime.readTranscriptRange({
      from: 0,
      to: 30,
      video: "BV1multi12345?p=1"
    });
    expect(p1Range.content).toContain("这是 P1 后台直拉的新字幕");
    expect(p1Range.content).not.toContain("P2 缓存");

    const p2Range = await runtime.readTranscriptRange({
      from: 0,
      to: 30,
      video: "P2"
    });
    expect(p2Range.content).toContain("这是 P2 缓存里的字幕内容");
    expect(biliTransport).toHaveBeenCalledWith(expect.stringContaining("cid=111"));
  });

  it("跨视频 read_transcript_range 将对话中止 signal 透传至 YouTube Tier 3 临时标签页", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const collectYoutubeTempTab = vi.fn(async (_url: string, opts?: { timeoutMs?: number; signal?: AbortSignal | null }) => {
      seenSignal = opts?.signal;
      return {
        site: "youtube" as const,
        bvid: encodeVideoStorageBvid("youtube", "sigTest1234"),
        cid: YOUTUBE_UNIT_CID,
        pageIndex: 1,
        video: {
          site: "youtube" as const,
          bvid: encodeVideoStorageBvid("youtube", "sigTest1234"),
          aid: "",
          cid: YOUTUBE_UNIT_CID,
          title: "Signal Video",
          author: "Ch",
          description: "",
          uploadDate: "",
          duration: 60,
          page: 1,
          pageCount: 1,
          tags: [],
          tagsStatus: "unsupported" as const
        },
        chapters: [],
        subtitle: {
          source: "youtube" as const,
          trackId: "en",
          language: "English",
          items: [{ from: 5, to: 12, content: "Aborted check line" }]
        }
      };
    });

    const runtime = createCrossVideoToolRuntime({
      store: makeMemoryStore({}),
      biliTransport: vi.fn(async () => ({ code: -1 })),
      signal: controller.signal,
      provider: { protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o" },
      tabBridge: makeEmptyTabBridge({ collectYoutubeTempTab })
    });

    const result = await runtime.readTranscriptRange({
      from: 0,
      to: 20,
      video: "https://www.youtube.com/watch?v=sigTest1234"
    });
    expect(seenSignal).toBe(controller.signal);
    expect(result.content).toContain("Aborted check line");
  });

  it("跨视频 B 站直拉支持课堂 cheese:ep 与裸 av 消解，且课堂走免 bvid 字幕查询", async () => {
    const requestedUrls: string[] = [];
    const biliTransport = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes("pugv/view/web/season")) {
        return {
          code: 0,
          data: {
            season_id: 6001,
            title: "数据库内核课",
            up_info: { uname: "讲师B" },
            user_status: { payed: 1 },
            episodes: [
              { id: 3009, aid: 90900, cid: 91900, title: "第1讲 B+树", duration: 600, status: 1 }
            ]
          }
        };
      }
      if (url.includes("x/web-interface/view?aid=170009")) {
        return {
          code: 0,
          data: {
            aid: 170009,
            bvid: "BV1av00000009",
            cid: 170900,
            title: "经典老视频",
            duration: 300,
            owner: { name: "UP主" },
            pages: [{ cid: 170900, page: 1, part: "P1", duration: 300 }]
          }
        };
      }
      if (url.includes("x/tag/archive/tags")) return { code: 0, data: [] };
      if (url.includes("x/player/wbi/v2")) {
        return {
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                { id_str: "sub-c", lan: "zh-CN", lan_doc: "中文", subtitle_url: "https://sub.example/c.json" }
              ]
            },
            view_points: []
          }
        };
      }
      if (url === "https://sub.example/c.json") {
        return { body: [{ from: 0, to: 12, content: "B+树索引分裂原理" }] };
      }
      throw new Error(`unexpected ${url}`);
    });

    const fetcher = createCrossVideoFetcher({
      store: makeMemoryStore({}),
      biliTransport,
      tabBridge: makeEmptyTabBridge()
    });

    const cheese = await fetcher.fetchVideoContext("cheese:ep3009");
    expect(cheese.record).toMatchObject({
      site: "bilibili",
      bvid: "cheese~3009",
      cid: "91900",
      url: "https://www.bilibili.com/cheese/play/ep3009"
    });
    expect(requestedUrls.some((u) => u.includes("x/player/wbi/v2") && !u.includes("bvid=") && u.includes("cid=91900"))).toBe(true);

    const av = await fetcher.fetchVideoContext("av170009");
    expect(av.record).toMatchObject({
      site: "bilibili",
      bvid: "BV1av00000009",
      cid: "170900",
      url: "https://www.bilibili.com/video/BV1av00000009/"
    });
  });

  it("searchWatchedLibrary 检索番剧与课堂本地缓存时不暴露 pgc~/cheese~ 存储键前缀", async () => {
    const store = makeMemoryStore({
      pages: [
        makePageRecord("pgc~229832", "88101", [
          { from: 12, to: 24, content: "番剧里的关键伏笔：时空门坐标校准完成。" }
        ], 9000),
        makePageRecord("cheese~3009", "91900", [
          { from: 30, to: 45, content: "课堂核心要点：时空门坐标校准与事务隔离等级。" }
        ], 9500)
      ]
    });

    const result = await searchWatchedLibrary("时空门坐标校准", store);
    expect(result.hits.length).toBe(2);
    expect(result.formattedContent).toContain("bangumi:ep229832");
    expect(result.formattedContent).toContain("cheese:ep3009");
    expect(result.formattedContent).toContain("https://www.bilibili.com/bangumi/play/ep229832?t=12");
    expect(result.formattedContent).toContain("https://www.bilibili.com/cheese/play/ep3009?t=30");
    expect(result.formattedContent).not.toContain("pgc~");
    expect(result.formattedContent).not.toContain("cheese~");
  });
});
