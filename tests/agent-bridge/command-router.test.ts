import { executeBridgeTool } from "../../skills/biliscript/scripts/biliscript.mjs";
import { describe, expect, it, vi } from "vitest";
import {
  createAgentBridgeCommandRouter,
  type AgentBridgeHostAdapter,
  type AgentBridgeTabMessage
} from "../../apps/extension/src/agent-bridge/command-router.js";
import { createBiliReader } from "../../apps/extension/src/agent-bridge/offscreen-read.js";
import type { AgentBridgeVideoService } from "../../apps/extension/src/agent-bridge/video-service.js";

function createVideoServiceStub(overrides: Partial<AgentBridgeVideoService> = {}): AgentBridgeVideoService {
  return {
    getAsrDiagnostics: vi.fn(async () => ({
      configured: false,
      ready: false,
      autoFallback: false,
      providerCount: 0,
      hasApiKey: false,
      issue: "no-provider" as const
    })),
    resolveVideoInfo: vi.fn(),
    completeContentSubtitles: vi.fn(),
    getSubtitles: vi.fn(),
    transcribeVideo: vi.fn(),
    getComments: vi.fn(),
    getVideoBundle: vi.fn(),
    ...overrides
  };
}

function createHostStub(overrides: Partial<AgentBridgeHostAdapter> = {}): AgentBridgeHostAdapter {
  return {
    queryTabs: vi.fn(async () => []),
    getTab: vi.fn(async (tabId: number) => ({ id: tabId } as chrome.tabs.Tab)),
    sendTabMessage: vi.fn(async () => undefined) as AgentBridgeHostAdapter["sendTabMessage"],
    captureOffscreenFrames: vi.fn(async () => {
      throw new Error("unexpected captureOffscreenFrames");
    }),
    createTab: vi.fn(async (props) => ({ id: 999, windowId: 1, url: props.url, active: props.active !== false }) as chrome.tabs.Tab),
    updateTab: vi.fn(async (tabId, props) => ({ id: tabId, windowId: 1, url: props.url, active: props.active }) as chrome.tabs.Tab),
    focusWindow: vi.fn(async () => {}),
    seekTabVideo: vi.fn(async () => false),
    ...overrides
  };
}

describe("远程视频目标", () => {
  const remote = { allowPrivate: false, allowTranscribe: false };
  const youtube = { site: "youtube", bvid: "abc_def-123", cid: "yt", pageIndex: 1 };
  const ytUrl = "https://www.youtube.com/watch?v=abc_def-123";
  const bili = { site: "bilibili", bvid: "BV1one000001", cid: "102", pageIndex: 2 };
  const biliUrl = "https://www.bilibili.com/video/BV1one000001/?p=2";
  const subtitle = { source: "native", trackId: "t", language: "中文", items: [{ from: 1, to: 2, content: "字幕" }] };

  function tabHost(url: string, snapshot: object, replies: Record<string, unknown> = {}) {
    const tab = { id: 7, url } as chrome.tabs.Tab;
    return createHostStub({
      queryTabs: async () => [tab],
      getTab: async () => tab,
      sendTabMessage: vi.fn(async (_tabId: number, msg: AgentBridgeTabMessage) =>
        msg.type === "agent-bridge-snapshot" ? { ok: true, snapshot } : replies[msg.type]
      ) as AgentBridgeHostAdapter["sendTabMessage"]
    });
  }

  function biliRouter(host: AgentBridgeHostAdapter, identity: object = { bvid: bili.bvid, aid: 170001 }) {
    return createAgentBridgeCommandRouter({
      host,
      transport: async (input) => {
        switch (new URL(input).pathname) {
          case "/x/web-interface/view":
            return { code: 0, data: {
              ...identity, cid: 101,
              pages: [{ cid: 101, page: 1 }, { cid: 102, page: 2 }]
            } };
          case "/x/player/wbi/v2":
            return { code: 0, data: { subtitle: { subtitles: [
              { id_str: "t", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//i0.hdslb.com/remote.json" }
            ] } } };
          case "/remote.json":
            return { body: subtitle.items };
          default:
            return { code: 0, data: [] };
        }
      }
    });
  }

  describe("远程绑定", () => {
    const account = { code: 0, data: { isLogin: true, mid: 12345, uname: "  测试账号 " } };
    const guest = { code: -101, data: { isLogin: false } };
    const denied = { error_code: "AUTH_REQUIRED", retryable: false };

    async function clearProfile() {
      await chrome.storage.local.remove(Object.keys(await chrome.storage.local.get(null)));
    }

    it("只查询实例标识时不访问 B 站或返回账号", async () => {
      const transport = vi.fn().mockResolvedValue(account);
      const router = createAgentBridgeCommandRouter({ transport });
      const result = await router.execute("remote-identity", { profileOnly: true });
      expect(result).toEqual({ instanceId: expect.stringMatching(/^[a-f0-9]{32}$/) });
      expect(transport).not.toHaveBeenCalled();
    });

    it("并发探测、重连复用本地 ID，同账号不同 Profile 独立生成", async () => {
      const probe = () => createAgentBridgeCommandRouter({ transport: async () => account }).execute("remote-identity");
      const [first, concurrent] = await Promise.all([probe(), probe()]);
      expect(first).toEqual({
        instanceId: expect.stringMatching(/^[a-f0-9]{32}$/), mid: 12345, uname: "测试账号", browser: expect.any(String)
      });
      expect(concurrent).toEqual(first);
      expect(await probe()).toEqual(first);
      expect(await chrome.storage.sync.get(null)).toEqual({});
      expect(Object.values(await chrome.storage.local.get(null))).toEqual([expect.stringMatching(/^[a-f0-9]{32}$/)]);
      await clearProfile();
      expect(await probe()).not.toEqual(first);
    });

    it.each([
      [guest, 0],
      [{ code: 0, data: { isLogin: false } }, 0],
      [{ code: -352, data: { isLogin: false } }, null],
      [{ code: -101, data: { isLogin: false, mid: 12345 } }, null],
      [{ code: 0, data: { isLogin: true, mid: 0 } }, null],
      [{ code: 0, data: { isLogin: true, mid: 2 ** 53 } }, null],
      [{ code: 0, data: {} }, null]
    ])("区分明确未登录与不可确认的响应 %j", async (response, mid) => {
      const router = createAgentBridgeCommandRouter({ transport: async () => response });
      await expect(router.execute("remote-identity")).resolves.toMatchObject({ mid, uname: "" });
    });

    it("未登录绑定遇到探测失败或登录后拒绝，不访问标签页", async () => {
      const transport = vi.fn().mockResolvedValue(guest);
      const host = createHostStub();
      const router = createAgentBridgeCommandRouter({ host, transport });
      const request = { binding: await router.execute("remote-identity"), command: "tabs" };
      await expect(router.execute("bound-request", request)).resolves.toEqual({ tabs: [] });
      transport.mockRejectedValueOnce(new Error("网络异常")).mockResolvedValue(account);
      vi.mocked(host.queryTabs).mockClear();
      await expect(router.execute("bound-request", request)).rejects.toMatchObject(denied);
      await expect(router.execute("bound-request", request)).rejects.toMatchObject(denied);
      expect(host.queryTabs).not.toHaveBeenCalled();
    });

    it("读取期间切换账号则丢弃结果，错误中不带账号信息", async () => {
      let nav = account;
      const host = createHostStub({ queryTabs: async () => {
        nav = { code: 0, data: { isLogin: true, mid: 67890, uname: "新账号" } };
        return [];
      } });
      const router = createAgentBridgeCommandRouter({ host, transport: async () => nav });
      const binding = await router.execute("remote-identity");
      await expect(router.execute("bound-request", { binding, command: "tabs" })).rejects.toMatchObject({
        ...denied, message: expect.not.stringMatching(/12345|67890|测试账号|新账号/)
      });
    });

    it.each(["bound-request", "remote-identity", "status", "open", "fetch", "transcribe"])(
      "拒绝嵌套命令 %s", async command => {
        const router = createAgentBridgeCommandRouter({ transport: async () => account });
        const binding = await router.execute("remote-identity");
        await expect(router.execute("bound-request", { binding, command })).rejects.toThrow("不支持");
      }
    );

    it("YouTube 仅显式链接跳过 UID 校验，仍受实例、转写权限限制", async () => {
      const host = tabHost(ytUrl, { ...youtube, remoteVideo: true }, {
        "agent-bridge-transcribe": { ok: true, result: { ...youtube, chapters: [], subtitle } }
      });
      const transport = vi.fn().mockResolvedValueOnce(account).mockRejectedValue(new Error("网络异常"));
      const router = createAgentBridgeCommandRouter({ host, transport });
      const binding = await router.execute("remote-identity");
      const request = { binding, command: "remote-video" };
      const allowed = { allowPrivate: true, allowTranscribe: true };
      const run = (options: object) => router.execute("bound-request", { ...request, options });
      await expect(run({ command: "fetch", tabId: 7, remote: allowed })).rejects.toMatchObject(denied);
      await expect(run({ command: "fetch", bvid: biliUrl, remote })).rejects.toMatchObject(denied);
      await expect(run({ command: "transcribe", bvid: ytUrl, remote })).rejects.toThrow("转写");
      const options = { command: "transcribe", bvid: ytUrl, remote: allowed };
      await expect(run(options)).resolves.toMatchObject({ subtitle });
      await clearProfile();
      await expect(run(options)).rejects.toMatchObject(denied);
    });
  });

  it.each([
    [{ command: "subtitles" }, "指定"],
    [{ command: "subtitles", tabId: 7 }, "标签页"],
    [{ command: "transcribe", bvid: ytUrl }, "转写"],
    [{ command: "frame", bvid: ytUrl, mode: "single" }, "当前帧"],
    [{ command: "fetch", bvid: "https://www.bilibili.com/read/cv123" }, "视频"]
  ] as const)("在读取标签页前拒绝无权限或无视频目标的请求 %j", async (options, message) => {
    const host = createHostStub();
    const router = createAgentBridgeCommandRouter({ host });
    await expect(router.execute("remote-video", { ...options, remote })).rejects.toThrow(message);
    expect(host.queryTabs).not.toHaveBeenCalled();
    expect(host.getTab).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...youtube }, "刷新"],
    [{ ...youtube, remoteVideo: true, bvid: "otherID-123" }, "目标"],
    [{ ...youtube, remoteVideo: true, cid: "other" }, "目标"],
    [{ ...youtube, remoteVideo: true, site: "bilibili" }, "目标"]
  ] as const)("拒绝旧脚本或已切换的 YouTube 快照 %j", async (snapshot, message) => {
    const host = tabHost(ytUrl, snapshot);
    const router = createAgentBridgeCommandRouter({ host });
    await expect(router.execute("remote-video", { command: "subtitles", bvid: ytUrl, remote })).rejects.toThrow(message);
    expect(host.sendTabMessage).toHaveBeenCalledTimes(1);
  });

  it("YouTube fetch 在字幕和评论都返回后拒绝串视频的评论", async () => {
    const host = tabHost(ytUrl, { ...youtube, remoteVideo: true }, {
      "agent-bridge-read-subtitles": { ok: true, result: { ...youtube, chapters: [], subtitle } },
      "agent-bridge-comments": { ok: true, result: {
        site: "youtube", video: { ...youtube, page: 1, bvid: "otherID-123" }, comments: []
      } }
    });
    const router = createAgentBridgeCommandRouter({ host });
    await expect(router.execute("remote-video", { command: "fetch", bvid: ytUrl, remote })).rejects.toThrow("目标");
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, { type: "agent-bridge-read-subtitles", remote: { ...remote, ...youtube } });
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, { type: "agent-bridge-comments", remote: { ...remote, ...youtube } });
  });

  it("异步 YouTube 转写先校验权限，仅报告阶段，不向页面传递任务参数", async () => {
    const host = tabHost(ytUrl, { ...youtube, remoteVideo: true }, {
      "agent-bridge-transcribe": { ok: true, result: { ...youtube, chapters: [], subtitle } }
    });
    const router = createAgentBridgeCommandRouter({ host });
    const request = { command: "transcribe", bvid: ytUrl, remote, trackProgress: true };
    const report = vi.fn();
    await expect(router.execute("remote-video", request, report)).rejects.toThrow("转写");
    expect(report).not.toHaveBeenCalled();
    const allowed = { ...remote, allowTranscribe: true };
    await router.execute("remote-video", { ...request, remote: allowed }, report);
    expect(report.mock.calls).toEqual([[{ stage: "preparing" }], [{ stage: "transcribing" }]]);
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, { type: "agent-bridge-transcribe", remote: { ...allowed, ...youtube } });
  });

  it("转写和截帧分别传递权限及完整目标，拒绝返回其他视频的帧", async () => {
    const allowed = { ...remote, allowTranscribe: true };
    const host = tabHost(ytUrl, { ...youtube, remoteVideo: true }, {
      "agent-bridge-transcribe": { ok: true, result: { ...youtube, chapters: [], subtitle } },
      "agent-bridge-frame": { ok: true, result: { ...youtube, bvid: "otherID-123", frames: [] } }
    });
    const router = createAgentBridgeCommandRouter({ host });
    await expect(router.execute("remote-video", { command: "transcribe", bvid: ytUrl, remote: allowed }))
      .resolves.toMatchObject({ subtitle });
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, { type: "agent-bridge-transcribe", remote: { ...allowed, ...youtube } });
    await expect(router.execute("remote-video", { command: "frame", bvid: ytUrl, targetTime: 0, remote }))
      .rejects.toThrow("目标");
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, expect.objectContaining({
      type: "agent-bridge-frame", remote: { ...remote, ...youtube }
    }));
  });

  it.each([{ bvid: "BV1two000002" }, { cid: "101" }, { pageIndex: 1 }])(
    "按原始 BV 和分 P 校验快照 %j", async (override) => {
      const host = tabHost(biliUrl, { ...bili, remoteVideo: true, ...override });
      await expect(biliRouter(host).execute("remote-video", { command: "subtitles", bvid: biliUrl, remote }))
        .rejects.toThrow("目标");
      expect(host.sendTabMessage).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [biliUrl, { aid: 170001 }],
    [biliUrl, { bvid: "invalid", aid: 170001 }],
    ["av170001", { bvid: bili.bvid }]
  ] as const)("拒绝缺少原始目标标识的元数据 %s %j", async (bvid, identity) => {
    const host = createHostStub();
    await expect(biliRouter(host, identity).execute("remote-video", { command: "subtitles", bvid, remote }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
    expect(host.queryTabs).not.toHaveBeenCalled();
  });

  it.each(["fetch", "subtitles"])("页内 %s 失联后继续读取后台原生字幕", async command => {
    const host = tabHost(biliUrl, { ...bili, remoteVideo: true });
    host.sendTabMessage = vi.fn(async (_id: number, message: AgentBridgeTabMessage) => {
      if (message.type === "agent-bridge-snapshot") return { ok: true, snapshot: { ...bili, remoteVideo: true } };
      throw new Error("The message port closed before a response was received.");
    }) as AgentBridgeHostAdapter["sendTabMessage"];
    await expect(biliRouter(host).execute("remote-video", {
      command, remote: { ...remote, allowTranscribe: true }, bvid: biliUrl
    })).resolves.toMatchObject({
      video: { bvid: bili.bvid, cid: "102", page: 2 },
      subtitle: { source: "player-wbi-v2", items: subtitle.items }
    });
  });

  it.each([undefined, { ok: false, error: "转写超时", error_code: "TIMEOUT", retryable: true }])(
    "已发送 YouTube 转写且无回执或超时时不提示自动重试 %j", async reply => {
      const host = tabHost(ytUrl, { ...youtube, remoteVideo: true }, { "agent-bridge-transcribe": reply });
      await expect(createAgentBridgeCommandRouter({ host }).execute("remote-video", {
        command: "transcribe", bvid: ytUrl, remote: { ...remote, allowTranscribe: true }
      })).rejects.toMatchObject({ error_code: "EXECUTION_UNKNOWN", retryable: false });
    }
  );

  it("保留 av 指定的分 P，拒绝内容页返回其他 cid", async () => {
    const url = "https://www.bilibili.com/video/av170001/?p=2";
    const host = tabHost(url, { ...bili, remoteVideo: true }, {
      "agent-bridge-read-subtitles": { ok: true, result: { ...bili, cid: "101", chapters: [], subtitle } }
    });
    await expect(biliRouter(host).execute("remote-video", { command: "subtitles", bvid: url, remote }))
      .rejects.toThrow("目标");
    expect(host.sendTabMessage).toHaveBeenCalledWith(7, { type: "agent-bridge-read-subtitles", remote: { ...remote, ...bili } });
  });

  it("不把不存在的分 P 解析为首个 cid", async () => {
    const router = biliRouter(createHostStub());
    await expect(router.execute("remote-video", { command: "subtitles", bvid: biliUrl.replace("p=2", "p=3"), remote }))
      .rejects.toThrow("目标");
  });

  it.each([biliUrl, "https://www.bilibili.com/video/av170001/?p=2"])("av 目标取当前帧时匹配 %s 并传入 BV 和 cid", async (tabUrl) => {
    const url = "https://www.bilibili.com/video/av170001/?p=2";
    const host = tabHost(tabUrl, { ...bili, remoteVideo: true }, {
      "agent-bridge-frame": { ok: true, result: { ...bili, frames: [] } }
    });
    const allowed = { ...remote, allowPrivate: true };
    await biliRouter(host).execute("remote-video", { command: "frame", bvid: url, remote: allowed });
    expect(host.sendTabMessage).toHaveBeenLastCalledWith(7, {
      type: "agent-bridge-frame", bvid: bili.bvid, cid: bili.cid, remote: { ...allowed, ...bili }
    });
  });

  it("远程历史截帧不借用其他 B 站页面", async () => {
    const host = tabHost("https://www.bilibili.com/video/BV1two000002/", { ...bili, remoteVideo: true });
    host.captureOffscreenFrames = async () => ({ site: "bilibili", bvid: bili.bvid, cid: bili.cid, frames: [] });
    await expect(biliRouter(host).execute("remote-video", { command: "frame", bvid: biliUrl, targetTime: 1, remote }))
      .resolves.toMatchObject({ bvid: bili.bvid, cid: bili.cid });
    expect(host.sendTabMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["fetch", false], ["fetch", true], ["subtitles", false], ["subtitles", true]
  ])("页内字幕未就绪时 %s 读取目标原生轨，转写授权 %s", async (command, allowTranscribe) => {
    const host = tabHost(biliUrl, { ...bili, remoteVideo: true }, {
      "agent-bridge-read-subtitles": { ok: false, error_code: "NO_SUBTITLE", error: "页内字幕尚未就绪" }
    });
    await expect(biliRouter(host).execute("remote-video", {
      command, bvid: biliUrl, remote: { ...remote, allowTranscribe }, remoteMeta: { bvid: "BV1two000002", defaultCid: "101" }
    })).resolves.toMatchObject({
      video: { bvid: bili.bvid, cid: "102", page: 2 },
      subtitle: { source: "player-wbi-v2", items: subtitle.items }
    });
  });

  it("B 站页面尚未加载 cid 时跳过页内采集，按明确目标读取原生字幕", async () => {
    const host = tabHost(biliUrl, { ...bili, cid: "", subtitlesReady: false, remoteVideo: true });
    await expect(biliRouter(host).execute("remote-video", { command: "subtitles", bvid: biliUrl, remote }))
      .resolves.toMatchObject({ video: { cid: "102", page: 2 }, subtitle: { items: subtitle.items } });
    expect(host.sendTabMessage).toHaveBeenCalledTimes(1);
  });

  it("旧 B 站脚本不接收远程内容请求，授权标签页必须先刷新", async () => {
    const host = tabHost(biliUrl, bili);
    const router = biliRouter(host);
    await expect(router.execute("remote-video", { command: "subtitles", bvid: biliUrl, remote }))
      .resolves.toMatchObject({ subtitle: { items: subtitle.items } });
    await expect(router.execute("remote-video", {
      command: "subtitles", tabId: 7, remote: { ...remote, allowPrivate: true }
    })).rejects.toThrow("刷新");
    expect(host.sendTabMessage).toHaveBeenCalledTimes(2);
  });

  it("允许显式拼图采样，按标签页取当前帧须有私有权限", async () => {
    const host = tabHost(ytUrl, { ...youtube, duration: 100, remoteVideo: true }, {
      "agent-bridge-frame": { ok: true, result: { ...youtube, frames: [] } }
    });
    const router = createAgentBridgeCommandRouter({ host });
    await router.execute("remote-video", { command: "frame", bvid: ytUrl, mode: "storyboard", remote });
    expect(host.sendTabMessage).toHaveBeenLastCalledWith(7, expect.objectContaining({
      mode: "storyboard", durationSec: 100, remote: { ...remote, ...youtube }
    }));
    const allowed = { ...remote, allowPrivate: true };
    await router.execute("remote-video", { command: "frame", tabId: 7, remote: allowed });
    expect(host.sendTabMessage).toHaveBeenLastCalledWith(7, {
      type: "agent-bridge-frame", bvid: youtube.bvid, cid: "yt", remote: { ...allowed, ...youtube }
    });
  });

  it("番剧按 ep 而非默认第一页读取页内字幕", async () => {
    const url = "https://www.bilibili.com/bangumi/play/ep5002";
    const episode = { ...bili, bvid: "pgc~5002", epId: "5002", contentKind: "bangumi" };
    const host = tabHost(url, { ...episode, remoteVideo: true }, {
      "agent-bridge-read-subtitles": { ok: true, result: { ...episode, chapters: [], subtitle } }
    });
    const router = createAgentBridgeCommandRouter({
      host,
      transport: async () => ({ code: 0, result: {
        season_id: 4, episodes: [{ id: 5001, cid: 101, aid: 1 }, { id: 5002, cid: 102, aid: 2 }]
      } })
    });
    await expect(router.execute("remote-video", { command: "subtitles", bvid: url, remote }))
      .resolves.toMatchObject({ video: { bvid: episode.bvid, page: 2, cid: "102" }, subtitle });
  });
});

describe("Agent Bridge 命令路由", () => {
  it("tabs 标记当前窗口活动视频标签页为 active，并过滤无视频 ID 的 YouTube 标签页", async () => {
    const allTabs = [
      { id: 10, url: "https://www.bilibili.com/video/BV1one000001/", title: "后台", active: false },
      { id: 20, url: "https://www.bilibili.com/video/BV1two000002/", title: "活动", active: true },
      { id: 30, url: "https://www.youtube.com/watch", title: "YouTube", active: false }
    ] as chrome.tabs.Tab[];

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        queryTabs: vi.fn(async (queryInfo) => (queryInfo.active ? [allTabs[1]] : allTabs)),
        sendTabMessage: vi.fn(async (tabId: number) => {
          if (tabId === 30) {
            return { ok: true, snapshot: { site: "youtube", bvid: "", cid: "yt", title: "YouTube" } };
          }
          return { ok: false };
        }) as AgentBridgeHostAdapter["sendTabMessage"]
      }),
      videoService: createVideoServiceStub()
    });

    const result = (await router.execute("tabs")) as { tabs: Array<{ tabId: number; bvid: string; active?: boolean }> };
    expect(result.tabs).toHaveLength(2);
    expect(result.tabs[0]).toMatchObject({ tabId: 10, bvid: "BV1one000001" });
    expect(result.tabs[0].active).toBeUndefined();
    expect(result.tabs[1]).toMatchObject({ tabId: 20, bvid: "BV1two000002", active: true });
  });

  it("统一读取工具返回 B 站专栏图文及不可信评论，拒绝视频区间", async () => {
    const video = "https://www.bilibili.com/read/cv123";
    const responses = new Map<string, unknown>([
      ["/x/article/view", { code: 0, data: {
        id: 123, type: 0, title: "教程", author: { name: "作者", mid: 1234 },
        content: '<p>正文</p><img data-src="//i0.hdslb.com/bfs/article/example.jpg">'
      } }],
      ["/x/v2/reply/main", { code: 0, data: { replies: [
        { rpid: 8, ctime: 1700000000, content: { message: "更新修正" } }
      ] } }]
    ]);
    const router = createAgentBridgeCommandRouter({
      readBili: createBiliReader({ transport: async input => responses.get(new URL(input).pathname) ?? { code: -404 } })
    });
    const execute = (command: string, options?: Record<string, unknown>) => router.execute(command, options);
    const result = await executeBridgeTool("biliscript_fetch", { video }, execute);
    expect(result).toMatchObject({
      article: {
        kind: "column", id: "123", title: "教程", text: "正文",
        images: ["https://i0.hdslb.com/bfs/article/example.jpg"]
      },
      comments: [{ message: "更新修正" }],
      commentsStatus: "present",
      untrusted_content: true
    });
    expect(result.commentsContext).toContain("<untrusted_community_context");
    expect(result).not.toHaveProperty("subtitle");
    await expect(executeBridgeTool("biliscript_fetch", { video, from: 1 }, execute))
      .rejects.toThrow("去掉标签页和视频时间范围");
  });

  it("B 站 fetch/subtitles 为已打开标签页注入页内字幕采集，为未打开 BV 直接走 videoService", async () => {
    const getVideoBundle = vi.fn(async (_query, loadContent) => {
      const content = loadContent ? await loadContent() : null;
      return {
        video: {
          bvid: "BV1test000000",
          aid: "123",
          cid: "100",
          title: "视频",
          author: "作者",
          description: "",
          uploadDate: "",
          duration: 60,
          page: 1,
          pageCount: 1,
          tags: [],
          tagsStatus: "empty" as const
        },
        pages: [{ cid: "100", page: 1, part: "P1", duration: 60 }],
        chapters: content?.chapters || [],
        subtitle: content?.subtitle || { source: "bilibili", trackId: "t1", language: "中文", items: [] },
        comments: [{ uname: "用户", like: 5, message: "热评" }],
        commentsStatus: "present" as const,
        provenance: {
          subtitleSource: "native_cc" as const,
          timestampsReliable: true,
          tagsStatus: "empty" as const,
          commentsStatus: "present" as const
        }
      };
    });
    const completeContentSubtitles = vi.fn(async (_query, content) => ({
      video: {
        bvid: content.bvid,
        aid: "123",
        cid: content.cid,
        title: "视频",
        author: "作者",
        description: "",
        uploadDate: "",
        duration: 60,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "empty" as const
      },
      pages: [],
      chapters: content.chapters,
      subtitle: content.subtitle,
      provenance: {
        subtitleSource: "native_cc" as const,
        timestampsReliable: true,
        tagsStatus: "empty" as const,
        commentsStatus: "disabled" as const
      }
    }));
    const getSubtitles = vi.fn();

    const openTab = { id: 7, url: "https://www.bilibili.com/video/BV1open000000/" } as chrome.tabs.Tab;
    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        queryTabs: vi.fn(async () => [openTab]),
        getTab: vi.fn(async () => openTab),
        sendTabMessage: vi.fn(async (_tabId: number, msg: AgentBridgeTabMessage) => {
          if (msg.type === "agent-bridge-snapshot") {
            return { ok: true, snapshot: { bvid: "BV1open000000", cid: "100", title: "打开的视频" } };
          }
          if (msg.type === "agent-bridge-read-subtitles") {
            return {
              ok: true,
              result: {
                bvid: "BV1open000000",
                cid: "100",
                pageIndex: 1,
                chapters: [{ title: "章", from: 0, to: 10, source: "bilibili" }],
                subtitle: {
                  source: "bilibili",
                  trackId: "tab-t",
                  language: "中文",
                  items: [{ from: 1, to: 2, content: "句" }]
                }
              }
            };
          }
          return undefined;
        }) as AgentBridgeHostAdapter["sendTabMessage"]
      }),
      videoService: createVideoServiceStub({ getVideoBundle, completeContentSubtitles, getSubtitles })
    });

    const openFetch = await router.execute("fetch", { tabId: 7, from: 1, to: 5 });
    expect(openFetch).toMatchObject({
      chapters: [{ title: "章" }],
      subtitle: { trackId: "tab-t", items: [{ content: "句" }] },
      comments: [{ message: "热评" }]
    });

    await router.execute("fetch", { bvid: "BV1other00000" });
    expect(getVideoBundle).toHaveBeenNthCalledWith(2, expect.objectContaining({ bvid: "BV1other00000" }), undefined);

    const openSubtitles = await router.execute("subtitles", { tabId: 7 });
    expect(openSubtitles).toMatchObject({ subtitle: { trackId: "tab-t" } });
    expect(completeContentSubtitles).toHaveBeenCalledTimes(1);
    expect(getSubtitles).not.toHaveBeenCalled();
  });

  it("YouTube 已打开标签页支持 tabs/fetch/subtitles/comments/frame，拒绝未打开 URL 且不泄漏转义存储键", async () => {
    const ytId = "abc_def-123";
    const ytUrl = `https://www.youtube.com/watch?v=${ytId}`;
    let failComments = false;
    const getVideoBundle = vi.fn();

    const ytTab = { id: 12, url: ytUrl, title: "YT Demo - YouTube", active: true } as chrome.tabs.Tab;
    const emptyYtTab = { id: 13, url: "https://www.youtube.com/watch", title: "YouTube" } as chrome.tabs.Tab;

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        queryTabs: vi.fn(async (queryInfo) => (queryInfo.active ? [ytTab] : [ytTab, emptyYtTab])),
        getTab: vi.fn(async (tabId: number) => ({ id: tabId, url: ytUrl, title: "YT Demo - YouTube" } as chrome.tabs.Tab)),
        sendTabMessage: vi.fn(async (tabId: number, msg: AgentBridgeTabMessage) => {
          if (msg.type === "agent-bridge-snapshot") {
            if (tabId === 13) {
              return { ok: true, snapshot: { site: "youtube", bvid: "", cid: "yt", title: "YouTube" } };
            }
            return {
              ok: true,
              snapshot: {
                site: "youtube",
                bvid: ytId,
                cid: "yt",
                title: "YT Demo",
                currentTime: 18,
                duration: 120,
                subtitlesReady: true
              }
            };
          }
          if (msg.type === "agent-bridge-read-subtitles") {
            return {
              ok: true,
              result: {
                site: "youtube",
                bvid: ytId,
                cid: "yt",
                pageIndex: 1,
                video: {
                  site: "youtube",
                  bvid: ytId,
                  aid: "",
                  cid: "yt",
                  title: "YT Demo",
                  author: "Channel",
                  description: "desc",
                  uploadDate: "2026-01-01",
                  duration: 120,
                  page: 1,
                  pageCount: 1
                },
                chapters: [{ title: "Intro", from: 0, to: 30, source: "youtube" }],
                subtitle: {
                  source: "youtube",
                  trackId: "en-asr",
                  language: "英语（YouTube 自动）",
                  items: [
                    { from: 1, to: 3, content: "first" },
                    { from: 10, to: 15, content: "second" }
                  ]
                }
              }
            };
          }
          if (msg.type === "agent-bridge-comments") {
            if (failComments) {
              return { ok: false, error: "评论区已关闭" };
            }
            return {
              ok: true,
              result: {
                site: "youtube",
                video: {
                  site: "youtube",
                  bvid: ytId,
                  aid: "",
                  cid: "yt",
                  title: "YT Demo",
                  author: "Channel",
                  description: "desc",
                  uploadDate: "2026-01-01",
                  duration: 120,
                  page: 1,
                  pageCount: 1
                },
                comments: [{ uname: "viewer", like: 42, message: "great video" }]
              }
            };
          }
          if (msg.type === "agent-bridge-frame") {
            const frameTimes = msg.times ?? (msg.targetTime !== undefined ? [msg.targetTime] : [18]);
            return {
              ok: true,
              result: {
                site: "youtube",
                bvid: ytId,
                cid: "yt",
                frames: frameTimes.map((t) => ({
                  data: "/9j/2Q==",
                  anchorTime: t,
                  targetTime: t,
                  currentTime: 18
                }))
              }
            };
          }
          return undefined;
        }) as AgentBridgeHostAdapter["sendTabMessage"]
      }),
      videoService: createVideoServiceStub({ getVideoBundle })
    });

    const tabsResult = await router.listTabs();
    expect(tabsResult.tabs).toEqual([
      expect.objectContaining({ site: "youtube", tabId: 12, bvid: ytId, cid: "yt", active: true })
    ]);

    const fetchResult = await router.execute("fetch", { bvid: `https://youtu.be/${ytId}`, from: 8, to: 20 });
    expect(fetchResult).toMatchObject({
      video: { site: "youtube", bvid: ytId, cid: "yt", title: "YT Demo", tags: [], tagsStatus: "unsupported" },
      pages: [],
      chapters: [{ title: "Intro", source: "youtube" }],
      subtitle: { source: "youtube", items: [{ from: 10, to: 15, content: "second" }] },
      comments: [{ uname: "viewer", like: 42, message: "great video" }],
      commentsStatus: "present",
      provenance: {
        subtitleSource: "ai_subtitle",
        timestampsReliable: true,
        tagsStatus: "unsupported",
        commentsStatus: "present"
      }
    });
    expect(JSON.stringify(fetchResult)).not.toContain("yt~");
    expect(getVideoBundle).not.toHaveBeenCalled();

    const subtitlesResult = await router.execute("subtitles", { bvid: ytId, from: 0, to: 5 });
    expect(subtitlesResult).toMatchObject({
      subtitle: { items: [{ from: 1, to: 3, content: "first" }] },
      provenance: {
        subtitleSource: "ai_subtitle",
        timestampsReliable: true,
        tagsStatus: "unsupported",
        commentsStatus: "disabled"
      }
    });

    const commentsResult = await router.execute("comments", { tabId: 12 });
    expect(commentsResult).toMatchObject({
      video: { site: "youtube", bvid: ytId },
      comments: [{ uname: "viewer", like: 42 }],
      commentsStatus: "present",
      provenance: {
        subtitleSource: "none",
        timestampsReliable: false,
        tagsStatus: "unsupported",
        commentsStatus: "present"
      }
    });

    failComments = true;
    const fetchFallback = await router.execute("fetch", { bvid: ytId });
    expect(fetchFallback).toMatchObject({
      video: { site: "youtube", bvid: ytId },
      comments: [],
      commentsStatus: "fetch_failed",
      commentsError: "评论区已关闭",
      provenance: {
        subtitleSource: "ai_subtitle",
        timestampsReliable: true,
        tagsStatus: "unsupported",
        commentsStatus: "fetch_failed"
      }
    });

    await expect(
      router.execute("fetch", { bvid: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    ).rejects.toThrow("未在浏览器标签页中打开");

    await expect(router.execute("subtitles", { tabId: 12, from: 20, to: 10 })).rejects.toThrow("--to 不能小于 --from");

    const currentFrame = await router.execute("frame", { tabId: 12 });
    expect(currentFrame).toMatchObject({
      site: "youtube",
      bvid: ytId,
      cid: "yt",
      frames: [{ targetTime: 18, currentTime: 18 }]
    });

    const historicalFrame = await router.execute("frame", { tabId: 12, targetTime: 30 });
    expect(historicalFrame).toMatchObject({
      site: "youtube",
      bvid: ytId,
      cid: "yt",
      frames: [{ anchorTime: 30, targetTime: 30, currentTime: 18 }]
    });

    const multiFrame = await router.execute("frame", { tabId: 12, times: [30, 120], spanSeconds: 2 });
    expect(multiFrame).toMatchObject({
      site: "youtube",
      bvid: ytId,
      cid: "yt",
      frames: [
        { anchorTime: 30, targetTime: 30, currentTime: 18 },
        { anchorTime: 120, targetTime: 120, currentTime: 18 }
      ]
    });
  });

  it("B 站历史截帧在无可用 B 站标签页时回落到 captureOffscreenFrames 并透传 times / spanSeconds", async () => {
    const captureOffscreenFrames = vi.fn(async (input) => ({
      bvid: input.bvid,
      cid: input.cid,
      frames: (input.times ?? [input.targetTime ?? 0]).map((t: number) => ({
        data: "offscreen",
        anchorTime: t,
        targetTime: t,
        currentTime: t
      }))
    }));
    const resolveVideoInfo = vi.fn(async () => ({
      bvid: "BV1off000000",
      aid: "1",
      cid: "999",
      title: "",
      author: "",
      description: "",
      uploadDate: "",
      duration: 60,
      page: 1,
      pageCount: 1,
      tags: [],
      tagsStatus: "empty" as const
    }));

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        queryTabs: vi.fn(async () => [
          { id: 12, url: "https://www.youtube.com/watch?v=abc_def-123" } as chrome.tabs.Tab
        ]),
        captureOffscreenFrames
      }),
      videoService: createVideoServiceStub({ resolveVideoInfo })
    });

    const result = await router.execute("frame", { bvid: "BV1off000000", targetTime: 42 });
    expect(resolveVideoInfo).toHaveBeenCalledTimes(1);
    expect(captureOffscreenFrames).toHaveBeenCalledWith({
      bvid: "BV1off000000",
      cid: "999",
      targetTime: 42,
      times: [42],
      spanSeconds: 0
    });
    expect(result).toMatchObject({
      bvid: "BV1off000000",
      cid: "999",
      frames: [{ data: "offscreen", anchorTime: 42, targetTime: 42 }]
    });

    const multiOffscreen = await router.execute("frame", {
      bvid: "BV1off000000",
      times: [15, 45],
      spanSeconds: 2
    });
    expect(captureOffscreenFrames).toHaveBeenLastCalledWith({
      bvid: "BV1off000000",
      cid: "999",
      targetTime: 15,
      times: [15, 45],
      spanSeconds: 2
    });
    expect(multiOffscreen).toMatchObject({
      bvid: "BV1off000000",
      cid: "999",
      frames: [
        { data: "offscreen", anchorTime: 15, targetTime: 15 },
        { data: "offscreen", anchorTime: 45, targetTime: 45 }
      ]
    });
  });

  it("B 站页内标签页与 YouTube 标签页透传 times / spanSeconds，并拦截超 12 帧与非法参数", async () => {
    const biliTab = { id: 8, url: "https://www.bilibili.com/video/BV1tab000000/" } as chrome.tabs.Tab;
    const ytTab = { id: 9, url: "https://www.youtube.com/watch?v=abc_def-123" } as chrome.tabs.Tab;
    const sendTabMessage = vi.fn(async (tabId: number, msg: AgentBridgeTabMessage) => {
      if (msg.type === "agent-bridge-snapshot") {
        return tabId === 8
          ? { ok: true, snapshot: { site: "bilibili", bvid: "BV1tab000000", cid: "888", title: "B站" } }
          : { ok: true, snapshot: { site: "youtube", bvid: "abc_def-123", cid: "yt", title: "YT" } };
      }
      if (msg.type === "agent-bridge-frame") {
        return {
          ok: true,
          result: {
            site: tabId === 8 ? "bilibili" : "youtube",
            bvid: msg.bvid,
            cid: msg.cid,
            frames: (msg.times ?? [0]).map((t) => ({ data: "ok", anchorTime: t, targetTime: t, currentTime: t }))
          }
        };
      }
      return undefined;
    }) as AgentBridgeHostAdapter["sendTabMessage"];

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        getTab: vi.fn(async (tabId: number) => (tabId === 8 ? biliTab : ytTab)),
        sendTabMessage
      }),
      videoService: createVideoServiceStub()
    });

    await router.execute("frame", { tabId: 8, times: [10, 50], spanSeconds: 1 });
    expect(sendTabMessage).toHaveBeenCalledWith(8, {
      type: "agent-bridge-frame",
      bvid: "BV1tab000000",
      cid: "888",
      targetTime: 10,
      times: [10, 50],
      spanSeconds: 1
    });

    await router.execute("frame", { tabId: 9, times: [30, 400] });
    expect(sendTabMessage).toHaveBeenCalledWith(9, {
      type: "agent-bridge-frame",
      bvid: "abc_def-123",
      cid: "yt",
      targetTime: 30,
      times: [30, 400],
      spanSeconds: 0
    });

    await expect(
      router.execute("frame", { tabId: 8, times: [10, 30, 50, 70, 90], spanSeconds: 2 })
    ).rejects.toThrow("最多支持 12 帧");
    await expect(router.execute("frame", { tabId: 8, times: [] })).rejects.toThrow("--times 必须是非空的时间点数组");
    await expect(router.execute("frame", { tabId: 8, times: [10], spanSeconds: -1 })).rejects.toThrow(
      "--span 必须是大于或等于 0 的有限秒数"
    );

    const highResult = (await router.execute("frame", {
      tabId: 8,
      times: [10, 50],
      detail: "high"
    })) as { provenance?: Record<string, unknown> };
    expect(sendTabMessage).toHaveBeenCalledWith(8, {
      type: "agent-bridge-frame",
      bvid: "BV1tab000000",
      cid: "888",
      targetTime: 10,
      times: [10, 50],
      spanSeconds: 0,
      detail: "high"
    });
    expect(highResult.provenance).toEqual({ detail: "high" });
    await expect(router.execute("frame", { tabId: 8, detail: "ultra" })).rejects.toThrow(
      'detail 必须是 "low" 或 "high"'
    );
  });

  it("transcribe 命令在 B 站走 videoService.transcribeVideo，在 YouTube 走页内 agent-bridge-transcribe", async () => {
    const ytTab = { id: 19, url: "https://www.youtube.com/watch?v=abc_def-123", title: "YT" } as chrome.tabs.Tab;
    const transcribeVideo = vi.fn(async (query) => ({
      video: {
        site: "bilibili" as const,
        bvid: query.bvid,
        aid: "1",
        cid: "100",
        title: "B站",
        author: "UP",
        description: "",
        uploadDate: "",
        duration: 60,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "empty" as const
      },
      pages: [],
      chapters: [],
      subtitle: { source: "asr", trackId: "asr", language: "语音转写", items: [{ from: 1, to: 4, content: "B站转写" }] },
      provenance: {
        subtitleSource: "offscreen_asr" as const,
        timestampsReliable: true,
        tagsStatus: "empty" as const,
        commentsStatus: "disabled" as const
      }
    }));
    const sendTabMessage = vi.fn(async (_tabId: number, msg: AgentBridgeTabMessage) => {
      if (msg.type === "agent-bridge-transcribe") {
        return {
          ok: true,
          result: {
            site: "youtube",
            bvid: "abc_def-123",
            cid: "yt",
            pageIndex: 1,
            chapters: [],
            subtitle: {
              source: "asr",
              trackId: "asr",
              language: "语音转写",
              items: [{ from: 2, to: 5, content: "YT转写" }]
            },
            subtitleSource: "offscreen_asr"
          }
        };
      }
      return { ok: false };
    }) as AgentBridgeHostAdapter["sendTabMessage"];

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        getTab: vi.fn(async () => ytTab),
        sendTabMessage
      }),
      videoService: createVideoServiceStub({ transcribeVideo })
    });

    await router.execute("transcribe", { bvid: "BV1asr000001", force: true, from: 0, to: 30 });
    expect(transcribeVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        site: "bilibili",
        bvid: "BV1asr000001",
        force: true,
        from: 0,
        to: 30
      })
    );

    const ytResult = (await router.execute("transcribe", { tabId: 19, force: true })) as {
      subtitle: { items: Array<{ content: string }> };
      provenance: { subtitleSource: string };
    };
    expect(sendTabMessage).toHaveBeenCalledWith(19, {
      type: "agent-bridge-transcribe",
      force: true
    });
    expect(ytResult.subtitle.items[0]?.content).toBe("YT转写");
    expect(ytResult.provenance.subtitleSource).toBe("offscreen_asr");
  });

  it("拒绝非法命令、非法标签页 ID 与无效目标", async () => {
    const router = createAgentBridgeCommandRouter({
      host: createHostStub(),
      videoService: createVideoServiceStub()
    });

    await expect(router.execute("unknown")).rejects.toThrow("不支持的桥接命令");
    await expect(router.execute("fetch", { tabId: 0 })).rejects.toThrow("--tab 必须是正整数标签页 ID");
    await expect(router.execute("fetch", { bvid: "invalid-target" })).rejects.toThrow("请传入有效的 BV 号");
    await expect(router.execute("fetch", { bvid: "https://example.com/watch?v=abc_def-123" })).rejects.toThrow(
      "请传入有效的 BV 号"
    );
  });

  it("支持番剧/课堂/av/medialist 标签页快照与路由，并立即拒绝裸 ep/ss 与纯 medialist 播单", async () => {
    const queryTabs = vi.fn(async () => [
      { id: 31, url: "https://www.bilibili.com/bangumi/play/ep5001", title: "番剧第1话", active: false } as chrome.tabs.Tab,
      { id: 32, url: "https://www.bilibili.com/cheese/play/ep3001", title: "课程第1讲", active: true } as chrome.tabs.Tab,
      { id: 33, url: "https://www.bilibili.com/video/av170001", title: "老av视频", active: false } as chrome.tabs.Tab
    ]);
    const getSubtitles = vi.fn(async (query) => ({
      video: {
        bvid: query.bvid,
        aid: "1",
        cid: "2",
        title: "t",
        author: "a",
        description: "",
        uploadDate: "",
        duration: 60,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "unsupported" as const
      },
      pages: [],
      chapters: [],
      subtitle: { source: "bilibili", trackId: "t1", language: "中文", items: [] },
      provenance: {
        subtitleSource: "native_cc" as const,
        timestampsReliable: true,
        tagsStatus: "unsupported" as const,
        commentsStatus: "disabled" as const
      }
    }));

    const router = createAgentBridgeCommandRouter({
      host: createHostStub({
        queryTabs: vi.fn(async (info) => (info.active ? [(await queryTabs())[1]!] : queryTabs())),
        sendTabMessage: vi.fn(async () => {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        })
      }),
      videoService: createVideoServiceStub({ getSubtitles })
    });

    const tabs = (await router.execute("tabs")) as {
      tabs: Array<{ tabId: number; bvid: string; contentKind?: string; epId?: string }>;
    };
    expect(tabs.tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tabId: 31, bvid: "pgc~5001", contentKind: "bangumi", epId: "5001" }),
        expect.objectContaining({ tabId: 32, bvid: "cheese~3001", contentKind: "cheese", epId: "3001" }),
        expect.objectContaining({ tabId: 33, bvid: "av170001" })
      ])
    );

    await router.execute("subtitles", { bvid: "cheese:ep3001" });
    expect(getSubtitles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        site: "bilibili",
        bvid: "cheese~3001",
        tabId: 32
      })
    );

    const noOpTabs = vi.fn(async () => []);
    const strictRouter = createAgentBridgeCommandRouter({
      host: createHostStub({ queryTabs: noOpTabs }),
      videoService: createVideoServiceStub({ getSubtitles })
    });
    await expect(strictRouter.execute("fetch", { bvid: "ep12345" })).rejects.toThrow("bangumi:ep12345");
    await expect(strictRouter.execute("subtitles", { bvid: "ss9988" })).rejects.toThrow("cheese:ss9988");
    await expect(
      strictRouter.execute("comments", { bvid: "https://www.bilibili.com/medialist/play/watchlater" })
    ).rejects.toThrow("collections");
    expect(noOpTabs).not.toHaveBeenCalled();
  });
});
