// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

describe("agent-bridge content-subtitles 轮询边界", () => {
  const remote = {
    site: "bilibili", bvid: "BV1test000000", cid: "101", pageIndex: 1, allowPrivate: false, allowTranscribe: false
  } as const;
  beforeEach(() => {
    (globalThis as unknown as { jsdom?: { reconfigure: (opts: { url: string }) => void } }).jsdom?.reconfigure({
      url: NORMAL_PAGE_URL
    });
    resetModuleState();
    setLocationUrl(NORMAL_PAGE_URL);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("远程只读可复用现成字幕，拒绝不匹配的目标和分 P", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { handleAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content.js");
    clipState.setBvid(remote.bvid);
    clipState.setCid(remote.cid);
    clipState.setPageIndex(1);
    clipState.setSubtitleBody([{ from: 0, to: 3, content: "已有字幕" }]);
    await expect(handleAgentBridgeSubtitles(remote)).resolves.toMatchObject({
      result: { subtitle: { items: [{ content: "已有字幕" }] } }
    });
    await expect(handleAgentBridgeSubtitles({ ...remote, bvid: "BV1other00000" })).rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handleAgentBridgeSubtitles({ ...remote, cid: "202" })).rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handleAgentBridgeSubtitles({ ...remote, pageIndex: 2 })).rejects.toMatchObject({ error_code: "INVALID_URL" });
  });

  it("按需加载桥接后，受限转写的消息响应保留错误分类和修复建议", async () => {
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");
    const reply = new Promise((resolve) => {
      expect(dispatchContentScriptMessage({ type: "agent-bridge-transcribe", remote }, resolve)).toBe(true);
    });
    await expect(reply).resolves.toMatchObject({
      ok: false,
      error: "当前远程连接未获语音转写权限。",
      error_code: "NO_SUBTITLE",
      retryable: false,
      repair_hint: expect.any(String)
    });
  });

  it("等待已有任务期间切换视频时，不返回另一条视频的字幕", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setBvid(remote.bvid);
    clipState.setCid(remote.cid);
    clipState.setPageIndex(1);
    clipState.setSubtitleFetchState("loading");
    clipState.setSubtitleBody([]);
    const result = getAgentBridgeSubtitles({ remote });
    const assertion = expect(result).rejects.toMatchObject({ error_code: "INVALID_URL" });
    setLocationUrl("https://www.bilibili.com/video/BV1other00000/");
    clipState.setBvid("BV1other00000");
    clipState.setCid("202");
    clipState.setSubtitleBody([{ from: 0, to: 3, content: "另一视频" }]);
    clipState.setSubtitleFetchState("ready");
    await Promise.all([vi.advanceTimersByTimeAsync(250), assertion]);
  });

  it("等待期间切换到报错的视频时，不透传新视频的错误详情", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setBvid(remote.bvid);
    clipState.setCid(remote.cid);
    clipState.setPageIndex(1);
    clipState.setSubtitleBody([]);
    clipState.setSubtitleFetchState("loading");
    const result = getAgentBridgeSubtitles({ remote }).catch((error: unknown) => error);
    setLocationUrl("https://www.bilibili.com/video/BV1other00000/");
    clipState.setBvid("BV1other00000");
    clipState.setCid("202");
    clipState.setNoSubtitleDetail("新视频专属错误");
    clipState.setSubtitleFetchState("error");
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toMatchObject({
      error_code: "INVALID_URL", message: expect.not.stringContaining("新视频专属错误")
    });
  });

  it.each([{}, { remote }, { remote: { ...remote, allowTranscribe: true } }])("页内无现成字幕时直接报告缺失，不启动全页刷新 %j", async options => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setBvid(remote.bvid);
    clipState.setCid(remote.cid);
    clipState.setPageIndex(1);
    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);
    const before = clipState.fetchRunId;
    await expect(getAgentBridgeSubtitles(options)).rejects.toMatchObject({ error_code: "NO_SUBTITLE" });
    expect(clipState.fetchRunId).toBe(before);
  });

  it("YouTube 读取空字幕时不启动页面抓取", async () => {
    const ytId = "abc_def-123";
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url: "https://www.youtube.com/watch?v=" + ytId
    });
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setSite("youtube");
    clipState.setBvid(ytId);
    clipState.setCid("yt");
    clipState.setSubtitleFetchState("empty");
    await expect(getAgentBridgeSubtitles()).rejects.toMatchObject({ error_code: "NO_SUBTITLE" });
  });

  it("YouTube 临时页可等候已安排的字幕预抓取，不触发刷新", async () => {
    const ytId = "abc_def-123";
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url: "https://www.youtube.com/watch?v=" + ytId
    });
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setSubtitleFetchState("idle");
    const before = clipState.fetchRunId;
    const pending = getAgentBridgeSubtitles();
    clipState.setSite("youtube");
    clipState.setBvid(ytId);
    clipState.setCid("yt");
    clipState.setSubtitleBody([{ from: 1, to: 4, content: "已有字幕" }]);
    clipState.setSubtitleFetchState("ready");
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toMatchObject({ bvid: ytId, subtitle: { items: [{ content: "已有字幕" }] } });
    expect(clipState.fetchRunId).toBe(before);
  });

  it("subtitleFetchState=loading 持续卡住时在有界超时后退出，不无限轮询", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles, WAIT_FOR_SUBTITLES_TIMEOUT_MS } = await import(
      "../../apps/extension/src/agent-bridge/content-subtitles.js"
    );

    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setPageIndex(1);
    clipState.setSubtitleFetchState("loading");
    clipState.setSubtitleBody([]);

    const pending = getAgentBridgeSubtitles();
    const assertion = expect(pending).rejects.toThrow("等待字幕抓取超时");

    await vi.advanceTimersByTimeAsync(WAIT_FOR_SUBTITLES_TIMEOUT_MS + 250);
    await assertion;
  });

  it("loading 在超时前就绪时立即返回字幕结果", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");

    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setPageIndex(1);
    clipState.setSubtitleFetchState("loading");
    clipState.setSubtitleBody([]);

    const pending = getAgentBridgeSubtitles();
    await vi.advanceTimersByTimeAsync(250);

    clipState.setSelectedSubtitleId("track-1");
    clipState.setSelectedSubtitleLang("中文");
    clipState.setSubtitleBody([{ from: 0, to: 5, content: "就绪句" }]);
    clipState.setSubtitleFetchState("ready");

    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toMatchObject({
      bvid: "BV1test000000",
      cid: "101",
      subtitle: {
        trackId: "track-1",
        language: "中文",
        items: [{ from: 0, to: 5, content: "就绪句" }]
      }
    });
  });

  it("B 站缓存评论向桥接保留来源、发布时间与楼中楼作者", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeComments } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    const comments = [
      {
        uname: "读者", like: 9, message: "怎么安装？", source: "hot", publishedAt: 1700000000,
        subReplies: [{ uname: "作者", isAuthor: true, message: "请用第二版", publishedAt: 1700000060 }]
      },
      { uname: "读者", like: 0, message: "今天又更新了", source: "latest", publishedAt: 1700000120 }
    ] satisfies Parameters<typeof clipState.setHotComments>[0];
    clipState.setHotComments(comments);
    await expect(getAgentBridgeComments()).resolves.toMatchObject({ comments });
  });

  it("YouTube 页内部分分片失败时，桥接转写不能把已有的片段标记为完成", async () => {
    const ytId = "abc_def-123";
    const url = "https://www.youtube.com/watch?v=" + ytId;
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({ url });
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { transcribeAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");
    const { registerSidePanelBridgeRuntime } = await import("../../apps/extension/src/shared/side-panel-runtime-hooks.js");
    clipState.setSite("youtube");
    clipState.setBvid(ytId);
    clipState.setCid("yt");
    const unregister = registerSidePanelBridgeRuntime({
      getVideoUrl: () => url,
      async fetchSubtitles() {
        const subtitleBody = [{ from: 1, to: 2, content: "部分字幕" }];
        clipState.setSelectedSubtitleId("asr");
        clipState.setSubtitleBody(subtitleBody);
        clipState.setAsrPartial({ failedChunks: 1, message: "转写不完整" });
        return { subtitleBody };
      }
    } as Parameters<typeof registerSidePanelBridgeRuntime>[0]);
    try {
      await expect(transcribeAgentBridgeSubtitles()).rejects.toThrow("分片");
    } finally {
      unregister();
    }
  });

  it("YouTube 页内返回原始 videoId、source=youtube 与热评，不混入 asr 或内部转义键", async () => {
    const ytId = "abc_def-123";
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url: `https://www.youtube.com/watch?v=${ytId}`
    });
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles, getAgentBridgeComments } = await import(
      "../../apps/extension/src/agent-bridge/content-subtitles.js"
    );

    clipState.setSite("youtube");
    clipState.setBvid(ytId);
    clipState.setCid("yt");
    clipState.setTitle("YT Video");
    clipState.setAuthor("YT Author");
    clipState.setVideoDuration(95);
    clipState.setSelectedSubtitleId("track-yt-auto");
    clipState.setSelectedSubtitleLang("英语（YouTube 自动）");
    clipState.setChapters([{ title: "Part 1", from: 0, to: 40 }]);
    clipState.setSubtitleBody([{ from: 2, to: 6, content: "Hello world" }]);
    clipState.setSubtitleFetchState("ready");
    clipState.setHotComments([{ uname: "alice", like: 12, message: "nice" }]);

    const subResult = await getAgentBridgeSubtitles();
    expect(subResult).toMatchObject({
      site: "youtube",
      bvid: ytId,
      cid: "yt",
      video: { site: "youtube", bvid: ytId, cid: "yt", title: "YT Video", author: "YT Author", duration: 95 },
      chapters: [{ title: "Part 1", from: 0, to: 40, source: "youtube" }],
      subtitle: {
        source: "youtube",
        trackId: "track-yt-auto",
        language: "英语（YouTube 自动）",
        items: [{ from: 2, to: 6, content: "Hello world" }]
      },
      subtitleSource: "ai_subtitle"
    });

    const commentResult = await getAgentBridgeComments();
    expect(commentResult).toMatchObject({
      site: "youtube",
      video: { site: "youtube", bvid: ytId, cid: "yt", title: "YT Video" },
      comments: [{ uname: "alice", like: 12, message: "nice" }],
      commentsStatus: "present"
    });
  });

  it("B 站页内按当前轨道区分 native_cc / ai_subtitle / offscreen_asr", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");

    clipState.setSite("bilibili");
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setPageIndex(1);
    clipState.setSubtitleFetchState("ready");
    clipState.setSubtitleBody([{ from: 0, to: 5, content: "第一句" }]);

    clipState.setSubtitles([
      { id: "t-cc", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://s/cc.json", origin: "bilibili" },
      { id: "t-ai", lan: "ai-zh", lanDoc: "中文（自动生成）", subtitleUrl: "https://s/ai.json", origin: "bilibili" }
    ]);

    clipState.setSelectedSubtitleId("t-cc");
    clipState.setSelectedSubtitleLang("中文");
    await expect(getAgentBridgeSubtitles()).resolves.toMatchObject({ subtitleSource: "native_cc" });

    clipState.setSelectedSubtitleId("t-ai");
    clipState.setSelectedSubtitleLang("中文（自动生成）");
    await expect(getAgentBridgeSubtitles()).resolves.toMatchObject({ subtitleSource: "ai_subtitle" });

    clipState.setSelectedSubtitleId("asr");
    clipState.setSelectedSubtitleLang("自配平台转写");
    await expect(getAgentBridgeSubtitles()).resolves.toMatchObject({
      subtitle: { source: "asr", trackId: "asr" },
      subtitleSource: "offscreen_asr"
    });
  });

  it("番剧与课堂页面兼容 pgc~/cheese~ 存储键、ss 入口及 canonical URL 快照", async () => {
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url: "https://www.bilibili.com/bangumi/play/ep5001"
    });
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { getAgentBridgeSubtitles } = await import("../../apps/extension/src/agent-bridge/content-subtitles.js");

    clipState.setSite("bilibili");
    clipState.setContentKind("bangumi");
    clipState.setEpId("5001");
    clipState.setSeasonId("9001");
    clipState.setBvid("pgc~5001");
    clipState.setCid("80001");
    clipState.setTitle("星际动画 第1话");
    clipState.setSelectedSubtitleId("t-pgc");
    clipState.setSelectedSubtitleLang("中文");
    clipState.setSubtitleBody([{ from: 0, to: 5, content: "番剧台词" }]);
    clipState.setSubtitleFetchState("ready");

    const bangumiSub = await getAgentBridgeSubtitles();
    expect(bangumiSub).toMatchObject({
      site: "bilibili",
      bvid: "pgc~5001",
      cid: "80001",
      video: {
        bvid: "pgc~5001",
        contentKind: "bangumi",
        epId: "5001",
        seasonId: "9001",
        url: "https://www.bilibili.com/bangumi/play/ep5001"
      }
    });

    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url: "https://www.bilibili.com/cheese/play/ss6001"
    });
    clipState.setContentKind("cheese");
    clipState.setEpId("3001");
    clipState.setSeasonId("6001");
    clipState.setBvid("cheese~3001");
    clipState.setCid("91001");
    clipState.setTitle("编译原理 第1讲");
    clipState.setSubtitleBody([{ from: 0, to: 8, content: "课程讲解" }]);
    clipState.setSubtitleFetchState("ready");

    const cheeseSub = await getAgentBridgeSubtitles();
    expect(cheeseSub).toMatchObject({
      site: "bilibili",
      bvid: "cheese~3001",
      cid: "91001",
      video: {
        bvid: "cheese~3001",
        contentKind: "cheese",
        epId: "3001",
        seasonId: "6001",
        url: "https://www.bilibili.com/cheese/play/ep3001"
      }
    });
  });
});
