const GITHUB_LATEST_RELEASE_API_URL =
  "https://api.github.com/repos/Edmund724/BiliScript/releases/latest";

const GITHUB_RELEASE_ACCEPT_HEADER = "application/vnd.github+json";
const DEFAULT_CHECK_TIMEOUT_MS = 10_000;

export type CheckUpdateTransportResponse =
  | {
      readonly ok: true;
      readonly status: number;
      readonly rateLimitRemaining?: string;
      readonly payload: unknown;
    }
  | {
      readonly ok: false;
      readonly timeout?: boolean;
      readonly error?: string;
    };

export interface FetchGitHubLatestReleaseDeps {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export async function fetchGitHubLatestRelease(
  deps: FetchGitHubLatestReleaseDeps = {}
): Promise<CheckUpdateTransportResponse> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(GITHUB_LATEST_RELEASE_API_URL, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      headers: {
        Accept: GITHUB_RELEASE_ACCEPT_HEADER
      },
      signal: controller.signal
    });

    const remaining = response.headers.get("x-ratelimit-remaining");
    if (!response.ok) {
      return {
        ok: true,
        status: response.status,
        ...(remaining !== null ? { rateLimitRemaining: remaining } : {}),
        payload: null
      };
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    return {
      ok: true,
      status: response.status,
      ...(remaining !== null ? { rateLimitRemaining: remaining } : {}),
      payload
    };
  } catch (error) {
    const name =
      error && typeof error === "object" && "name" in error ? String(error.name ?? "") : "";
    const msg =
      error && typeof error === "object" && "message" in error
        ? String(error.message ?? "")
        : String(error ?? "");
    const timeout =
      name === "AbortError" || name === "TimeoutError" || /timeout|timed out|aborted/i.test(msg);
    return {
      ok: false,
      timeout
    };
  } finally {
    clearTimeout(timer);
  }
}
