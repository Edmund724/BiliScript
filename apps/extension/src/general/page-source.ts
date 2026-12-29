import { parseBiliArticleTarget, type BiliArticleTarget } from "@biliscript/core/bilibili/article";

export interface GeneralPage {
  tabId: number;
  origin: string;
  title: string;
  url: string;
  paused?: "changed" | "closed";
}

export interface PageText {
  text: string;
  length: number;
}

export const PAGE_COUNT_LIMIT = 10;
export const SHARING_KEY = "generalPageSharing";

export function articleKey(target: BiliArticleTarget): string {
  return target.kind + ":" + target.id;
}

export function withoutUrls(value: string): string {
  return value.replace(/(?:https?|file):\/\/[^\s<>"'，。；！？、）】]+/gi, "").trim();
}

export function pageFromTab(tab: chrome.tabs.Tab): GeneralPage | null {
  if (tab.incognito || !tab.id || tab.id < 0 || !tab.url) return null;
  try {
    const url = new URL(tab.url);
    const name = decodeURIComponent(url.pathname.split("/").pop() || "");
    if (url.protocol === "file:") {
      if (url.host || /[\\/]/.test(name) || !/\.(?:html?|xhtml|txt|text|md|markdown)$/i.test(name)) return null;
      return { tabId: tab.id, origin: "file:", title: name, url: "" };
    }
    if (!/^https?:$/.test(url.protocol) || /\.pdf$/i.test(name) ||
        /^(?:chromewebstore\.google\.com|addons\.mozilla\.org)$/.test(url.hostname) ||
        (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore")) ||
        (url.hostname === "microsoftedge.microsoft.com" && url.pathname.startsWith("/addons"))) return null;
    const title = withoutUrls(tab.title || "").replace(/\s+/g, " ").slice(0, 180) || "无标题网页";
    return { tabId: tab.id, origin: url.origin, title, url: url.origin + url.pathname };
  } catch {
    return null;
  }
}

export function matchesPage(page: GeneralPage, tab: chrome.tabs.Tab, localPath: string | undefined): boolean {
  const current = pageFromTab(tab);
  if (current?.tabId !== page.tabId || current.origin !== page.origin) return false;
  if (current.origin === "file:") return tab.url === localPath;
  return parseBiliArticleTarget(current.url)?.url === parseBiliArticleTarget(page.url)?.url;
}
