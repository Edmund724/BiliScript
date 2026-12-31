import { isRecord } from "@biliscript/core/shared/record";
import { createFavoriteSelection } from "../bilibili/favorite-selection.js";
import {
  isCollectionPage, OPEN_COLLECTION_ACTIONS, type CollectionAction, type CollectionIntent
} from "../shared/collection-actions.js";

const actions: [CollectionAction, string][] = [
  ["summary", "批量总结"],
  ["ask", "一起提问"],
  ["subtitles", "导出字幕"],
  ["notes", "导出笔记"]
];

function folderKey(): string {
  if (!isCollectionPage(location.href)) return "";
  const params = new URLSearchParams(location.search);
  return [location.pathname, params.get("ftype"), params.get("fid") ?? params.get("media_id"), params.get("season_id")].join("/");
}

function mount(root: Element, count: Element, tools: Element, folder: string) {
  const selections = createFavoriteSelection();
  const box = document.createElement("div");
  box.id = "biliscript-fav";
  const toggle = document.createElement("button");
  toggle.id = "biliscript-fav-toggle";
  toggle.type = "button";
  toggle.textContent = "文摘";
  toggle.setAttribute("aria-expanded", "false");
  const menu = document.createElement("div");
  menu.id = "biliscript-fav-menu";
  menu.hidden = true;
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", "文摘");
  toggle.setAttribute("aria-controls", menu.id);
  const status = document.createElement("div");
  status.id = "biliscript-fav-status";
  status.setAttribute("role", "status");
  box.append(toggle, menu, status);
  tools.append(box);
  const scope = new AbortController();
  const { signal } = scope;
  let pending = false;
  let error = "";

  function close() {
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
  }

  function sync() {
    if (!box.isConnected || !count.isConnected || folderKey() !== folder) {
      refresh();
      return null;
    }
    const bvids = selections(root, count);
    if (bvids?.length === 0) error = "";
    toggle.disabled = pending || !bvids?.length;
    if (toggle.disabled) close();
    const hint = bvids === null
      ? "未能识别全部已选视频，请退出批量操作后重新选择，或在文摘内选取。"
      : error;
    if (hint !== status.textContent) status.textContent = hint;
    return bvids;
  }

  async function submit(action: CollectionAction) {
    const bvids = sync();
    if (pending || !bvids?.length) return;
    const intent: CollectionIntent = { action, bvids };
    pending = true;
    error = "";
    close();
    toggle.disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({ type: OPEN_COLLECTION_ACTIONS, ...intent });
      if (!isRecord(reply) || reply.ok !== true) {
        error = isRecord(reply) && typeof reply.error === "string" ? reply.error : "无法打开文摘，请重试。";
      }
    } catch {
      error = "文摘连接已断开，请刷新收藏夹后重试。";
    } finally {
      pending = false;
      if (!signal.aborted) sync();
    }
  }

  const buttons = actions.map(([action, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.favAction = action;
    button.textContent = label;
    button.addEventListener("click", event => {
      if (event.isTrusted && !menu.hidden) void submit(action);
    });
    menu.append(button);
    return button;
  });
  toggle.addEventListener("click", event => {
    if (!event.isTrusted || pending) return;
    error = "";
    if (!sync()?.length || !menu.hidden) return close();
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    buttons[0]?.focus({ preventScroll: true });
  });
  box.addEventListener("keydown", event => {
    if (menu.hidden) return;
    if (event.key === "Escape") {
      close();
      toggle.focus({ preventScroll: true });
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const index = buttons.findIndex(button => button === event.target);
      const delta = event.key === "ArrowUp" ? -1 : 1;
      buttons[(index + delta + buttons.length) % buttons.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  const outside = (event: Event) => {
    if (!event.composedPath().includes(box)) close();
  };
  document.addEventListener("pointerdown", outside, { capture: true, signal });
  document.addEventListener("focusin", outside, { capture: true, signal });

  const observer = new MutationObserver(records => {
    if (records.some(record => !box.contains(record.target) && (
      record.type !== "attributes" || record.attributeName === "href" ||
      (record.target instanceof Element && record.target.classList.contains("bili-card-checkbox"))
    ))) sync();
  });
  observer.observe(root, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["class", "href"]
  });
  sync();
  return {
    box, count, folder,
    dispose() {
      scope.abort();
      observer.disconnect();
      box.remove();
    }
  };
}

let session: ReturnType<typeof mount> | undefined;

function dispose() {
  session?.dispose();
  session = undefined;
}

function refresh() {
  const folder = folderKey();
  if (!folder) return dispose();
  const count = document.querySelector(".fav-list-header-filter .selected");
  if (session && session.folder === folder && session.count === count && session.box.isConnected) return;
  dispose();
  const toolbar = count?.closest(".fav-list-header-filter");
  const tools = toolbar?.querySelector(".fav-list-header-filter__right");
  const root = toolbar?.closest(".fav-list-main");
  if (count && tools && root) {
    session = mount(root, count, tools, folder);
  }
}

function scheduleRefresh() {
  requestAnimationFrame(refresh);
}

const navigation = Reflect.get(window, "navigation");
if (navigation instanceof EventTarget) navigation.addEventListener("currententrychange", scheduleRefresh);
window.addEventListener("pageshow", refresh);
window.addEventListener("pagehide", dispose);
window.addEventListener("popstate", scheduleRefresh);
document.addEventListener("click", event => {
  if (event.target instanceof Element && event.target.closest(".favlist-info-batch")) scheduleRefresh();
}, true);
refresh();
