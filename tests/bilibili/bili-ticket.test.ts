import { describe, expect, it, vi } from "vitest";
import {
  BILI_TICKET_ENDPOINT,
  BILI_TICKET_HMAC_KEY,
  BILI_TICKET_KEY_ID,
  DEFAULT_BILI_TICKET_TTL_SEC,
  buildGenWebTicketUrl,
  computeBiliTicketHexSign,
  createBiliTicketProvider,
  fetchBiliTicket,
  parseBiliTicketResponse
} from "@biliscript/core/bilibili/bili-ticket";
import { BILI_DEFAULT_REFERRER } from "@biliscript/core/bilibili/gateway-core";
import type { HttpStreamPort, HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";

const KNOWN_HEXSIGN_1700000000 = "bb79f0d980ffbb51597aa1a3e8b55603025cc1322ac766f4c1a98852e6182514";
const KNOWN_HEXSIGN_0 = "327a306250398c2b527fea0bab19f76c30baaeb93ab30c69c429445f7b9e5534";

function makeJsonResponse(payload: unknown, status = 200): HttpStreamResponse {
  const bodyText = JSON.stringify(payload);
  const bodyBytes = new TextEncoder().encode(bodyText);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: BILI_TICKET_ENDPOINT,
    headers: { "content-type": "application/json" },
    stream: (async function* () {
      yield bodyBytes;
    })(),
    text: async () => bodyText,
    json: async () => payload,
    bytes: async () => bodyBytes,
    cancel: async () => {}
  };
}

function makeHttpPort(
  requestMock: (req: HttpStreamRequest) => Promise<HttpStreamResponse>
): HttpStreamPort {
  return {
    supportsStreaming: false,
    request: requestMock
  };
}

function makeTicketPayload(overrides: {
  ticket?: string;
  created_at?: number;
  ttl?: number;
  nav?: { img?: string; sub?: string };
} = {}) {
  return {
    code: 0,
    message: "0",
    data: {
      ticket: overrides.ticket ?? "eyJhbGciOiJIUzI1NiJ9.ticket-1",
      created_at: overrides.created_at ?? 1700000000,
      ttl: overrides.ttl ?? 259200,
      ...(overrides.nav ? { nav: overrides.nav } : {})
    }
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("bili-ticket: HMAC-SHA256 签名与 URL 构造", () => {
  it("computeBiliTicketHexSign 与标准 HMAC-SHA256(XgwSnGZ1p, 'ts' + ts) 向量一致并向下取整", async () => {
    expect(BILI_TICKET_HMAC_KEY).toBe("XgwSnGZ1p");

    const hex = await computeBiliTicketHexSign(1700000000);
    const hexFromFloat = await computeBiliTicketHexSign(1700000000.987);
    const hexZero = await computeBiliTicketHexSign(0);

    expect(hex).toBe(KNOWN_HEXSIGN_1700000000);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    expect(hexFromFloat).toBe(KNOWN_HEXSIGN_1700000000);
    expect(hexZero).toBe(KNOWN_HEXSIGN_0);
  });

  it("computeBiliTicketHexSign 拒绝非法时间戳", async () => {
    await expect(computeBiliTicketHexSign(-1)).rejects.toThrow(/时间戳/);
    await expect(computeBiliTicketHexSign(Number.NaN)).rejects.toThrow(/时间戳/);
    await expect(computeBiliTicketHexSign(Number.POSITIVE_INFINITY)).rejects.toThrow(/时间戳/);
  });

  it("buildGenWebTicketUrl 组装必需参数，仅在提供非空 csrf 时附加 csrf", () => {
    const withoutCsrf = buildGenWebTicketUrl({
      unixSeconds: 1700000000,
      hexsign: "abcdef"
    });
    expect(withoutCsrf).toBe(
      `${BILI_TICKET_ENDPOINT}?key_id=${BILI_TICKET_KEY_ID}&hexsign=abcdef&context[ts]=1700000000`
    );

    const blankCsrf = buildGenWebTicketUrl({
      unixSeconds: 1700000000,
      hexsign: "abcdef",
      csrf: "   "
    });
    expect(blankCsrf).toBe(withoutCsrf);

    const withCsrf = buildGenWebTicketUrl({
      unixSeconds: 1700000000,
      hexsign: "abcdef",
      csrf: " csrf-token+1 "
    });
    expect(withCsrf).toBe(
      `${BILI_TICKET_ENDPOINT}?key_id=${BILI_TICKET_KEY_ID}&hexsign=abcdef&context[ts]=1700000000&csrf=csrf-token%2B1`
    );
  });
});

describe("bili-ticket: parseBiliTicketResponse 与 fetchBiliTicket", () => {
  it("解析有效响应并保留 nav 与 expiresAtMs", () => {
    const parsed = parseBiliTicketResponse(
      makeTicketPayload({
        ticket: "  ticket-abc  ",
        created_at: 1700000100,
        ttl: 3600,
        nav: {
          img: "https://i0.hdslb.com/bfs/wbi/img.png",
          sub: "https://i0.hdslb.com/bfs/wbi/sub.png"
        }
      }),
      1700000000
    );

    expect(parsed).toEqual({
      ticket: "ticket-abc",
      createdAtSec: 1700000100,
      ttlSec: 3600,
      expiresAtMs: (1700000100 + 3600) * 1000,
      nav: {
        img: "https://i0.hdslb.com/bfs/wbi/img.png",
        sub: "https://i0.hdslb.com/bfs/wbi/sub.png"
      }
    });
  });

  it("缺失 created_at 或 ttl 时回落到 fallbackCreatedAtSec 与默认 3 天 TTL", () => {
    const parsed = parseBiliTicketResponse(
      {
        code: 0,
        data: {
          ticket: "ticket-fallback",
          created_at: 0,
          ttl: -10
        }
      },
      1700000500
    );

    expect(parsed).toEqual({
      ticket: "ticket-fallback",
      createdAtSec: 1700000500,
      ttlSec: DEFAULT_BILI_TICKET_TTL_SEC,
      expiresAtMs: (1700000500 + DEFAULT_BILI_TICKET_TTL_SEC) * 1000
    });
  });

  it("拒绝非法结构、非零业务码或空 ticket", () => {
    expect(() => parseBiliTicketResponse(null, 1700000000)).toThrow(/响应格式无效/);
    expect(() => parseBiliTicketResponse({ code: -400, message: "bad sign" }, 1700000000)).toThrow(
      "GenWebTicket 失败（-400）：bad sign"
    );
    expect(() => parseBiliTicketResponse({ code: -412 }, 1700000000)).toThrow("GenWebTicket 失败（-412）");
    expect(() => parseBiliTicketResponse({ code: 0, data: { ticket: "  " } }, 1700000000)).toThrow(
      /缺少 ticket/
    );
  });

  it("fetchBiliTicket 通过 HttpStreamPort 发送 POST 并携带签名、referrer、csrf、signal 与 credentials", async () => {
    const requestMock = vi.fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>(async () =>
      makeJsonResponse(makeTicketPayload({ ticket: "fetched-ticket", created_at: 1700000000, ttl: 1000 }))
    );
    const controller = new AbortController();

    const record = await fetchBiliTicket({
      http: makeHttpPort(requestMock),
      csrf: "bili-jct-123",
      credentials: "include",
      signal: controller.signal,
      nowMs: () => 1700000000_750
    });

    expect(record.ticket).toBe("fetched-ticket");
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({
      url: `${BILI_TICKET_ENDPOINT}?key_id=ec02&hexsign=${KNOWN_HEXSIGN_1700000000}&context[ts]=1700000000&csrf=bili-jct-123`,
      method: "POST",
      headers: {
        Accept: "application/json, text/plain, */*"
      },
      referrer: BILI_DEFAULT_REFERRER,
      credentials: "include",
      signal: controller.signal
    });
  });

  it("fetchBiliTicket 收到非 2xx HTTP 状态时抛出异常", async () => {
    const http = makeHttpPort(vi.fn(async () => makeJsonResponse({ code: -412 }, 412)));

    await expect(fetchBiliTicket({ http, nowMs: () => 1700000000_000 })).rejects.toThrow("GenWebTicket HTTP 412");
  });
});

describe("bili-ticket: createBiliTicketProvider 缓存、提前续期与并发去重", () => {
  it("TTL 内命中缓存、进入提前续期窗口后刷新，并支持 getCookieHeader 与 peek", async () => {
    let currentMs = 1700000000_000;
    const requestMock = vi
      .fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>()
      .mockResolvedValueOnce(
        makeJsonResponse(makeTicketPayload({ ticket: "ticket-v1", created_at: 1700000000, ttl: 100 }))
      )
      .mockResolvedValueOnce(
        makeJsonResponse(makeTicketPayload({ ticket: "ticket-v2", created_at: 1700000080, ttl: 100 }))
      );
    const provider = createBiliTicketProvider({
      http: makeHttpPort(requestMock),
      nowMs: () => currentMs,
      renewBeforeMs: 20_000
    });

    expect(provider.peek()).toBeNull();

    const firstCookie = await provider.getCookieHeader();
    expect(firstCookie).toBe("bili_ticket=ticket-v1");
    expect(provider.peek()?.ticket).toBe("ticket-v1");
    expect(requestMock).toHaveBeenCalledTimes(1);

    currentMs = 1700000079_999;
    const cachedRecord = await provider.getTicket();
    expect(cachedRecord.ticket).toBe("ticket-v1");
    expect(requestMock).toHaveBeenCalledTimes(1);

    currentMs = 1700000080_000;
    const renewedRecord = await provider.getTicket();
    expect(renewedRecord.ticket).toBe("ticket-v2");
    expect(provider.peek()?.ticket).toBe("ticket-v2");
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it("并发 getTicket 仅发起一次网络请求（in-flight 去重），且单调用方 abort 不影响其他等待者", async () => {
    const deferred = createDeferred<HttpStreamResponse>();
    const requestMock = vi.fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>(() => deferred.promise);
    const provider = createBiliTicketProvider({
      http: makeHttpPort(requestMock),
      nowMs: () => 1700000000_000,
      csrf: async () => "async-csrf"
    });

    const abortController = new AbortController();
    const p1 = provider.getTicket();
    const p2 = provider.getTicket({ signal: abortController.signal });
    const p3 = provider.getCookieHeader();

    abortController.abort(new Error("caller-aborted"));
    await expect(p2).rejects.toThrow("caller-aborted");

    deferred.resolve(makeJsonResponse(makeTicketPayload({ ticket: "dedup-ticket", created_at: 1700000000, ttl: 300 })));

    const [r1, r3] = await Promise.all([p1, p3]);
    expect(r1.ticket).toBe("dedup-ticket");
    expect(r3).toBe("bili_ticket=dedup-ticket");
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock.mock.calls[0]?.[0].url).toContain("csrf=async-csrf");
  });

  it("invalidate 清空缓存并防止旧代在途请求回写缓存；forceRefresh 强制重拉", async () => {
    const firstDeferred = createDeferred<HttpStreamResponse>();
    const secondDeferred = createDeferred<HttpStreamResponse>();
    const requestMock = vi
      .fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>()
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockImplementationOnce(() => secondDeferred.promise)
      .mockResolvedValueOnce(
        makeJsonResponse(makeTicketPayload({ ticket: "ticket-forced", created_at: 1700000010, ttl: 300 }))
      );

    const provider = createBiliTicketProvider({
      http: makeHttpPort(requestMock),
      nowMs: () => 1700000000_000
    });

    const staleCall = provider.getTicket();
    await vi.waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    provider.invalidate();
    const freshCall = provider.getTicket();
    await vi.waitFor(() => expect(requestMock).toHaveBeenCalledTimes(2));

    firstDeferred.resolve(
      makeJsonResponse(makeTicketPayload({ ticket: "ticket-stale", created_at: 1700000000, ttl: 300 }))
    );
    await expect(staleCall).resolves.toMatchObject({ ticket: "ticket-stale" });
    expect(provider.peek()).toBeNull();

    secondDeferred.resolve(
      makeJsonResponse(makeTicketPayload({ ticket: "ticket-fresh", created_at: 1700000001, ttl: 300 }))
    );
    await expect(freshCall).resolves.toMatchObject({ ticket: "ticket-fresh" });
    expect(provider.peek()?.ticket).toBe("ticket-fresh");

    const forced = await provider.getTicket({ forceRefresh: true });
    expect(forced.ticket).toBe("ticket-forced");
    expect(requestMock).toHaveBeenCalledTimes(3);
  });

  it("失败请求后清理 in-flight 状态，后续调用可正常重试，预取消 signal 直接拒绝不发请求", async () => {
    const requestMock = vi
      .fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(
        makeJsonResponse(makeTicketPayload({ ticket: "ticket-recovered", created_at: 1700000000, ttl: 300 }))
      );
    const provider = createBiliTicketProvider({
      http: makeHttpPort(requestMock),
      nowMs: () => 1700000000_000
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(provider.getTicket({ signal: preAborted.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(requestMock).not.toHaveBeenCalled();

    await expect(provider.getTicket()).rejects.toThrow("network down");
    const recovered = await provider.getTicket();
    expect(recovered.ticket).toBe("ticket-recovered");
    expect(requestMock).toHaveBeenCalledTimes(2);
  });
});
