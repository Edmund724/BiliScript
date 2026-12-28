import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { BILISCRIPT_ABOUT_URLS, getAboutPayload, type AboutPayload } from "@biliscript/core/shared/about";
import {
  GITHUB_RELEASES_LIST_API_URL,
  GITHUB_RELEASE_ACCEPT_HEADER,
  classifyGitHubReleaseFetchError,
  classifyGitHubReleaseHttpFailure,
  compareSemver,
  evaluateGitHubReleasesPayload,
  type ReleaseCheckResult
} from "@biliscript/core/shared/release-check";
import type { AndroidHttpPort } from "./http";

const RELEASE_CHECK_TIMEOUT_MS = 10_000;
const GITHUB_TIMEOUT_MS = 6_000;
const CNB_RELEASES = BILISCRIPT_ABOUT_URLS.cnb;

async function checkGitHub(http: AndroidHttpPort, currentVersion: string, signal: AbortSignal): Promise<ReleaseCheckResult> {
  try {
    const response = await http.request({
      url: GITHUB_RELEASES_LIST_API_URL,
      method: "GET",
      credentials: "omit",
      headers: { Accept: GITHUB_RELEASE_ACCEPT_HEADER },
      timeoutMs: GITHUB_TIMEOUT_MS,
      signal
    });
    if (!response.ok) {
      await response.cancel();
      return classifyGitHubReleaseHttpFailure(response.status, response.headers);
    }
    const payload = await response.json().catch(() => null);
    return evaluateGitHubReleasesPayload(payload, { currentVersion, requireApkAsset: true });
  } catch (error) {
    return classifyGitHubReleaseFetchError(error);
  }
}

async function checkCnb(http: AndroidHttpPort, currentVersion: string, signal: AbortSignal): Promise<ReleaseCheckResult | null> {
  async function head(url: string) {
    const response = await http.request({
      url, method: "HEAD", credentials: "omit", redirect: "error", signal, timeoutMs: RELEASE_CHECK_TIMEOUT_MS
    });
    await response.cancel();
    return response;
  }

  const latest = await head(`${CNB_RELEASES}/latest`);
  const location = latest.headers.location;
  if (!location || ![301, 302, 303, 307, 308].includes(latest.status)) return null;
  const htmlUrl = new URL(location, CNB_RELEASES).href;
  const tagName = htmlUrl.slice(htmlUrl.lastIndexOf("/") + 1);
  if (htmlUrl !== `${CNB_RELEASES}/tag/${tagName}` || !/^v\d+\.\d+\.\d+$/.test(tagName)) return null;
  const version = tagName.slice(1);
  const comparison = compareSemver(version, currentVersion);
  if (comparison === null) return null;

  const file = await head(`${CNB_RELEASES}/download/${tagName}/BiliScript-${tagName}-Android.apk`);
  const mime = file.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (file.status !== 200 || mime !== "application/vnd.android.package-archive" || file.headers["content-length"] === "0") {
    return null;
  }
  return {
    ok: true,
    status: comparison > 0 ? "update-available" : "up-to-date",
    currentVersion,
    latest: { version, tagName, htmlUrl, title: "", summary: "", publishedDate: "" }
  };
}

export interface AndroidAboutService {
  getInfo(): AboutPayload;
  checkUpdate(currentVersion?: string): Promise<ReleaseCheckResult>;
}

export function createAboutService(http: AndroidHttpPort): AndroidAboutService {
  return {
    getInfo(): AboutPayload {
      return getAboutPayload("android");
    },
    async checkUpdate(currentVersion?: string): Promise<ReleaseCheckResult> {
      const normalizedCurrent =
        typeof currentVersion === "string" && currentVersion.trim()
          ? currentVersion.trim()
          : BILISCRIPT_VERSION;
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, RELEASE_CHECK_TIMEOUT_MS);

      try {
        const github = await checkGitHub(http, normalizedCurrent, controller.signal);
        if (github.ok && github.status !== "no-matching-release") return github;
        const cnb = await checkCnb(http, normalizedCurrent, controller.signal).catch(() => null);
        const retryCode = github.ok ? undefined : String(github.statusCode ?? github.reason);
        if (cnb) return { ...cnb, ...(retryCode ? { retryCode } : {}) };
        return {
          ...github,
          ...(retryCode ? { retryCode } : {}),
          message: github.ok
            ? "GitHub 最近 30 条发布中未找到正式 APK，CNB 也未能确认安装包。请手动查看发行页。"
            : "暂时无法从 GitHub 和 CNB 确认最新版本，请稍后重试或手动查看发行页。"
        };
      } finally {
        clearTimeout(timer);
      }
    }
  };
}
