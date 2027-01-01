import { installSidePanelChunkLoader } from "../side-panel/chunk-loader.js";
import {
  renderSidePanelStatus,
  startGeneralReader,
  startSidePanelRuntime,
  startWorkbenchVideoReader
} from "../side-panel/side-panel-runtime.js";
import { mountWorkspace } from "../workbench/workspace.js";
import { pageReader } from "../general/panel-link.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import { PAGE_READER_PORT } from "../shared/side-panel-protocol.js";

installSidePanelChunkLoader();

async function startPageReader(tabId: number) {
  const link = pageReader();
  if (!tabId || link?.tabId !== tabId) throw new Error("视频标签页已切换。");
  await startSidePanelRuntime({
    hostOptions: {
      queryActiveTab: () => chrome.tabs.get(tabId),
      connectPort: () => chrome.tabs.connect(tabId, { name: PAGE_READER_PORT, frameId: 0 }),
      notifyTabClosed: () => {}
    }
  });
  const shell = await ensureReaderShell();
  link.connect(window, shell.selectPageReaderView);
}

function launchSidePanel(root: HTMLElement): void {
  const query = new URLSearchParams(location.search);
  const general = query.get("general");
  if (general === "inactive") {
    root.textContent = "当前标签页未打开侧栏内容。请点击工具栏中的 BiliScript 图标。";
    return;
  }
  const isGeneral = general === "1" || (__BILISCRIPT_TARGET__ === "firefox" && !query.has("tabId"));
  const start = query.has("page-reader") && window.parent !== window
    ? startPageReader(Number(query.get("tabId")))
    : general === "chat" && window.parent !== window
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
