import { mountWorkspace } from "../workbench/workspace.js";

async function mount() {
  const tab = await chrome.tabs.getCurrent();
  if (!tab?.id || tab.incognito || window.top !== window) {
    document.body.textContent = "请在普通窗口中打开工作台。";
    return;
  }
  await mountWorkspace({ mode: "workbench", tabId: tab.id, followActiveTab: false });
}

void mount().catch(() => {
  document.body.textContent = "工作台未能启动。请刷新页面，若仍失败请重新加载扩展。";
});
