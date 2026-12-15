import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { BILISCRIPT_ABOUT_URLS } from "@biliscript/core/shared/about";
import {
  GITHUB_RELEASES_PAGE_URL,
  classifyGitHubReleaseFetchError,
  classifyGitHubReleaseHttpFailure,
  evaluateGitHubReleasesPayload,
  type ReleaseCheckResult
} from "@biliscript/core/shared/release-check";
import type { CheckUpdateResponse } from "../../shared/messaging-protocol.js";
import { safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { isFirefoxRuntime } from "../../shared/runtime-capabilities.js";
import type { SettingsElements } from "./elements.js";

export type ExtensionInstallChannel = "firefox" | "chrome-store" | "edge-store" | "sideload";

export interface ExtensionUpgradeAction {
  readonly label: string;
  readonly url: string;
  readonly primary: boolean;
}

export interface ExtensionUpgradePlan {
  readonly channel: ExtensionInstallChannel;
  readonly actions: readonly ExtensionUpgradeAction[];
  readonly note?: string;
}

export interface ExtensionChannelEnv {
  readonly isFirefox?: boolean;
  readonly updateUrl?: string | null;
  readonly userAgent?: string;
}

export interface AboutSettingsController {
  readonly checkForUpdates: () => Promise<void>;
  readonly dispose: () => void;
}

const COPY_FEEDBACK_MS = 1800;

function readRuntimeManifest(): { version?: string; update_url?: string } | undefined {
  try {
    if (typeof chrome === "undefined" || typeof chrome.runtime?.getManifest !== "function") {
      return undefined;
    }
    const raw: unknown = chrome.runtime.getManifest();
    if (typeof raw !== "object" || raw === null) return undefined;
    const version =
      "version" in raw && typeof raw.version === "string" ? raw.version : undefined;
    const updateUrl =
      "update_url" in raw && typeof raw.update_url === "string" ? raw.update_url : undefined;
    return {
      ...(version !== undefined ? { version } : {}),
      ...(updateUrl !== undefined ? { update_url: updateUrl } : {})
    };
  } catch {
    return undefined;
  }
}

export function resolveExtensionVersion(): string {
  const manifestVersion = readRuntimeManifest()?.version;
  return typeof manifestVersion === "string" && manifestVersion.trim()
    ? manifestVersion.trim()
    : BILISCRIPT_VERSION;
}

export function resolveExtensionInstallChannel(
  env: ExtensionChannelEnv = {}
): ExtensionInstallChannel {
  const firefox = env.isFirefox ?? isFirefoxRuntime();
  if (firefox) return "firefox";

  const updateUrl =
    env.updateUrl !== undefined
      ? String(env.updateUrl ?? "").trim().toLowerCase()
      : String(readRuntimeManifest()?.update_url ?? "").trim().toLowerCase();

  if (!updateUrl) return "sideload";
  if (updateUrl.includes("edge.microsoft.com")) return "edge-store";
  if (updateUrl.includes("google.com") || updateUrl.includes("googleapis.com")) {
    return "chrome-store";
  }

  const ua = env.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  return /\bEdg\//i.test(ua) ? "edge-store" : "chrome-store";
}

export function buildExtensionUpgradePlan(
  releaseUrl: string,
  env: ExtensionChannelEnv = {}
): ExtensionUpgradePlan {
  const channel = resolveExtensionInstallChannel(env);
  const safeReleaseUrl = releaseUrl || GITHUB_RELEASES_PAGE_URL;
  if (channel === "firefox") {
    return {
      channel,
      actions: [
        { label: "前往 Firefox Add-ons", url: BILISCRIPT_ABOUT_URLS.firefoxAmo, primary: true },
        { label: "前往 GitHub Releases", url: safeReleaseUrl, primary: false }
      ],
      note: "商店版本通常会自动更新，商店审核同步可能略有延迟。"
    };
  }
  if (channel === "edge-store") {
    return {
      channel,
      actions: [
        { label: "前往 Edge 加载项商店", url: BILISCRIPT_ABOUT_URLS.edgeAddons, primary: true },
        { label: "前往 GitHub Releases", url: safeReleaseUrl, primary: false }
      ],
      note: "商店版本会自动更新，商店审核同步可能略有延迟。"
    };
  }
  if (channel === "chrome-store") {
    return {
      channel,
      actions: [
        { label: "前往 Chrome 应用商店", url: BILISCRIPT_ABOUT_URLS.chromeWebStore, primary: true },
        { label: "前往 GitHub Releases", url: safeReleaseUrl, primary: false }
      ],
      note: "商店版本会自动更新，商店审核同步可能略有延迟。"
    };
  }
  return {
    channel,
    actions: [{ label: "前往 GitHub Releases 下载", url: safeReleaseUrl, primary: true }]
  };
}

function detectBrowserLabel(isFirefox: boolean, userAgent: string): string {
  if (isFirefox) {
    const ff = /\bFirefox\/([\d.]+)/i.exec(userAgent)?.[1];
    return ff ? `Firefox ${ff}` : "Firefox";
  }
  const edge = /\bEdg\/([\d.]+)/i.exec(userAgent)?.[1];
  if (edge) return `Edge ${edge}`;
  const chromeMatch = /\bChrome\/([\d.]+)/i.exec(userAgent)?.[1];
  if (chromeMatch) return `Chrome ${chromeMatch}`;
  return "Chromium";
}

function detectOsLabel(userAgent: string): string {
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macOS";
  if (/Linux/i.test(userAgent)) return "Linux";
  if (/CrOS/i.test(userAgent)) return "ChromeOS";
  return "";
}

export function formatExtensionDiagnosticInfo(
  env: { version?: string; isFirefox?: boolean; userAgent?: string } = {}
): string {
  const version = env.version?.trim() || resolveExtensionVersion();
  const firefox = env.isFirefox ?? isFirefoxRuntime();
  const ua = env.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const browser = detectBrowserLabel(firefox, ua);
  const os = detectOsLabel(ua);
  const detail = os ? `${browser} / ${os}` : browser;
  return `BiliScript v${version} (${detail})`;
}

async function copyTextToClipboard(doc: Document, text: string): Promise<boolean> {
  try {
    const clipboard = doc.defaultView?.navigator?.clipboard ?? navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
  }

  try {
    const textarea = doc.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    doc.body.appendChild(textarea);
    textarea.select();
    const ok = typeof doc.execCommand === "function" && doc.execCommand("copy");
    textarea.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function createExternalAnchor(
  doc: Document,
  label: string,
  url: string,
  className: string
): HTMLAnchorElement {
  const anchor = doc.createElement("a");
  anchor.className = className;
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.textContent = label;
  return anchor;
}

function createStatusLine(doc: Document, text: string): HTMLDivElement {
  const row = doc.createElement("div");
  row.className = "biliscript-about-update-status";
  const dot = doc.createElement("span");
  dot.className = "biliscript-about-update-dot";
  dot.setAttribute("aria-hidden", "true");
  const label = doc.createElement("span");
  label.textContent = text;
  row.append(dot, label);
  return row;
}

function renderUpdateResult(
  container: HTMLElement,
  result: ReleaseCheckResult,
  env?: ExtensionChannelEnv
): void {
  const doc = container.ownerDocument;
  container.replaceChildren();
  container.hidden = false;

  if (!result.ok) {
    container.dataset.tone = "error";
    container.appendChild(createStatusLine(doc, "检查更新未完成"));
    const detail = doc.createElement("p");
    detail.className = "biliscript-about-update-detail";
    detail.textContent = result.message;
    const actions = doc.createElement("div");
    actions.className = "biliscript-about-update-actions";
    actions.appendChild(
      createExternalAnchor(
        doc,
        "前往 Releases 手动查看",
        result.releasesUrl || GITHUB_RELEASES_PAGE_URL,
        "biliscript-agent-bridge-secondary"
      )
    );
    container.append(detail, actions);
    return;
  }

  if (result.status === "no-matching-release") {
    container.dataset.tone = "neutral";
    container.appendChild(createStatusLine(doc, "暂无可匹配的正式安装包"));
    const detail = doc.createElement("p");
    detail.className = "biliscript-about-update-detail";
    detail.textContent = result.message;
    const actions = doc.createElement("div");
    actions.className = "biliscript-about-update-actions";
    actions.appendChild(
      createExternalAnchor(
        doc,
        "前往 GitHub Releases",
        result.releasesUrl || GITHUB_RELEASES_PAGE_URL,
        "biliscript-agent-bridge-secondary"
      )
    );
    container.append(detail, actions);
    return;
  }

  if (result.status === "up-to-date") {
    container.dataset.tone = "ok";
    const dateSuffix = result.latest.publishedDate ? ` · ${result.latest.publishedDate}` : "";
    container.appendChild(
      createStatusLine(doc, `已是最新版本（v${result.currentVersion}${dateSuffix}）`)
    );
    return;
  }

  container.dataset.tone = "update";
  const dateSuffix = result.latest.publishedDate ? ` · ${result.latest.publishedDate}` : "";
  container.appendChild(
    createStatusLine(doc, `发现新版本 v${result.latest.version}${dateSuffix}`)
  );

  if (result.latest.title) {
    const titleEl = doc.createElement("p");
    titleEl.className = "biliscript-about-update-detail";
    titleEl.textContent = result.latest.title;
    container.appendChild(titleEl);
  }

  const plan = buildExtensionUpgradePlan(result.latest.htmlUrl, env);
  const actions = doc.createElement("div");
  actions.className = "biliscript-about-update-actions";
  for (const action of plan.actions) {
    actions.appendChild(
      createExternalAnchor(
        doc,
        action.label,
        action.url,
        action.primary ? "biliscript-agent-bridge-primary" : "biliscript-agent-bridge-secondary"
      )
    );
  }
  const hasReleasesLink = plan.actions.some((item) => item.url === result.latest.htmlUrl);
  if (!hasReleasesLink) {
    actions.appendChild(
      createExternalAnchor(
        doc,
        "查看完整更新日志",
        result.latest.htmlUrl,
        "biliscript-about-inline-link"
      )
    );
  }
  container.appendChild(actions);

  if (plan.note) {
    const noteEl = doc.createElement("p");
    noteEl.className = "biliscript-about-update-note";
    noteEl.textContent = plan.note;
    container.appendChild(noteEl);
  }
}

function resolveCheckUpdateResponse(
  response: CheckUpdateResponse | undefined,
  currentVersion: string
): ReleaseCheckResult {
  if (!response || typeof response.ok !== "boolean") {
    return {
      ok: false,
      reason: "invalid-response",
      message: "检查更新响应异常，请稍后重试或前往 Releases 查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }
  if (!response.ok) {
    if (response.timeout) {
      return classifyGitHubReleaseFetchError({ name: "TimeoutError" });
    }
    return {
      ok: false,
      reason: "network",
      message: response.error || "无法连接到 GitHub，请检查网络环境或直接前往 Releases 页面查看。",
      releasesUrl: GITHUB_RELEASES_PAGE_URL
    };
  }
  if (response.status < 200 || response.status >= 300) {
    return classifyGitHubReleaseHttpFailure(
      response.status,
      response.rateLimitRemaining !== undefined
        ? { "x-ratelimit-remaining": response.rateLimitRemaining }
        : undefined
    );
  }
  return evaluateGitHubReleasesPayload(response.payload, { currentVersion });
}

export function bindAboutSettings(
  elements: Pick<
    SettingsElements,
    | "aboutVersionSummary"
    | "aboutCopyVersionBtn"
    | "aboutVersionValue"
    | "aboutCheckUpdateBtn"
    | "aboutUpdateFeedback"
  >,
  options: { onStatus?: (text: string, isError?: boolean) => void } = {}
): AboutSettingsController {
  const versionText = `v${resolveExtensionVersion()}`;
  elements.aboutVersionSummary.textContent = versionText;
  elements.aboutVersionValue.textContent = versionText;

  let disposed = false;
  let checking = false;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  function clearCopyTimer(): void {
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
  }

  function setCheckBusy(busy: boolean, idleLabel = "检查更新"): void {
    elements.aboutCheckUpdateBtn.disabled = busy;
    if (busy) {
      elements.aboutCheckUpdateBtn.setAttribute("aria-busy", "true");
      elements.aboutCheckUpdateBtn.textContent = "检查中…";
    } else {
      elements.aboutCheckUpdateBtn.removeAttribute("aria-busy");
      elements.aboutCheckUpdateBtn.textContent = idleLabel;
    }
  }

  const onCopyVersionClick = (): void => {
    const diagnostic = formatExtensionDiagnosticInfo();
    void copyTextToClipboard(elements.aboutCopyVersionBtn.ownerDocument, diagnostic).then((copied) => {
      if (disposed) return;
      if (!copied) {
        options.onStatus?.("复制版本信息失败，请手动记录版本号", true);
        return;
      }
      clearCopyTimer();
      elements.aboutCopyVersionBtn.dataset.copied = "true";
      elements.aboutVersionValue.textContent = "已复制";
      options.onStatus?.(`已复制：${diagnostic}`, false);
      copyResetTimer = setTimeout(() => {
        copyResetTimer = null;
        if (disposed) return;
        delete elements.aboutCopyVersionBtn.dataset.copied;
        elements.aboutVersionValue.textContent = versionText;
      }, COPY_FEEDBACK_MS);
    });
  };

  const checkForUpdates = async (): Promise<void> => {
    if (checking || disposed) return;
    checking = true;
    setCheckBusy(true);
    try {
      const response = await sendRuntimeMessage({ type: "check-update" });
      if (disposed) return;
      const evaluated = resolveCheckUpdateResponse(response, resolveExtensionVersion());
      renderUpdateResult(elements.aboutUpdateFeedback, evaluated);
      setCheckBusy(false, evaluated.ok ? "检查更新" : "重新检查");
    } catch {
      if (disposed) return;
      renderUpdateResult(elements.aboutUpdateFeedback, {
        ok: false,
        reason: "network",
        message: "检查更新通信失败，请刷新页面后重试或前往 Releases 查看。",
        releasesUrl: GITHUB_RELEASES_PAGE_URL
      });
      setCheckBusy(false, "重新检查");
    } finally {
      checking = false;
    }
  };

  const onCheckUpdateClick = (): void => {
    void checkForUpdates();
  };

  elements.aboutCopyVersionBtn.addEventListener("click", onCopyVersionClick);
  elements.aboutCheckUpdateBtn.addEventListener("click", onCheckUpdateClick);

  return {
    checkForUpdates,
    dispose(): void {
      disposed = true;
      clearCopyTimer();
      safeRemoveListener(elements.aboutCopyVersionBtn, "click", onCopyVersionClick);
      safeRemoveListener(elements.aboutCheckUpdateBtn, "click", onCheckUpdateClick);
    }
  };
}
