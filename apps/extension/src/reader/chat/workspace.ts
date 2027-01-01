import type { WorkbenchPage } from "../../shared/general-panel.js";
import { activeById } from "@biliscript/reader/shared/active-host";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { createFocusScope, isolateHostSiblings } from "@biliscript/reader/ui/focus-scope";
import { ensureWorkspaceStyles } from "../../shared/style-injector.js";
import { attachToChat } from "../../workbench/navigation.js";
import { buildWorkspacePagesHtml, mountWorkspacePages } from "../../workbench/pages.js";

export function createReaderWorkspace(chat: {
  attachMaterial(file: File): boolean;
  openGeneralChat(id: string): void;
  openVideoChat(id: string): void;
  openSidebar(): void;
  back(): void;
}) {
  let mounted: ReturnType<typeof mount> | undefined;
  let release: (() => void) | undefined;

  function hide() {
    if (mounted) mounted.root.hidden = true;
    release?.();
    release = undefined;
  }

  function back() {
    hide();
    chat.back();
  }

  function mount(panel: HTMLElement) {
    ensureWorkspaceStyles();
    const root = panel.ownerDocument.createElement("div");
    root.className = "biliscript-workspace-pages";
    root.innerHTML = buildWorkspacePagesHtml(true);
    panel.append(root);
    const pages = mountWorkspacePages(root, {
      openSidebar() {
        hide();
        chat.openSidebar();
      },
      openGeneralChat(id) { hide(); chat.openGeneralChat(id); },
      openVideoChat(id) { hide(); chat.openVideoChat(id); },
      attach: file => attachToChat(chat, file, back)
    });
    return { root, pages };
  }

  return {
    open(page: WorkbenchPage) {
      const panel = activeById(ids.readingScriptPanel);
      if (!panel) return;
      mounted ??= mount(panel);
      const { root, pages } = mounted;
      root.hidden = false;
      const restore = isolateHostSiblings(root);
      const scope = createFocusScope(root);
      release = () => { scope.dispose(false); restore(); };
      pages.open(page);
    },
    escape(event: KeyboardEvent) {
      if (!release || !mounted) return false;
      if (event.key === "Escape" && !event.defaultPrevented && !mounted.root.querySelector("dialog[open]")) {
        event.stopPropagation();
        event.preventDefault();
        back();
      }
      return true;
    },
    dispose() {
      hide();
      mounted?.pages.dispose();
      mounted?.root.remove();
      mounted = undefined;
    }
  };
}
