// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindHostYieldController } from "../../apps/extension/src/reader/host-yield.js";
import { createDisposableContext, type DisposableContext } from "../../apps/extension/src/shared/disposable-context.js";

let scope: DisposableContext;

beforeEach(() => {
  scope = createDisposableContext();
});

afterEach(() => {
  scope.dispose();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-biliscript-bili-wide-dock");
  vi.restoreAllMocks();
});

function mountBewly() {
  const host = document.createElement("div");
  host.id = "bewly";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<div class="top-bar-layer"><header class="top-bar"></header></div>';
  document.body.append(host);
  return { host, root, bar: root.querySelector("header")! };
}

async function currentYield() {
  await Promise.resolve();
  await Promise.resolve();
  return document.body.dataset.biliscriptHostYield;
}

it("v-show 和 hidden 隐藏的弹窗不让位，开启设置后让位，销毁后移除监听", async () => {
  const observe = vi.spyOn(MutationObserver.prototype, "observe");
  const { host, bar } = mountBewly();
  bar.innerHTML = '<div class="bew-popover" style="display:none"></div><div hidden class="pinned-panel"></div>';
  bindHostYieldController(scope);
  expect(await currentYield()).toBeUndefined();
  expect(observe.mock.calls.filter(([node, options]) =>
    options?.subtree && (node === document || node === document.body || node === document.documentElement)
  )).toHaveLength(0);
  host.classList.add("settings-open");
  expect(await currentYield()).toBe("topbar");
  scope.dispose();
  bar.innerHTML = '<div class="bew-popover"></div>';
  expect(await currentYield()).toBeUndefined();
});

it("重新检查能接管没有 #bewly 的轻 DOM 顶栏，替换后旧节点失效", async () => {
  const recheck = bindHostYieldController(scope);
  document.body.innerHTML = '<div class="top-bar-layer"><div class="logo activated"></div></div>';
  recheck();
  expect(await currentYield()).toBe("topbar");
  document.body.replaceChildren();
  recheck();
  expect(await currentYield()).toBeUndefined();
});

it.each([
  "right-side-item active", "avatar right-side-item hover", "logo activated"
])("影子树顶栏按钮 %s 和弹窗可独立维持让位", async (classes) => {
  const { bar } = mountBewly();
  bindHostYieldController(scope);
  bar.innerHTML = `<div class="${classes}"><div class="bew-popover" style="display:none"></div></div>`;
  expect(await currentYield()).toBe("topbar");
  const popup = bar.querySelector<HTMLElement>(".bew-popover")!;
  popup.style.display = "";
  expect(await currentYield()).toBe("topbar");
  bar.firstElementChild!.className = "";
  expect(await currentYield()).toBe("topbar");
  popup.style.display = "none";
  expect(await currentYield()).toBeUndefined();
});

it.each(['id="pinned-channels-panel"', 'class="pinned-panel"', 'class="notifications-drawer"', 'class="search-popover"'])(
  "延迟挂载的影子树内 %s 显示后让位，宿主移除时复原", async (attr) => {
    bindHostYieldController(scope);
    const { bar, host } = mountBewly();
    bar.innerHTML = `<div ${attr}></div>`;
    expect(await currentYield()).toBe("topbar");
    host.remove();
    expect(await currentYield()).toBeUndefined();
  }
);

it("顶栏同级抽屉挂载、隐藏、显示和移除时立即更新让位", async () => {
  const { root } = mountBewly();
  bindHostYieldController(scope);
  expect(await currentYield()).toBeUndefined();
  const drawer = document.createElement("div");
  drawer.className = "notifications-drawer";
  root.append(drawer);
  expect(await currentYield()).toBe("topbar");
  drawer.style.display = "none";
  expect(await currentYield()).toBeUndefined();
  drawer.style.display = "";
  expect(await currentYield()).toBe("topbar");
  drawer.remove();
  expect(await currentYield()).toBeUndefined();
});

it("深层顶栏延迟挂载后监听其同级对话框的开关", async () => {
  const { root } = mountBewly();
  root.innerHTML = "<main><section></section></main>";
  bindHostYieldController(scope);
  expect(await currentYield()).toBeUndefined();
  const parent = root.querySelector("section")!;
  parent.innerHTML = '<div class="top-bar-layer"><div class="logo activated"></div></div>';
  expect(await currentYield()).toBe("topbar");
  parent.querySelector(".logo")!.classList.remove("activated");
  expect(await currentYield()).toBeUndefined();
  const dialog = document.createElement("dialog");
  parent.append(dialog);
  expect(await currentYield()).toBeUndefined();
  dialog.open = true;
  expect(await currentYield()).toBe("topbar");
  dialog.open = false;
  expect(await currentYield()).toBeUndefined();
});

it.each(["search-dropdown", "search-suggestion"])("先挂影子根再挂顶栏，搜索焦点与 %s 分别触发让位", async (id) => {
  const { root } = mountBewly();
  root.replaceChildren();
  bindHostYieldController(scope);
  root.innerHTML = `<header class="top-bar"><div id="search-wrap"><input><div id="${id}" hidden></div></div></header>`;
  expect(await currentYield()).toBeUndefined();
  const input = root.querySelector("input")!;
  input.focus();
  expect(await currentYield()).toBe("topbar");
  input.blur();
  expect(await currentYield()).toBeUndefined();
  root.getElementById(id)!.hidden = false;
  expect(await currentYield()).toBe("topbar");
});

it("工具栏点击焦点不延长悬停让位，键盘焦点仍让位", async () => {
  document.body.innerHTML = '<div class="bpx-player-control-bottom-right"><button></button></div>';
  const button = document.querySelector("button")!;
  const tool = button.parentElement!;
  bindHostYieldController(scope);
  const focusVisible = vi.spyOn(button, "matches").mockReturnValue(false);
  tool.dispatchEvent(new Event("pointerenter"));
  button.focus();
  expect(await currentYield()).toBe("toolbar");
  tool.dispatchEvent(new Event("pointerleave"));
  expect(await currentYield()).toBeUndefined();
  button.blur();
  focusVisible.mockImplementation(selector => selector === ":focus-visible");
  button.focus();
  expect(await currentYield()).toBe("toolbar");
});

it("直接挂载在 body 的悬停工具栏移除时立即解除让位", async () => {
  const tool = document.createElement("div");
  tool.className = "video-toolbar-right";
  document.body.append(tool);
  bindHostYieldController(scope);
  tool.dispatchEvent(new Event("pointerenter"));
  expect(await currentYield()).toBe("toolbar");
  tool.remove();
  expect(await currentYield()).toBeUndefined();
});

it("悬停工具栏被移除后不再盖过顶栏焦点", async () => {
  document.body.innerHTML = '<header class="bili-header__bar"><input class="center-search__bar"></header><main><div class="video-toolbar-right"></div></main>';
  const tool = document.querySelector(".video-toolbar-right")!;
  bindHostYieldController(scope);
  tool.dispatchEvent(new Event("pointerenter"));
  expect(await currentYield()).toBe("toolbar");
  tool.remove();
  document.querySelector("input")!.focus();
  expect(await currentYield()).toBe("topbar");
});

it("延迟挂载的笔记内容与更多菜单能立即触发和解除让位", async () => {
  bindHostYieldController(scope);
  expect(await currentYield()).toBeUndefined();
  const panel = document.createElement("div");
  panel.className = "video-note-sidebar-panel";
  document.body.append(panel);
  expect(await currentYield()).toBeUndefined();
  panel.innerHTML = '<div class="video-note-sidebar-content"></div>';
  expect(await currentYield()).toBe("note");
  panel.firstElementChild!.setAttribute("hidden", "");
  expect(await currentYield()).toBeUndefined();
  document.body.insertAdjacentHTML("beforeend", '<div class="video-tool-more-popover" aria-hidden="false"></div>');
  expect(await currentYield()).toBe("toolbar");
  document.body.lastElementChild!.remove();
  expect(await currentYield()).toBeUndefined();
  document.body.insertAdjacentHTML("beforeend", '<div class="note-pc"></div>');
  expect(await currentYield()).toBe("note");
  document.body.lastElementChild!.remove();
  expect(await currentYield()).toBeUndefined();
});

it("原生顶栏悬停与焦点、工具栏及笔记按优先级切换，宽屏跳过工具栏", async () => {
  document.body.innerHTML = `
    <header class="bili-header__bar"><button class="v-popover-wrap"></button><input class="center-search__bar"></header>
    <button class="video-toolbar-right"></button><div class="video-tool-more-popover" aria-hidden="true"></div>
    <div class="video-note-sidebar-panel"><div class="video-note-sidebar-content" hidden></div></div>
    <div class="note-pc" style="display:none"></div>`;
  bindHostYieldController(scope);
  const popover = document.querySelector("button")!;
  const toolbar = document.querySelector<HTMLElement>(".video-toolbar-right")!;
  const note = document.querySelector<HTMLElement>(".video-note-sidebar-content")!;
  popover.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(await currentYield()).toBe("topbar");
  popover.dispatchEvent(new Event("pointerout", { bubbles: true }));
  expect(await currentYield()).toBeUndefined();
  document.querySelector("input")!.focus();
  expect(await currentYield()).toBe("topbar");
  toolbar.dispatchEvent(new Event("pointerenter"));
  expect(await currentYield()).toBe("toolbar");
  note.hidden = false;
  expect(await currentYield()).toBe("note");
  note.hidden = true;
  toolbar.dispatchEvent(new Event("pointerleave"));
  expect(await currentYield()).toBe("topbar");
  toolbar.focus();
  expect(await currentYield()).toBe("toolbar");
  toolbar.blur();
  expect(await currentYield()).toBeUndefined();
  document.querySelector(".video-tool-more-popover")!.setAttribute("aria-hidden", "false");
  expect(await currentYield()).toBe("toolbar");
  document.documentElement.dataset.biliscriptBiliWideDock = "1";
  expect(await currentYield()).toBeUndefined();
  document.querySelector<HTMLElement>(".note-pc")!.style.display = "";
  expect(await currentYield()).toBe("note");
});

it("灯箱 .pswp--open 按优先级让位，隐藏与移除后恢复", async () => {
  bindHostYieldController(scope);
  expect(await currentYield()).toBeUndefined();
  const pswp = document.createElement("div");
  pswp.className = "pswp";
  document.body.append(pswp);
  expect(await currentYield()).toBeUndefined();
  pswp.classList.add("pswp--open");
  expect(await currentYield()).toBe("lightbox");
  pswp.classList.remove("pswp--open");
  expect(await currentYield()).toBeUndefined();
  pswp.classList.add("pswp--open");
  expect(await currentYield()).toBe("lightbox");
  pswp.remove();
  expect(await currentYield()).toBeUndefined();
});

it("BewlyCat 顶栏切换 .hide 时保持高度稳定不重复回调，彻底隐藏或移除时归零", async () => {
  const { bar } = mountBewly();
  Object.defineProperty(bar, "offsetHeight", { value: 64, configurable: true });
  const onHeight = vi.fn();
  bindHostYieldController(scope, onHeight);
  expect(onHeight).toHaveBeenCalledTimes(1);
  expect(onHeight).toHaveBeenLastCalledWith(64);
  bar.classList.add("hide");
  await currentYield();
  bar.classList.remove("hide");
  await currentYield();
  expect(onHeight).toHaveBeenCalledTimes(1);
  bar.style.display = "none";
  await currentYield();
  expect(onHeight).toHaveBeenLastCalledWith(0);
  bar.style.display = "";
  await currentYield();
  expect(onHeight).toHaveBeenLastCalledWith(64);
});

it("扩展样式表不在宿主 html 或 body 根元素挂载 :has()，避免放大全页样式失效", () => {
  for (const rel of [
    "packages/reader/src/styles/reader-gate.css",
    "packages/reader/src/styles/reader.css",
    "apps/extension/src/entry/styles/player-ai.css"
  ]) {
    const css = readFileSync(resolve(process.cwd(), rel), "utf8");
    const rootHas = css.match(/(?:html|body)[^,{;]*:has\([^)]*\)/g) ?? [];
    expect(rootHas, rel).toEqual([]);
  }
});
