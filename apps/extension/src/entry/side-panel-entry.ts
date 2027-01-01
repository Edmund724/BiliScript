import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import {
  renderSidePanelStatus,
  startGeneralReader,
  startSidePanelRuntime,
  startWorkbenchVideoReader
} from "../side-panel/side-panel-runtime.js";
import { mountWorkspace } from "../workbench/workspace.js";

installSidePanelChunkLoader();

function launchSidePanel(root: HTMLElement): void {
  const query = new URLSearchParams(location.search);
  const general = query.get("general");
  if (general === "inactive") {
    root.textContent = "当前标签页未打开侧栏内容。请点击工具栏中的 BiliScript 图标。";
    return;
  }
  const isGeneral = general === "1" || (__BILISCRIPT_TARGET__ === "firefox" && !query.has("tabId"));
  const start = general === "chat" && window.parent !== window
    ? startGeneralReader()
    : query.get("workbench-video") === "1" && window.parent !== window
      ? startWorkbenchVideoReader()
      : isGeneral
        ? mountWorkspace({ mode: "side-panel", followActiveTab: true })
        : startSidePanelRuntime();
  void start.catch(() => {
    renderSidePanelStatus(
      root,
      "error",
      "侧栏连接失败，请点击「重新连接」重试。",
      () => launchSidePanel(root)
    );
  });
}

const root = typeof document !== "undefined" && document.getElementById("biliscriptSidePanelRoot");
if (root) launchSidePanel(root);

export {};
