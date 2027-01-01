import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { syncPageAppearance } from "./page-appearance.js";
import { startGeneralPanel } from "../general/host.js";
import type { GeneralChatView, WorkbenchVideoView } from "../general/panel-link.js";
import { mountLibrary } from "../workbench/library-view.js";
import { mountTasks } from "../workbench/tasks.js";
import { element, initializeControls } from "../workbench/controls.js";
import { mountSidebar, renderRecent } from "../workbench/sidebar.js";

async function mount() {
  syncPageAppearance();
  const tab = await chrome.tabs.getCurrent();
  if (!tab?.id || tab.incognito || window.top !== window) {
    document.body.textContent = "请在普通窗口中打开工作台。";
    return;
  }
  initializeControls();
  mountSidebar();
  const compactScrollAreas = ".custom-select-dropdown";
  const scrollAreas = [
    compactScrollAreas,
    ".shortcuts section > div",
    "#materials",
    "#results",
    "#jobs",
    "#detail #text",
    "#text pre",
    "#text .biliscript-md-table-scroll"
  ].join(",");
  const disposeScrollbars = bindOverlayScrollbars(document.body, scrollAreas, compactScrollAreas);
  window.addEventListener("pagehide", disposeScrollbars, { once: true });
  const conversation = element("conversation");
  const videoChat = element("video-chat");
  const sections = { chat: conversation, video: videoChat, library: element("materials"), tasks: element("jobs") };
  const navIds = ["chat", "library", "tasks"] as const;
  const start = element<HTMLButtonElement>("start");
  const settings = element<HTMLButtonElement>("settings");
  const notice = element("notice");
  const count = element("task-count");
  let timer: number;
  let view: GeneralChatView | undefined;
  let videoView: WorkbenchVideoView | undefined;
  let activeVideoId: string | null = null;
  let pendingVideoId: string | null = null;
  let lastGeneralSegmentId: string | null = null;
  let lastGeneralCards: Parameters<typeof renderRecent>[0] = [];
  function notify(message: string) {
    clearTimeout(timer);
    notice.textContent = message;
    notice.hidden = !message;
    if (message) timer = window.setTimeout(() => { notice.hidden = true; }, 6000);
  }
  function syncRecent() {
    renderRecent(lastGeneralCards, activeVideoId ? null : lastGeneralSegmentId, {
      select(id) {
        show("chat");
        view?.selectSegment(id);
      },
      remove(id) {
        show("chat");
        view?.deleteSegment(id);
      }
    });
  }
  function syncVideoSelection() {
    for (const button of element("video-sessions").querySelectorAll<HTMLButtonElement>("button[data-conversation-id]")) {
      if (button.dataset.conversationId === activeVideoId) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }
  function show(page: keyof typeof sections) {
    if (page !== "chat") view?.cancelDictation();
    if (page !== "video") {
      videoView?.cancelDictation();
      if (activeVideoId) {
        activeVideoId = null;
        syncVideoSelection();
        syncRecent();
      }
    }
    for (const [id, section] of Object.entries(sections)) {
      section.hidden = id !== page;
    }
    for (const id of navIds) {
      if (page === id) element(id).setAttribute("aria-current", "page");
      else element(id).removeAttribute("aria-current");
    }
    notify("");
  }
  async function openVideoChat(conversationId: string) {
    if (!conversationId) return;
    if (videoView && activeVideoId === conversationId && !videoChat.hidden) return;
    if (videoView) {
      const opened = await videoView.openConversation(conversationId);
      if (!opened) return;
      activeVideoId = conversationId;
      show("video");
      syncVideoSelection();
      syncRecent();
      return;
    }
    activeVideoId = conversationId;
    pendingVideoId = conversationId;
    show("video");
    syncVideoSelection();
    syncRecent();
    window.biliscriptWorkbenchVideo = {
      get conversationId() {
        return pendingVideoId || activeVideoId || conversationId;
      },
      connect(next) {
        videoView = next;
        const target = pendingVideoId;
        pendingVideoId = null;
        if (target && target !== activeVideoId) {
          void openVideoChat(target);
        }
      },
      onConversationChanged({ id }) {
        if (!id) return;
        activeVideoId = id;
        if (!videoChat.hidden) {
          syncVideoSelection();
          syncRecent();
        }
      }
    };
    let frame = videoChat.querySelector<HTMLIFrameElement>("iframe");
    if (!frame) {
      const url = new URL(chrome.runtime.getURL("side-panel.html"));
      url.searchParams.set("workbench-video", "1");
      url.searchParams.set("conversation", conversationId);
      frame = document.createElement("iframe");
      frame.className = "general-chat-frame";
      frame.title = "视频会话";
      frame.src = url.href;
      videoChat.replaceChildren(frame);
    }
  }
  const library = mountLibrary({
    show: () => show("library"),
    openVideoChat: conversationId => void openVideoChat(conversationId),
    getActiveVideoChatId: () => activeVideoId,
    attach(file) {
      if (!view) throw new Error("请先回到对话，等待通用对话加载完成再引用资料。");
      show("chat");
      if (!view.attachMaterial(file)) {
        throw new Error("对话中的附件已满，请移除部分附件后重新引用。");
      }
    },
    notify
  });
  function openLibrarySearch() {
    show("library");
    library.refresh();
    element("query").focus();
  }
  element("chat").onclick = () => show("chat");
  element("tasks").onclick = () => show("tasks");
  element("library").onclick = openLibrarySearch;
  element("search").onclick = openLibrarySearch;
  start.onclick = () => {
    show("chat");
    view?.newSegment();
  };
  settings.onclick = () => {
    show("chat");
    view?.openSettings();
  };
  const dispose = mountTasks(element("task-list"), total => {
    count.textContent = total > 0 ? String(total) : "";
  }, library.openConversation);
  window.addEventListener("pagehide", dispose, { once: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) library.refresh();
  });
  await startGeneralPanel(conversation, {
    tabId: tab.id,
    setView(next) {
      view = next;
      settings.disabled = start.disabled = !next;
    },
    historyChanged(cards, currentId) {
      lastGeneralCards = cards;
      lastGeneralSegmentId = currentId;
      syncRecent();
    }
  });
}

void mount().catch(() => {
  element("conversation").textContent = "工作台未能启动。请刷新页面，若仍失败请重新加载扩展。";
});
