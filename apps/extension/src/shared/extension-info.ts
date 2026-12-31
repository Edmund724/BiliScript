import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { isFirefoxRuntime } from "./runtime-capabilities.js";

export function readRuntimeManifest(): { version?: string; update_url?: string } | undefined {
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

export function detectBrowserLabel(
  isFirefox = isFirefoxRuntime(),
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : ""
): string {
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
