import { afterEach, beforeEach, expect, it } from "vitest";
import { toConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { createHistorySearch } from "../../apps/extension/src/reader/chat/history-search.js";
import { buildGeneralSegmentCards } from "@biliscript/core/ai/general-stream";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { element, initializeControls } from "../../apps/extension/src/workbench/controls.js";
import { buildWorkspacePagesHtml } from "../../apps/extension/src/workbench/pages.js";
import { mountSidebar, renderRecent } from "../../apps/extension/src/workbench/sidebar.js";
import { WORKSPACE_HTML } from "../../apps/extension/src/workbench/workspace.js";

function renderWorkbench() {
  document.body.className = "workbench onboarding-page";
  delete document.body.dataset.sidebarCollapsed;
  delete document.body.dataset.sidebarResizing;
  document.body.style.removeProperty("--wb-sidebar-user-width");
  document.body.innerHTML = WORKSPACE_HTML;
  initializeControls();
}

beforeEach(() => {
  window.localStorage.clear();
  renderWorkbench();
});

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
  window.localStorage.clear();
});

it("折叠按钮切换图标、标签并持久化展开状态", () => {
  mountSidebar();
  const collapse = element<HTMLButtonElement>("collapse");
  expect(collapse.getAttribute("aria-expanded")).toBe("true");
  expect(collapse.getAttribute("aria-label")).toBe("收起侧栏");
  collapse.click();
  expect(document.body.dataset.sidebarCollapsed).toBe("1");
  expect(collapse.getAttribute("aria-expanded")).toBe("false");
  expect(collapse.getAttribute("aria-label")).toBe("展开侧栏");
  expect(collapse.firstElementChild?.outerHTML).toBe(renderUiIcon("panelLeftOpen", { size: 18 }));
  expect(window.localStorage.getItem("biliscript.workbench.sidebarCollapsed")).toBe("1");

  renderWorkbench();
  mountSidebar();
  const restored = element<HTMLButtonElement>("collapse");
  expect(document.body.dataset.sidebarCollapsed).toBe("1");
  expect(restored.getAttribute("aria-label")).toBe("展开侧栏");
  restored.click();
  expect(document.body.dataset.sidebarCollapsed).toBeUndefined();
  expect(window.localStorage.getItem("biliscript.workbench.sidebarCollapsed")).toBe("0");
});

it("工作台与内嵌文摘的资料和任务页共用抽屉按钮，不显示返回箭头", () => {
  for (const embedded of [false, true]) {
    document.body.innerHTML = buildWorkspacePagesHtml(embedded);
    expect(document.querySelector("[data-workspace-back]")).toBeNull();
    expect(document.querySelectorAll("[data-open-sidebar]")).toHaveLength(2);
  }
});

it("拖拽分隔条调整侧栏宽度并持久化，键盘调整受最小最大宽度约束", () => {
  mountSidebar();
  const resizer = element("sidebar-resizer");
  resizer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 300 }));
  expect(document.body.dataset.sidebarResizing).toBe("1");
  window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 340 }));
  expect(document.body.style.getPropertyValue("--wb-sidebar-user-width")).toBe("296px");
  expect(resizer.getAttribute("aria-valuenow")).toBe("296");
  window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));
  expect(document.body.dataset.sidebarResizing).toBeUndefined();
  expect(window.localStorage.getItem("biliscript.workbench.sidebarWidth")).toBe("296");

  resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(document.body.style.getPropertyValue("--wb-sidebar-user-width")).toBe("280px");
  for (let step = 0; step < 20; step++) {
    resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  }
  expect(document.body.style.getPropertyValue("--wb-sidebar-user-width")).toBe("420px");
  expect(resizer.getAttribute("aria-valuenow")).toBe("420");
  expect(window.localStorage.getItem("biliscript.workbench.sidebarWidth")).toBe("420");
});

it("最近按更新时间混排，区分同名同 ID 的话题和视频，切换、删除和新聊天后同步当前项", () => {
  const cards = buildGeneralSegmentCards([
    { role: "user", content: "操作系统", segmentId: "first", createdAt: 1000 },
    { role: "user", content: "操作系统", segmentId: "second", createdAt: 2000 }
  ]);
  const events: string[] = [];
  const video = toConversationSummaryItem({ id: "second", title: "操作系统", updatedAt: 1500, isVideoContext: true })!;
  const search = createHistorySearch(element("sidebar"), () => {}, () => {});
  const recent = search.select([video], cards, false);
  const actions = {
    select(id: string) { events.push("选择 " + id); },
    selectVideo(id: string) { events.push("视频 " + id); },
    remove(id: string) { events.push("删除 " + id); },
    removeVideo(id: string) { events.push("删除视频 " + id); }
  };
  renderRecent(recent, { segmentId: "second" }, actions);
  expect(element("recent-section").hidden).toBe(false);
  expect(element("recent").firstElementChild?.getAttribute("data-segment-id")).toBe("second");
  expect(element("recent").lastElementChild?.getAttribute("data-segment-id")).toBe("first");
  expect(element("recent").querySelectorAll("[aria-current]")).toHaveLength(1);
  expect(element("recent").querySelector("[aria-current]")?.parentElement?.dataset.segmentId).toBe("second");
  element("recent").querySelector<HTMLButtonElement>('[data-segment-id="first"] button')!.click();
  element("recent").querySelector<HTMLButtonElement>('[data-segment-id="second"] .remove-segment')!.click();
  element("recent").querySelector<HTMLButtonElement>('[data-conversation-id="second"]')!.click();
  element("recent").querySelector<HTMLButtonElement>('[data-id="second"] .remove-segment')!.click();
  expect(events).toEqual(["选择 first", "删除 second", "视频 second", "删除视频 second"]);
  renderRecent(recent, { conversationId: "second" }, actions);
  expect(element("recent").querySelectorAll("[aria-current]")).toHaveLength(1);
  expect(element("recent").querySelector("[aria-current]")?.getAttribute("data-conversation-id")).toBe("second");
  renderRecent(recent, { segmentId: null }, actions);
  expect(element("recent").querySelector("[aria-current]")).toBeNull();
  renderRecent(recent, null, actions);
  expect(element("recent").querySelector("[aria-current]")).toBeNull();
  renderRecent(search.select([], [], false), { segmentId: null }, actions);
  expect(element("recent-section").hidden).toBe(true);
  expect(element("recent").childElementCount).toBe(0);
});
