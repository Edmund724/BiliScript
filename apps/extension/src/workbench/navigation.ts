import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { OPEN_WORKBENCH, type WorkbenchPage } from "../shared/general-panel.js";
import type { WorkspaceChatView } from "../general/panel-link.js";


export function bindWorkspaceNavigation(
  buttons: Record<"newChat" | "chat" | WorkbenchPage | "openWorkbench", HTMLElement | null>,
  actions: {
    newChat(): void;
    chat(): void;
    open(page: WorkbenchPage): void;
    notify(message: string): void;
    closeDrawer(): void;
  }
) {
  const routes = {
    newChat: actions.newChat,
    chat: actions.chat,
    library: () => actions.open("library"),
    tasks: () => actions.open("tasks"),
    openWorkbench: () => void openWorkbench(actions.notify)
  };
  for (const key of ["newChat", "chat", "library", "tasks", "openWorkbench"] as const) {
    const button = buttons[key];
    if (!button) continue;
    button.onclick = () => {
      actions.closeDrawer();
      routes[key]();
    };
  }
}

export async function openWorkbench(notify: (message: string) => void) {
  const result = await chrome.runtime.sendMessage({ type: OPEN_WORKBENCH }).catch(() => null);
  if (!result || typeof result !== "object" || !("ok" in result) || !result.ok) {
    notify("无法在标签页打开，请从普通窗口的扩展图标右键菜单重试。");
  }
}

export function attachToChat(view: Pick<WorkspaceChatView, "attachMaterial"> | undefined, file: File, back: () => void) {
  if (!view) throw new Error("请等待对话加载完成再引用资料。");
  if (!view.attachMaterial(file)) throw new Error("对话中的附件已满，请移除部分附件后重新引用。");
  back();
}

export interface RecentActions {
  select(id: string): void;
  selectVideo(id: string): void;
  remove(id: string): void;
  removeVideo(id: string): void;
}

export function bindRecentActions(list: HTMLElement, actions: RecentActions) {
  for (const row of list.querySelectorAll<HTMLElement>(".biliscript-sidebar-recent-item")) {
    row.onclick = event => {
      const target = event.target;
      if (!isElementNode(target) || target.closest("a")) return;
      event.stopPropagation();
      const remove = target.closest(".biliscript-sidebar-recent-remove");
      const { segmentId, id } = row.dataset;
      if (segmentId) (remove ? actions.remove : actions.select)(segmentId);
      else if (id) (remove ? actions.removeVideo : actions.selectVideo)(id);
    };
  }
}
