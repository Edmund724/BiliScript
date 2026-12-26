import { isBrowserToolName, parseBrowserReceipt } from "@biliscript/core/ai/browser-receipt";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import { isBrowsable } from "@biliscript/core/shared/external-host";
import { generalPanel } from "../general/panel-link.js";
import { withoutUrls, type GeneralPage } from "../general/page-source.js";
import { getSidePanelBridgeRuntime, resolveActiveVideoUrl } from "../shared/side-panel-runtime-hooks.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { BrowserScope, BrowserTarget } from "./protocol.js";

export function createBrowserControl(button: HTMLButtonElement | null, notice: (message: string) => void) {
  let active = false;
  let onChange: ((enabled: boolean) => void) | undefined;
  if (button && chrome.extension?.inIncognitoContext) button.remove();

  function sync(enabled: boolean) {
    active = enabled;
    button?.setAttribute("aria-pressed", String(enabled));
    button?.classList.toggle("is-active", enabled);
  }

  button?.addEventListener("click", event => {
    if (!event.isTrusted) return;
    sync(!active);
    onChange?.(active);
    if (active) notice("本次对话可读取登录后内容，站内搜索词会发给网站。填表、提交和用途不明的点击需逐次确认。");
  });

  return {
    enabled: () => active,
    sync,
    listen: (listener: typeof onChange) => { onChange = listener; }
  };
}

export type BrowserControl = ReturnType<typeof createBrowserControl>;

export async function currentBrowserTarget(): Promise<BrowserTarget | undefined> {
  const general = generalPanel();
  const panelId = general?.currentTab() ?? getSidePanelBridgeRuntime()?.tabId;
  if (panelId) {
    const tab = await chrome.tabs.get(panelId).catch(() => null);
    if (!tab || tab.incognito || !tab.url || !isBrowsable(tab.url)) return;
    return { page: "current", tabId: panelId, title: withoutUrls(tab.title ?? ""), url: tab.url };
  }
  if (general) return;
  const url = resolveActiveVideoUrl();
  if (!isBrowsable(url)) return;
  const host = await sendRuntimeMessage({ type: "browser-host" }).catch(() => null);
  if (host?.tabId) return { page: "current", tabId: host.tabId, title: withoutUrls(document.title), url };
  return;
}

export function buildBrowserScope(
  current: BrowserTarget | undefined, pages: GeneralPage[], sourceOffset: number, input: string,
  history: ChatSessionMessage[]
): BrowserScope {
  const targets = current ? [current] : [];
  for (const page of pages) {
    if (!isBrowsable(page.url) || page.tabId === current?.tabId) continue;
    targets.push({ page: "p" + (targets.length + 1), tabId: page.tabId, title: page.title, url: page.url });
  }
  const links: BrowserScope["links"] = [];
  const urls = input.match(/https?:\/\/[^\s<>"'，。；！？、（）【】]+/gi) ?? [];
  for (const value of urls) {
    const url = value.replace(/[.,;!?)\]]+$/, "");
    if (!isBrowsable(url) || links.some(link => link.url === url)) continue;
    links.push({ id: "u" + (links.length + 1), title: new URL(url).hostname, url });
  }
  const seen = new Set<string>();
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message?.role !== "tool") continue;
    const source = parseBrowserReceipt(message.content)?.source;
    if (!source?.url || seen.has(source.url)) continue;
    let previous = i - 1;
    while (history[previous]?.role === "tool") previous--;
    const owner = history[previous];
    if (owner?.role !== "assistant" ||
        !owner.tool_calls?.some(call => call.id === message.tool_call_id && isBrowserToolName(call.function.name))) continue;
    seen.add(source.url);
    links.push({ id: "h" + seen.size, title: "[" + source.index + "] " + source.title, url: source.url });
    if (seen.size >= 20) break;
  }
  return { targets, links, sourceOffset };
}
