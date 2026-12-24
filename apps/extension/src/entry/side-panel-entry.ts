import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import { renderSidePanelStatus, startSidePanelRuntime } from "../side-panel/side-panel-runtime.js";

installSidePanelChunkLoader();

function launchSidePanel(root: HTMLElement): void {
  void startSidePanelRuntime().catch(() => {
    renderSidePanelStatus(
      root,
      "error",
      "侧栏连接失败，请点击「重新连接」重试。",
      () => launchSidePanel(root)
    );
  });
}

const root = typeof document !== "undefined" && document.getElementById("biliscriptSidePanelRoot");
if (root) {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox" &&
    !new URLSearchParams(location.search).has("tabId")) {
    renderSidePanelStatus(
      root,
      "unbound",
      "请打开 B 站或 YouTube 视频，在文摘的「设置 → 外观、朗读与播放器」中开启浏览器侧边栏模式。"
    );
  } else {
    launchSidePanel(root);
  }
}

export {};
