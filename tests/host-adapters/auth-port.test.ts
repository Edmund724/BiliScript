import { describe, expect, it, vi } from "vitest";
import type {
  HttpStreamPort,
  HttpStreamRequest,
  HttpStreamResponse
} from "@biliscript/core/ports/http-stream";
import {
  createExtensionAuthPort,
  YOUTUBE_DEFAULT_REFERRER
} from "../../apps/extension/src/host-adapters/auth-port.js";

function createJsonResponse(payload: unknown, status = 200): HttpStreamResponse {
  const text = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(text);
  return {
    status,
    ok: status >= 200 && status < 300,
    url: "https://api.bilibili.com/",
    headers: { "content-type": "application/json" },
    stream: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      }
    },
    text: async () => text,
    json: async () => payload,
    bytes: async () => bytes,
    cancel: async () => {}
  };
}

describe("host-adapters/auth-port", () => {
  it("探活 B 站已登录状态并返回 accountId", async () => {
    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
        if (req.url.includes("/x/web-interface/nav")) {
          return createJsonResponse({
            code: 0,
            data: { isLogin: true, mid: 12345678, uname: "tester" }
          });
        }
        return createJsonResponse({ code: -404 }, 404);
      }
    };

    const port = createExtensionAuthPort({ http });
    const state = await port.getAuthState("bilibili");

    expect(state).toEqual({
      site: "bilibili",
      status: "authenticated",
      accountId: "12345678"
    });
  });

  it("支持 B 站匿名态探活、bili_ticket 刷新与去重 Cookie 合并，clearAuth 后强制失效重拉", async () => {
    let ticketSeq = 0;
    const nowMs = () => 1_700_000_000_000;
    const onClearAuth = vi.fn();

    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
        if (req.url.includes("/x/web-interface/nav")) {
          return createJsonResponse({ code: -101, data: { isLogin: false } });
        }
        if (req.url.includes("GenWebTicket")) {
          ticketSeq += 1;
          return createJsonResponse({
            code: 0,
            data: {
              ticket: `ticket-${ticketSeq}`,
              created_at: 1_700_000_000,
              ttl: 259200
            }
          });
        }
        return createJsonResponse({ code: -404 }, 404);
      }
    };

    const port = createExtensionAuthPort({
      http,
      nowMs,
      readCookies: async () => "buvid3=abc; bili_ticket=stale; SESSDATA=foo",
      onClearAuth
    });

    expect(await port.getAuthState("bilibili")).toEqual({
      site: "bilibili",
      status: "anonymous"
    });

    const firstTicket = await port.refreshAnonymousTicket?.("bilibili");
    expect(firstTicket).toBe("ticket-1");

    const stateAfterTicket = await port.getAuthState("bilibili");
    expect(stateAfterTicket).toEqual({
      site: "bilibili",
      status: "anonymous",
      expiresAtMs: (1_700_000_000 + 259200) * 1000
    });

    const headers = await port.getRequestHeaders({
      site: "bilibili",
      url: "https://api.bilibili.com/x/player/wbi/v2?bvid=BV1xx",
      includeAnonymousTicket: true
    });
    expect(headers.Referer).toBe("https://www.bilibili.com/");
    expect(headers.Cookie).toBe("buvid3=abc; SESSDATA=foo; bili_ticket=ticket-1");
    expect(ticketSeq).toBe(1);

    await port.clearAuth?.("bilibili");
    expect(onClearAuth).toHaveBeenCalledWith("bilibili");

    const refreshedHeaders = await port.getRequestHeaders({
      site: "bilibili",
      url: "https://api.bilibili.com/x/player/wbi/v2?bvid=BV1xx",
      includeAnonymousTicket: true
    });
    expect(refreshedHeaders.Cookie).toBe("buvid3=abc; SESSDATA=foo; bili_ticket=ticket-2");
    expect(ticketSeq).toBe(2);
  });

  it("支持 YouTube 请求头、Cookie 登录态推断以及无探针时返回 unavailable", async () => {
    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(): Promise<HttpStreamResponse> {
        return createJsonResponse({});
      }
    };

    const unavailablePort = createExtensionAuthPort({ http });
    expect(await unavailablePort.getAuthState("youtube")).toEqual({
      site: "youtube",
      status: "unavailable"
    });
    expect(await unavailablePort.refreshAnonymousTicket?.("youtube")).toBeNull();

    const cookiePort = createExtensionAuthPort({
      http,
      readCookies: async (_site, _url) => "CONSENT=YES; SAPISID=yt-token"
    });
    expect(await cookiePort.getAuthState("youtube")).toEqual({
      site: "youtube",
      status: "authenticated"
    });

    const ytHeaders = await cookiePort.getRequestHeaders({
      site: "youtube",
      url: "https://www.youtube.com/youtubei/v1/player"
    });
    expect(ytHeaders.Referer).toBe(YOUTUBE_DEFAULT_REFERRER);
    expect(ytHeaders.Cookie).toBe("CONSENT=YES; SAPISID=yt-token");
  });

  it("非白名单域名或非 HTTPS 的 YouTube 地址严禁注入 Cookie、Referer、extraHeaders 且零调用 readCookies/ticketProvider", async () => {
    const readCookies = vi.fn(async () => "SESSDATA=secret; SAPISID=yt-secret");
    const getCookieHeader = vi.fn(async () => "bili_ticket=secret-ticket");
    const getTicket = vi.fn();
    const peek = vi.fn(() => null);
    const invalidate = vi.fn();

    const http: HttpStreamPort = {
      supportsStreaming: true,
      async request(): Promise<HttpStreamResponse> {
        return createJsonResponse({});
      }
    };

    const port = createExtensionAuthPort({
      http,
      readCookies,
      biliTicketProvider: {
        getTicket,
        getCookieHeader,
        peek,
        invalidate
      },
      extraHeaders: {
        bilibili: { "X-Bili-Extra": "bili-only" },
        youtube: { "X-YouTube-Extra": "yt-only" }
      }
    });

    const biliBlocked = await port.getRequestHeaders({
      site: "bilibili",
      url: "https://evil.example.com/api",
      includeAnonymousTicket: true
    });
    const biliHttp = await port.getRequestHeaders({
      site: "bilibili",
      url: "http://api.bilibili.com/x/web-interface/nav",
      includeAnonymousTicket: true
    });
    for (const headers of [biliBlocked, biliHttp]) {
      expect(headers).toEqual({ Accept: "application/json, text/plain, */*" });
      expect(headers.Cookie).toBeUndefined();
      expect(headers.Referer).toBeUndefined();
      expect(headers["X-Bili-Extra"]).toBeUndefined();
    }

    const ytEvil = await port.getRequestHeaders({
      site: "youtube",
      url: "https://evil.example.com/api"
    });
    const ytLookalike = await port.getRequestHeaders({
      site: "youtube",
      url: "https://notyoutube.com/"
    });
    const ytHttp = await port.getRequestHeaders({
      site: "youtube",
      url: "http://www.youtube.com/"
    });
    const ytSuffixSpoof = await port.getRequestHeaders({
      site: "youtube",
      url: "https://youtube.com.evil.com/youtubei/v1/player"
    });

    for (const headers of [ytEvil, ytLookalike, ytHttp, ytSuffixSpoof]) {
      expect(headers).toEqual({ Accept: "application/json, text/plain, */*" });
      expect(headers.Cookie).toBeUndefined();
      expect(headers.Referer).toBeUndefined();
      expect(headers["X-YouTube-Extra"]).toBeUndefined();
    }

    expect(readCookies).not.toHaveBeenCalled();
    expect(getCookieHeader).not.toHaveBeenCalled();
    expect(getTicket).not.toHaveBeenCalled();

    const ytRootAllowed = await port.getRequestHeaders({
      site: "youtube",
      url: "https://youtube.com/watch?v=abc"
    });
    expect(ytRootAllowed.Referer).toBe(YOUTUBE_DEFAULT_REFERRER);
    expect(ytRootAllowed.Cookie).toBe("SESSDATA=secret; SAPISID=yt-secret");
    expect(ytRootAllowed["X-YouTube-Extra"]).toBe("yt-only");
    expect(readCookies).toHaveBeenCalledTimes(1);
  });
});
