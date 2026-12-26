import { isRecord } from "@biliscript/core/shared/record";
import { withoutUrls } from "../general/page-source.js";
import { checkPage, findSearch, hit, identify, PageError, snapshot, type Target } from "./page-dom.js";
import type { BrowserPageCommand, BrowserPageReply } from "./protocol.js";

function isPageCommand(value: unknown): value is BrowserPageCommand {
  if (!isRecord(value) || value.type !== "browser-page" || typeof value.taskId !== "string" ||
      !value.taskId || typeof value.url !== "string") return false;
  switch (value.op) {
    case "release":
    case "snapshot":
      return true;
    case "resolve":
      return typeof value.ref === "string" && (value.action === "navigate" || value.action === "next");
    case "search":
      return typeof value.query === "string" && !!value.query.trim();
    case "interact":
      return value.action === "scroll_up" || value.action === "scroll_down" ||
        (typeof value.ref === "string" && (value.action === "expand" || value.action === "more" || value.action === "next"));
    default:
      return false;
  }
}

function success(text: string, href?: string): BrowserPageReply {
  const title = withoutUrls(document.title).replace(/\s+/g, " ").slice(0, 180);
  return { ok: true, text, title, url: location.href, ...(href ? { href } : {}) };
}

class PageTask {
  private readonly refs = new Map<string, Target & { row: Element }>();
  private readonly changes = new MutationObserver(records => {
    for (const [ref, target] of this.refs) {
      if (records.some(record => target.row.contains(record.target))) this.refs.delete(ref);
    }
  });

  clear() {
    this.changes.disconnect();
    this.refs.clear();
  }

  read() {
    this.clear();
    const text = snapshot(target => {
      const ref = "e" + ++sequence;
      const row = target.element.closest("li,tr,article,[role=row],[role=listitem]") || target.element;
      this.refs.set(ref, { ...target, row });
      this.changes.observe(row, { subtree: true, childList: true, characterData: true, attributeFilter: ["href", "aria-label", "aria-expanded"] });
      return ref;
    });
    if (!text) throw new PageError("当前视口没有可读取的网页内容，请手动查看页面。");
    return success(text);
  }

  resolve(ref: string, action: Target["action"]) {
    const target = this.refs.get(ref);
    const current = target && target.row.contains(target.element) && identify(target.element);
    if (!target || !current || current.action !== action || current.action !== target.action ||
        current.label !== target.label || current.href !== target.href || !hit(target.element)) {
      throw new PageError("网页元素已变化、被遮挡或与操作不匹配，请重新读取页面。");
    }
    return target;
  }

  interact(command: Extract<BrowserPageCommand, { op: "interact" }>) {
    if (command.action === "scroll_down" || command.action === "scroll_up") {
      this.clear();
      const direction = command.action === "scroll_down" ? 1 : -1;
      const before = scrollY;
      window.scrollBy({ top: direction * innerHeight * 0.85, behavior: "instant" });
      if (scrollY === before) throw new PageError("网页已到边界或无法滚动，请重新读取页面。");
      return;
    }
    if (!command.ref) throw new PageError("请先读取网页并指定操作元素。");
    const { element } = this.resolve(command.ref, command.action);
    this.clear();
    if (element.tagName === "SUMMARY" && element.parentElement instanceof HTMLDetailsElement) {
      element.parentElement.open = true;
      return;
    }
    element.click();
  }
}

function settle(act: () => void) {
  return new Promise<void>((resolve, reject) => {
    const before = scrollY;
    const observer = new MutationObserver(quiet);
    const deadline = window.setTimeout(finish, 1500);
    let timer: number | undefined;
    function finish() {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(deadline);
      if (timer === undefined) reject(new PageError("未观察到网页更新，请重新读取确认结果，避免重复操作。"));
      else resolve();
    }
    function quiet() {
      clearTimeout(timer);
      timer = window.setTimeout(finish, 250);
    }
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    try {
      act();
      if (before !== scrollY) quiet();
    } catch (error) {
      observer.disconnect();
      clearTimeout(deadline);
      reject(error);
    }
  });
}

let sequence = Math.floor(Math.random() * 1_000_000_000);
const tasks = new Map<string, PageTask>();

async function run(command: BrowserPageCommand): Promise<BrowserPageReply> {
  const { taskId, url } = command;
  let task = tasks.get(taskId);
  if (command.op === "release") {
    task?.clear();
    tasks.delete(taskId);
    return { ok: true, text: "", title: "", url };
  }
  checkPage(url);
  if (!task) {
    if (command.op !== "snapshot" && command.op !== "search") throw new PageError("当前网页没有可用快照，请重新读取。");
    task = new PageTask();
    tasks.set(taskId, task);
  }
  switch (command.op) {
    case "snapshot":
      return task.read();
    case "resolve":
      return success("", task.resolve(command.ref, command.action).href);
    case "search": {
      const search = findSearch();
      if (!search) throw new PageError("当前网页没有可用的站内搜索框，请手动搜索。");
      task.clear();
      if (search.url) {
        search.url.searchParams.set(search.input.name, command.query);
        return success("", search.url.href);
      }
      await settle(() => {
        search.input.value = command.query;
        search.input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      break;
    }
    case "interact":
      await settle(() => task.interact(command));
      break;
    default:
      return command satisfies never;
  }
  if (tasks.get(taskId) !== task) throw new PageError("浏览任务已停止，请重新发起任务。");
  const canNavigate = command.op === "search" || command.action === "next";
  checkPage(canNavigate && location.origin === new URL(url).origin ? location.href : url);
  return task.read();
}

function receive(message: unknown, sender: chrome.runtime.MessageSender, reply: chrome.runtime.SendMessageCallback) {
  if (!sender.id || sender.id !== chrome.runtime.id || sender.tab || !isPageCommand(message)) return;
  void run(message).then(reply, (error: unknown) => {
    reply({ ok: false, error: error instanceof PageError ? error.message : "网页操作失败，请重新读取页面。" });
  });
  if (message.op === "release" && !tasks.size) {
    chrome.runtime.onMessage.removeListener(receive);
    Reflect.deleteProperty(globalThis, "__biliscriptBrowserPage");
  }
  return true;
}

if (window.top === window && !("__biliscriptBrowserPage" in globalThis)) {
  Object.defineProperty(globalThis, "__biliscriptBrowserPage", { value: true, configurable: true });
  chrome.runtime.onMessage.addListener(receive);
}
