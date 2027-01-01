import type { WorkbenchPage } from "../shared/general-panel.js";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { initializeControls, pageLookup } from "./controls.js";
import type { RecentVideoChat } from "./library.js";
import { mountLibrary } from "./library-view.js";
import { mountTasks } from "./tasks.js";

interface WorkspacePageActions {
  back(): void;
  openGeneralChat(id: string): void;
  openVideoChat(id: string): void;
  attach(file: File): void;
  videoChatsChanged?(chats: readonly RecentVideoChat[]): void;
  taskCount?(total: number): void;
}

export function buildWorkspacePagesHtml(embedded: boolean): string {
  const prefix = embedded ? "biliscript-workspace-" : "";
  const control = (key: string) => `id="${prefix}${key}" data-workspace-id="${key}"`;
  const drawer = embedded ? "" : `<button type="button" class="workspace-drawer-btn" data-open-sidebar aria-controls="sidebar-drawer" aria-haspopup="dialog" aria-label="展开侧栏" title="展开侧栏"></button>`;
  const back = embedded
    ? `<button type="button" data-workspace-back aria-label="回到对话" title="回到对话">${renderUiIcon("arrowLeft", { size: 18 })}</button>`
    : "";
  const navigation = [drawer, back].filter(Boolean).join("\n        ");
  return `
    <section ${control("materials")} hidden>
      <header>
        ${navigation}
        <h1>我的资料</h1>
        <button ${control("refresh")} data-icon="reset" title="刷新资料" aria-label="刷新资料"></button>
      </header>
      <label class="search" data-icon="search">
        <input ${control("query")} type="search" aria-label="搜索本机资料" placeholder="搜索标题、字幕、笔记和对话" />
      </label>
      <div class="filters">
        <select ${control("scope")} aria-label="资料范围"></select>
        <select ${control("kind")} aria-label="资料类型">
          <option value="">所有类型</option>
          <option value="video">视频</option>
          <option value="note">笔记</option>
          <option value="highlight">高亮</option>
          <option value="chat">视频对话</option>
          <option value="general">通用对话</option>
        </select>
        <button ${control("create")} data-icon="plus">新建专题</button>
        <button ${control("remove-topic")} hidden>删除专题</button>
      </div>
      <div ${control("results")} aria-label="本机资料" tabindex="0">
        <p ${control("summary")} role="status"></p>
        <ul ${control("entries")}></ul>
        <button ${control("more")} hidden>显示更多</button>
      </div>
      <footer ${control("selection")} hidden>
        <button ${control("clear")}></button>
        <button ${control("group")}>加入专题</button>
        <button ${control("ungroup")} hidden>移出专题</button>
        <button ${control("ask")} class="primary">引用到对话</button>
      </footer>
    </section>
    <section ${control("jobs")} aria-label="任务" hidden>
      <header>
        ${navigation}
        <h1 tabindex="-1">任务</h1>
      </header>
      <div ${control("task-list")}></div>
    </section>
    <p ${control("notice")} role="status" hidden></p>
  <dialog ${control("detail")} aria-labelledby="${prefix}detail-title">
    <header><h2 ${control("detail-title")}></h2><button data-close data-icon="close" aria-label="关闭"></button></header>
    <div ${control("text")}></div>
    <footer>
      <a ${control("source")} target="_blank" rel="noreferrer noopener">打开原视频</a>
      <button ${control("cite")} class="primary">引用到对话</button>
    </footer>
  </dialog>
  <dialog ${control("topic-dialog")} aria-labelledby="${prefix}topic-title">
    <form ${control("topic-form")}>
      <header><h2 ${control("topic-title")}></h2><button type="button" data-close data-icon="close" aria-label="关闭"></button></header>
      <div ${control("destination-field")}><select ${control("destination")} aria-label="选择专题"></select></div>
      <input ${control("topic-name")} required maxlength="60" placeholder="专题名称" aria-label="专题名称" />
      <p ${control("topic-description")}></p>
      <footer>
        <button type="button" data-close>取消</button>
        <button ${control("submit-topic")} class="primary" type="submit">确定</button>
      </footer>
    </form>
  </dialog>
`;
}

export function mountWorkspacePages(root: HTMLElement, actions: WorkspacePageActions) {
  const embedded = root !== document.body;
  if (embedded) initializeControls(root);
  const element = pageLookup(root);
  const materials = element("materials");
  const jobs = element("jobs");
  const notice = element("notice");
  let timer: number | undefined;
  let disposed = false;

  function notify(message: string) {
    if (disposed) return;
    clearTimeout(timer);
    notice.textContent = message;
    notice.hidden = !message;
    if (message) timer = window.setTimeout(() => { notice.hidden = true; }, 6000);
  }

  const library = mountLibrary(root, { ...actions, notify });
  const disposeTasks = mountTasks(element("task-list"), actions.taskCount ?? (() => {}), library.openConversation);
  const disposeScrollbars = embedded ? bindOverlayScrollbars(root, [
    ".custom-select-dropdown", '[data-workspace-id="materials"]', '[data-workspace-id="jobs"]',
    '[data-workspace-id="results"]', '[data-workspace-id="text"]', "pre", ".biliscript-md-table-scroll"
  ].join(","), ".custom-select-dropdown") : undefined;

  const onVisible = () => {
    if (!document.hidden && !materials.hidden && !root.hidden) void library.refresh();
  };
  document.addEventListener("visibilitychange", onVisible);
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-workspace-back]")) {
    button.onclick = () => actions.back();
  }
  return {
    open(page: WorkbenchPage) {
      if (disposed) return;
      notify("");
      materials.hidden = page !== "library";
      jobs.hidden = page !== "tasks";
      if (page === "library") {
        element("query").focus();
        void library.refresh();
      } else {
        (jobs.querySelector<HTMLElement>("[data-workspace-back]") ?? jobs.querySelector<HTMLElement>("h1"))?.focus();
      }
    },
    notify,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      disposeScrollbars?.();
      disposeTasks();
      library.dispose();
    }
  };
}
