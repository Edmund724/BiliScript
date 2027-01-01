import { syncPageAppearance } from "./page-appearance.js";
import { startGeneralPanel } from "../general/host.js";
import type { GeneralChatView } from "../general/panel-link.js";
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
  const conversation = element("conversation");
  const sections = { chat: conversation, library: element("materials"), tasks: element("jobs") };
  const start = element<HTMLButtonElement>("start");
  const settings = element<HTMLButtonElement>("settings");
  const notice = element("notice");
  const count = element("task-count");
  let timer: number;
  let view: GeneralChatView | undefined;
  function notify(message: string) {
    clearTimeout(timer);
    notice.textContent = message;
    notice.hidden = !message;
    if (message) timer = window.setTimeout(() => { notice.hidden = true; }, 6000);
  }
  function show(page: keyof typeof sections) {
    if (page !== "chat") view?.cancelDictation();
    for (const [id, section] of Object.entries(sections)) {
      section.hidden = id !== page;
      if (page === id) element(id).setAttribute("aria-current", "page");
      else element(id).removeAttribute("aria-current");
    }
    notify("");
  }
  const library = mountLibrary({
    show: () => show("library"),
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
      renderRecent(cards, currentId, {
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
  });
}

void mount().catch(() => {
  element("conversation").textContent = "工作台未能启动。请刷新页面，若仍失败请重新加载扩展。";
});
