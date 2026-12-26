import { isBrowsable } from "../shared/external-host.js";
import { isRecord } from "../shared/record.js";
import { isBvid, isYoutubeVideoId } from "../shared/brand.js";

export interface BrowserSource {
  index: number;
  title: string;
  url: string;
}

export const BROWSER_TOOL_LABELS = {
  browser_snapshot: "读取网页",
  browser_navigate: "打开链接",
  browser_interact: "浏览网页",
  browser_search: "站内搜索"
} as const;

export function isBrowserToolName(name: string): name is keyof typeof BROWSER_TOOL_LABELS {
  return Object.hasOwn(BROWSER_TOOL_LABELS, name);
}

export function sanitizeBrowserSourceUrl(raw: string): string {
  if (!isBrowsable(raw)) return "";
  const url = new URL(raw);
  const path = url.origin + url.pathname;
  if (/^(?:(?:www|m)\.)?youtube\.com$/.test(url.hostname) && /^\/watch\/?$/.test(url.pathname)) {
    const id = url.searchParams.get("v");
    if (isYoutubeVideoId(id)) return path + "?v=" + id;
  }
  const video = url.pathname.match(/^\/video\/([^/]+)\/?$/)?.[1];
  if (url.hostname === "www.bilibili.com" && video && (isBvid(video) || /^av[1-9]\d*$/.test(video))) {
    const page = url.searchParams.get("p");
    if (page && /^[1-9]\d*$/.test(page) && Number.isSafeInteger(Number(page))) {
      return path + "?p=" + page;
    }
  }
  return path;
}

const PREFIX = "browser-receipt:";

function normalizeSource(source: unknown): BrowserSource | undefined {
  if (!isRecord(source) || typeof source.index !== "number" || !Number.isSafeInteger(source.index) ||
      source.index < 1 || typeof source.title !== "string" || typeof source.url !== "string") return;
  return { index: source.index, title: source.title, url: sanitizeBrowserSourceUrl(source.url) };
}

export function formatBrowserReceipt(label: string, source?: BrowserSource): string {
  return PREFIX + JSON.stringify({ label, source: normalizeSource(source) });
}

export function parseBrowserReceipt(content: string): { label: string; source?: BrowserSource } | null {
  if (!content.startsWith(PREFIX)) return null;
  try {
    const data: unknown = JSON.parse(content.slice(PREFIX.length));
    if (!isRecord(data) || typeof data.label !== "string") return null;
    const source = normalizeSource(data.source);
    return source ? { label: data.label, source } : { label: data.label };
  } catch {
    return null;
  }
}

export function browserHistoryContent(name: keyof typeof BROWSER_TOOL_LABELS, content: string | undefined, limit: number): string {
  const receipt = content && parseBrowserReceipt(content);
  if (!receipt) return formatBrowserReceipt(BROWSER_TOOL_LABELS[name] + " · 失败");
  const formatted = formatBrowserReceipt(receipt.label, receipt.source);
  if (formatted.length <= limit) return formatted;
  return formatBrowserReceipt(receipt.label, receipt.source && { ...receipt.source, url: "" });
}
