import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import { startSidePanelRuntime } from "../side-panel/side-panel-runtime.js";

installSidePanelChunkLoader();

if (typeof document !== "undefined" && document.getElementById("biliscriptSidePanelRoot")) {
  void startSidePanelRuntime();
}

export {};
