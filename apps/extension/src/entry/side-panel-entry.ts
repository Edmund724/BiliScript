import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import { mountSidePanelHost } from "../side-panel/host-bootstrap.js";

installSidePanelChunkLoader();

if (typeof document !== "undefined" && document.getElementById("biliscriptSidePanelRoot")) {
  void mountSidePanelHost();
}

export {};
