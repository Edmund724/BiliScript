export const GITHUB_LATEST_RELEASE_API_URL =
  "https://api.github.com/repos/Edmund724/BiliScript/releases/latest";

export const GITHUB_RELEASES_LIST_API_URL =
  "https://api.github.com/repos/Edmund724/BiliScript/releases?per_page=30";

export const GITHUB_RELEASES_PAGE_URL =
  "https://github.com/Edmund724/BiliScript/releases";

export const GITHUB_RELEASE_ACCEPT_HEADER = "application/vnd.github+json";

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string;
}

export interface ReleaseCheckCandidate {
  readonly version: string;
  readonly tagName: string;
  readonly title: string;
  readonly summary: string;
  readonly publishedDate: string;
  readonly htmlUrl: string;
}

export type ReleaseCheckErrorReason =
  | "rate-limited"
  | "timeout"
  | "network"
  | "http-error"
  | "invalid-response";

export type ReleaseCheckResult =
  | {
      readonly ok: true;
      readonly status: "update-available";
      readonly currentVersion: string;
      readonly latest: ReleaseCheckCandidate;
    }
  | {
      readonly ok: true;
      readonly status: "up-to-date";
      readonly currentVersion: string;
      readonly latest: ReleaseCheckCandidate;
    }
  | {
      readonly ok: true;
      readonly status: "no-matching-release";
      readonly currentVersion: string;
      readonly releasesUrl: string;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason: ReleaseCheckErrorReason;
      readonly statusCode?: number;
      readonly message: string;
      readonly releasesUrl: string;
    };

export interface EvaluateReleasesOptions {
  readonly currentVersion: string;
  readonly requireApkAsset?: boolean;
}

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i;
const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;
const MAX_RELEASE_SUMMARY_CHARS = 220;
const UPGRADE_SECTION_RE = /(?:^|\n)(?:[-*_]{3,}\s*\n+)?#{1,6}\s*(?:升级方式|安装与升级|如何升级)\b[\s\S]*$/i;

export function parseSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ?? ""
  };
}

function comparePrerelease(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const aParts = a.split(".");
  const bParts = b.split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const left = aParts[i];
    const right = bParts[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNum = /^\d+$/.test(left) ? Number(left) : null;
    const rightNum = /^\d+$/.test(right) ? Number(right) : null;
    if (leftNum !== null && rightNum !== null) {
      return leftNum > rightNum ? 1 : -1;
    }
    if (leftNum !== null) return -1;
    if (rightNum !== null) return 1;
    return left > right ? 1 : -1;
  }
  return 0;
}

export function compareSemver(a: string, b: string): number | null {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;
  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

function normalizeVersionText(raw: string): string {
  const parsed = parseSemver(raw);
  if (!parsed) return raw.trim().replace(/^v/i, "");
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease ? `${base}-${parsed.prerelease}` : base;
}

function sanitizeReleaseTitle(rawName: unknown, tagName: string, version: string): string {
  if (typeof rawName !== "string") return "";
  const trimmed = rawName.trim();
  if (!trimmed) return "";
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedVer = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withoutPrefix = trimmed
    .replace(new RegExp(`^(?:${escapedTag}|v?${escapedVer})\\s*(?:[—–:-]|\\|)\\s*`, "i"), "")
    .trim();
  if (withoutPrefix.toLowerCase() === tagName.toLowerCase() || withoutPrefix.toLowerCase() === `v${version}`.toLowerCase() || withoutPrefix === version) {
    return "";
  }
  return withoutPrefix;
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractReleaseSummary(rawBody: unknown): string {
  if (typeof rawBody !== "string") return "";
  const normalized = rawBody.replace(/\r\n/g, "\n").replace(UPGRADE_SECTION_RE, "").trim();
  if (!normalized) return "";

  const introParagraphs: string[] = [];
  const bulletLines: string[] = [];
  let inIntro = true;
  let currentParagraph: string[] = [];

  const flushIntroParagraph = (): void => {
    if (currentParagraph.length === 0) return;
    const joined = stripInlineMarkdown(currentParagraph.join(" "));
    if (joined) introParagraphs.push(joined);
    currentParagraph = [];
  };

  for (const rawLine of normalized.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushIntroParagraph();
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      flushIntroParagraph();
      if (introParagraphs.length > 0) inIntro = false;
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      flushIntroParagraph();
      continue;
    }
    if (/^#{2,6}\s+/.test(trimmed)) {
      flushIntroParagraph();
      inIntro = false;
      continue;
    }
    const listMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      flushIntroParagraph();
      inIntro = false;
      const cleaned = stripInlineMarkdown(listMatch[1] ?? "");
      if (cleaned && bulletLines.length < 3) {
        bulletLines.push(`• ${cleaned}`);
      }
      continue;
    }
    const cleanedLine = stripInlineMarkdown(trimmed.replace(/^>\s*/, ""));
    if (!cleanedLine) continue;
    if (inIntro && introParagraphs.length < 2) {
      currentParagraph.push(cleanedLine);
    } else if (bulletLines.length < 3 && introParagraphs.length === 0) {
      bulletLines.push(cleanedLine);
    }
  }
  flushIntroParagraph();

  const combined = (introParagraphs.length > 0 ? introParagraphs.slice(0, 2) : bulletLines)
    .join("\n")
    .trim();
  if (!combined) return "";
  if (combined.length <= MAX_RELEASE_SUMMARY_CHARS) return combined;
  return `${combined.slice(0, MAX_RELEASE_SUMMARY_CHARS - 1).trimEnd()}…`;
}

function extractPublishedDate(rawDate: unknown): string {
  if (typeof rawDate !== "string") return "";
  const match = ISO_DATE_PREFIX.exec(rawDate.trim());
  return match?.[1] ?? "";
}

function sanitizeGitHubHtmlUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string") return GITHUB_RELEASES_PAGE_URL;
  const trimmed = rawUrl.trim();
  if (!trimmed) return GITHUB_RELEASES_PAGE_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.hostname === "github.com") {
      return parsed.toString();
    }
  } catch {
    return GITHUB_RELEASES_PAGE_URL;
  }
  return GITHUB_RELEASES_PAGE_URL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValidApkAsset(record: Record<string, unknown>): boolean {
  const assets = record.assets;
  if (!Array.isArray(assets)) return false;
  return assets.some((item) => {
    if (!isRecord(item)) return false;
    const name = typeof item.name === "string" ? item.name.trim().toLowerCase() : "";
    const url = typeof item.browser_download_url === "string" ? item.browser_download_url.trim() : "";
    return name.endsWith(".apk") && url.startsWith("https://");
  });
}

function extractCandidate(raw: unknown, requireApkAsset: boolean): ReleaseCheckCandidate | null {
  if (!isRecord(raw)) return null;
  if (raw.draft === true || raw.prerelease === true) return null;
  const tagName = typeof raw.tag_name === "string" ? raw.tag_name.trim() : "";
  const parsed = parseSemver(tagName);
  if (!parsed || parsed.prerelease) return null;
  if (requireApkAsset && !hasValidApkAsset(raw)) return null;
  const version = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return {
    version,
    tagName,
    title: sanitizeReleaseTitle(raw.name, tagName, version),
    summary: extractReleaseSummary(raw.body),
    publishedDate: extractPublishedDate(raw.published_at),
    htmlUrl: sanitizeGitHubHtmlUrl(raw.html_url)
  };
}

export function evaluateGitHubReleasesPayload(
  payload: unknown,
  options: EvaluateReleasesOptions
): ReleaseCheckResult {
  const currentVersion = normalizeVersionText(options.currentVersion);
  const requireApkAsset = Boolean(options.requireApkAsset);
  const items: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? [payload]
      : [];

  if (!Array.isArray(payload) && (!payload || typeof payload !== "object")) {
    return {
      ok: false,
      reason: "invalid-response",
      message: "未获取到有效的版本数据，请前往 GitHub Releases 查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }

  let best: ReleaseCheckCandidate | null = null;
  for (const item of items) {
    const candidate = extractCandidate(item, requireApkAsset);
    if (!candidate) continue;
    if (!best) {
      best = candidate;
      continue;
    }
    const diff = compareSemver(candidate.version, best.version);
    if (diff !== null && diff > 0) {
      best = candidate;
    }
  }

  if (!best) {
    if (requireApkAsset) {
      return {
        ok: true,
        status: "no-matching-release",
        currentVersion,
        releasesUrl: GITHUB_RELEASES_PAGE_URL,
        message: "当前暂无已发布的 Android 正式安装包，可前往 GitHub Releases 查看全部版本。"
      };
    }
    return {
      ok: false,
      reason: "invalid-response",
      message: "未获取到有效的正式版本信息，请前往 GitHub Releases 查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }

  const cmp = compareSemver(best.version, currentVersion);
  if (cmp === null) {
    return {
      ok: false,
      reason: "invalid-response",
      message: "无法解析当前版本号，请前往 GitHub Releases 手动核对。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }

  return {
    ok: true,
    status: cmp > 0 ? "update-available" : "up-to-date",
    currentVersion,
    latest: best
  };
}

function hasHeaderGetter(
  value: { get(name: string): string | null } | Readonly<Record<string, string | undefined>>
): value is { get(name: string): string | null } {
  return "get" in value && typeof value.get === "function";
}

function readHeaderValue(
  headers: { get(name: string): string | null } | Readonly<Record<string, string | undefined>> | undefined,
  name: string
): string {
  if (!headers) return "";
  if (hasHeaderGetter(headers)) {
    return String(headers.get(name) ?? "").trim();
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string") {
      return value.trim();
    }
  }
  return "";
}

export function classifyGitHubReleaseHttpFailure(
  status: number,
  headers?: { get(name: string): string | null } | Readonly<Record<string, string | undefined>>
): Extract<ReleaseCheckResult, { ok: false }> {
  const remaining = readHeaderValue(headers, "x-ratelimit-remaining");
  if (status === 429 || (status === 403 && (remaining === "0" || remaining === ""))) {
    return {
      ok: false,
      reason: "rate-limited",
      statusCode: status,
      message: "GitHub 接口请求受限，请稍后重试或直接前往 Releases 页面查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }
  if (status === 404) {
    return {
      ok: false,
      reason: "http-error",
      statusCode: status,
      message: "暂未找到正式发布记录，请前往 GitHub Releases 页面查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }
  return {
    ok: false,
    reason: "http-error",
    statusCode: status,
    message: `检查更新失败（HTTP ${status}），请稍后重试或前往 Releases 查看。`,
    releasesUrl: GITHUB_RELEASES_PAGE_URL
  };
}

export function classifyGitHubReleaseFetchError(
  error: unknown
): Extract<ReleaseCheckResult, { ok: false }> {
  const name =
    error && typeof error === "object" && "name" in error ? String(error.name ?? "") : "";
  const rawMessage =
    error && typeof error === "object" && "message" in error
      ? String(error.message ?? "")
      : String(error ?? "");
  const isTimeout =
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timeout|timed out|aborted/i.test(rawMessage);
  if (isTimeout) {
    return {
      ok: false,
      reason: "timeout",
      message: "连接 GitHub 超时，请检查网络环境或直接前往 Releases 页面查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }
  return {
    ok: false,
    reason: "network",
    message: "无法连接到 GitHub，请检查网络环境或直接前往 Releases 页面查看。",
    releasesUrl: GITHUB_RELEASES_PAGE_URL
  };
}
