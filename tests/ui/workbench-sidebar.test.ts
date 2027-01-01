import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { element, initializeControls } from "../../apps/extension/src/workbench/controls.js";
import { mountSidebar } from "../../apps/extension/src/workbench/sidebar.js";

const markup = readFileSync("apps/extension/public/workbench.html", "utf8");
const bodyMarkup = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;

function renderWorkbench() {
  document.body.className = "workbench onboarding-page";
  delete document.body.dataset.sidebarCollapsed;
  delete document.body.dataset.sidebarResizing;
  document.body.style.removeProperty("--wb-sidebar-user-width");
  document.body.innerHTML = bodyMarkup;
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
