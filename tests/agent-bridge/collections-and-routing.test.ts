import { afterEach, describe, expect, it } from "vitest";
import { createAgentBridgeCommandRouter } from "../../extension/agent-bridge/command-router.js";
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
    const guestRouter = createAgentBridgeCommandRouter({
      transport: createRouterBackedTransport({ loggedIn: false })
    });
    const guestRec = attachRouterToPeer(guestPeer, guestRouter);

    const authPeer = await connectWebSocket({ port, protocol: "biliscript-extension-v1", origin: TEST_EXT_ORIGIN });
    cleanups.push(() => authPeer.close());
    await authenticateExtension(authPeer);
    const authRouter = createAgentBridgeCommandRouter({
      transport: createRouterBackedTransport({
        loggedIn: true,
        mid: 88881234,
        uname: "测试学习者"
      })
    });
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
    attachRouterToPeer(p1, createAgentBridgeCommandRouter({ transport: createRouterBackedTransport({ loggedIn: false }) }));
    attachRouterToPeer(p2, createAgentBridgeCommandRouter({ transport: createRouterBackedTransport({ loggedIn: false }) }));

    await expect(
      daemon.executeLocal("collections", { source: "watchlater" })
    ).rejects.toThrow(/未登录 B 站/);
  });

  it("支持稍后再看链接直识、pageSize 上限 50 钳制与 includeInvalid 开关", async () => {
    const router = createAgentBridgeCommandRouter({
      transport: createRouterBackedTransport({
        loggedIn: true,
        mid: 123456,
        uname: "分页测试号",
        watchlaterPayload: createMockWatchlaterPayload(55, true)
      })
    });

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
