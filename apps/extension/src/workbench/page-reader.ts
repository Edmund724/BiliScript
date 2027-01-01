import { isSupportedPage } from "../bilibili/video-id-shared.js";
import type { PageReaderAction, PageReaderLink, VideoChatView } from "../general/panel-link.js";

export function mountPageReader(
  root: HTMLElement,
  host: {
    workbench: boolean;
    newChat(): void;
    openWindow?(): Promise<void>;
    show(): void;
    restore(): void;
    openSidebar(): void;
    changed(id: string): void;
    watchFrame(frame: HTMLIFrameElement): void;
    notify(message: string): void;
    followVideo: boolean;
  }
) {
  let followed = 0;
  let revision = 0;
  let tabId = 0;
  let frame: HTMLIFrameElement | undefined;
  let view: VideoChatView | undefined;
  let pending: PageReaderAction | undefined;
  let reading = false;

  function syncHeader(child: HTMLIFrameElement) {
    child.contentDocument?.documentElement.toggleAttribute("data-page-video", Boolean(tabId));
  }

  function bind(next: number) {
    if (tabId === next) return;
    tabId = next;
    pending = undefined;
    view = undefined;
    reading = false;
    frame?.remove();
    frame = undefined;
    host.restore();
    document.querySelectorAll<HTMLIFrameElement>("#conversation iframe, #video-chat iframe").forEach(syncHeader);
  }

  function follow(id: number) {
    if (followed === id) return;
    followed = id;
    bind(0);
    const request = ++revision;
    void chrome.tabs.get(id).then(tab => {
      if (revision === request && isSupportedPage(tab.url)) bind(id);
    }).catch(() => {});
  }

  const updated = (id: number, info: { url?: string; status?: string }, tab: chrome.tabs.Tab) => {
    if (id !== followed || (!info.url && info.status !== "complete")) return;
    revision++;
    bind(isSupportedPage(info.url ?? tab.url) ? id : 0);
  };
  if (host.followVideo) {
    chrome.tabs.onUpdated.addListener(updated);
    window.addEventListener("pagehide", () => chrome.tabs.onUpdated.removeListener(updated), { once: true });
  }

  let selecting: VideoChatView | undefined;
  async function flush() {
    if (!view || selecting === view || !pending || root.hidden) return;
    const action = pending;
    const current = view;
    pending = undefined;
    selecting = current;
    try {
      await current.select(action);
    } catch {
      if (current !== view) return;
      host.restore();
      host.notify("无法打开视频会话，请刷新后重试。");
    } finally {
      if (selecting === current) {
        selecting = undefined;
        void flush();
      }
    }
  }

  const link: PageReaderLink = {
    workbench: host.workbench,
    newChat: host.newChat,
    ...(host.openWindow ? { openWindow: host.openWindow } : {}),
    get tabId() { return tabId; },
    open(action) {
      if (!tabId && typeof action === "string") return;
      reading = action === "subtitle" || action === "overview";
      pending = action;
      host.show();
      if (!frame) {
        frame = document.createElement("iframe");
        frame.className = "general-chat-frame";
        frame.title = "视频会话";
        const url = new URL(chrome.runtime.getURL("side-panel.html"));
        url.searchParams.set("workbench-video", "1");
        if (tabId) url.searchParams.set("tabId", String(tabId));
        frame.src = url.href;
        root.append(frame);
        host.watchFrame(frame);
      }
      void flush();
    },
    back() {
      if (!reading || root.hidden) return false;
      reading = false;
      host.restore();
      return true;
    },
    stayInChat() {
      reading = false;
    },
    openSidebar: host.openSidebar,
    conversationChanged(source, id) {
      if (frame?.contentWindow === source) host.changed(id);
    },
    connect(source, next) {
      if (frame?.contentWindow !== source) return;
      view = next;
      void flush();
    }
  };
  window.biliscriptPageReader = link;
  return { follow, syncHeader, flush, open: link.open, get view() { return view; }, get tabId() { return tabId; } };
}
