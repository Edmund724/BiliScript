import type { WorkbenchPage } from "../shared/general-panel.js";
import type { GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import { buildSidebarTemplateHtml } from "@biliscript/reader/views/sidebar";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { syncPageAppearance } from "../shared/page-appearance.js";
import { startGeneralPanel } from "../general/host.js";
import type { GeneralChatView } from "../general/panel-link.js";
import { attachToChat, bindWorkspaceNavigation } from "./navigation.js";
import { element, initializeControls } from "./controls.js";
import type { RecentVideoChat } from "./library.js";
import { buildWorkspacePagesHtml, mountWorkspacePages } from "./pages.js";
import { createHistorySearch } from "../reader/chat/history-search.js";
import { mountSidebar, renderRecent } from "./sidebar.js";
import { mountPageReader } from "./page-reader.js";

export const WORKSPACE_HTML = `
  <dialog id="sidebar-drawer" aria-label="工作台侧栏"></dialog>
  ${buildSidebarTemplateHtml({
    variant: "workbench",
    ids: {
      root: "sidebar",
      collapse: "collapse",
      search: "search",
      searchPanel: "history-search",
      newChat: "start",
      chat: "chat",
      library: "library",
      tasks: "tasks",
      taskCount: "task-count",
      recentSection: "recent-section",
      recentTitle: "recent-title",
      recentList: "recent",
      openWorkbench: "open-workbench",
      settings: "settings"
    },
    rootAttributes: `aria-label="工作台侧栏"`,
    activeNav: "chat",
    collapseControls: "sidebar",
    collapseExpanded: "true",
    newChatDisabled: true,
    recentSectionHidden: true,
    openWorkbenchHidden: true,
    settingsDisabled: true
  })}
  <div id="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="调整侧栏宽度" aria-valuemin="200" aria-valuemax="420" aria-valuenow="256" tabindex="0"></div>
  <main>
    <section id="conversation" aria-label="对话"></section>
    <section id="video-chat" aria-label="视频会话" hidden></section>
    ${buildWorkspacePagesHtml(false)}
  </main>
`;

export interface MountWorkspaceOptions {
  mode: "workbench" | "side-panel";
  followActiveTab: boolean;
  tabId?: number;
}

export async function mountWorkspace(options: MountWorkspaceOptions): Promise<void> {
  document.documentElement.dataset.biliscriptOnboarding = "1";
  document.body.className = "workbench onboarding-page";
  document.body.innerHTML = WORKSPACE_HTML;
  syncPageAppearance();
  initializeControls();
  const sidebar = mountSidebar();
  const search = createHistorySearch(element("sidebar"), () => {
    element("recent").scrollTop = 0;
    syncRecent();
  }, syncRecent);
  window.addEventListener("pagehide", search.dispose, { once: true });
  element("sidebar-drawer").addEventListener("close", () => {
    search.reset();
    syncRecent();
  });
  const narrow = window.matchMedia?.("(width < 720px)");
  const isNarrow = () => Boolean(narrow?.matches);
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
  const openWorkbenchBtn = element<HTMLButtonElement>("open-workbench");
  const settings = element<HTMLButtonElement>("settings");
  openWorkbenchBtn.hidden = options.mode !== "side-panel";
  let view: GeneralChatView | undefined;
  let activeChat: "chat" | "video" = "chat";
  let visiblePage: keyof typeof sections = "chat";
  let activeVideoId = "";
  let lastGeneralSegmentId: string | null = null;
  let lastGeneralCards: readonly GeneralSegmentCard[] = [];
  let videoChats: readonly RecentVideoChat[] = [];
  const params = new URLSearchParams(location.search);
  const followVideo = options.mode === "side-panel" && !params.has("popup") && !params.has("collection");
  async function openWindow() {
    const url = new URL(chrome.runtime.getURL("side-panel.html"));
    url.searchParams.set("general", "1");
    url.searchParams.set("popup", "1");
    if (activeChat === "video") {
      if (!activeVideoId) return;
      url.searchParams.set("conversation", activeVideoId);
    } else if (lastGeneralSegmentId) url.searchParams.set("segment", lastGeneralSegmentId);
    await chrome.windows.create({ url: url.href, type: "popup", width: 1024, height: 760 });
  }
  const reader = mountPageReader(videoChat, {
    ...(!params.has("popup") && !params.has("collection") ? { openWindow } : {}),
    followVideo,
    workbench: options.mode === "workbench",
    newChat,
    show: () => show("video"),
    restore() {
      activeVideoId = "";
      if (activeChat !== "video") return;
      activeChat = "chat";
      if (!videoChat.hidden) show("chat");
      else syncRecent();
    },
    changed(id) {
      activeVideoId = id;
      syncRecent();
    },
    openSidebar: sidebar.openDrawer,
    watchFrame: watchFrameViewport,
    notify: message => pages.notify(message)
  });

  function syncFrameViewport(frame: HTMLIFrameElement | null): void {
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement) return;
    reader.syncHeader(frame);
    if (isNarrow()) doc.documentElement.dataset.workspaceNarrow = "1";
    else delete doc.documentElement.dataset.workspaceNarrow;
  }

  function watchFrameViewport(frame: HTMLIFrameElement): void {
    let frameId = 0;
    const stop = () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      frameId = 0;
    };
    const tick = () => {
      if (!frame.isConnected) return;
      const doc = frame.contentDocument;
      if (doc?.documentElement) {
        syncFrameViewport(frame);
        if (doc.readyState === "complete" && doc.location?.href !== "about:blank") {
          stop();
          return;
        }
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frame.addEventListener("load", () => {
      syncFrameViewport(frame);
      stop();
    }, { once: true });
    frameId = window.requestAnimationFrame(tick);
  }

  function syncAllFrameViewports(): void {
    syncFrameViewport(conversation.querySelector("iframe"));
    syncFrameViewport(videoChat.querySelector("iframe"));
  }

  narrow?.addEventListener("change", syncAllFrameViewports);
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-open-sidebar]")) {
    btn.insertAdjacentHTML("afterbegin", renderUiIcon("panelLeftOpen", { size: 18 }));
    btn.onclick = () => sidebar.openDrawer();
  }

  function openGeneralChat(id: string) {
    if (!view) return pages.notify("通用对话正在加载，请稍后重试。");
    if (!lastGeneralCards.some(card => card.segmentId === id)) {
      pages.notify("当前窗口没有这段对话，请重新打开通用对话刷新记录。");
      return;
    }
    show("chat");
    view.selectSegment(id);
  }

  function syncRecent() {
    const inChat = visiblePage === "chat" || visiblePage === "video";
    const current = !inChat
      ? null
      : activeChat === "video"
        ? { conversationId: activeVideoId }
        : { segmentId: lastGeneralSegmentId };
    renderRecent(search.select(videoChats, lastGeneralCards, false), current, {
      select: openGeneralChat,
      selectVideo: openVideoChat,
      removeVideo(id) {
        if (reader.view && id === activeVideoId) show("video");
        currentView()?.deleteVideo(id);
      },
      remove(id) {
        if (activeChat === "chat" && id === lastGeneralSegmentId) show("chat");
        currentView()?.deleteSegment(id);
      }
    });
  }

  function currentView() {
    return activeChat === "video" ? reader.view : view;
  }

  function show(page: keyof typeof sections) {
    if (activeChat !== page) currentView()?.cancelDictation();
    if (page === "chat" || page === "video") activeChat = page;
    visiblePage = page;
    for (const [id, section] of Object.entries(sections)) section.hidden = id !== page;
    const nav = page === "video" ? "chat" : page;
    for (const id of navIds) {
      if (id === nav) element(id).setAttribute("aria-current", "page");
      else element(id).removeAttribute("aria-current");
    }
    if (location.hash !== `#${nav}`) history.replaceState(null, "", `#${nav}`);
    pages.notify("");
    search.reset();
    syncRecent();
  }

  function openVideoChat(conversationId: string) {
    reader.open({ conversationId });
  }

  function returnToChat() {
    show(activeChat);
    if (activeChat === "video") void reader.flush();
  }
  const pages = mountWorkspacePages(document.body, {
    back: returnToChat,
    openGeneralChat,
    openVideoChat,
    videoChatsChanged(chats) {
      videoChats = chats;
      syncRecent();
    },
    attach: file => attachToChat(currentView(), file, returnToChat),
    taskCount(total) {
      element("task-count").textContent = total > 0 ? String(total) : "";
    }
  });
  window.addEventListener("pagehide", pages.dispose, { once: true });

  function open(page: WorkbenchPage) {
    show(page);
    pages.open(page);
  }

  function newChat() {
    if (reader.tabId) return reader.open("new");
    show("chat");
    view?.newSegment();
  }

  bindWorkspaceNavigation({
    chat: element("chat"), newChat: start, library: element("library"),
    tasks: element("tasks"), openWorkbench: openWorkbenchBtn
  }, {
    closeDrawer: sidebar.closeDrawer,
    open,
    notify: pages.notify,
    newChat,
    chat() {
      returnToChat();
      if (activeChat === "chat") view?.followLatest();
    }
  });
  settings.onclick = () => {
    returnToChat();
    currentView()?.openSettings();
  };
  const openHashPage = () => {
    const page = location.hash.slice(1);
    if (page === "library" || page === "tasks") open(page);
    else if (page === "chat") returnToChat();
  };
  window.addEventListener("hashchange", openHashPage);
  window.addEventListener("pagehide", () => window.removeEventListener("hashchange", openHashPage), { once: true });
  openHashPage();
  await startGeneralPanel(conversation, {
    mode: options.mode,
    followActiveTab: options.followActiveTab,
    ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
    showChat: () => show("chat"),
    openSidebar: () => sidebar.openDrawer(),
    isNarrow,
    onFrame: watchFrameViewport,
    ...(followVideo ? { followPage: reader.follow } : {}),
    setView(next) {
      view = next;
      settings.disabled = start.disabled = !next;
      syncFrameViewport(conversation.querySelector("iframe"));
    },
    historyChanged(cards, currentId) {
      lastGeneralCards = cards;
      lastGeneralSegmentId = currentId;
      syncRecent();
    }
  });
  const requestedVideo = params.has("popup") && params.get("conversation");
  if (requestedVideo) openVideoChat(requestedVideo);
}
