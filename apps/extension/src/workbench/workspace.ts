import type { GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import { buildSidebarTemplateHtml } from "@biliscript/reader/views/sidebar";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { syncPageAppearance } from "../shared/page-appearance.js";
import { startGeneralPanel } from "../general/host.js";
import type { GeneralChatView, WorkbenchVideoView } from "../general/panel-link.js";
import { OPEN_WORKBENCH } from "../shared/general-panel.js";
import { element, initializeControls } from "./controls.js";
import type { RecentVideoChat } from "./library.js";
import { mountLibrary } from "./library-view.js";
import { mountSidebar, renderRecent } from "./sidebar.js";
import { mountTasks } from "./tasks.js";
import { mountPageReader } from "./page-reader.js";

export const WORKSPACE_HTML = `
  <dialog id="sidebar-drawer" aria-label="工作台侧栏"></dialog>
  ${buildSidebarTemplateHtml({
    variant: "workbench",
    ids: {
      root: "sidebar",
      collapse: "collapse",
      search: "search",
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
    <section id="page-reader" aria-label="当前视频" hidden></section>
    <section id="materials" hidden>
      <header>
        <button type="button" class="workspace-drawer-btn" data-open-sidebar aria-controls="sidebar-drawer" aria-haspopup="dialog" aria-label="展开侧栏" title="展开侧栏"></button>
        <h1>我的资料</h1>
        <button id="refresh" data-icon="reset" title="刷新资料" aria-label="刷新资料"></button>
      </header>
      <label class="search" data-icon="search">
        <input id="query" type="search" aria-label="搜索本机资料" placeholder="搜索标题、字幕、笔记和对话" />
      </label>
      <div class="filters">
        <select id="scope" aria-label="资料范围"></select>
        <select id="kind" aria-label="资料类型">
          <option value="">所有类型</option>
          <option value="video">视频</option>
          <option value="note">笔记</option>
          <option value="highlight">高亮</option>
          <option value="chat">视频对话</option>
          <option value="general">通用对话</option>
        </select>
        <button id="create" data-icon="plus">新建专题</button>
        <button id="remove-topic" hidden>删除专题</button>
      </div>
      <div id="results" aria-label="本机资料" tabindex="0">
        <p id="summary" role="status"></p>
        <ul id="entries"></ul>
        <button id="more" hidden>显示更多</button>
      </div>
      <footer id="selection" hidden>
        <button id="clear"></button>
        <button id="group">加入专题</button>
        <button id="ungroup" hidden>移出专题</button>
        <button id="ask" class="primary">引用到对话</button>
      </footer>
    </section>
    <section id="jobs" aria-label="任务" hidden>
      <header>
        <button type="button" class="workspace-drawer-btn" data-open-sidebar aria-controls="sidebar-drawer" aria-haspopup="dialog" aria-label="展开侧栏" title="展开侧栏"></button>
        <h1>任务</h1>
      </header>
      <div id="task-list"></div>
    </section>
    <p id="notice" role="status" hidden></p>
  </main>
  <dialog id="detail" aria-labelledby="detail-title">
    <header><h2 id="detail-title"></h2><button data-close data-icon="close" aria-label="关闭"></button></header>
    <div id="text"></div>
    <footer>
      <a id="source" target="_blank" rel="noreferrer noopener">打开原视频</a>
      <button id="cite" class="primary">引用到对话</button>
    </footer>
  </dialog>
  <dialog id="topic-dialog" aria-labelledby="topic-title">
    <form id="topic-form">
      <header><h2 id="topic-title"></h2><button type="button" data-close data-icon="close" aria-label="关闭"></button></header>
      <div id="destination-field"><select id="destination" aria-label="选择专题"></select></div>
      <input id="topic-name" required maxlength="60" placeholder="专题名称" aria-label="专题名称" />
      <p id="topic-description"></p>
      <footer>
        <button type="button" data-close>取消</button>
        <button id="submit-topic" class="primary" type="submit">确定</button>
      </footer>
    </form>
  </dialog>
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
  const page = element("page-reader");
  const sections = { chat: conversation, video: videoChat, reader: page, library: element("materials"), tasks: element("jobs") };
  const navIds = ["chat", "library", "tasks"] as const;
  const start = element<HTMLButtonElement>("start");
  const openWorkbenchBtn = element<HTMLButtonElement>("open-workbench");
  const settings = element<HTMLButtonElement>("settings");
  openWorkbenchBtn.hidden = options.mode !== "side-panel";
  const notice = element("notice");
  const count = element("task-count");
  let timer: number;
  let view: GeneralChatView | undefined;
  let videoView: WorkbenchVideoView | undefined;
  let activeVideoId: string | null = null;
  let pendingVideoId: string | null = null;
  let lastGeneralSegmentId: string | null = null;
  let lastGeneralCards: readonly GeneralSegmentCard[] = [];
  let videoChats: readonly RecentVideoChat[] = [];
  const params = new URLSearchParams(location.search);
  const reader = options.mode === "side-panel" && !params.has("popup") && !params.has("collection")
    ? mountPageReader(page, () => show("reader"), () => show(activeVideoId ? "video" : "chat"), notify)
    : undefined;

  function syncFrameViewport(frame: HTMLIFrameElement | null): void {
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement) return;
    reader?.syncHeader(frame);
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

  function notify(message: string) {
    clearTimeout(timer);
    notice.textContent = message;
    notice.hidden = !message;
    if (message) timer = window.setTimeout(() => { notice.hidden = true; }, 6000);
  }

  function openGeneralChat(id: string) {
    if (!view) return notify("通用对话正在加载，请稍后重试。");
    if (!lastGeneralCards.some(card => card.segmentId === id)) {
      notify("当前窗口没有这段对话，请重新打开通用对话刷新记录。");
      return;
    }
    show("chat");
    view.selectSegment(id);
  }

  function syncRecent() {
    const current = activeVideoId ? { conversationId: activeVideoId } : { segmentId: lastGeneralSegmentId };
    renderRecent(lastGeneralCards, videoChats, current, {
      select: openGeneralChat,
      selectVideo: id => void openVideoChat(id),
      remove(id) {
        show("chat");
        view?.deleteSegment(id);
      }
    });
  }

  function show(page: keyof typeof sections) {
    if (page !== "chat") view?.cancelDictation();
    if (page !== "video") {
      videoView?.cancelDictation();
      if (activeVideoId && page !== "reader") {
        activeVideoId = null;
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
    if (page === "chat" || page === "library" || page === "tasks") {
      if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
    } else if (location.hash) {
      history.replaceState(null, "", location.pathname + location.search);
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
      syncRecent();
      return;
    }
    activeVideoId = conversationId;
    pendingVideoId = conversationId;
    show("video");
    syncRecent();
    window.biliscriptWorkbenchVideo = {
      newChat,
      get conversationId() {
        return pendingVideoId || activeVideoId || conversationId;
      },
      openSidebar: () => sidebar.openDrawer(),
      isNarrow,
      connect(next) {
        videoView = next;
        syncFrameViewport(videoChat.querySelector("iframe"));
        const target = pendingVideoId;
        pendingVideoId = null;
        if (target && target !== activeVideoId) {
          void openVideoChat(target);
        }
      },
      onConversationChanged({ id }) {
        if (!id || videoChat.hidden) return;
        activeVideoId = id;
        syncRecent();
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
      watchFrameViewport(frame);
    }
  }

  const library = mountLibrary({
    show: () => show("library"),
    openGeneralChat,
    openVideoChat: conversationId => void openVideoChat(conversationId),
    videoChatsChanged(chats) {
      videoChats = chats;
      syncRecent();
    },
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

  element("chat").onclick = () => {
    show("chat");
    view?.followLatest();
  };
  element("tasks").onclick = () => show("tasks");
  element("library").onclick = openLibrarySearch;
  element("search").onclick = openLibrarySearch;
  const openHashPage = () => {
    const page = location.hash.slice(1);
    if (page === "library") openLibrarySearch();
    else if (page === "chat" || page === "tasks") show(page);
  };
  window.addEventListener("hashchange", openHashPage);
  window.addEventListener("pagehide", () => window.removeEventListener("hashchange", openHashPage), { once: true });
  openHashPage();
  function newChat() {
    show("chat");
    view?.newSegment();
  }
  start.onclick = newChat;
  settings.onclick = () => {
    show("chat");
    view?.openSettings();
  };
  openWorkbenchBtn.onclick = async () => {
    const result = await chrome.runtime.sendMessage({ type: OPEN_WORKBENCH }).catch(() => null);
    if (!result || typeof result !== "object" || !("ok" in result) || !result.ok) {
      notify("无法在标签页打开，请从普通窗口的扩展图标右键菜单重试。");
    }
  };
  const dispose = mountTasks(element("task-list"), total => {
    count.textContent = total > 0 ? String(total) : "";
  }, library.openConversation);
  window.addEventListener("pagehide", dispose, { once: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) library.refresh();
  });

  await startGeneralPanel(conversation, {
    mode: options.mode,
    followActiveTab: options.followActiveTab,
    ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
    showChat: () => show("chat"),
    openSidebar: () => sidebar.openDrawer(),
    isNarrow,
    onFrame: watchFrameViewport,
    ...(reader ? { followPage: reader.follow } : {}),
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
}
