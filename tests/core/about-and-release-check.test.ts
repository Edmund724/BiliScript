import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ABOUT_ATTRIBUTIONS,
  ABOUT_EXTERNAL_LINKS,
  BILISCRIPT_ABOUT_URLS,
  BILISCRIPT_LICENSE_NAME,
  BILISCRIPT_LICENSE_TEXT,
  getAboutDisclaimers,
  getAboutPayload
} from "@biliscript/core/shared/about";
import {
  GITHUB_RELEASES_LIST_API_URL,
  GITHUB_RELEASES_PAGE_URL,
  classifyGitHubReleaseFetchError,
  classifyGitHubReleaseHttpFailure,
  compareSemver,
  evaluateGitHubReleasesPayload,
  extractReleaseSummary,
  parseSemver
} from "@biliscript/core/shared/release-check";

describe("about 共享元数据", () => {
  it("扩展关于页保留项目链接，许可全文与发行源码一致", () => {
    expect(ABOUT_EXTERNAL_LINKS.map((item) => item.id)).toEqual([
      "website",
      "github",
      "releases",
      "privacy"
    ]);
    expect(ABOUT_EXTERNAL_LINKS[0]?.url).toBe("https://edmund724.github.io/BiliScript/");
    expect(BILISCRIPT_LICENSE_NAME).toBe("MIT + NO CLAUDE License (MITNC-1.0)");
    expect(BILISCRIPT_LICENSE_TEXT).toBe(readFileSync("LICENSE", "utf8").trim().replaceAll("\r\n", "\n"));
    expect(ABOUT_ATTRIBUTIONS.length).toBeGreaterThanOrEqual(5);
  });

  it("iOS 标注实验版并展示实际钥匙串、书架与镜像下载说明", () => {
    const payload = getAboutPayload("ios");
    expect(payload.tagline).toContain("iOS");
    expect(payload.tagline).toContain("实验版");
    expect(payload.disclaimers[0]?.body).toContain("钥匙串");
    expect(payload.disclaimers[0]?.body).toContain("分享扩展");
    expect(payload.disclaimers[0]?.body).toContain("未签名 IPA");
    expect(payload.disclaimers.slice(1)).toEqual(getAboutDisclaimers("android").slice(1));
    expect(payload.links[0]?.id).toBe("cnb");
    expect(payload.links.slice(-3).map((item) => item.id)).toEqual([
      "videoComments",
      "issues",
      "email"
    ]);
    expect(payload.links.find((item) => item.id === "videoComments")?.url).toBe(
      "https://www.bilibili.com/video/BV1zwWh61E8D"
    );
    expect(payload.links.find((item) => item.id === "email")?.url).toMatch(/^mailto:biliscript@163\.com\?/);
    expect(getAboutPayload("android").links[0]?.id).toBe("cnb");
  });

  it("按扩展端与 Android 端分别提供准确免责声明", () => {
    const extDisclaimers = getAboutDisclaimers("extension");
    const androidDisclaimers = getAboutDisclaimers("android");

    expect(extDisclaimers).toHaveLength(3);
    expect(extDisclaimers[0]?.body).toContain("明文形式");
    expect(extDisclaimers[2]?.body).toContain("YouTube");
    expect(extDisclaimers[2]?.body).toContain("哔哩哔哩");

    expect(androidDisclaimers).toHaveLength(3);
    expect(androidDisclaimers[0]?.body).toContain("Android Keystore");
    expect(androidDisclaimers[0]?.body).not.toContain("明文");
    expect(androidDisclaimers[2]?.body).toContain("哔哩哔哩");
    expect(androidDisclaimers[2]?.body).not.toContain("YouTube");

    const payload = getAboutPayload("android");
    expect(payload.licenseUrl).toBe(BILISCRIPT_ABOUT_URLS.license);
    expect(payload.disclaimers).toEqual(androidDisclaimers);
  });
});

describe("release-check 版本比较与 GitHub Releases 解析", () => {
  it("正确解析与比较 SemVer（含 v 前缀与预发布后缀）", () => {
    expect(parseSemver("v2.10.0")).toEqual({ major: 2, minor: 10, patch: 0, prerelease: "" });
    expect(compareSemver("2.10.0", "2.9.0")).toBe(1);
    expect(compareSemver("v2.9.0", "2.9.0")).toBe(0);
    expect(compareSemver("2.8.9", "2.9.0")).toBe(-1);
    expect(compareSemver("2.9.0", "2.9.0-rc.1")).toBe(1);
    expect(compareSemver("invalid", "2.9.0")).toBeNull();
  });

  it("扩展端解析单个 latest Release 并清洗重复版本号标题", () => {
    const res = evaluateGitHubReleasesPayload(
      {
        tag_name: "v2.10.0",
        name: "v2.10.0 — 新增关于页面与手动检查更新",
        draft: false,
        prerelease: false,
        published_at: "2026-12-16T08:30:00Z",
        html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.10.0"
      },
      { currentVersion: "2.9.0" }
    );

    expect(res).toEqual({
      ok: true,
      status: "update-available",
      currentVersion: "2.9.0",
      latest: {
        version: "2.10.0",
        tagName: "v2.10.0",
        title: "新增关于页面与手动检查更新",
        summary: "",
        publishedDate: "2026-12-16",
        htmlUrl: "https://github.com/Edmund724/BiliScript/releases/tag/v2.10.0"
      }
    });
  });

  it("清洗 Release body 摘要、剔除升级方式尾节并按长度截断，列表请求拉取 30 条", () => {
    expect(GITHUB_RELEASES_LIST_API_URL).toContain("per_page=30");

    const fromBullets = extractReleaseSummary(
      "## 新增\n\n- **R8 压缩混淆**：显著缩减 `arm64-v8a` 安装包体积\n- 补齐四源版本号强校验\n- 新增更新说明摘要\n- 第四条超出截断\n\n---\n## 升级方式\n\n下载安装包"
    );
    expect(fromBullets).toBe(
      "• R8 压缩混淆：显著缩减 arm64-v8a 安装包体积\n• 补齐四源版本号强校验\n• 新增更新说明摘要"
    );
    expect(fromBullets).not.toContain("升级方式");
    expect(fromBullets).not.toContain("第四条");

    const longBody = "更新内容".repeat(80);
    const truncated = extractReleaseSummary(longBody);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(220);
  });

  it("当前版本等于或高于最新正式版时返回 up-to-date", () => {
    const res = evaluateGitHubReleasesPayload(
      {
        tag_name: "v2.9.0",
        name: "v2.9.0",
        draft: false,
        prerelease: false,
        published_at: "2026-12-10T00:00:00Z",
        html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.0"
      },
      { currentVersion: "2.9.0" }
    );

    expect(res.ok).toBe(true);
    if (res.ok && res.status !== "no-matching-release") {
      expect(res.status).toBe("up-to-date");
      expect(res.latest.title).toBe("");
    }
  });

  it("Android 启用 APK 过滤时跳过无 APK 的桌面热修与草稿/预发布", () => {
    const releases = [
      {
        tag_name: "v2.10.0-beta.1",
        name: "beta",
        draft: false,
        prerelease: true,
        assets: [{ name: "BiliScript-v2.10.0-beta.1.apk", browser_download_url: "https://github.com/x.apk" }]
      },
      {
        tag_name: "v2.9.2",
        name: "v2.9.2 — 仅桌面扩展热修",
        draft: false,
        prerelease: false,
        published_at: "2026-12-18T00:00:00Z",
        html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.2",
        assets: [{ name: "BiliScript-v2.9.2-Chromium.zip", browser_download_url: "https://github.com/x.zip" }]
      },
      {
        tag_name: "v2.9.1",
        name: "v2.9.1 — 移动端正式发布",
        body: "# v2.9.1 — 移动端正式发布\n\n新增 **Android 正式签名 APK** 与 [说明文档](https://example.com)。\n\n---\n\n## 升级方式\n\n- 下载覆盖安装。",
        draft: false,
        prerelease: false,
        published_at: "2026-12-17T00:00:00Z",
        html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.1",
        assets: [
          { name: "BiliScript-v2.9.1-Chromium.zip", browser_download_url: "https://github.com/c.zip" },
          { name: "BiliScript-v2.9.1-Android.apk", browser_download_url: "https://github.com/a.apk" }
        ]
      }
    ];

    const res = evaluateGitHubReleasesPayload(releases, {
      currentVersion: "2.9.0",
      requireApkAsset: true
    });

    expect(res).toEqual({
      ok: true,
      status: "update-available",
      currentVersion: "2.9.0",
      latest: {
        version: "2.9.1",
        tagName: "v2.9.1",
        title: "移动端正式发布",
        summary: "新增 Android 正式签名 APK 与 说明文档。",
        publishedDate: "2026-12-17",
        htmlUrl: "https://github.com/Edmund724/BiliScript/releases/tag/v2.9.1"
      }
    });
  });

  it("Android 列表内无任何 APK 附件时返回 no-matching-release 提示", () => {
    const res = evaluateGitHubReleasesPayload(
      [
        {
          tag_name: "v2.9.0",
          name: "v2.9.0 — 桌面端",
          draft: false,
          prerelease: false,
          assets: [{ name: "BiliScript-v2.9.0-Chromium.zip", browser_download_url: "https://github.com/c.zip" }]
        }
      ],
      { currentVersion: "2.9.0", requireApkAsset: true }
    );

    expect(res).toEqual({
      ok: true,
      status: "no-matching-release",
      currentVersion: "2.9.0",
      releasesUrl: GITHUB_RELEASES_PAGE_URL,
      message: "当前暂无已发布的 Android 正式安装包，可前往 GitHub Releases 查看全部版本。"
    });
  });

  it("非法 html_url 回落至默认 GitHub Releases 地址", () => {
    const res = evaluateGitHubReleasesPayload(
      {
        tag_name: "v2.10.0",
        name: "v2.10.0 — 测试",
        draft: false,
        prerelease: false,
        published_at: "2026-12-18T00:00:00Z",
        html_url: "javascript:alert(1)"
      },
      { currentVersion: "2.9.0" }
    );

    expect(res.ok).toBe(true);
    if (res.ok && res.status === "update-available") {
      expect(res.latest.htmlUrl).toBe(GITHUB_RELEASES_PAGE_URL);
    }
  });

  it("正确分类 HTTP 403 限流、超时与网络异常", () => {
    const rateLimited = classifyGitHubReleaseHttpFailure(403, { "x-ratelimit-remaining": "0" });
    expect(rateLimited.reason).toBe("rate-limited");
    expect(rateLimited.releasesUrl).toBe(GITHUB_RELEASES_PAGE_URL);

    const serverErr = classifyGitHubReleaseHttpFailure(502);
    expect(serverErr.reason).toBe("http-error");
    expect(serverErr.statusCode).toBe(502);

    const abortErr = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    expect(classifyGitHubReleaseFetchError(abortErr).reason).toBe("timeout");
    expect(classifyGitHubReleaseFetchError(new TypeError("Failed to fetch")).reason).toBe("network");
  });
});
