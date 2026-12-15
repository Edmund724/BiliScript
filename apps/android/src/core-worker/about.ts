import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { getAboutPayload, type AboutPayload } from "@biliscript/core/shared/about";
import {
  GITHUB_RELEASES_LIST_API_URL,
  GITHUB_RELEASE_ACCEPT_HEADER,
  classifyGitHubReleaseFetchError,
  classifyGitHubReleaseHttpFailure,
  evaluateGitHubReleasesPayload,
  type ReleaseCheckResult
} from "@biliscript/core/shared/release-check";
import type { AndroidHttpPort } from "./http";

const RELEASE_CHECK_TIMEOUT_MS = 10_000;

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
        const response = await http.request({
          url: GITHUB_RELEASES_LIST_API_URL,
          method: "GET",
          credentials: "omit",
          headers: {
            Accept: GITHUB_RELEASE_ACCEPT_HEADER
          },
          timeoutMs: RELEASE_CHECK_TIMEOUT_MS,
          signal: controller.signal
        });

        if (!response.ok) {
          await response.cancel().catch(() => {});
          return classifyGitHubReleaseHttpFailure(response.status, response.headers);
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          return evaluateGitHubReleasesPayload(null, {
            currentVersion: normalizedCurrent,
            requireApkAsset: true
          });
        }

        return evaluateGitHubReleasesPayload(payload, {
          currentVersion: normalizedCurrent,
          requireApkAsset: true
        });
      } catch (error) {
        return classifyGitHubReleaseFetchError(error);
      } finally {
        clearTimeout(timer);
      }
    }
  };
}
