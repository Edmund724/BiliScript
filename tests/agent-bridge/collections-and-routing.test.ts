import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentBridgeCommandRouter } from "../../apps/extension/src/agent-bridge/command-router.js";
import { queryBiliCollections } from "@biliscript/core/bilibili/collections-api";
import sample from "../fixtures/bilibili/part-search.json";
import { createPluginTools } from "../../packages/dsh-plugin/src/index.mjs";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import {
  buildDshToolSpecs,
  computeAgentClientProof,
  connectWebSocket,
  createDaemon,
  executeMcpToolCall,
  MCP_TOOLS,
  parseCliArgs
} from "../../skills/biliscript/scripts/biliscript.mjs";

const TEST_AGENT_TOKEN = "f".repeat(64);
const TEST_CLI_TOKEN = "c".repeat(64);

type Peer = Awaited<ReturnType<typeof connectWebSocket>>;

const TEST_EXT_ORIGIN = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function randomPort(): number {
  return 29000 + Math.floor(Math.random() * 2000);
}

function authenticateExtension(peer: Peer): Promise<void> {
  const nonce = "7".repeat(64);
  return new Promise((resolve) => {
    const prev = peer.onMessage;
    peer.onMessage = (message: { type?: string }) => {
      if (message?.type === "hello-ack") {
        peer.onMessage = prev;
        resolve();
        return;
      }
      prev?.(message);
    };
    peer.sendJSON({
      type: "hello",
      role: "extension",
      version: 1,
      nonce,
      clientProof: computeAgentClientProof(TEST_AGENT_TOKEN, nonce)
    });
  });
}

function createMockWatchlaterPayload(count = 3, includeInvalidItem = true) {
  const list: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= count; i += 1) {
    list.push({
      aid: 10000 + i,
      bvid: `BV1xx411c7m${i}`,
      title: i === 2 ? "图形学渲染管线详解" : `测试视频 ${i}`,
      owner: { mid: 2000 + i, name: i === 2 ? "图形学UP" : `作者${i}` },
      duration: 600 + i * 30,
      videos: i === 2 ? 3 : 1,
      pubdate: 1730000000 + i * 100,
      add_at: 1735000000 + i * 100,
      progress: i === 2 ? 125 : 0,
      desc: i === 2 ? "深入浅出讲解 PBR 与光追基础" : `简介内容 ${i}`,
      state: 0
    });
  }
  if (includeInvalidItem) {
    list.push({
      aid: 99999,
      bvid: "BV1dead00001",
      title: "已失效视频",
      owner: { mid: 9999, name: "某UP" },
      duration: 0,
      videos: 1,
      pubdate: 1720000000,
      add_at: 1734000000,
      progress: 0,
      desc: "已下架稿件",
      state: -1
    });
  }
  return { code: 0, data: { count: list.length, list } };
}

function createRouterBackedTransport(config: {
  loggedIn: boolean;
  mid?: number;
  uname?: string;
  watchlaterPayload?: unknown;
}) {
  return async (url: string) => {
    if (url.includes("/x/web-interface/nav")) {
      if (!config.loggedIn) {
        return { code: -101, data: { isLogin: false } };
      }
      return {
        code: 0,
        data: {
          isLogin: true,
          mid: config.mid ?? 424242,
          uname: config.uname ?? "已登录观众"
        }
      };
    }
    if (url.includes("/x/v2/history/toview/web")) {
      if (!config.loggedIn) {
        return { code: -101, message: "账号未登录" };
      }
      return config.watchlaterPayload ?? createMockWatchlaterPayload();
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
}

function createCollectionsTestRouter(transport: JsonTransport) {
  return createAgentBridgeCommandRouter({ transport });
}

function attachRouterToPeer(
  peer: Peer,
  router: ReturnType<typeof createAgentBridgeCommandRouter>
) {
  const commands: Array<{ command: string; options?: unknown }> = [];
  peer.onMessage = (message: { type?: string; id?: string; command?: string; options?: unknown }) => {
    if (message.type !== "request" || !message.id || !message.command) return;
    commands.push({ command: message.command, options: message.options });
    void router
      .execute(message.command, message.options)
      .then((result) => {
        peer.sendJSON({ type: "response", id: message.id, ok: true, result });
      })
      .catch((error: unknown) => {
        peer.sendJSON({
          type: "response",
          id: message.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        });
      });
  };
  return { commands };
}

describe("Agent Bridge 目录、跨 P 字幕与跳播", () => {
  const { video, keyword, bodies } = sample;
  const { bvid } = video;
  const path = "/bfs/subtitle/" + "a".repeat(40) + ".json";
  const track = { id: "22", lan: "zh-CN", subtitle_url: "https://aisubtitle.hdslb.com" + path };
  const season = { id: 7, sections: [{ episodes: [video] }] };
  const response = (data: unknown) => ({ code: 0, data });

  it("CLI 目录与 MCP 全集检索经过守护进程，按标题选分 P 并由宿主获取公开字幕", async ({ onTestFinished }) => {
    const port = randomPort();
    const daemon = await createDaemon({
      port, token: TEST_CLI_TOKEN, agentToken: TEST_AGENT_TOKEN, extensionGraceMs: 0, exitOnIdle: false
    });
    onTestFinished(() => daemon.close());
    const peer = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    onTestFinished(() => peer.close());
    await authenticateExtension(peer);
    const requests: string[] = [];
    const payloads = new Map<string, unknown>([
      ["/x/web-interface/view", response({ ...video, ugc_season: season })],
      ["/x/player/wbi/v2", response({ login_mid: 0, subtitle: { subtitles: [] } })],
      ["/x/v2/dm/view", response({ subtitle: { subtitles: [track] } })]
    ]);
    const router = createAgentBridgeCommandRouter({
      transport: async url => {
        const { pathname } = new URL(url);
        requests.push(pathname);
        return payloads.get(pathname);
      },
      readPublicTrack: async (aid, cid, trackPath) => {
        requests.push([aid, cid, trackPath].join(":"));
        return { body: bodies["12"] };
      }
    });
    attachRouterToPeer(peer, router);
    const parsed = parseCliArgs(["parts", "--video", bvid]);
    const directory = await daemon.executeLocal(String(parsed?.command), parsed?.options as Record<string, unknown>);
    expect(directory).toMatchObject({ total: 5, totalDuration: 150, untrusted_content: true });
    expect(directory.entries).toEqual(expect.arrayContaining([expect.objectContaining({ page: 2, title: "AI 应用" })]));
    const result = await executeMcpToolCall(
      "biliscript_search_parts", { video: bvid, scope: "season", keyword, titleKeyword: "应用" },
      (cmd, opts) => daemon.executeLocal(cmd, opts as Record<string, unknown>)
    );
    expect(JSON.parse(String(result.content[0]?.text))).toMatchObject({
      total: 2, untrusted_content: true, scope: "season", coverage: { covered: 1, filtered: 4 },
      hits: [
        { bvid, index: 1, page: 2, from: 3, url: `https://www.bilibili.com/video/${bvid}/?p=2&t=3`, content: "RELU 的输入" },
        { bvid, page: 2, from: 10, content: "换成 relu" }
      ]
    });
    expect(requests).toEqual([
      "/x/web-interface/view", "/x/web-interface/view", "/x/player/wbi/v2", "/x/v2/dm/view", "170001:12:" + path
    ]);
  });

  it("DSH 对系列按编号查询，区分受限、无字幕和读取失败", async () => {
    const archive = { ...video, pages: video.pages.slice(0, 3) };
    const responses = new Map<string, unknown>([
      ["/x/series/archives", response({ archives: [archive], page: { num: 1, total: 1 } })],
      ["/x/web-interface/view", response(archive)],
      ["11", response({ is_upower_exclusive: true })],
      ["12", response({ subtitle: { subtitles: [] } })],
      ["13", { code: -352 }]
    ]);
    const router = createAgentBridgeCommandRouter({
      transport: async url => {
        const { pathname, searchParams } = new URL(url);
        return responses.get(searchParams.get("cid") ?? pathname);
      }
    });
    const tools = createPluginTools(
      {}, { port: 18492, graceMs: 0, maxFrames: 6, frameTimeoutMs: 95000, agentTokenPath: "" },
      { execute: router.execute, getDiagnostics: () => ({ mode: "embedded", lastHandshakeFailure: null }) },
      () => new Set(), () => "file"
    );
    const tool = tools.find(t => t.name === "biliscript_search_parts")!;
    const result = await tool.execute({ scope: "series", mid: "41", listId: "52", keyword }, {});
    expect(result).toMatchObject({
      total: 0, untrusted_content: true, coverage: { "no-subtitles": 1, failed: 1, blocked: 1, covered: 0 }
    });
    expect(result).not.toHaveProperty("hits");
  });

  it("CLI 字幕检索的第二页只返回余下的命中，长句截取保留关键词", async () => {
    const content = "背景".repeat(200) + keyword;
    const body = Array.from({ length: 21 }, (_, i) => ({ from: i, to: i + 1, content }));
    const payloads = new Map<string, unknown>([
      ["/x/web-interface/view", response(video)],
      ["/x/player/wbi/v2", response({ subtitle: { subtitles: [track] } })],
      [path, { body }]
    ]);
    const router = createAgentBridgeCommandRouter({ transport: async url => payloads.get(new URL(url).pathname) });
    const args = ["search-parts", "--video", bvid, "--keyword", keyword, "--title-keyword", "进阶"];
    const first = parseCliArgs(args);
    const second = parseCliArgs([...args, "--page", "2"]);
    expect(await router.execute(first?.command, first?.options)).toMatchObject({ total: 21, nextPage: 2 });
    const result = await router.execute(second?.command, second?.options);
    expect(result).toMatchObject({
      total: 21, page: 2, untrusted_content: true,
      hits: [{ page: 5, from: 20, content: "背景".repeat(40) + keyword }]
    });
    expect(result).not.toHaveProperty("nextPage");
  });

  it("CLI 拒绝空词与冲突目标，MCP 对站点拒绝访问返回错误信封", async () => {
    expect(parseCliArgs(["search-parts", "--video", bvid, "--keyword", " "])?.error).toContain("--keyword");
    expect(parseCliArgs(["parts", "--video", bvid, "--mid", "1"])?.error).toContain("--mid");
    const router = createAgentBridgeCommandRouter({ transport: async () => { throw new Error("HTTP 412"); } });
    const result = await executeMcpToolCall("biliscript_parts", { video: bvid }, router.execute);
    expect(result.isError).toBe(true);
    expect(JSON.parse(String(result.content[0]?.text))).toEqual(expect.objectContaining({
      ok: false, error_code: "BILI_412", retryable: true, repair_hint: expect.any(String)
    }));
  });
});

describe("Agent Bridge 多实例登录态选路与稍后再看闭环（#71）", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("多浏览器同时在线时自动优选已登录 B 站实例并回显账号 mid 与昵称", async () => {
    const port = randomPort();
    const daemon = await createDaemon({
      port,
      token: TEST_CLI_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false
    });
    cleanups.push(() => daemon.close());

    const guestPeer = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    cleanups.push(() => guestPeer.close());
    await authenticateExtension(guestPeer);
    const guestRouter = createCollectionsTestRouter(
      createRouterBackedTransport({ loggedIn: false })
    );
    const guestRec = attachRouterToPeer(guestPeer, guestRouter);

    const authPeer = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    cleanups.push(() => authPeer.close());
    await authenticateExtension(authPeer);
    const authRouter = createCollectionsTestRouter(
      createRouterBackedTransport({
        loggedIn: true,
        mid: 88881234,
        uname: "测试学习者"
      })
    );
    const authRec = attachRouterToPeer(authPeer, authRouter);

    const res = (await daemon.executeLocal("collections", {
      source: "watchlater",
      keyword: "图形学"
    })) as {
      ok: boolean;
      account?: { mid: number; uname: string };
      items: Array<{ bvid: string; title: string; progressSec?: number; invalid: boolean }>;
      filteredInvalidCount: number;
    };

    expect(res.ok).toBe(true);
    expect(res.account).toEqual({ mid: 88881234, uname: "测试学习者" });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.bvid).toBe("BV1xx411c7m2");
    expect(res.items[0]?.progressSec).toBe(125);
    expect(res.filteredInvalidCount).toBe(1);
    expect(guestRec.commands.some((c) => c.command === "collections")).toBe(false);
    expect(authRec.commands.some((c) => c.command === "collections")).toBe(true);
  });

  it("区分「扩展离线」与「在线实例均未登录 B 站」两类引导错误", async () => {
    const port = randomPort();
    const daemon = await createDaemon({
      port,
      token: TEST_CLI_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false
    });
    cleanups.push(() => daemon.close());

    await expect(
      daemon.executeLocal("collections", { source: "watchlater" })
    ).rejects.toThrow(/扩展未连接/);

    const p1 = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    const p2 = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    cleanups.push(() => p1.close(), () => p2.close());
    await authenticateExtension(p1);
    await authenticateExtension(p2);
    attachRouterToPeer(p1, createCollectionsTestRouter(createRouterBackedTransport({ loggedIn: false })));
    attachRouterToPeer(p2, createCollectionsTestRouter(createRouterBackedTransport({ loggedIn: false })));

    await expect(
      daemon.executeLocal("collections", { source: "watchlater" })
    ).rejects.toThrow(/未登录 B 站/);
  });

  it("支持稍后再看链接直识、pageSize 上限 50 钳制与 includeInvalid 开关", async () => {
    const router = createCollectionsTestRouter(
      createRouterBackedTransport({
        loggedIn: true,
        mid: 123456,
        uname: "分页测试号",
        watchlaterPayload: createMockWatchlaterPayload(55, true)
      })
    );

    const page1 = (await router.execute("collections", {
      folder: "https://www.bilibili.com/list/watchlater",
      page: 1,
      pageSize: 99
    })) as {
      source: string;
      items: Array<{ bvid: string; invalid: boolean }>;
      totalCount: number;
      pageSize: number;
      hasMore: boolean;
      nextPage?: number;
      filteredInvalidCount: number;
    };

    expect(page1.source).toBe("watchlater");
    expect(page1.pageSize).toBe(50);
    expect(page1.items).toHaveLength(50);
    expect(page1.totalCount).toBe(55);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextPage).toBe(2);
    expect(page1.filteredInvalidCount).toBe(1);

    const withInvalid = (await router.execute("collections", {
      source: "watchlater",
      page: 2,
      pageSize: 50,
      includeInvalid: true
    })) as {
      items: Array<{ bvid: string; invalid: boolean }>;
      filteredInvalidCount: number;
    };

    expect(withInvalid.filteredInvalidCount).toBe(0);
    expect(withInvalid.items.some((item) => item.invalid === true)).toBe(true);
  });

  it("MCP / DSH / CLI 正确暴露 biliscript_collections、注解与参数解析", async () => {
    const mcpTool = MCP_TOOLS.find((tool: { name: string }) => tool.name === "biliscript_collections");
    expect(mcpTool).toBeDefined();
    expect(mcpTool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true
    });

    const dshTools = buildDshToolSpecs();
    expect(dshTools.some((tool: { name: string }) => tool.name === "biliscript_collections")).toBe(true);

    const cliParsed = parseCliArgs([
      "collections",
      "--source",
      "watchlater",
      "--keyword",
      "图形学",
      "--page",
      "2",
      "--page-size",
      "80",
      "--include-invalid",
      "--port",
      "18492"
    ]);
    expect(cliParsed).toEqual({
      command: "collections",
      options: {
        source: "watchlater",
        keyword: "图形学",
        page: 2,
        pageSize: 50,
        includeInvalid: true
      },
      port: 18492
    });

    const calls: Array<{ command: string; options: unknown }> = [];
    const mcpResult = await executeMcpToolCall(
      "biliscript_collections",
      { source: "watchlater", pageSize: 80 },
      async (command: string, options: unknown) => {
        calls.push({ command, options });
        return { source: "watchlater", items: [], totalCount: 0, filteredInvalidCount: 0, page: 1, pageSize: 50, hasMore: false };
      }
    );
    expect(mcpResult.isError).toBeUndefined();
    expect(calls[0]).toEqual({
      command: "collections",
      options: { source: "watchlater", pageSize: 50 }
    });
  });
});

function createFullCollectionsTransport(config: {
  loggedIn: boolean;
  mid?: number;
  uname?: string;
  recordedUrls?: string[];
}) {
  const createdFolders = [
    { id: 1001, fid: 1001, mid: config.mid ?? 424242, attr: 0, title: "默认收藏夹", media_count: 45 },
    { id: 1002, fid: 1002, mid: config.mid ?? 424242, attr: 1, title: "图形学资料", media_count: 12 },
    { id: 1003, fid: 1003, mid: config.mid ?? 424242, attr: 0, title: "AI 论文精读", media_count: 8 }
  ];
  const collectedPage1 = [
    {
      id: 2001,
      fid: 2001,
      mid: 9001,
      attr: 0,
      title: "精选图形学书单",
      type: 11,
      media_count: 15,
      upper: { mid: 9001, name: "收藏夹作者" }
    }
  ];
  const collectedPage2 = [
    {
      id: 3001,
      fid: 3001,
      mid: 9002,
      attr: 0,
      title: "AI 系统实战合集",
      type: 21,
      media_count: 4,
      upper: { mid: 9002, name: "合集UP主" }
    }
  ];

  const makeResourceMedias = (prefix: string, total: number, includeInvalid = false) => {
    const list: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= total; i += 1) {
      list.push({
        id: 50000 + i,
        bvid: `BV1${prefix}${String(i).padStart(6, "0")}`,
        title: `${prefix} 视频 ${i}`,
        intro: `${prefix} 简介 ${i}`,
        page: 1,
        duration: 300 + i * 10,
        upper: { mid: 7000 + i, name: `UP_${prefix}_${i}` },
        attr: 0,
        pubtime: 1730000000 + i * 100,
        fav_time: 1735000000 + i * 100,
        cnt_info: { play: 1000 * i }
      });
    }
    if (includeInvalid) {
      list.push({
        id: 99998,
        bvid: "BV1invalid001",
        title: "已失效视频",
        intro: "",
        page: 1,
        duration: 0,
        upper: { mid: 1, name: "未知" },
        attr: 9,
        pubtime: 1720000000,
        fav_time: 1721000000
      });
    }
    return list;
  };

  const folder1001Medias = makeResourceMedias("F1001", 45, true);
  const publicOtherMedias = makeResourceMedias("PUB88", 3, false);
  const season3001Medias = [
    {
      id: 60001,
      bvid: "BV1season0001",
      title: "AI 推理引擎优化",
      intro: "KV Cache 剖析",
      page: 1,
      duration: 800,
      upper: { mid: 9002, name: "合集UP主" },
      attr: 0,
      pubtime: 1731000000,
      cnt_info: { play: 5000 }
    },
    {
      id: 60002,
      bvid: "BV1season0002",
      title: "AI 训练集群通信",
      intro: "AllReduce 实战",
      page: 2,
      duration: 900,
      upper: { mid: 9002, name: "合集UP主" },
      attr: 0,
      pubtime: 1733000000,
      cnt_info: { play: 25000 }
    },
    {
      id: 60003,
      bvid: "BV1season0003",
      title: "数据库索引原理",
      intro: "B+ 树结构",
      page: 1,
      duration: 700,
      upper: { mid: 9002, name: "合集UP主" },
      attr: 0,
      pubtime: 1732000000,
      cnt_info: { play: 12000 }
    },
    {
      id: 60004,
      bvid: "BV1seasonDead",
      title: "已失效视频",
      intro: "",
      page: 1,
      duration: 0,
      upper: { mid: 9002, name: "合集UP主" },
      attr: 9,
      pubtime: 1730000000,
      cnt_info: { play: 100 }
    }
  ];

  return async (url: string) => {
    config.recordedUrls?.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/x/web-interface/nav") {
      if (!config.loggedIn) return { code: -101, data: { isLogin: false } };
      return {
        code: 0,
        data: { isLogin: true, mid: config.mid ?? 424242, uname: config.uname ?? "全模式用户" }
      };
    }
    if (parsed.pathname === "/x/v2/history/toview/web") {
      if (!config.loggedIn) return { code: -101, message: "账号未登录" };
      return {
        code: 0,
        data: {
          count: 2,
          list: [
            {
              aid: 101,
              bvid: "BV1shared0001",
              title: "图形学与光线追踪入门",
              owner: { mid: 10, name: "UP甲" },
              duration: 600,
              videos: 1,
              pubdate: 1735000000,
              add_at: 1735100000,
              desc: "PBR 详解",
              state: 0
            },
            {
              aid: 102,
              bvid: "BV1wlonly0002",
              title: "图形学 Shader 技巧",
              owner: { mid: 11, name: "UP乙" },
              duration: 500,
              videos: 1,
              pubdate: 1734000000,
              add_at: 1734100000,
              desc: "GLSL 案例",
              state: 0
            }
          ]
        }
      };
    }
    if (parsed.pathname === "/x/v3/fav/folder/created/list-all") {
      if (!config.loggedIn) return { code: -101, message: "账号未登录" };
      return { code: 0, data: { count: createdFolders.length, list: createdFolders } };
    }
    if (parsed.pathname === "/x/v3/fav/folder/collected/list") {
      if (!config.loggedIn) return { code: -101, message: "账号未登录" };
      const pn = Number(parsed.searchParams.get("pn") || "1");
      if (pn === 1) {
        return { code: 0, data: { count: 2, list: collectedPage1, has_more: true } };
      }
      return { code: 0, data: { count: 2, list: collectedPage2, has_more: false } };
    }
    if (parsed.pathname === "/x/v3/fav/resource/list") {
      const mediaId = parsed.searchParams.get("media_id") || "";
      const type = parsed.searchParams.get("type") || "0";
      const pn = Number(parsed.searchParams.get("pn") || "1");
      const ps = Number(parsed.searchParams.get("ps") || "20");
      if (type === "1") {
        return {
          code: 0,
          data: {
            info: { id: 1001, title: "默认收藏夹", media_count: 2 },
            medias: [
              {
                id: 101,
                bvid: "BV1shared0001",
                title: "图形学与光线追踪入门",
                intro: "PBR 详解",
                page: 1,
                duration: 600,
                upper: { mid: 10, name: "UP甲" },
                attr: 0,
                pubtime: 1735000000,
                fav_time: 1735200000
              },
              {
                id: 201,
                bvid: "BV1favonly003",
                title: "图形学路径追踪实战",
                intro: "蒙特卡洛积分",
                page: 1,
                duration: 1200,
                upper: { mid: 12, name: "UP丙" },
                attr: 0,
                pubtime: 1735300000,
                fav_time: 1735400000
              }
            ],
            has_more: false
          }
        };
      }
      if (mediaId === "1001") {
        const start = (pn - 1) * ps;
        const slice = folder1001Medias.slice(start, start + ps);
        return {
          code: 0,
          data: {
            info: { id: 1001, title: "默认收藏夹", media_count: folder1001Medias.length },
            medias: slice,
            has_more: start + slice.length < folder1001Medias.length
          }
        };
      }
      if (mediaId === "1002") {
        return {
          code: 0,
          data: {
            info: { id: 1002, title: "图形学资料", media_count: 1 },
            medias: [folder1001Medias[0]],
            has_more: false
          }
        };
      }
      if (mediaId === "2001") {
        return {
          code: 0,
          data: {
            info: {
              id: 2001,
              title: "精选图形学书单",
              media_count: 1,
              upper: { mid: 9001, name: "收藏夹作者" }
            },
            medias: [folder1001Medias[1]],
            has_more: false
          }
        };
      }
      if (mediaId === "88888") {
        return {
          code: 0,
          data: {
            info: {
              id: 88888,
              title: "他人公开技术收藏",
              media_count: publicOtherMedias.length,
              upper: { mid: 77777, name: "热心UP主" }
            },
            medias: publicOtherMedias,
            has_more: false
          }
        };
      }
      return { code: -400, message: "收藏夹不存在" };
    }
    if (parsed.pathname === "/x/space/fav/season/list") {
      const seasonId = parsed.searchParams.get("season_id") || "";
      if (seasonId === "3001" || seasonId === "99999") {
        return {
          code: 0,
          data: {
            info: {
              id: Number(seasonId),
              title: seasonId === "3001" ? "AI 系统实战合集" : "外部公开合集",
              media_count: season3001Medias.length,
              upper: { mid: 9002, name: "合集UP主" }
            },
            medias: season3001Medias,
            has_more: false
          }
        };
      }
      return { code: -404, message: "合集不存在" };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
}

describe("B 站自建与订阅收藏夹/合集全模式检索（#72）", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("支持 source=folders 并发拉取自建目录与翻页订阅收藏夹/合集", async () => {
    const router = createCollectionsTestRouter(
      createFullCollectionsTransport({ loggedIn: true })
    );
    const res = (await router.execute("collections", { source: "folders" })) as {
      source: string;
      folders: Array<{
        id: string;
        title: string;
        kind: string;
        isPrivate: boolean;
        ownerName?: string;
      }>;
    };

    expect(res.source).toBe("folders");
    expect(res.folders).toHaveLength(5);
    expect(res.folders.find((f) => f.id === "1002")).toMatchObject({
      kind: "created_folder",
      isPrivate: true
    });
    expect(res.folders.find((f) => f.id === "2001")).toMatchObject({
      kind: "collected_folder",
      ownerName: "收藏夹作者"
    });
    expect(res.folders.find((f) => f.id === "3001")).toMatchObject({
      kind: "collected_season",
      ownerName: "合集UP主"
    });
  });

  it("支持标题一步直达（单命中直出、多命中返回 candidates）与零命中报错", async () => {
    const router = createCollectionsTestRouter(
      createFullCollectionsTransport({ loggedIn: true })
    );

    const exactHit = (await router.execute("collections", {
      folder: "图形学资料"
    })) as {
      folderInfo?: { id: string; title: string };
      items: Array<{ bvid: string }>;
    };
    expect(exactHit.folderInfo?.id).toBe("1002");
    expect(exactHit.items).toHaveLength(1);

    const multiHit = (await router.execute("collections", {
      folder: "图形学"
    })) as {
      candidates?: Array<{ id: string; title: string }>;
      items: unknown[];
    };
    expect(multiHit.items).toHaveLength(0);
    expect(multiHit.candidates?.map((c) => c.id)).toEqual(["1002", "2001"]);

    await expect(
      router.execute("collections", { folder: "完全不存在的目录" })
    ).rejects.toThrow(/未找到名称匹配/);
  });

  it("支持数字编号与 favlist 链接直解（create、collect 夹/合集识别、order 排序与 pageSize=50 跨页切片）", async () => {
    const recordedUrls: string[] = [];
    const router = createCollectionsTestRouter(
      createFullCollectionsTransport({ loggedIn: true, recordedUrls })
    );

    const largePage = (await router.execute("collections", {
      folder: "1001",
      order: "view",
      page: 1,
      pageSize: 50
    })) as {
      items: Array<{ bvid: string }>;
      filteredInvalidCount: number;
      hasMore: boolean;
      pageSize: number;
      order?: string;
    };
    expect(largePage.pageSize).toBe(50);
    expect(largePage.order).toBe("view");
    expect(largePage.items).toHaveLength(45);
    expect(largePage.filteredInvalidCount).toBe(1);
    expect(largePage.hasMore).toBe(false);
    expect(recordedUrls.some((u) => u.includes("order=view") && u.includes("pn=3"))).toBe(true);

    const withInvalid = (await router.execute("collections", {
      folder: "1001",
      page: 1,
      pageSize: 50,
      includeInvalid: true
    })) as {
      items: Array<{ bvid: string; invalid: boolean }>;
      filteredInvalidCount: number;
    };
    expect(withInvalid.filteredInvalidCount).toBe(0);
    expect(withInvalid.items).toHaveLength(46);
    expect(withInvalid.items.some((item) => item.invalid)).toBe(true);

    const seasonByUrl = (await router.execute("collections", {
      folder: "https://space.bilibili.com/424242/favlist?fid=3001&ftype=collect",
      keyword: "ai",
      order: "view"
    })) as {
      folderInfo?: { id: string; kind: string };
      items: Array<{ bvid: string }>;
      filteredInvalidCount: number;
      scopeNotice?: string;
    };
    expect(seasonByUrl.folderInfo).toMatchObject({ id: "3001", kind: "collected_season" });
    expect(seasonByUrl.items.map((i) => i.bvid)).toEqual(["BV1season0002", "BV1season0001"]);
    expect(seasonByUrl.filteredInvalidCount).toBe(1);
    expect(seasonByUrl.scopeNotice).toContain("订阅合集");

    const seasonByPubtime = (await router.execute("collections", {
      folder: "3001",
      order: "pubtime"
    })) as {
      items: Array<{ bvid: string }>;
    };
    expect(seasonByPubtime.items.map((i) => i.bvid)).toEqual([
      "BV1season0002",
      "BV1season0003",
      "BV1season0001"
    ]);

    const collectFolderByUrl = (await router.execute("collections", {
      folder: "https://space.bilibili.com/424242/favlist?fid=2001&ftype=collect"
    })) as {
      folderInfo?: { id: string; kind: string };
      items: Array<{ bvid: string }>;
    };
    expect(collectFolderByUrl.folderInfo).toMatchObject({ id: "2001", kind: "collected_folder" });
    expect(collectFolderByUrl.items).toHaveLength(1);
  });

  it("支持多实例均未登录时通过公开 favlist 链接读取他人公开收藏夹与合集", async () => {
    const port = randomPort();
    const daemon = await createDaemon({
      port,
      token: TEST_CLI_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      extensionGraceMs: 0,
      exitOnIdle: false
    });
    cleanups.push(() => daemon.close());

    const p1 = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    const p2 = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    cleanups.push(() => p1.close(), () => p2.close());
    await authenticateExtension(p1);
    await authenticateExtension(p2);
    attachRouterToPeer(p1, createCollectionsTestRouter(createFullCollectionsTransport({ loggedIn: false })));
    attachRouterToPeer(p2, createCollectionsTestRouter(createFullCollectionsTransport({ loggedIn: false })));

    const publicCreate = (await daemon.executeLocal("collections", {
      folder: "https://space.bilibili.com/77777/favlist?fid=88888&ftype=create"
    })) as {
      ok: boolean;
      account?: unknown;
      folderInfo?: { id: string; title: string; ownerName?: string };
      items: Array<{ bvid: string }>;
    };
    expect(publicCreate.ok).toBe(true);
    expect(publicCreate.account).toBeUndefined();
    expect(publicCreate.folderInfo).toMatchObject({ id: "88888", title: "他人公开技术收藏", ownerName: "热心UP主" });
    expect(publicCreate.items).toHaveLength(3);

    const publicCollectSeason = (await daemon.executeLocal("collections", {
      folder: "https://space.bilibili.com/9002/favlist?fid=99999&ftype=collect"
    })) as {
      ok: boolean;
      folderInfo?: { id: string; kind: string };
      items: Array<{ bvid: string }>;
    };
    expect(publicCollectSeason.ok).toBe(true);
    expect(publicCollectSeason.folderInfo).toMatchObject({ id: "99999", kind: "collected_season" });
    expect(publicCollectSeason.items).toHaveLength(3);
  });

  it("支持 source=all 与省略 source 仅传 keyword 的跨源并发检索、去重与订阅合集范围提示", async () => {
    const router = createCollectionsTestRouter(
      createFullCollectionsTransport({ loggedIn: true })
    );

    const res = (await router.execute("collections", {
      keyword: "图形学",
      order: "mtime"
    })) as {
      source: string;
      items: Array<{ bvid: string; sourceLabel: string }>;
      scopeNotice?: string;
    };

    expect(res.source).toBe("all");
    expect(res.items).toHaveLength(3);
    expect(res.items.find((i) => i.bvid === "BV1shared0001")?.sourceLabel).toBe("稍后再看 / 自建收藏夹");
    expect(res.items.find((i) => i.bvid === "BV1wlonly0002")?.sourceLabel).toBe("稍后再看");
    expect(res.items.find((i) => i.bvid === "BV1favonly003")?.sourceLabel).toBe("自建收藏夹");
    expect(res.scopeNotice).toContain("不含订阅的 UGC 合集");
  });

  it("在 queryBiliCollections 与 router.execute('collections') 入口快速拒绝非法参数且不发网络请求", async () => {
    const recordedUrls: string[] = [];
    const transport = createFullCollectionsTransport({ loggedIn: true, recordedUrls });
    const router = createCollectionsTestRouter(transport);

    await expect(queryBiliCollections(transport, { source: "bogus" })).rejects.toThrow(/source 必须是/);
    await expect(router.execute("collections", { source: "bogus" })).rejects.toThrow(/source 必须是/);
    await expect(router.execute("collections", { order: "invalid" })).rejects.toThrow(/order 必须是/);
    await expect(router.execute("collections", { page: 0 })).rejects.toThrow(/page 必须是/);
    await expect(router.execute("collections", { pageSize: -5 })).rejects.toThrow(/pageSize 必须是/);
    await expect(router.execute("collections", { includeInvalid: "yes" })).rejects.toThrow(/includeInvalid 必须是/);
    expect(recordedUrls).toEqual([]);
  });

  it("默认路由直接通过注入 transport 查询收藏夹，不经 runtime.sendMessage 或离屏文档", async () => {
    const sendMessage = vi.spyOn(chrome.runtime, "sendMessage");
    const createDocument = vi.fn(async () => {
      throw new Error("unexpected chrome.offscreen.createDocument");
    });
    const chromeRecord = chrome as unknown as { offscreen?: unknown };
    const previousOffscreen = chromeRecord.offscreen;
    chromeRecord.offscreen = { createDocument };
    try {
      const router = createAgentBridgeCommandRouter({
        transport: createFullCollectionsTransport({ loggedIn: true })
      });
      const result = (await router.execute("collections", { source: "watchlater" })) as {
        source: string;
        items: Array<{ bvid: string }>;
      };
      expect(result.source).toBe("watchlater");
      expect(result.items.map((item) => item.bvid)).toEqual(["BV1shared0001", "BV1wlonly0002"]);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(createDocument).not.toHaveBeenCalled();
    } finally {
      if (previousOffscreen === undefined) {
        delete chromeRecord.offscreen;
      } else {
        chromeRecord.offscreen = previousOffscreen;
      }
      sendMessage.mockRestore();
    }
  });

  it("协议与离屏入口已移除 offscreen collections 分支", () => {
    const protocolSource = readFileSync(resolve(process.cwd(), "apps/extension/src/agent-bridge/protocol.ts"), "utf8");
    const offscreenSource = readFileSync(resolve(process.cwd(), "apps/extension/src/entry/offscreen.ts"), "utf8");
    const routerSource = readFileSync(resolve(process.cwd(), "apps/extension/src/agent-bridge/command-router.ts"), "utf8");

    expect(protocolSource).not.toContain("agent-bridge-offscreen-collections");
    expect(protocolSource).not.toContain("AgentBridgeOffscreenCollections");
    expect(offscreenSource).not.toContain("agent-bridge-offscreen-collections");
    expect(offscreenSource).not.toContain("AgentBridgeOffscreenCollections");
    expect(offscreenSource).not.toContain("queryBiliCollections");
    expect(routerSource).not.toContain("agent-bridge-offscreen-collections");
    expect(routerSource).not.toContain("AgentBridgeOffscreenCollections");
    expect(routerSource).not.toContain("defaultQueryOffscreenCollections");
    expect(routerSource).not.toContain("ensureOffscreenDocument");
  });
});
