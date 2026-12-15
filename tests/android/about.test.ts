import { describe, expect, it, vi } from "vitest";
import type { HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import {
  GITHUB_RELEASES_LIST_API_URL,
  GITHUB_RELEASE_ACCEPT_HEADER
} from "@biliscript/core/shared/release-check";
import { createAboutService } from "../../apps/android/src/core-worker/about";
import type { AndroidHttpPort } from "../../apps/android/src/core-worker/http";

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
      "website",
      "github",
      "releases",
      "issues",
      "privacy"
    ]);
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

  it("HTTP 403 限流与网络失败时返回可读错误并附 Releases 直达地址", async () => {
    const limited = createAboutService(
      createStubHttp(async () => ({
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
        body: { message: "API rate limit exceeded" }
      }))
    );
    const limitedRes = await limited.checkUpdate("2.9.0");
    expect(limitedRes.ok).toBe(false);
    if (!limitedRes.ok) {
      expect(limitedRes.reason).toBe("rate-limited");
    }

    const offline = createAboutService(
      createStubHttp(async () => {
        throw new Error("Unable to resolve host");
      })
    );
    const offlineRes = await offline.checkUpdate("2.9.0");
    expect(offlineRes.ok).toBe(false);
    if (!offlineRes.ok) {
      expect(offlineRes.reason).toBe("network");
    }
  });
});
