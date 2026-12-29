import type { GeneralPage } from "./pages.js";

export interface GeneralChatView {
  setPages(pages: GeneralPage[]): void;
  refreshArticle(tabId: number): void;
  quote(text: string): void;
}

export interface GeneralPanelLink {
  id: string;
  windowId: number;
  currentTab(): number;
  connect(view: GeneralChatView): void;
  pagesChanged(pages: GeneralPage[]): void;
  open(id?: string): void;
}

declare global {
  interface Window {
    biliscriptGeneralPanel?: GeneralPanelLink;
  }
}

export function generalPanel(): GeneralPanelLink | undefined {
  if (typeof document === "undefined" || !document.documentElement.hasAttribute("data-general-chat")) return;
  if (location.protocol !== "chrome-extension:" && location.protocol !== "moz-extension:") return;
  const panel = window.parent.biliscriptGeneralPanel;
  return panel?.id === new URLSearchParams(location.search).get("sid") ? panel : undefined;
}
