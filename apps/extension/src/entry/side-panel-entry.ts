import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import { startSidePanelRuntime } from "../side-panel/side-panel-runtime.js";

installSidePanelChunkLoader();

const root = typeof document !== "undefined" && document.getElementById("biliscriptSidePanelRoot");
if (root) {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox" &&
    !new URLSearchParams(location.search).has("tabId")) {
    root.dataset.sidePanelState = "unbound";
    root.textContent = "请打开 B 站或 YouTube 视频，在文摘的「设置 → 外观、朗读与播放器」中开启浏览器侧边栏模式。";
  } else {
    void startSidePanelRuntime();
  }
}

export {};
