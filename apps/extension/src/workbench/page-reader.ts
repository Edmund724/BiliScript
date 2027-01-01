import { isSupportedPage } from "../bilibili/video-id-shared.js";
import type { PageReaderAction, PageReaderLink, SelectPageReaderView } from "../general/panel-link.js";

export function mountPageReader(
  root: HTMLElement,
  show: () => void,
  restore: () => void,
  notify: (message: string) => void
) {
  let followed = 0;
  let revision = 0;
  let tabId = 0;
  let frame: HTMLIFrameElement | undefined;
  let select: SelectPageReaderView | undefined;
  let pending: PageReaderAction | undefined;
  let reading = false;

  function syncHeader(child: HTMLIFrameElement) {
    child.contentDocument?.documentElement.toggleAttribute("data-page-video", Boolean(tabId));
  }

  function bind(next: number) {
    if (tabId === next) return;
    tabId = next;
    pending = undefined;
    select = undefined;
    reading = false;
    frame?.remove();
    frame = undefined;
    if (!root.hidden) restore();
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
  chrome.tabs.onUpdated.addListener(updated);
  window.addEventListener("pagehide", () => chrome.tabs.onUpdated.removeListener(updated), { once: true });

  function flush() {
    if (!select || !pending || root.hidden) return;
    const action = pending;
    const current = select;
    pending = undefined;
    void current(action).catch(() => {
      if (current !== select) return;
      restore();
      notify("无法打开视频文摘，请刷新视频页后重试。");
    });
  }

  const link: PageReaderLink = {
    get tabId() { return tabId; },
    open(action) {
      if (!tabId) return;
      reading = action !== "new";
      pending = action;
      show();
      if (!frame) {
        frame = document.createElement("iframe");
        frame.className = "general-chat-frame";
        frame.title = "当前视频";
        frame.src = chrome.runtime.getURL("side-panel.html?page-reader=1&tabId=" + tabId);
        root.append(frame);
      }
      flush();
    },
    back() {
      if (!reading || root.hidden) return false;
      reading = false;
      restore();
      return true;
    },
    stayInChat() {
      reading = false;
    },
    connect(source, next) {
      if (frame?.contentWindow !== source) return;
      select = next;
      flush();
    }
  };
  window.biliscriptPageReader = link;
  return { follow, syncHeader };
}
