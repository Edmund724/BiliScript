import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { initTextSelect, rebuildCustomSelectOptions } from "@biliscript/reader/ui/custom-select";
import { renderUiIcon, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import { element, initializeControls } from "../../apps/extension/src/workbench/controls.js";

const markup = readFileSync("apps/extension/public/workbench.html", "utf8");

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  initializeControls();
});

afterEach(() => {
  document.body.replaceChildren();
});

it("工作台全部按钮和搜索框使用注册表的 18 像素图标", () => {
  const hosts = [...document.querySelectorAll<HTMLElement>("[data-icon]")];
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.map(host => host.firstElementChild?.outerHTML)).toEqual(
    hosts.map(host => renderUiIcon(host.dataset.icon as UiIconName, { size: 18 }))
  );
});

it("工作台资料范围重建后保留下拉箭头、键盘选择和可访问名称", () => {
  element("materials").hidden = false;
  const scope = element<HTMLSelectElement>("scope");
  initTextSelect(scope);
  scope.append(new Option("全部资料", "all"), new Option("收藏", "favorites"));
  rebuildCustomSelectOptions(scope);

  const trigger = document.querySelector<HTMLButtonElement>("#scope + .custom-select-trigger")!;
  expect(trigger.querySelector(".custom-select-arrow")?.innerHTML).toBe(renderUiIcon("chevronDown"));
  trigger.click();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(scope.value).toBe("favorites");
  expect(trigger.getAttribute("aria-label")).toBe("资料范围 收藏");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});
