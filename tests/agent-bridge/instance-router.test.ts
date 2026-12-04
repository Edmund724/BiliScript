import { describe, expect, it } from "vitest";
import { createExtensionRouter, type ExtensionRouter } from "../../agent-bridge/instance-router.mjs";

interface FakeTab {
  tabId: number;
  bvid: string;
  active?: boolean;
}

interface FakeSession {
  id: string;
}

interface RecordedCall {
  sessionId: string;
  command: string;
  options?: Record<string, unknown>;
}

function createDisconnectError(message = "扩展连接已断开"): Error & { extensionDisconnected: boolean } {
  const error = new Error(message) as Error & { extensionDisconnected: boolean };
  error.extensionDisconnected = true;
  return error;
}

function createTestHarness(
  handlers: Record<
    string,
    (command: string, options?: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>
  >
) {
  const calls: RecordedCall[] = [];
  const sessions = new Map<string, FakeSession>();
  const router: ExtensionRouter<FakeSession> = createExtensionRouter<FakeSession>({
    sendRequest: async (session, command, options): Promise<Record<string, unknown>> => {
      calls.push({
        sessionId: session.id,
        command,
        ...(options !== undefined ? { options } : {})
      });
      if (!router.hasSession(session)) {
        throw createDisconnectError();
      }
      const handler = handlers[session.id];
      if (!handler) throw new Error(`Missing handler for ${session.id}`);
      return handler(command, options);
    }
  });

  const connect = (id: string): FakeSession => {
    const session: FakeSession = { id };
    sessions.set(id, session);
    router.addSession(session);
    return session;
  };

  const disconnect = (id: string): boolean => {
    const session = sessions.get(id);
    if (!session) return false;
    return router.removeSession(session);
  };

  return { router, calls, connect, disconnect };
}

describe("createExtensionRouter", () => {
  describe("session lifecycle and status", () => {
    it("reports offline status and throws offline error with extensionOnline=false when no sessions are connected", async () => {
      const { router } = createTestHarness({});
      expect(router.sessionCount()).toBe(0);
      expect(await router.resolveStatus()).toEqual({ extensionOnline: false });

      await expect(router.executeCommand("tabs")).rejects.toMatchObject({
        extensionOnline: false
      });
      await expect(router.executeCommand("open", { video: "BV1abc123456" })).rejects.toMatchObject({
        extensionOnline: false
      });
    });

    it("resolves asr and biliAccount from the first online session and tolerates status probe failures", async () => {
      const { router, connect, disconnect } = createTestHarness({
        "ext-a": (command) => {
          if (command === "status") {
            return {
              asr: { configured: true, hasApiKey: true },
              biliAccount: { isLogin: true, mid: 42, uname: "alice" }
            };
          }
          return {};
        },
        "ext-b": () => {
          throw new Error("status probe failed");
        }
      });

      const a = connect("ext-a");
      expect(router.hasSession(a)).toBe(true);
      expect(router.sessionCount()).toBe(1);
      expect(await router.resolveStatus()).toEqual({
        extensionOnline: true,
        asr: { configured: true, hasApiKey: true },
        biliAccount: { isLogin: true, mid: 42, uname: "alice" }
      });

      connect("ext-b");
      disconnect("ext-a");
      expect(router.hasSession(a)).toBe(false);
      expect(router.sessionCount()).toBe(1);
      expect(await router.resolveStatus()).toEqual({ extensionOnline: true });
    });
  });

  describe("multi-instance tab alias allocation and disconnect handling", () => {
    it("allocates stable non-colliding public tabIds, translates back to raw tabId, and reports disconnected tabs", async () => {
      const tabsBySession: Record<string, FakeTab[]> = {
        "ext-a": [{ tabId: 10, bvid: "BV1aaaa11111", active: true }],
        "ext-b": [{ tabId: 10, bvid: "BV1bbbb22222", active: false }]
      };
      const { router, calls, connect, disconnect } = createTestHarness({
        "ext-a": (command, options) => {
          if (command === "tabs") return { tabs: tabsBySession["ext-a"] };
          return { from: "ext-a", tabId: options?.tabId };
        },
        "ext-b": (command, options) => {
          if (command === "tabs") return { tabs: tabsBySession["ext-b"] };
          return { from: "ext-b", tabId: options?.tabId };
        }
      });

      connect("ext-a");
      connect("ext-b");

      const firstSnapshot = await router.executeCommand("tabs") as { tabs: FakeTab[] };
      expect(firstSnapshot.tabs).toHaveLength(2);
      const tabA = firstSnapshot.tabs.find((t) => t.bvid === "BV1aaaa11111")!;
      const tabB = firstSnapshot.tabs.find((t) => t.bvid === "BV1bbbb22222")!;
      expect(tabA.tabId).toBe(10);
      expect(tabB.tabId).toBe(100000);

      const secondSnapshot = await router.executeCommand("tabs") as { tabs: FakeTab[] };
      expect(secondSnapshot.tabs.find((t) => t.bvid === "BV1bbbb22222")?.tabId).toBe(100000);

      const resB = await router.executeCommand("subtitles", { tabId: 100000 });
      expect(resB).toEqual({ from: "ext-b", tabId: 10 });
      expect(calls.at(-1)).toEqual({
        sessionId: "ext-b",
        command: "subtitles",
        options: { tabId: 10 }
      });

      await expect(router.executeCommand("subtitles", { tabId: 999999 })).rejects.toThrow(
        "未找到标签页 999999，请先运行 tabs 查看当前在线标签页"
      );

      disconnect("ext-b");
      await expect(router.executeCommand("subtitles", { tabId: 100000 })).rejects.toThrow(
        "目标标签页所在扩展实例已断开连接"
      );
    });
  });

  describe("collections routing", () => {
    it("prefers logged-in sessions and fails over on extensionDisconnected", async () => {
      const { router, calls, connect } = createTestHarness({
        "ext-guest": (command) => {
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-guest" };
        },
        "ext-login-1": (command) => {
          if (command === "status") return { biliAccount: { isLogin: true, mid: 101, uname: "u1" } };
          throw createDisconnectError();
        },
        "ext-login-2": (command) => {
          if (command === "status") return { biliAccount: { isLogin: true, mid: 202, uname: "u2" } };
          return { from: "ext-login-2" };
        }
      });

      connect("ext-guest");
      connect("ext-login-1");
      connect("ext-login-2");

      const result = await router.executeCommand("collections", {});
      expect(result).toEqual({ from: "ext-login-2" });
      const collectionCalls = calls.filter((c) => c.command === "collections").map((c) => c.sessionId);
      expect(collectionCalls).toEqual(["ext-login-1", "ext-login-2"]);
    });

    it("falls back to online sessions for public favlist URLs and errors when all sessions are logged out otherwise", async () => {
      const { router, connect } = createTestHarness({
        "ext-1": (command) => {
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-1" };
        },
        "ext-2": (command) => {
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-2" };
        }
      });

      connect("ext-1");
      connect("ext-2");

      await expect(router.executeCommand("collections", { folder: "默认收藏夹" })).rejects.toThrow(
        "已连接浏览器扩展，但所有在线浏览器实例均未登录 B 站"
      );

      const publicResult = await router.executeCommand("collections", {
        folder: "https://space.bilibili.com/12345/favlist?fid=67890"
      });
      expect(publicResult).toEqual({ from: "ext-1" });
    });
  });

  describe("open routing", () => {
    it("prioritizes matching active tab over matching background tab over ranked remaining sessions", async () => {
      const { router, connect } = createTestHarness({
        "ext-bg-match": (command) => {
          if (command === "tabs") {
            return { tabs: [{ tabId: 1, bvid: "BV1match00001", active: false }] };
          }
          return { from: "ext-bg-match" };
        },
        "ext-active-match": (command) => {
          if (command === "tabs") {
            return { tabs: [{ tabId: 2, bvid: "BV1match00001", active: true }] };
          }
          return { from: "ext-active-match" };
        },
        "ext-other": (command) => {
          if (command === "tabs") return { tabs: [] };
          return { from: "ext-other" };
        }
      });

      connect("ext-bg-match");
      connect("ext-active-match");
      connect("ext-other");

      const result = await router.executeCommand("open", {
        video: "https://www.bilibili.com/video/BV1match00001"
      });
      expect(result).toEqual({ from: "ext-active-match" });
    });

    it("ranks non-matching Bilibili sessions by login state before tab activity", async () => {
      const { router, connect } = createTestHarness({
        "ext-guest-active": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 1, bvid: "BV1other00001", active: true }] };
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-guest-active" };
        },
        "ext-login-empty": (command) => {
          if (command === "tabs") return { tabs: [] };
          if (command === "status") return { biliAccount: { isLogin: true, mid: 7, uname: "bili" } };
          return { from: "ext-login-empty" };
        }
      });

      connect("ext-guest-active");
      connect("ext-login-empty");

      const result = await router.executeCommand("open", { video: "BV1newvideo01" });
      expect(result).toEqual({ from: "ext-login-empty" });
    });

    it("routes YouTube open without probing Bilibili accounts and ranks active tab first", async () => {
      const { router, calls, connect } = createTestHarness({
        "ext-empty": (command) => {
          if (command === "tabs") return { tabs: [] };
          return { from: "ext-empty" };
        },
        "ext-active": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 5, bvid: "other123456", active: true }] };
          return { from: "ext-active" };
        }
      });

      connect("ext-empty");
      connect("ext-active");

      const result = await router.executeCommand("open", {
        video: "https://youtu.be/dQw4w9WgXcQ"
      });
      expect(result).toEqual({ from: "ext-active" });
      expect(calls.some((c) => c.command === "status")).toBe(false);
    });
  });

  describe("targetBvid and default routing failover", () => {
    it("routes targetBvid to matching session and fails over on extensionDisconnected", async () => {
      const { router, calls, connect } = createTestHarness({
        "ext-other": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 1, bvid: "BV1other00001", active: true }] };
          return { from: "ext-other" };
        },
        "ext-match-bg": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 2, bvid: "BV1target0001", active: false }] };
          return { from: "ext-match-bg" };
        },
        "ext-match-active": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 3, bvid: "BV1target0001", active: true }] };
          throw createDisconnectError();
        }
      });

      connect("ext-other");
      connect("ext-match-bg");
      connect("ext-match-active");

      const result = await router.executeCommand("subtitles", { bvid: "BV1target0001" });
      expect(result).toEqual({ from: "ext-match-bg" });
      const subCalls = calls.filter((c) => c.command === "subtitles").map((c) => c.sessionId);
      expect(subCalls).toEqual(["ext-match-active", "ext-match-bg"]);
    });

    it("fails over default routing on no-active-video-tab errors and stops on non-retryable errors", async () => {
      const { router, calls, connect } = createTestHarness({
        "ext-first": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 1, bvid: "BV1first00001", active: true }] };
          if (command === "subtitles") {
            throw new Error("当前活动标签页不是支持的视频页，请使用 --tab 或 --bvid 指定目标");
          }
          throw new Error("字幕接口返回 403");
        },
        "ext-second": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 2, bvid: "BV1second0001", active: false }] };
          return { from: "ext-second" };
        }
      });

      connect("ext-first");
      connect("ext-second");

      const okResult = await router.executeCommand("subtitles", {});
      expect(okResult).toEqual({ from: "ext-second" });
      expect(calls.filter((c) => c.command === "subtitles").map((c) => c.sessionId)).toEqual([
        "ext-first",
        "ext-second"
      ]);

      await expect(router.executeCommand("comments", {})).rejects.toThrow("字幕接口返回 403");
      expect(calls.filter((c) => c.command === "comments").map((c) => c.sessionId)).toEqual([
        "ext-first"
      ]);
    });

    it("prefers logged-in Bilibili session for headless bangumi/cheese/av/medialist commands when no tab matches", async () => {
      const { router, calls, connect } = createTestHarness({
        "ext-guest": (command) => {
          if (command === "tabs") return { tabs: [{ tabId: 1, bvid: "BV1other00001", active: true }] };
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-guest" };
        },
        "ext-logged-in": (command) => {
          if (command === "tabs") return { tabs: [] };
          if (command === "status") return { biliAccount: { isLogin: true, mid: 777, uname: "会员号" } };
          return { from: "ext-logged-in" };
        }
      });

      connect("ext-guest");
      connect("ext-logged-in");

      const targets = [
        "bangumi:ep5001",
        "https://www.bilibili.com/cheese/play/ep3001",
        "av170001",
        "https://www.bilibili.com/medialist/play/watchlater?oid=170001"
      ];
      for (const target of targets) {
        const res = await router.executeCommand("fetch", { bvid: target });
        expect(res).toEqual({ from: "ext-logged-in" });
      }
      expect(calls.some((c) => c.command === "status")).toBe(true);
    });

    it("matches open bangumi/cheese tabs by episode key or seasonId before falling back", async () => {
      const { router, connect } = createTestHarness({
        "ext-other": (command) => {
          if (command === "tabs") return { tabs: [] };
          if (command === "status") return { biliAccount: { isLogin: true, mid: 1, uname: "u1" } };
          return { from: "ext-other" };
        },
        "ext-bangumi": (command) => {
          if (command === "tabs") {
            return {
              tabs: [{ tabId: 8, bvid: "pgc~5001", contentKind: "bangumi", epId: "5001", seasonId: "9001", active: false }]
            };
          }
          if (command === "status") return { biliAccount: { isLogin: false } };
          return { from: "ext-bangumi" };
        }
      });

      connect("ext-other");
      connect("ext-bangumi");

      expect(await router.executeCommand("subtitles", { bvid: "https://www.bilibili.com/bangumi/play/ep5001" })).toEqual({
        from: "ext-bangumi"
      });
      expect(await router.executeCommand("subtitles", { bvid: "bangumi:ss9001" })).toEqual({
        from: "ext-bangumi"
      });
    });
  });
});
