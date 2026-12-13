import { describe, expect, it, vi } from "vitest";
import {
  avToBvid,
  bvidToAid,
  isWatchlaterPage
} from "@biliscript/core/bilibili/video-id-shared";
import {
  BILI_WATCHLATER_DELETE_API,
  buildWatchLaterDeleteBody,
  buildWatchLaterDeleteRequest,
  extractBiliCsrfFromCookie,
  normalizeWatchLaterAid,
  parseWatchLaterDeleteResponse,
  removeFromBiliWatchLater
} from "@biliscript/core/bilibili/watchlater-api";
import type { HttpStreamPort, HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";

function createFakeHttpPort(responseFactory: (req: HttpStreamRequest) => Partial<HttpStreamResponse>) {
  const requests: HttpStreamRequest[] = [];
  const request = vi.fn(async (req: HttpStreamRequest): Promise<HttpStreamResponse> => {
    requests.push(req);
    const partial = responseFactory(req);
    return {
      status: partial.status ?? 200,
      ok: partial.ok ?? true,
      url: partial.url ?? req.url,
      headers: partial.headers ?? {},
      stream: partial.stream ?? {
        async *[Symbol.asyncIterator]() {
        }
      },
      text: partial.text ?? (async () => ""),
      json: partial.json ?? (async () => ({ code: 0, message: "0", ttl: 1 })),
      bytes: partial.bytes ?? (async () => new Uint8Array()),
      cancel: partial.cancel ?? (async () => {})
    };
  });
  const port: HttpStreamPort = {
    supportsStreaming: false,
    request
  };
  return { port, request, requests };
}

describe("稍后再看页面路由判定与 BV/AV 互转", () => {
  it.each([
    "https://www.bilibili.com/list/watchlater",
    "https://www.bilibili.com/list/watchlater/",
    "https://www.bilibili.com/list/watchlater?bvid=BV17x411w7KC&oid=170001",
    "https://www.bilibili.com/medialist/play/watchlater",
    "https://www.bilibili.com/medialist/play/watchlater/",
    "https://www.bilibili.com/medialist/play/watchlater?oid=170001",
    "https://www.bilibili.com/medialist/play/watchlater/p1",
    "https://www.bilibili.com/medialist/play/watchlater/BV17x411w7KC",
    "https://www.bilibili.com/medialist/play/watchlater/av170001"
  ])("识别 B 站稍后再看播放页：%s", (url) => {
    expect(isWatchlaterPage(url)).toBe(true);
  });

  it.each([
    "https://www.bilibili.com/video/BV17x411w7KC",
    "https://www.bilibili.com/video/BV17x411w7KC/?from=watchlater",
    "https://www.bilibili.com/list/ml123456",
    "https://www.bilibili.com/medialist/play/ml123456",
    "https://www.bilibili.com/watchlater/#/list",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://example.com/list/watchlater",
    "not-a-url"
  ])("排除非稍后再看播放页：%s", (url) => {
    expect(isWatchlaterPage(url)).toBe(false);
  });

  it.each([
    ["2", "BV1xx411c7mD"],
    ["170001", "BV17x411w7KC"],
    ["540580868", "BV1oi4y1x7j3"],
    ["1134567890123", "BV1YZZ1yD7J4"]
  ])("bvidToAid 与 avToBvid 精确互逆：av%s <-> %s", (aid, bvid) => {
    expect(avToBvid(aid)).toBe(bvid);
    expect(bvidToAid(bvid)).toBe(aid);
  });

  it.each(["", "BV1short", "BV2xx411c7mD", "av170001", "BV1xx411c7m!"])(
    "bvidToAid 拒绝非法 BV 号：%s",
    (raw) => {
      expect(bvidToAid(raw)).toBe("");
    }
  );
});

describe("B 站稍后再看移除接口协议（@biliscript/core）", () => {
  it("extractBiliCsrfFromCookie 正确提取并解码 bili_jct", () => {
    expect(extractBiliCsrfFromCookie("SESSDATA=abc; bili_jct=csrf_token_01; DedeUserID=123")).toBe("csrf_token_01");
    expect(extractBiliCsrfFromCookie("bili_jct=abc%2B123")).toBe("abc+123");
    expect(extractBiliCsrfFromCookie("SESSDATA=abc; DedeUserID=123")).toBe("");
    expect(extractBiliCsrfFromCookie("")).toBe("");
  });

  it("normalizeWatchLaterAid 与 buildWatchLaterDeleteBody 校验参数并构造表单", () => {
    expect(normalizeWatchLaterAid(170001)).toBe("170001");
    expect(normalizeWatchLaterAid(" 540580868 ")).toBe("540580868");
    expect(normalizeWatchLaterAid("0")).toBe("");
    expect(normalizeWatchLaterAid("BV17x411w7KC")).toBe("");

    expect(buildWatchLaterDeleteBody({ aid: 170001, csrf: "csrf-xyz" })).toBe("aid=170001&csrf=csrf-xyz");
    expect(() => buildWatchLaterDeleteBody({ aid: "", csrf: "csrf-xyz" })).toThrow(/aid/);
    expect(() => buildWatchLaterDeleteBody({ aid: "170001", csrf: "" })).toThrow(/bili_jct/);
  });

  it("removeFromBiliWatchLater 发送合规 POST 请求并在 code=0 时返回成功", async () => {
    const { port, requests } = createFakeHttpPort(() => ({
      status: 200,
      ok: true,
      json: async () => ({ code: 0, message: "0", ttl: 1 })
    }));

    const result = await removeFromBiliWatchLater({ aid: "170001", csrf: "csrf-token-99" }, { http: port });

    expect(result).toEqual({ ok: true, aid: "170001" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual(
      buildWatchLaterDeleteRequest({ aid: "170001", csrf: "csrf-token-99" })
    );
    expect(requests[0]?.url).toBe(BILI_WATCHLATER_DELETE_API);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.credentials).toBe("include");
    expect(requests[0]?.headers?.["Content-Type"]).toBe("application/x-www-form-urlencoded; charset=UTF-8");
    expect(requests[0]?.body).toBe("aid=170001&csrf=csrf-token-99");
  });

  it("parseWatchLaterDeleteResponse 与 removeFromBiliWatchLater 准确映射未登录、CSRF 失败与 HTTP 错误", async () => {
    expect(() => parseWatchLaterDeleteResponse({ code: -101, message: "账号未登录" })).toThrow(/未登录/);
    expect(() => parseWatchLaterDeleteResponse({ code: -111, message: "csrf 校验失败" })).toThrow(/校验失败/);
    expect(() => parseWatchLaterDeleteResponse({ code: -400, message: "参数错误" })).toThrow(/-400/);
    expect(() => parseWatchLaterDeleteResponse(null)).toThrow(/格式异常/);

    const { port: httpErrorPort } = createFakeHttpPort(() => ({
      status: 503,
      ok: false
    }));
    await expect(
      removeFromBiliWatchLater({ aid: "170001", csrf: "csrf-token-99" }, { http: httpErrorPort })
    ).rejects.toThrow(/HTTP 503/);

    const { port: invalidJsonPort } = createFakeHttpPort(() => ({
      status: 200,
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      }
    }));
    await expect(
      removeFromBiliWatchLater({ aid: "170001", csrf: "csrf-token-99" }, { http: invalidJsonPort })
    ).rejects.toThrow(/无效 JSON/);
  });
});
