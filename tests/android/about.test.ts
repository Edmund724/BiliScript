import { describe, expect, it, vi } from "vitest";
import type { HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import {
  GITHUB_RELEASES_LIST_API_URL,
  GITHUB_RELEASE_ACCEPT_HEADER
} from "@biliscript/core/shared/release-check";
import { createAboutService } from "../../apps/android/src/core-worker/about";
import type { AndroidHttpPort } from "../../apps/android/src/core-worker/http";

const cnb = "https://cnb.cool/Edmund724/BiliScript/-/releases";
const latestRedirect = { status: 307, headers: { location: "/Edmund724/BiliScript/-/releases/tag/v3.1.0" } };
const apk = { status: 200, headers: { "content-type": "application/vnd.android.package-archive" } };

function createStubHttp(
  handler: (req: HttpStreamRequest) => Promise<{ status: number; headers?: Record<string, string>; body?: unknown }>
): AndroidHttpPort {
  return {
    supportsStreaming: true,
    async resolveShortLink(url: string) {
      return new URL(url);
    },
    async request(req: HttpStreamRequest): Promise<HttpStreamResponse> {
      const reply = await handler(req);
      const encoded = new TextEncoder().encode(
        reply.body === undefined ? "" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)
      );
      return {
        url: req.url,
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        headers: reply.headers ?? {},
        stream: {
          async *[Symbol.asyncIterator]() {
            if (encoded.byteLength > 0) yield encoded;
          }
        },
        bytes: async () => encoded,
        text: async () => new TextDecoder().decode(encoded),
        json: async () => JSON.parse(new TextDecoder().decode(encoded)),
        cancel: async () => {}
      };
    }
  };
}

describe("Android core-worker about 服务", () => {
  it("同步返回 Android 端关于元数据与本地加密口径免责声明", () => {
    const service = createAboutService(createStubHttp(async () => ({ status: 200, body: [] })));
    const info = service.getInfo();

    expect(info.appName).toBe("BiliScript");
    expect(info.links.map((item) => item.id)).toEqual([
      "cnb",
      "website",
      "github",
      "releases",
      "issues",
      "privacy"
    ]);
    expect(info.links[0]?.url).toBe(cnb);
    expect(info.disclaimers[0]?.body).toContain("Android Keystore");
    expect(info.disclaimers[2]?.body).not.toContain("YouTube");
  });

  it("检查更新请求 releases 列表并仅匹配包含 .apk 附件的最新正式版", async () => {
    const spy = vi.fn(async (_req: HttpStreamRequest) => ({
      status: 200,
      body: [
        {
          tag_name: "v2.9.2",
          name: "v2.9.2 — 仅桌面端热修",
          draft: false,
          prerelease: false,
          published_at: "2026-12-20T00:00:00Z",
          html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.2",
          assets: [{ name: "BiliScript-v2.9.2-Chromium.zip", browser_download_url: "https://github.com/c.zip" }]
        },
        {
          tag_name: "v2.9.1",
          name: "v2.9.1 — Android 与桌面端同步更新",
          body: "优化 **Android** 签名包体积并修复偶发字幕同步问题。\n\n## 升级方式\n\n下载 APK 覆盖安装。",
          draft: false,
          prerelease: false,
          published_at: "2026-12-19T00:00:00Z",
          html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.1",
          assets: [
            { name: "BiliScript-v2.9.1-Android.apk", browser_download_url: "https://github.com/app.apk" }
          ]
        }
      ]
    }));

    const service = createAboutService(createStubHttp(spy));
    const result = await service.checkUpdate("2.9.0");

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: GITHUB_RELEASES_LIST_API_URL,
        method: "GET",
        credentials: "omit",
        headers: { Accept: GITHUB_RELEASE_ACCEPT_HEADER }
      })
    );
    expect(result).toEqual({
      ok: true,
      status: "update-available",
      currentVersion: "2.9.0",
      latest: {
        version: "2.9.1",
        tagName: "v2.9.1",
        title: "Android 与桌面端同步更新",
        summary: "优化 Android 签名包体积并修复偶发字幕同步问题。",
        publishedDate: "2026-12-19",
        htmlUrl: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.1"
      }
    });
  });

  it.each([
    ["GitHub 超时", async () => { throw new Error("timed out"); }],
    ["GitHub 限流", async () => ({ status: 429 })],
    ["GitHub 数据损坏", async () => ({ status: 200, body: "not json" })],
    ["GitHub 未找到安装包", async () => ({ status: 200, body: [] })]
  ] as const)("%s时只通过匿名 HEAD 核对 CNB 同版安装包", async (_, first) => {
    const request = vi.fn()
      .mockImplementationOnce(first)
      .mockResolvedValueOnce(latestRedirect)
      .mockResolvedValueOnce(apk);
    const result = await createAboutService(createStubHttp(request)).checkUpdate("3.0.9");
    expect(request).toHaveBeenCalledTimes(3);
    const options = { method: "HEAD", credentials: "omit", redirect: "error" };
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...options, url: `${cnb}/latest` }));
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      ...options, url: `${cnb}/download/v3.1.0/BiliScript-v3.1.0-Android.apk`
    }));
    expect(result).toMatchObject({
      ok: true, status: "update-available", currentVersion: "3.0.9",
      latest: { version: "3.1.0", htmlUrl: `${cnb}/tag/v3.1.0` }
    });
  });

  it("CNB 版本落后时不提示降级", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce(latestRedirect)
      .mockResolvedValueOnce(apk);
    expect(await createAboutService(createStubHttp(request)).checkUpdate("3.2.0"))
      .toMatchObject({ ok: true, status: "up-to-date" });
  });

  it.each([
    "https://example.org/Edmund724/BiliScript/-/releases/tag/v3.1.0",
    "/other/BiliScript/-/releases/tag/v3.1.0",
    "/Edmund724/BiliScript/-/releases/tag/v3.1.0-rc.1",
    "/Edmund724/BiliScript/-/releases/tag/v3.1.0?next=evil"
  ])("拒绝非官方正式版跳转 %s", async (location) => {
    const request = vi.fn()
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ status: 307, headers: { location } });
    expect(await createAboutService(createStubHttp(request)).checkUpdate("3.0.0"))
      .toMatchObject({ ok: false, reason: "http-error" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    { status: 404 },
    { status: 200, headers: { ...apk.headers, "content-length": "0" } },
    { status: 200, headers: { "content-type": "text/html" } },
    { status: 302, headers: { location: "https://example.org/app.apk" } }
  ])("CNB 缺少可核对的 APK 时不报告新版本或已是最新", async (reply) => {
    const request = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: [] })
      .mockResolvedValueOnce(latestRedirect)
      .mockResolvedValueOnce(reply);
    expect(await createAboutService(createStubHttp(request)).checkUpdate("3.0.0"))
      .toMatchObject({ ok: true, status: "no-matching-release" });
  });

  it("两个来源都失败时保留 GitHub 限流与网络错误分类", async () => {
    const limited = createAboutService(
      createStubHttp(async () => ({
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
        body: { message: "API rate limit exceeded" }
      }))
    );
    const limitedRes = await limited.checkUpdate("2.9.0");
    expect(limitedRes).toMatchObject({ ok: false, reason: "rate-limited" });

    const offline = createAboutService(
      createStubHttp(async () => {
        throw new Error("Unable to resolve host");
      })
    );
    const offlineRes = await offline.checkUpdate("2.9.0");
    expect(offlineRes).toMatchObject({ ok: false, reason: "network" });
  });
});
