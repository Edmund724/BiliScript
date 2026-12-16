import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentBridgeCommandRouter } from "../../apps/extension/src/agent-bridge/command-router.js";
import {
  openOrFocusVideoTab,
  parseOpenVideoInput,
  resolveOpenVideoTarget,
  type OpenVideoHostAdapter
} from "../../apps/extension/src/agent-bridge/open-video.js";
import * as dshPlugin from "../../packages/dsh-plugin/index.js";
import {
  buildDshToolSpecs,
  computeAgentClientProof,
  connectWebSocket,
  createDaemon,
  executeMcpToolCall,
  MCP_TOOLS,
  parseCliArgs
} from "../../skills/biliscript/scripts/biliscript.mjs";

const TEST_AGENT_TOKEN = "e".repeat(64);
const TEST_CLI_TOKEN = "d".repeat(64);
const TEST_EXT_ORIGIN = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

type Peer = Awaited<ReturnType<typeof connectWebSocket>>;

function randomPort(): number {
  return 31000 + Math.floor(Math.random() * 2000);
}

function authenticateExtension(peer: Peer): Promise<void> {
  const nonce = "8".repeat(64);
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
      .then((result) => peer.sendJSON({ type: "response", id: message.id, ok: true, result }))
      .catch((error: unknown) =>
        peer.sendJSON({
          type: "response",
          id: message.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        })
      );
  };
  return commands;
}

function createMockHost(initialTabs: chrome.tabs.Tab[] = []) {
  let nextTabId = 200;
  const tabs = [...initialTabs];
  const createdCalls: chrome.tabs.CreateProperties[] = [];
  const updatedCalls: Array<{ tabId: number; props: chrome.tabs.UpdateProperties }> = [];
  const focusedWindows: number[] = [];
  const seekCalls: Array<{ tabId: number; timeSeconds: number }> = [];
  let seekImpl: (tabId: number, timeSeconds: number) => Promise<boolean> = async () => true;

  const host: OpenVideoHostAdapter = {
    queryTabs: async () => [...tabs],
    createTab: async (props) => {
      createdCalls.push(props);
      const tab = {
        id: nextTabId++,
        windowId: 10,
        url: props.url,
        active: props.active !== false
      } as chrome.tabs.Tab;
      tabs.push(tab);
      return tab;
    },
    updateTab: async (tabId, props) => {
      updatedCalls.push({ tabId, props });
      const existing = tabs.find((item) => item.id === tabId);
      if (existing) {
        if (props.url !== undefined) existing.url = props.url;
        if (props.active !== undefined) existing.active = props.active;
      }
      return (existing ?? { id: tabId, windowId: 10, url: props.url, active: props.active }) as chrome.tabs.Tab;
    },
    focusWindow: async (windowId) => {
      focusedWindows.push(windowId);
    },
    seekTabVideo: async (tabId, timeSeconds) => {
      seekCalls.push({ tabId, timeSeconds });
      return seekImpl(tabId, timeSeconds);
    }
  };

  return {
    host,
    tabs,
    createdCalls,
    updatedCalls,
    focusedWindows,
    seekCalls,
    setSeekImpl(fn: (tabId: number, timeSeconds: number) => Promise<boolean>) {
      seekImpl = fn;
    }
  };
}

describe("open-video target parsing & canonical URL", () => {
  it("normalizes video/bvid alias, page, timestamp formats, and active through parseOpenVideoInput", () => {
    expect(parseOpenVideoInput({ video: " BV1xx411c7mD " })).toEqual({
      video: "BV1xx411c7mD",
      active: true
    });
    expect(
      parseOpenVideoInput({ bvid: "BV1xx411c7mD", page: 2, time: "02:15", active: false }, { allowBvidAlias: true })
    ).toEqual({
      video: "BV1xx411c7mD",
      page: 2,
      timeSec: 135,
      active: false
    });
    expect(parseOpenVideoInput({ video: "dQw4w9WgXcQ", time: 0 })).toEqual({
      video: "dQw4w9WgXcQ",
      timeSec: 0,
      active: true
    });
    expect(parseOpenVideoInput({ video: "dQw4w9WgXcQ", time: 95.5 })).toEqual({
      video: "dQw4w9WgXcQ",
      timeSec: 95.5,
      active: true
    });
    expect(parseOpenVideoInput({ video: "dQw4w9WgXcQ", time: "42" })).toEqual({
      video: "dQw4w9WgXcQ",
      timeSec: 42,
      active: true
    });
    expect(parseOpenVideoInput({ video: "dQw4w9WgXcQ", time: "1:02:03" })).toEqual({
      video: "dQw4w9WgXcQ",
      timeSec: 3723,
      active: true
    });

    expect(() => parseOpenVideoInput({ bvid: "BV1xx411c7mD" })).toThrow(/video/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", page: 0 })).toThrow(/page/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", page: 1.5 })).toThrow(/page/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", time: -1 })).toThrow(/time/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", time: Number.NaN })).toThrow(/time/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", time: "12:99" })).toThrow(/time/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", time: "abc" })).toThrow(/time/);
    expect(() => parseOpenVideoInput({ video: "BV1xx411c7mD", active: "false" })).toThrow(/active/);
  });

  it("resolves Bilibili BV/av/list URLs and YouTube ID/watch/youtu.be/shorts URLs", async () => {
    const transport = vi.fn(async (url: string) => {
      if (url.includes("aid=12345")) {
        return { code: 0, data: { bvid: "BV1av411c7mD" } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const bv = await resolveOpenVideoTarget("BV1xx411c7mD", transport);
    expect(bv).toEqual({ site: "bilibili", videoId: "BV1xx411c7mD" });

    const av = await resolveOpenVideoTarget("av12345", transport);
    expect(av).toEqual({ site: "bilibili", videoId: "BV1av411c7mD" });

    const avUrl = await resolveOpenVideoTarget("https://www.bilibili.com/video/av12345?p=3", transport);
    expect(avUrl).toEqual({ site: "bilibili", videoId: "BV1av411c7mD", urlPage: 3 });

    const watchlater = await resolveOpenVideoTarget(
      "https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD",
      transport
    );
    expect(watchlater).toEqual({ site: "bilibili", videoId: "BV1xx411c7mD" });

    expect(await resolveOpenVideoTarget("dQw4w9WgXcQ", transport)).toEqual({
      site: "youtube",
      videoId: "dQw4w9WgXcQ"
    });
    expect(await resolveOpenVideoTarget("https://www.youtube.com/watch?v=dQw4w9WgXcQ", transport)).toEqual({
      site: "youtube",
      videoId: "dQw4w9WgXcQ"
    });
    expect(await resolveOpenVideoTarget("https://youtu.be/dQw4w9WgXcQ?t=30", transport)).toEqual({
      site: "youtube",
      videoId: "dQw4w9WgXcQ"
    });
    expect(await resolveOpenVideoTarget("https://www.youtube.com/shorts/dQw4w9WgXcQ", transport)).toEqual({
      site: "youtube",
      videoId: "dQw4w9WgXcQ"
    });
  });

  it("rejects non-video pages and disallowed third-party or dangerous URLs", async () => {
    const disallowed = [
      "https://example.com/video/BV1xx411c7mD",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://space.bilibili.com/12345",
      "https://www.bilibili.com/",
      "https://search.bilibili.com/all?keyword=test",
      "https://www.youtube.com/results?search_query=test",
      "https://www.youtube.com/"
    ];
    for (const candidate of disallowed) {
      await expect(resolveOpenVideoTarget(candidate)).rejects.toThrow();
    }
  });
});

describe("openOrFocusVideoTab scheduling & focus behavior", () => {
  it("never overwrites another video tab and focuses window when active=true", async () => {
    const mock = createMockHost([
      { id: 11, windowId: 1, url: "https://www.bilibili.com/video/BV1other00001", active: true } as chrome.tabs.Tab
    ]);

    const result = await openOrFocusVideoTab(
      { video: "BV1target0001", time: "01:30" },
      { host: mock.host }
    );

    expect(result).toEqual({
      site: "bilibili",
      videoId: "BV1target0001",
      url: "https://www.bilibili.com/video/BV1target0001/?t=90",
      tabId: 200,
      windowId: 10,
      reusedExistingTab: false,
      seekAppliedInPage: false,
      active: true
    });
    expect(mock.createdCalls).toEqual([
      { url: "https://www.bilibili.com/video/BV1target0001/?t=90", active: true }
    ]);
    expect(mock.updatedCalls).toEqual([]);
    expect(mock.focusedWindows).toEqual([10]);
  });

  it("opens silently in background without focusing window when active=false", async () => {
    const mock = createMockHost([]);
    const result = await openOrFocusVideoTab(
      { video: "dQw4w9WgXcQ", time: 45, active: false },
      { host: mock.host }
    );

    expect(result.reusedExistingTab).toBe(false);
    expect(result.active).toBe(false);
    expect(result.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45s");
    expect(mock.createdCalls).toEqual([
      { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45s", active: false }
    ]);
    expect(mock.focusedWindows).toEqual([]);
  });

  it("reuses existing same-page tab and seeks in-page without reloading URL", async () => {
    const mock = createMockHost([
      { id: 22, windowId: 7, url: "https://www.bilibili.com/video/BV1same000001?p=1", active: false } as chrome.tabs.Tab
    ]);

    const result = await openOrFocusVideoTab(
      { video: "BV1same000001", page: 1, time: "02:05", active: true },
      { host: mock.host }
    );

    expect(result).toEqual({
      site: "bilibili",
      videoId: "BV1same000001",
      url: "https://www.bilibili.com/video/BV1same000001/?t=125",
      tabId: 22,
      windowId: 7,
      reusedExistingTab: true,
      seekAppliedInPage: true,
      active: true
    });
    expect(mock.seekCalls).toEqual([{ tabId: 22, timeSeconds: 125 }]);
    expect(mock.updatedCalls).toEqual([{ tabId: 22, props: { active: true } }]);
    expect(mock.focusedWindows).toEqual([7]);
    expect(mock.createdCalls).toEqual([]);
  });

  it("falls back to updateTab with URL when in-page seek returns false or throws", async () => {
    const mock = createMockHost([
      { id: 33, windowId: 8, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", active: false } as chrome.tabs.Tab
    ]);
    mock.setSeekImpl(async () => false);

    const result = await openOrFocusVideoTab(
      { video: "dQw4w9WgXcQ", time: 60, active: false },
      { host: mock.host }
    );

    expect(result.reusedExistingTab).toBe(true);
    expect(result.seekAppliedInPage).toBe(false);
    expect(result.active).toBe(false);
    expect(mock.seekCalls).toEqual([{ tabId: 33, timeSeconds: 60 }]);
    expect(mock.updatedCalls).toEqual([
      { tabId: 33, props: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=60s" } }
    ]);
    expect(mock.focusedWindows).toEqual([]);
  });

  it("updates URL instead of in-page seek when switching Bilibili page", async () => {
    const mock = createMockHost([
      { id: 44, windowId: 9, url: "https://www.bilibili.com/video/BV1multi00001?p=1", active: false } as chrome.tabs.Tab
    ]);

    const result = await openOrFocusVideoTab(
      { video: "BV1multi00001", page: 2, time: 30, active: true },
      { host: mock.host }
    );

    expect(result.reusedExistingTab).toBe(true);
    expect(result.seekAppliedInPage).toBe(false);
    expect(mock.seekCalls).toEqual([]);
    expect(mock.updatedCalls).toEqual([
      { tabId: 44, props: { url: "https://www.bilibili.com/video/BV1multi00001/?p=2&t=30", active: true } }
    ]);
    expect(mock.focusedWindows).toEqual([9]);
  });
});

describe("multi-instance daemon routing, MCP, DSH & CLI for open", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("routes open to the instance holding the open video tab, or falls back by site affinity", async () => {
    const port = randomPort();
    const daemon = await createDaemon({
      port,
      token: TEST_CLI_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      exitOnIdle: false
    });
    cleanups.push(() => daemon.close());

    const hostA = createMockHost([
      { id: 101, windowId: 1, url: "https://www.bilibili.com/video/BV1heldOnA001", active: false } as chrome.tabs.Tab
    ]);
    const hostB = createMockHost([
      { id: 202, windowId: 2, url: "https://www.youtube.com/watch?v=AbCdEfGhIjK", active: true } as chrome.tabs.Tab
    ]);

    const routerA = createAgentBridgeCommandRouter({
      host: {
        ...hostA.host,
        getTab: async (tabId) => hostA.tabs.find((t) => t.id === tabId)!,
        sendTabMessage: async () => undefined
      },
      probeBiliAccount: async () => ({ isLogin: false })
    });
    const routerB = createAgentBridgeCommandRouter({
      host: {
        ...hostB.host,
        getTab: async (tabId) => hostB.tabs.find((t) => t.id === tabId)!,
        sendTabMessage: async () => undefined
      },
      probeBiliAccount: async () => ({ isLogin: true, mid: 888, uname: "已登录实例B" })
    });

    const peerA = await connectWebSocket({
      port,
      protocol: "biliscript-extension-v1",
      origin: TEST_EXT_ORIGIN
    });
    cleanups.push(async () => peerA.close());
    await authenticateExtension(peerA);
    const cmdsA = attachRouterToPeer(peerA, routerA);

    const peerB = await connectWebSocket({
      port,
      protocol: "biliscript-extension-v1",
      origin: TEST_EXT_ORIGIN
    });
    cleanups.push(async () => peerB.close());
    await authenticateExtension(peerB);
    const cmdsB = attachRouterToPeer(peerB, routerB);

    const hitExisting = await executeMcpToolCall(
      "biliscript_open",
      { video: "BV1heldOnA001", time: "01:10" },
      (cmd, opts) => daemon.executeLocal(cmd, opts as Record<string, unknown> | undefined)
    );
    expect(hitExisting.isError).toBeUndefined();
    const hitPayload = JSON.parse(String(hitExisting.content[0]?.text || "{}"));
    expect(hitPayload.tabId).toBe(101);
    expect(hitPayload.reusedExistingTab).toBe(true);
    expect(hitPayload.seekAppliedInPage).toBe(true);
    expect(cmdsA.some((c) => c.command === "open")).toBe(true);

    cmdsA.length = 0;
    cmdsB.length = 0;

    const newBili = await executeMcpToolCall(
      "biliscript_open",
      { video: "BV1brandNew01", active: false },
      (cmd, opts) => daemon.executeLocal(cmd, opts as Record<string, unknown> | undefined)
    );
    expect(newBili.isError).toBeUndefined();
    const newBiliPayload = JSON.parse(String(newBili.content[0]?.text || "{}"));
    expect(newBiliPayload.reusedExistingTab).toBe(false);
    expect(newBiliPayload.active).toBe(false);
    expect(cmdsB.some((c) => c.command === "open")).toBe(true);
    expect(cmdsA.some((c) => c.command === "open")).toBe(false);
  });

  it("exposes non-readOnly MCP annotations, write DSH tool metadata, and CLI open parsing", () => {
    const mcpTool = MCP_TOOLS.find((tool) => tool.name === "biliscript_open");
    expect(mcpTool).toBeDefined();
    expect(mcpTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false
    });
    expect(mcpTool?.inputSchema.required).toEqual(["video"]);

    const dshSpec = buildDshToolSpecs().find((tool) => tool.name === "biliscript_open");
    expect(dshSpec).toBeDefined();
    expect(dshSpec?.parameters.required).toEqual(["video"]);

    const createTools = (
      dshPlugin as unknown as {
        createPluginTools: (
          ctx: Record<string, unknown>,
          config: Record<string, unknown>,
          bridge: Record<string, unknown>,
          getSecrets: () => Set<string>,
          getTokenSource: () => string
        ) => Array<{
          name: string;
          isConcurrencySafe: () => boolean;
          presentCall: (args: Record<string, unknown>) => { card: string; kind: string; title: string };
        }>;
      }
    ).createPluginTools;
    const dshTools = createTools(
      {},
      { port: 18492, graceMs: 1000, maxFrames: 6, frameTimeoutMs: 5000, agentTokenPath: "" },
      { execute: async () => ({}), getDiagnostics: () => ({ mode: "client" }) },
      () => new Set(),
      () => "file"
    );
    const openTool = dshTools.find((tool) => tool.name === "biliscript_open");
    expect(openTool).toBeDefined();
    expect(openTool?.isConcurrencySafe()).toBe(false);
    expect(openTool?.presentCall({ video: "BV1xx411c7mD" })).toEqual({
      card: "generic",
      kind: "write",
      title: "打开视频（BV1xx411c7mD）"
    });

    expect(
      parseCliArgs(["open", "BV1xx411c7mD", "--page", "2", "--time", "01:30", "--background", "--port", "19000"])
    ).toEqual({
      command: "open",
      options: { video: "BV1xx411c7mD", page: 2, time: 90, active: false },
      port: 19000
    });
    expect(parseCliArgs(["open", "--video", "dQw4w9WgXcQ", "--active", "false"])).toEqual({
      command: "open",
      options: { video: "dQw4w9WgXcQ", active: false }
    });
    expect(parseCliArgs(["open", "--bvid", "BV1xx411c7mD"])).toEqual({
      command: "open",
      options: { video: "BV1xx411c7mD" }
    });
    expect(parseCliArgs(["open", "-Qw4w9WgXcQ"])).toEqual({
      command: "open",
      options: { video: "-Qw4w9WgXcQ" }
    });
    expect(parseCliArgs(["open"])?.error).toContain("目标视频");
    expect(parseCliArgs(["open", "BV1xx411c7mD", "--background", "--active", "true"])?.error).toContain("--background");
    expect(parseCliArgs(["open", "https://www.bilibili.com/medialist/play/watchlater", "--time", "30"])).toEqual({
      command: "open",
      options: { video: "https://www.bilibili.com/medialist/play/watchlater", time: 30 }
    });
    expect(parseCliArgs(["open", "ep12345"])?.error).toContain("bangumi:ep12345");
    expect(parseCliArgs(["open", "ss6789"])?.error).toContain("cheese:ss6789");
  });

  it("supports bangumi, cheese, av fallback, bare medialist queue, and rejects bare ep/ss without upstream requests", async () => {
    const transport = vi.fn(async () => {
      throw new Error("network unavailable");
    });

    await expect(resolveOpenVideoTarget("ep12345", transport)).rejects.toThrow("bangumi:ep12345");
    await expect(resolveOpenVideoTarget("ss9988", transport)).rejects.toThrow("cheese:ss9988");
    expect(transport).not.toHaveBeenCalled();

    const mock = createMockHost([
      { id: 51, windowId: 2, url: "https://www.bilibili.com/bangumi/play/ep5001", active: false } as chrome.tabs.Tab
    ]);

    const bangumiReused = await openOrFocusVideoTab(
      { video: "bangumi:ep5001", time: "01:15", active: true },
      { host: mock.host, transport }
    );
    expect(bangumiReused).toMatchObject({
      site: "bilibili",
      videoId: "bangumi:ep5001",
      url: "https://www.bilibili.com/bangumi/play/ep5001?t=75",
      tabId: 51,
      reusedExistingTab: true,
      seekAppliedInPage: true
    });

    const cheeseCreated = await openOrFocusVideoTab(
      { video: "cheese:ss6001", time: 45, active: false },
      { host: mock.host, transport }
    );
    expect(cheeseCreated).toMatchObject({
      site: "bilibili",
      videoId: "cheese:ss6001",
      url: "https://www.bilibili.com/cheese/play/ss6001?t=45",
      reusedExistingTab: false
    });

    const medialistCreated = await openOrFocusVideoTab(
      { video: "https://www.bilibili.com/medialist/play/watchlater", time: 20, active: false },
      { host: mock.host, transport }
    );
    expect(medialistCreated).toMatchObject({
      site: "bilibili",
      videoId: "medialist:watchlater",
      url: "https://www.bilibili.com/medialist/play/watchlater?t=20",
      reusedExistingTab: false
    });

    const medialistReused = await openOrFocusVideoTab(
      { video: "https://www.bilibili.com/medialist/play/watchlater", active: true },
      { host: mock.host, transport }
    );
    expect(medialistReused.reusedExistingTab).toBe(true);
    expect(medialistReused.tabId).toBe(medialistCreated.tabId);

    const avFallback = await openOrFocusVideoTab(
      { video: "av170001", time: 12, active: false },
      { host: mock.host, transport }
    );
    expect(avFallback).toMatchObject({
      site: "bilibili",
      videoId: "av170001",
      url: "https://www.bilibili.com/video/av170001/?t=12",
      reusedExistingTab: false
    });
  });
});
