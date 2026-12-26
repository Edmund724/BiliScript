import { isRecord } from "@biliscript/core/shared/record";
import { withoutUrls } from "../general/page-source.js";
import { checkPage, findOnPage, findSearch, hit, identify, PageError, snapshot, type Target } from "./page-dom.js";
import { prepareWrite } from "./page-write.js";
import { parseInteraction, type BrowserInteraction, type BrowserPageCommand, type BrowserPageReply } from "./protocol.js";

function isPageCommand(value: unknown): value is BrowserPageCommand {
  if (!isRecord(value) || value.type !== "browser-page" || typeof value.taskId !== "string" ||
      !value.taskId || typeof value.url !== "string" || !Number.isSafeInteger(value.sequence)) return false;
  switch (value.op) {
    case "release":
      return true;
    case "snapshot":
      return value.find === undefined || (typeof value.find === "string" && !!value.find.trim() && value.find.length <= 100);
    case "confirm":
      return typeof value.id === "string";
    case "resolve":
      return typeof value.ref === "string" && (value.action === "navigate" || value.action === "next");
    case "search":
      return typeof value.query === "string" && !!value.query.trim();
    case "interact":
      return !!parseInteraction(value);
    default:
      return false;
  }
}

function success(text: string, href?: string): Extract<BrowserPageReply, { ok: true }> {
  const title = withoutUrls(document.title).replace(/\s+/g, " ").slice(0, 180);
  return { ok: true, text, title, url: location.href, ...(href ? { href } : {}) };
}

function sameTarget(target: Target, current: Target) {
  return current.action === target.action && current.label === target.label &&
    current.href === target.href && current.form === target.form && current.checked === target.checked;
}

function rowFor(element: HTMLElement) {
  return element.closest("li,tr,article,[role=row],[role=listitem]") || element;
}

class PageTask {
  sequence = 0;
  private readonly refs = new Map<string, Target & { row: Element }>();
  private readonly changes = new MutationObserver(records => {
    for (const [ref, target] of this.refs) {
      if (records.some(record => target.row.contains(record.target))) this.refs.delete(ref);
    }
  });
  private pending: ReturnType<typeof prepareWrite> | undefined;

  clear() {
    this.changes.disconnect();
    this.refs.clear();
    this.pending = undefined;
  }

  read(find?: string, notice?: string): BrowserPageReply {
    const previous = new Map(Array.from(this.refs, ([ref, target]) => [target.element, { ref, target }]));
    this.clear();
    const register = (target: Target) => {
      const old = previous.get(target.element);
      const row = rowFor(target.element);
      const ref = old && row === old.target.row && sameTarget(old.target, target) ? old.ref : "e" + ++this.sequence;
      this.refs.set(ref, { ...target, row });
      this.changes.observe(row, { subtree: true, childList: true, characterData: true,
        attributeFilter: ["id", "href", "aria-label", "aria-expanded", "aria-pressed", "aria-selected", "aria-checked",
          "type", "name", "form", "value", "onclick"] });
      return ref;
    };
    const text = snapshot(register, find);
    if (find) {
      for (const [element, { ref, target }] of previous) {
        if (this.refs.has(ref) || !hit(element)) continue;
        const current = identify(element);
        if (current && sameTarget(target, current) && rowFor(element) === target.row) register(current);
      }
    }
    if (!text && !notice) throw new PageError("当前视口没有可读取的网页内容，请手动查看页面。");
    return { ...success(text), sequence: this.sequence, ...(notice ? { notice } : {}) };
  }

  resolve(ref: string, action: Target["action"]) {
    const target = this.refs.get(ref);
    const current = target && rowFor(target.element) === target.row && identify(target.element);
    const alias = action === "click" && current && (current.action === "more" || current.action === "expand");
    if (!target || !current || (!alias && current.action !== action) || !sameTarget(target, current) || !hit(target.element)) {
      throw new PageError("网页元素已变化、被遮挡或与操作不匹配。请使用最新编号。");
    }
    return target;
  }

  async interact(command: BrowserInteraction | { id: string }) {
    const pending = this.pending;
    this.pending = undefined;
    if ("id" in command) {
      if (!pending || pending.approval.id !== command.id) throw new PageError("本次确认已失效，请重新核对网页。");
      await settle(pending.perform);
      return;
    }
    if (command.action === "fill" || (command.action === "click" && this.resolve(command.ref, "click").action === "click")) {
      const write = command.action === "fill" ? command : { action: "click" as const, ref: command.ref };
      this.pending = prepareWrite(write, (ref, action) => this.resolve(ref, action));
      return this.pending.approval;
    }
    if (!("ref" in command)) {
      await settle(() => {
        const before = scrollY;
        if (command.action === "scroll_top" || command.action === "scroll_bottom") {
          window.scrollTo({ top: command.action === "scroll_top" ? 0 : document.documentElement.scrollHeight, behavior: "instant" });
        } else {
          const direction = command.action === "scroll_down" ? 1 : -1;
          window.scrollBy({ top: direction * innerHeight * 0.85, behavior: "instant" });
        }
        if (scrollY === before) throw new PageError("网页已到边界或无法滚动，请使用当前可见元素。");
      });
      return;
    }
    const { element, action } = this.resolve(command.ref, command.action);
    await settle(() => {
      if (element.tagName === "SUMMARY" && element.parentElement instanceof HTMLDetailsElement) {
        element.parentElement.open = true;
      } else element.click();
    }, action === "more" ? element : undefined);
    return;
  }
}

function settle(act: () => void, loading?: HTMLElement) {
  return new Promise<void>((resolve, reject) => {
    const before = scrollY;
    const observer = new MutationObserver(quiet);
    const deadline = window.setTimeout(finish, loading ? 5000 : 1500);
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
      if (loading?.isConnected && loading.matches(":disabled,[aria-disabled=true],[aria-busy=true]")) {
        timer = undefined;
        return;
      }
      timer = window.setTimeout(finish, 250);
    }
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    try {
      act();
      if (before !== scrollY || !loading) quiet();
    } catch (error) {
      observer.disconnect();
      clearTimeout(deadline);
      reject(error);
    }
  });
}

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
  task.sequence = Math.max(task.sequence, command.sequence);
  switch (command.op) {
    case "snapshot":
      if (command.find) findOnPage(command.find);
      return task.read(command.find);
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
    case "confirm": {
      const approval = await task.interact(command);
      if (approval) return { ...success(""), approval };
      break;
    }
    default:
      return command satisfies never;
  }
  if (tasks.get(taskId) !== task) throw new PageError("浏览任务已停止，请重新发起任务。");
  const canNavigate = command.op === "search" || (command.op === "interact" && command.action === "next");
  checkPage(canNavigate && location.origin === new URL(url).origin ? location.href : url);
  return task.read();
}

function receive(message: unknown, sender: chrome.runtime.MessageSender, reply: chrome.runtime.SendMessageCallback) {
  if (!sender.id || sender.id !== chrome.runtime.id || sender.tab || !isPageCommand(message)) return;
  void run(message).then(reply, (error: unknown) => {
    const task = tasks.get(message.taskId);
    if (task && error instanceof PageError && (message.op === "resolve" || message.op === "interact" || message.op === "confirm")) {
      try {
        checkPage(message.url);
        reply(task.read(undefined, error.message));
        return;
      } catch {
      }
    }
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
