import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_SUBTITLE_INLINE_MAX_BYTES,
  computeAgentClientProof,
  createDaemon
} from "../../agent-bridge/cli-entry.mjs";
import {
  executeBridgeTool,
  executeMcpToolCall
} from "../../agent-bridge/tool-schema.mjs";
import { connectWebSocket } from "../../agent-bridge/ws.mjs";
import { createRemoteMcpHandler } from "../../agent-bridge/mcp-rpc.mjs";

const TEST_AGENT_TOKEN = "f".repeat(64);
const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];

interface StubRoute {
  status: number;
  headers?: Record<string, string>;
  body?: string;
  redirectLocation?: string;
}

function createStubRawRequest(routes: Record<string, StubRoute>) {
  return async (resolved: { parsed: URL; hostname: string; address: string; family: number }) => {
    const url = resolved.parsed.toString();
    const matched = routes[url];
    if (!matched) {
      return { status: 404, headers: { "content-type": "text/plain" }, body: "not found" };
    }
    return {
      status: matched.status,
      headers: matched.headers ?? { "content-type": "application/json" },
      body: matched.body ?? "",
      ...(matched.redirectLocation ? { redirectLocation: matched.redirectLocation } : {})
    };
  };
}

function randomPort() {
  return 31000 + Math.floor(Math.random() * 2000);
}

function sendAuthenticatedHello(extension: Awaited<ReturnType<typeof connectWebSocket>>) {
  const nonce = "2".repeat(64);
  const clientProof = computeAgentClientProof(TEST_AGENT_TOKEN, nonce);
  extension.sendJSON({ type: "hello", role: "extension", version: 1, capabilities: ["read-only-subtitles"], nonce, clientProof });
}

function buildBiliRoutes({
  bvid = "BV1offTest01",
  aid = 123456,
  cid = 9001,
  title = "离线公开测试视频",
  pages,
  subtitleItems = [{ from: 0, to: 3, content: "你好，这是公开字幕" }],
  viewCode = 0,
  playerCode = 0,
  isUpowerExclusive = false,
  pay = 0
}: {
  bvid?: string;
  aid?: number;
  cid?: number;
  title?: string;
  pages?: Array<{ cid: number; page: number; part: string; duration: number }>;
  subtitleItems?: Array<{ from: number; to: number; content: string }>;
  viewCode?: number;
  playerCode?: number;
  isUpowerExclusive?: boolean;
  pay?: number;
} = {}): Record<string, StubRoute> {
  const subtitleUrl = "https://aisubtitle.hdslb.com/bfs/subtitle/0123456789abcdef0123456789abcdef01234567.json";
  const viewData = {
    bvid,
    aid,
    cid,
    title,
    desc: "公开视频简介",
    duration: 360,
    pubdate: 1700000000,
    owner: { name: "公开作者" },
    is_upower_exclusive: isUpowerExclusive,
    rights: pay ? { pay } : {},
    pages: pages ?? [{ cid, page: 1, part: "P1", duration: 360 }]
  };
  const routes: Record<string, StubRoute> = {
    [`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`]: {
      status: 200,
      body: JSON.stringify({ code: viewCode, message: viewCode === -101 ? "账号未登录" : viewCode === -403 ? "访问权限不足" : "OK", data: viewCode === 0 ? viewData : null })
    },
    [`https://api.bilibili.com/x/web-interface/view?aid=${aid}`]: {
      status: 200,
      body: JSON.stringify({ code: viewCode, message: viewCode === -101 ? "账号未登录" : "OK", data: viewCode === 0 ? viewData : null })
    },
    [`https://api.bilibili.com/x/player/v2?bvid=${bvid}&cid=${cid}`]: {
      status: 200,
      body: JSON.stringify({
        code: playerCode,
        message: playerCode === -101 ? "账号未登录" : "OK",
        data: {
          login_mid: 0,
          is_upower_exclusive: isUpowerExclusive,
          subtitle: {
            subtitles: subtitleItems.length > 0
              ? [{ id_str: "sub-1", lan: "zh-CN", lan_doc: "中文", subtitle_url: subtitleUrl }]
              : []
          }
        }
      })
    },
    [`https://api.bilibili.com/x/v2/dm/view?aid=${aid}&oid=${cid}&type=1`]: {
      status: 200,
      body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } })
    },
    [subtitleUrl]: {
      status: 200,
      body: JSON.stringify({ body: subtitleItems })
    }
  };
  return routes;
}

function buildYoutubeRoutes(videoId = "dQw4w9WgXcQ", { loginRequired = false, withSubtitles = true } = {}): Record<string, StubRoute> {
  const playerResponse = loginRequired
    ? { playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" } }
    : {
        playabilityStatus: { status: "OK" },
        videoDetails: {
          videoId,
          title: "YT Public Talk",
          author: "Tech Channel",
          lengthSeconds: "180",
          shortDescription: "00:00 Start\n01:30 Deep Dive\nNotes"
        },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: withSubtitles
              ? [{
                  baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en`,
                  vssId: ".en",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }]
              : []
          }
        }
      };
  return {
    [`https://www.youtube.com/watch?v=${videoId}&hl=en`]: {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};</script></html>`
    },
    [`https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=json3`]: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: "Hello public world" }] },
          { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: "Offline fallback works" }] }
        ]
      })
    }
  };
}

let cleanup = async () => {};

afterEach(async () => {
  await cleanup();
  cleanup = async () => {};
});

describe("离线 B 站公开弹幕", () => {
  const bvid = "BV1offTest01";
  const xmlUrl = "https://comment.bilibili.com/9001.xml";
  const fallback = { ok: true, fallback: "local-public", untrusted_content: true };

  async function start(routes: Record<string, StubRoute>, options: Parameters<typeof createDaemon>[0] = {}) {
    const daemon = await createDaemon({
      port: 0,
      token: TEST_AGENT_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest(routes),
      ...options
    });
    cleanup = () => daemon.close();
    return (command: string, args?: Record<string, unknown>) => daemon.executeLocal(command, args);
  }

  it("远程离线请求不会把 YouTube 查询串中的 BV 号当成目标", async () => {
    const execute = await start({ ...buildBiliRoutes(), ...buildYoutubeRoutes() });
    await expect(execute("remote-video", {
      command: "fetch", bvid: "https://youtu.be/dQw4w9WgXcQ?ref=" + bvid,
      remote: { allowPrivate: false, allowTranscribe: false }
    })).resolves.toMatchObject({ video: { site: "youtube", bvid: "dQw4w9WgXcQ" } });
  });

  it("远程离线请求拒绝越界分 P，本地读取保留首 P 回退", async () => {
    const execute = await start(buildBiliRoutes());
    const video = "https://www.bilibili.com/video/" + bvid + "?p=2";
    await expect(execute("fetch", { bvid: video })).resolves.toMatchObject({ video: { page: 1 } });
    await expect(execute("remote-video", {
      command: "fetch", bvid: video, remote: { allowPrivate: false, allowTranscribe: false }
    })).rejects.toMatchObject({ error_code: "INVALID_URL" });
  });

  it.each([
    [bvid, "https://api.bilibili.com/x/web-interface/view?bvid=BV1offTest01", bvid, "BV1offTest02"],
    ["av123456", "https://api.bilibili.com/x/web-interface/view?aid=123456", "123456", "123457"],
    ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&hl=en", "dQw4w9WgXcQ", "dQw4w9WgXcR"]
  ])("远程离线字幕拒绝与 %s 不符的视频元数据", async (video, url, requested, received) => {
    const routes = { ...buildBiliRoutes(), ...buildYoutubeRoutes() };
    routes[url]!.body = routes[url]!.body!.replace(requested, received);
    const execute = await start(routes);
    await expect(execute("remote-video", {
      command: "subtitles", bvid: video, remote: { allowPrivate: false, allowTranscribe: false }
    })).rejects.toMatchObject({ error_code: "INVALID_URL" });
  });

  it("按分 P 的 cid 取样，解码实体并按原始秒数排序，MCP 和 CLI 保留同一份弹幕", async () => {
    const xml = [
      '<i><d p="3601.2,1,25">末尾</d>',
      '<d p="2.8,1">略过</d><d p="2.1,1">A &amp; &#x42;</d>',
      '<d p="-1,1">负数</d><d p="x,1">无效</d><d p="3,1">  </d>',
      '<d p="30,1">中间&#10;一行</d><d p="65.9,1">略过</d></i>'
    ].join("");
    const execute = await start({
      ...buildBiliRoutes({ cid: 9002, pages: [
        { cid: 9001, page: 1, part: "上", duration: 300 },
        { cid: 9002, page: 2, part: "下", duration: 4000 }
      ] }),
      "https://comment.bilibili.com/9002.xml": { status: 200, body: xml }
    }, { danmakuLimit: 3 });
    const args = { video: "https://www.bilibili.com/video/" + bvid + "?p=2" };
    const expected = {
      ...fallback, cid: "9002", video: { page: 2 },
      danmaku: { total: 5, returned: 3, text: "0:00:02 A & B\n0:00:30 中间 一行\n1:00:01 末尾" }
    };
    const mcp = await executeMcpToolCall("biliscript_fetch", args, execute);
    expect(JSON.parse(mcp.content[0].text)).toMatchObject({
      ...expected, subtitle: { mode: "inline", text: "0:00 你好，这是公开字幕" }
    });
    const cli = await executeBridgeTool("biliscript_fetch", args, execute, {
      surfaceLabel: "CLI", subtitleDelivery: "spillover"
    });
    expect(cli).toMatchObject({ ...expected, subtitle: { items: [{ content: "你好，这是公开字幕" }] } });
  });

  it("默认从 159 条中等距取 80 条，弹幕不占字幕内联预算，续页不重复", async () => {
    const xml = Array.from({ length: 159 }, (_, i) => '<d p="' + i + ',1">第' + i + '条</d>').join("");
    const content = "a".repeat(MCP_SUBTITLE_INLINE_MAX_BYTES - "0:00 ".length);
    const execute = await start({
      ...buildBiliRoutes({ subtitleItems: [{ from: 0, to: 5, content }] }),
      [xmlUrl]: { status: 200, body: "<i>" + xml + "</i>" }
    });
    const result = await executeBridgeTool("biliscript_fetch", { video: bvid }, execute);
    expect(result).toMatchObject({
      ...fallback, subtitle: { mode: "inline" },
      danmaku: { total: 159, returned: 80, text: expect.stringMatching(/^0:00 第0条\n0:02 第2条\n.*\n2:38 第158条$/s) }
    });
    const next = await executeBridgeTool("biliscript_fetch", { video: bvid, from: 1, to: 4 }, execute);
    expect(next).toMatchObject(fallback);
    expect(next).not.toHaveProperty("danmaku");
  });

  it("无字幕时仍附带弹幕，单独读取字幕不访问弹幕接口", async () => {
    const rawRequest = vi.fn(createStubRawRequest({
      ...buildBiliRoutes({ subtitleItems: [] }),
      [xmlUrl]: { status: 200, body: '<i><d p="62.1,1">片段</d></i>' }
    }));
    const execute = await start({}, { hostRawRequest: rawRequest });
    await expect(execute("subtitles", { bvid })).rejects.toMatchObject({ error_code: "NO_SUBTITLE" });
    expect(rawRequest.mock.calls.map(([url]) => url.hostname)).not.toContain("comment.bilibili.com");
    await expect(execute("fetch", { bvid })).resolves.toMatchObject({
      ...fallback, subtitleStatus: "missing", commentsStatus: "disabled",
      danmaku: { total: 1, returned: 1, text: "1:02 片段" }
    });
  });

  it("空弹幕保留零计数", async () => {
    const execute = await start({ ...buildBiliRoutes(), [xmlUrl]: { status: 200, body: "<i></i>" } });
    await expect(executeBridgeTool("biliscript_fetch", { video: bvid }, execute)).resolves.toMatchObject({
      ...fallback, danmaku: { total: 0, returned: 0 }
    });
  });

  it.each([
    { status: 503 },
    { status: 302, redirectLocation: "https://example.org/other.xml" }
  ])("弹幕 HTTP $status 时省略采样，保留字幕和安全标记", async route => {
    const rawRequest = vi.fn(createStubRawRequest({ ...buildBiliRoutes(), [xmlUrl]: route }));
    const execute = await start({}, { hostRawRequest: rawRequest });
    const result = await execute("fetch", { bvid });
    expect(result).toMatchObject({
      ...fallback, commentsStatus: "disabled", subtitle: { items: [{ content: "你好，这是公开字幕" }] }
    });
    expect(result).not.toHaveProperty("danmaku");
    const hosts = rawRequest.mock.calls.map(([url]) => url.hostname);
    expect(hosts).toContain("comment.bilibili.com");
    expect(hosts).not.toContain("example.org");
  });

  it("弹幕域名解析到私网时不发请求", async () => {
    const rawRequest = vi.fn(createStubRawRequest(buildBiliRoutes()));
    const execute = await start({}, {
      hostDnsLookup: async host => host === "comment.bilibili.com" ? [{ address: "10.0.0.1", family: 4 }] : PUBLIC_DNS(),
      hostRawRequest: rawRequest
    });
    await expect(execute("fetch", { bvid })).resolves.toMatchObject(fallback);
    expect(rawRequest.mock.calls.map(([url]) => url.hostname)).not.toContain("comment.bilibili.com");
  });

  it("弹幕 DNS 未返回时按独立时限交付字幕", async () => {
    const pending = new Promise<never>(() => {});
    const execute = await start(buildBiliRoutes(), {
      hostDnsLookup: host => host === "comment.bilibili.com" ? pending : PUBLIC_DNS()
    });
    vi.useFakeTimers();
    try {
      const result = execute("fetch", { bvid });
      await vi.advanceTimersByTimeAsync(1500);
      await expect(result).resolves.toMatchObject({
        ...fallback, subtitle: { items: [{ content: "你好，这是公开字幕" }] }
      });
      await expect(result).resolves.not.toHaveProperty("danmaku");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("扩展离线本地自动降级直出 (#323)", () => {
  it("远程读取保留离线公开降级，连接后只派发带权限的远程命令", async () => {
    const handle = await createDaemon({
      port: 0, token: TEST_AGENT_TOKEN, agentToken: TEST_AGENT_TOKEN, extensionGraceMs: 0, exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS, hostRawRequest: createStubRawRequest(buildBiliRoutes())
    });
    cleanup = () => handle.close();
    const remote = createRemoteMcpHandler({ executeDaemon: handle.executeLocal });
    const request = JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "biliscript_fetch", arguments: { video: "BV1offTest01" } }
    });
    expect(JSON.stringify(await remote(request))).toContain("local-public");
    const extension = await connectWebSocket({
      port: (handle.server.address() as { port: number }).port,
      protocol: "biliscript-extension-v1",
      origin: "chrome-extension://" + "a".repeat(32)
    });
    cleanup = async () => {
      extension.close();
      await handle.close();
    };
    const requests: unknown[] = [];
    const acked = new Promise<void>(resolve => {
      extension.onMessage = (msg: { type?: string; id?: string; command?: string; options?: unknown }) => {
        if (msg.type === "hello-ack") return resolve();
        if (msg.type !== "request") return;
        requests.push({ command: msg.command, options: msg.options });
        extension.sendJSON({ type: "response", id: msg.id, ok: false, error: "旧扩展不支持此命令" });
      };
    });
    sendAuthenticatedHello(extension);
    await acked;
    await expect(remote(request)).resolves.toMatchObject({ result: { isError: true } });
    expect(requests).toEqual([{
      command: "remote-video",
      options: { command: "fetch", bvid: "BV1offTest01", remote: { allowTranscribe: false, allowPrivate: false } }
    }]);
  });

  it("扩展离线时 B 站 BV/av/多P/b23 短链与 YouTube 公开视频自动走本地直出并保持 untrusted_content", async () => {
    const routes: Record<string, StubRoute> = {
      ...buildBiliRoutes({
        bvid: "BV1offTest01",
        aid: 123456,
        cid: 9001,
        pages: [
          { cid: 9001, page: 1, part: "第一讲", duration: 180 },
          { cid: 9002, page: 2, part: "第二讲", duration: 180 }
        ]
      }),
      "https://b23.tv/demo123": {
        status: 302,
        headers: {},
        redirectLocation: "https://www.bilibili.com/video/BV1offTest01"
      },
      ...buildYoutubeRoutes("dQw4w9WgXcQ")
    };
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest(routes)
    });
    cleanup = () => handle.close();

    const biliFetch = await handle.executeLocal("fetch", { bvid: "BV1offTest01" });
    expect(biliFetch).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      site: "bilibili",
      bvid: "BV1offTest01",
      video: { title: "离线公开测试视频" },
      pages: [{ page: 1 }, { page: 2 }],
      subtitle: {
        source: "bilibili-cc",
        items: [{ from: 0, to: 3, content: "你好，这是公开字幕" }]
      }
    });

    const avFetch = await handle.executeLocal("subtitles", { bvid: "av123456" });
    expect(avFetch).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      bvid: "BV1offTest01"
    });

    const shortLinkFetch = await handle.executeLocal("fetch", { bvid: "https://b23.tv/demo123" });
    expect(shortLinkFetch).toMatchObject({
      ok: true,
      fallback: "local-public",
      bvid: "BV1offTest01"
    });

    const ytFetch = await handle.executeLocal("fetch", { bvid: "https://youtu.be/dQw4w9WgXcQ" });
    expect(ytFetch).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      site: "youtube",
      bvid: "dQw4w9WgXcQ",
      chapters: [
        { title: "Start", from: 0, to: 90 },
        { title: "Deep Dive", from: 90, to: 180 }
      ],
      subtitle: {
        source: "youtube-cc",
        items: [
          { from: 0, to: 2.5, content: "Hello public world" },
          { from: 3, to: 5, content: "Offline fallback works" }
        ]
      }
    });
  });

  it("离线公开字幕直接兼容 mode=index 与 segment 精读并保留 fallback 标记", async () => {
    const longItems = Array.from({ length: 120 }, (_, i) => ({
      from: i * 10,
      to: i * 10 + 8,
      content: `第 ${i + 1} 段离线字幕正文内容用于验证分段目录与续页投影。`
    }));
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest(buildBiliRoutes({ bvid: "BV1longOff01", subtitleItems: longItems }))
    });
    cleanup = () => handle.close();

    const transport = (command: string, options?: Record<string, unknown>) =>
      handle.executeLocal(command, options);

    const indexResult = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1longOff01", mode: "index" },
      transport
    );
    expect(indexResult).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      subtitle: {
        mode: "index",
        segmentCount: 4
      }
    });

    const segResult = await executeBridgeTool(
      "biliscript_subtitles",
      { video: "BV1longOff01", segment: 2 },
      transport
    );
    expect(segResult).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      subtitle: {
        segment: 2,
        mode: "inline"
      }
    });
  });

  it("扩展离线时公开网页直出结构化 webPage，并严守 SSRF 防护与参数约束", async () => {
    const html = "<!doctype html><html><head><title>公开文档</title></head><body><article><h1>标题</h1><p>" +
      "这是一段用于验证离线网页直出与截断功能的公开正文内容。".repeat(6) +
      "</p></article></body></html>";
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: async (host: string) =>
        host === "rebind.example.com"
          ? [{ address: "10.0.0.8", family: 4 }]
          : [{ address: "93.184.216.34", family: 4 }],
      hostRawRequest: createStubRawRequest({
        "https://example.com/post": {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: html
        }
      })
    });
    cleanup = () => handle.close();

    const page = await executeBridgeTool(
      "biliscript_fetch",
      { video: "https://example.com/post" },
      (command: string, options?: Record<string, unknown>) => handle.executeLocal(command, options)
    );
    expect(page).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      untrusted_content: true,
      webPage: {
        url: "https://example.com/post",
        title: "公开文档",
        truncated: false
      }
    });
    expect(String((page as { webPage: { content: string } }).webPage.content)).toContain("公开正文内容");

    await expect(handle.executeLocal("fetch", { bvid: "http://127.0.0.1/admin" }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handle.executeLocal("fetch", { bvid: "http://169.254.169.254/latest/meta-data/" }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handle.executeLocal("fetch", { bvid: "https://rebind.example.com/" }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handle.executeLocal("subtitles", { bvid: "https://example.com/post" }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
    await expect(handle.executeLocal("fetch", { bvid: "https://example.com/post", from: 10 }))
      .rejects.toMatchObject({ error_code: "INVALID_URL" });
  });

  it("扩展在线时保持现有扩展路由优先级不变，通用网页仍走本地 fetch", async () => {
    const port = randomPort();
    const handle = await createDaemon({
      port,
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest({
        ...buildBiliRoutes({ bvid: "BV1online0001" }),
        "https://example.com/online": {
          status: 200,
          headers: { "content-type": "text/plain" },
          body: "generic web content"
        }
      })
    });
    const extension = await connectWebSocket({
      port,
      protocol: "biliscript-extension-v1",
      origin: `chrome-extension://${"a".repeat(32)}`
    });
    cleanup = async () => {
      extension.close();
      await handle.close();
    };

    const received: string[] = [];
    const acked = new Promise<void>((resolveAck) => {
      extension.onMessage = (msg: { type?: string; id?: string; command?: string }) => {
        if (msg.type === "hello-ack") {
          resolveAck();
          return;
        }
        if (msg.type !== "request") return;
        received.push(String(msg.command));
        extension.sendJSON({
          type: "response",
          id: msg.id,
          ok: true,
          result: {
            sourceMarker: "extension-live",
            video: { bvid: "BV1online0001" },
            subtitle: { items: [{ from: 0, to: 1, content: "来自扩展" }] }
          }
        });
      };
    });
    sendAuthenticatedHello(extension);
    await acked;

    const onlineVideo = await handle.executeLocal("fetch", { bvid: "BV1online0001" });
    expect(onlineVideo).toMatchObject({
      ok: true,
      extensionOnline: true,
      sourceMarker: "extension-live"
    });
    expect(received).toEqual(["fetch"]);

    const onlineOpus = await handle.executeLocal("fetch", { bvid: "https://www.bilibili.com/opus/12345" });
    expect(onlineOpus).toMatchObject({ ok: true, sourceMarker: "extension-live" });
    expect(received).toEqual(["fetch", "fetch"]);

    const onlineWeb = await handle.executeLocal("fetch", { bvid: "https://example.com/online" });
    expect(onlineWeb).toMatchObject({
      ok: true,
      fallback: "local-public",
      untrusted_content: true,
      webPage: { content: "generic web content" }
    });
    expect(received).toEqual(["fetch", "fetch"]);
  });

  it("扩展离线时浏览器专属命令与登录/权限目标返回 requiresExtension: true 结构化提示", async () => {
    const routes: Record<string, StubRoute> = {
      ...buildBiliRoutes({ bvid: "BV1login00001", viewCode: -101 }),
      ...buildBiliRoutes({ bvid: "BV1vip0000001", aid: 222222, cid: 9002, isUpowerExclusive: true, subtitleItems: [] }),
      ...buildBiliRoutes({ bvid: "BV1pay0000001", aid: 333333, cid: 9003, pay: 1, subtitleItems: [] }),
      "https://b23.tv/opusLink1": {
        status: 302,
        headers: {},
        redirectLocation: "https://www.bilibili.com/opus/99999"
      },
      ...buildYoutubeRoutes("loginReq001", { loginRequired: true })
    };
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest(routes)
    });
    cleanup = () => handle.close();

    const browserOnlyCalls: Array<[string, Record<string, unknown> | undefined]> = [
      ["tabs", undefined],
      ["collections", undefined],
      ["open", { video: "BV1offTest01" }],
      ["comments", { bvid: "BV1offTest01" }],
      ["frame", { bvid: "BV1offTest01", targetTime: 5 }],
      ["transcribe", { bvid: "BV1offTest01" }],
      ["parts", { bvid: "BV1offTest01" }],
      ["search-parts", { bvid: "BV1offTest01", keyword: "test" }],
      ["fetch", undefined],
      ["subtitles", { tabId: 3 }],
      ["fetch", { bvid: "https://www.bilibili.com/opus/12345" }],
      ["fetch", { bvid: "bangumi:ep12345" }]
    ];

    for (const [cmd, opts] of browserOnlyCalls) {
      await expect(handle.executeLocal(cmd, opts)).rejects.toMatchObject({
        error_code: "AUTH_REQUIRED",
        retryable: false,
        extensionOnline: false,
        requiresExtension: true
      });
    }

    for (const target of [
      "BV1login00001",
      "BV1vip0000001",
      "BV1pay0000001",
      "https://b23.tv/opusLink1",
      "https://www.youtube.com/watch?v=loginReq001"
    ]) {
      await expect(handle.executeLocal("subtitles", { bvid: target })).rejects.toMatchObject({
        error_code: "AUTH_REQUIRED",
        retryable: false,
        extensionOnline: false,
        requiresExtension: true
      });
    }
  });

  it("公开视频无公开字幕且扩展离线时返回 NO_SUBTITLE 与 ASR/登录指引，MCP 错误信封保留完整字段", async () => {
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest(buildBiliRoutes({ bvid: "BV1noSub00001", subtitleItems: [] }))
    });
    cleanup = () => handle.close();

    const transport = (command: string, options?: Record<string, unknown>) =>
      handle.executeLocal(command, options);

    const mcpSub = await executeMcpToolCall("biliscript_subtitles", { video: "BV1noSub00001" }, transport);
    expect(mcpSub.isError).toBe(true);
    const parsedSubErr = JSON.parse(mcpSub.content[0].text) as Record<string, unknown>;
    expect(parsedSubErr).toMatchObject({
      ok: false,
      error_code: "NO_SUBTITLE",
      retryable: false,
      extensionOnline: false,
      requiresExtension: true,
      fallback: "local-public",
      subtitleStatus: "missing",
      untrusted_content: true,
      video: { bvid: "BV1noSub00001" }
    });
    expect(String(parsedSubErr.repair_hint)).toContain("biliscript_transcribe");
    expect(String(parsedSubErr.repair_hint)).toContain("配对码");

    const fetchNoSub = await executeBridgeTool("biliscript_fetch", { video: "BV1noSub00001" }, transport);
    expect(fetchNoSub).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      requiresExtension: true,
      subtitleStatus: "missing",
      untrusted_content: true,
      video: { bvid: "BV1noSub00001" },
      subtitle: { source: "none", status: "missing", count: 0 }
    });
    expect(String((fetchNoSub as { repair_hint: string }).repair_hint)).toContain("biliscript_transcribe");
  });

  it("冷启动宽限期到期后自动降级公开视频请求，同时对仅浏览器命令返回 requiresExtension", async () => {
    const handle = await createDaemon({
      port: randomPort(),
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 80,
      exitOnIdle: false,
      hostDnsLookup: PUBLIC_DNS,
      hostRawRequest: createStubRawRequest({
        ...buildBiliRoutes({ bvid: "BV1graceFall1" }),
        "https://api.bilibili.com/x/web-interface/view?bvid=BV1risk35201": {
          status: 200,
          body: JSON.stringify({ code: -352, message: "风控校验失败" })
        }
      })
    });
    cleanup = () => handle.close();

    const [videoRes, tabsErr] = await Promise.all([
      handle.executeLocal("fetch", { bvid: "BV1graceFall1" }),
      handle.executeLocal("tabs").catch((err: unknown) => err)
    ]);

    expect(videoRes).toMatchObject({
      ok: true,
      fallback: "local-public",
      extensionOnline: false,
      bvid: "BV1graceFall1"
    });
    expect(tabsErr).toMatchObject({
      error_code: "AUTH_REQUIRED",
      extensionOnline: false,
      requiresExtension: true
    });

    await expect(handle.executeLocal("subtitles", { bvid: "BV1risk35201" })).rejects.toMatchObject({
      error_code: "BILI_RISK_352",
      retryable: true,
      extensionOnline: false,
      fallback: "local-public"
    });
  });
});
