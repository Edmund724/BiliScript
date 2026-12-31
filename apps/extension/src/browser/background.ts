import { isBrowsable } from "@biliscript/core/shared/external-host";
import type { BrowserTaskMessage } from "../shared/messaging-protocol.js";
import { isRecord } from "@biliscript/core/shared/record";
import type { HostPermissionHandlers } from "../core/host-permission-handlers.js";
import type {
  BrowserAction, BrowserPageCommand, BrowserPageReply, BrowserSnapshot, BrowserTarget, BrowserTaskReply
} from "./protocol.js";
import { BrowserError, createTemporaryTabs, loadDocument, TAKEN, type TemporaryTab } from "./tabs-session.js";

const INVALID = "该网页不在本轮查阅范围内，请跳过。";
const CHANGED = "目标网页已切换或关闭，请重新选择后再试。";
const DENIED = "未获得网站访问权限，本轮已跳过该站。";
const STOPPED = "网页查阅任务已结束，请重新提问。";
const LIMIT = 3;

interface Page {
  page: string;
  tabId: number;
  windowId: number;
  url: string;
  temp?: TemporaryTab;
}

interface Task {
  id: string;
  pages: Map<string, Page>;
  links: Map<string, string>;
  denied: Set<string>;
  controller: AbortController;
  serial: number;
  sequence: number;
  busy: boolean;
}

function checkTask(task: Task, page?: Page) {
  if (task.controller.signal.aborted) throw new BrowserError(STOPPED);
  if (page?.temp?.controller.signal.aborted) throw new BrowserError(TAKEN);
}

function signalFor(task: Task, page?: Page) {
  const signal = task.controller.signal;
  return page?.temp ? AbortSignal.any([signal, page.temp.controller.signal]) : signal;
}

function getPage(task: Task, name: string) {
  const page = task.pages.get(name);
  if (!page) throw new BrowserError(INVALID);
  checkTask(task, page);
  return page;
}

async function bind(target: BrowserTarget): Promise<Page | undefined> {
  if (!/^(?:current|p\d+)$/.test(target.page) || !isBrowsable(target.url)) return;
  const tab = await chrome.tabs.get(target.tabId).catch(() => null);
  if (!tab?.url || tab.incognito || !tab.windowId || tab.pendingUrl || !isBrowsable(tab.url)) return;
  if (tab.url !== target.url) return;
  return { page: target.page, tabId: target.tabId, windowId: tab.windowId, url: tab.url };
}

async function verify(task: Task, page: Page) {
  const tab = await chrome.tabs.get(page.tabId).catch(() => null);
  checkTask(task, page);
  if (!tab || tab.incognito || tab.windowId !== page.windowId || tab.pendingUrl || tab.discarded ||
      tab.status === "loading" || tab.url !== page.url || !isBrowsable(tab.url)) throw new BrowserError(CHANGED);
  if (page.temp && (tab.active || tab.pinned || tab.mutedInfo?.muted === false)) throw new BrowserError(TAKEN);
}

function siteSearch(page: string, query: string) {
  if (page === "bilibili") return "https://search.bilibili.com/all?keyword=" + encodeURIComponent(query);
  if (page === "youtube") return "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);
  return null;
}

type PageOp<C = BrowserPageCommand> = C extends { op: "release" } ? never : Omit<C, "url" | "type" | "taskId" | "sequence">;

function send(page: Page, command: BrowserPageCommand) {
  return chrome.tabs.sendMessage(page.tabId, command, { frameId: 0 });
}

function release(task: Task, page: Page) {
  return send(page, { type: "browser-page", op: "release", taskId: task.id, url: page.url, sequence: task.sequence }).catch(() => {});
}

export function createBrowserTasks(permissions: Pick<HostPermissionHandlers, "requestOriginPermission">) {
  const tasks = new Map<string, Task>();
  const tabs = createTemporaryTabs();

  async function authorize(task: Task, url: string, page?: Page) {
    checkTask(task, page);
    if (!isBrowsable(url)) throw new BrowserError(INVALID);
    const origin = new URL(url).origin;
    if (task.denied.has(origin)) throw new BrowserError(DENIED);
    const result = await permissions.requestOriginPermission({ origins: [origin], browserTask: signalFor(task, page) });
    checkTask(task, page);
    if (!result.ok) {
      task.denied.add(origin);
      throw new BrowserError(DENIED);
    }
  }

  async function call(task: Task, page: Page, op: PageOp): Promise<Extract<BrowserPageReply, { ok: true }>> {
    await verify(task, page);
    if (task.denied.has(new URL(page.url).origin)) throw new BrowserError(DENIED);
    const inject = () => chrome.scripting.executeScript({
      target: { tabId: page.tabId, frameIds: [0] }, files: ["browser/page.js"]
    });
    if (page.temp) {
      await authorize(task, page.url, page);
      await verify(task, page);
    }
    try {
      await inject();
    } catch {
      if (page.temp) throw new BrowserError(DENIED);
      await authorize(task, page.url, page);
      await verify(task, page);
      await inject();
    }
    await verify(task, page);
    const reply = await send(page, { type: "browser-page", taskId: task.id, url: page.url, sequence: task.sequence, ...op });
    checkTask(task, page);
    if (!isRecord(reply)) throw new BrowserError(CHANGED);
    if (reply.ok === false && typeof reply.error === "string") throw new BrowserError(reply.error);
    if (reply.ok !== true || typeof reply.url !== "string" || !isBrowsable(reply.url) ||
        typeof reply.text !== "string" || typeof reply.title !== "string") throw new BrowserError(CHANGED);
    if (typeof reply.sequence === "number" && Number.isSafeInteger(reply.sequence)) task.sequence = Math.max(task.sequence, reply.sequence);
    if (reply.url !== page.url) {
      const navigated = op.op === "search" || (op.op === "interact" && op.action === "next");
      if (!page.temp || !navigated || new URL(reply.url).origin !== new URL(page.url).origin) throw new BrowserError(CHANGED);
      page.url = reply.url;
    }
    await verify(task, page);
    return {
      ok: true, title: reply.title, text: reply.text, url: page.url,
      ...(typeof reply.href === "string" ? { href: reply.href } : {}),
      ...(typeof reply.notice === "string" ? { notice: reply.notice } : {}),
      ...(isRecord(reply.approval) && typeof reply.approval.id === "string" && typeof reply.approval.summary === "string" &&
        typeof reply.approval.preview === "string" ? { approval: {
          id: reply.approval.id, summary: reply.approval.summary, preview: reply.approval.preview
        } } : {})
    };
  }

  async function load(task: Task, page: Page, url: string) {
    if (!page.temp) throw new BrowserError(INVALID);
    await authorize(task, url, page);
    const tab = await chrome.tabs.get(page.tabId);
    checkTask(task, page);
    const initialBlank = page.url === "about:blank" && tab.url === "" && tab.pendingUrl === page.url;
    if (tab.active || tab.pinned || tab.incognito || tab.windowId !== page.windowId ||
        tab.mutedInfo?.muted === false || (!initialBlank && (tab.pendingUrl || tab.url !== page.url))) {
      throw new BrowserError(CHANGED);
    }
    const loaded = await loadDocument(page.tabId, page.url, url, signalFor(task, page));
    checkTask(task, page);
    if (!loaded.url || !isBrowsable(loaded.url)) throw new BrowserError(INVALID);
    page.url = loaded.url;
    await verify(task, page);
  }

  async function open(task: Task, url: string, source?: Page) {
    await authorize(task, url, source);
    if (source) await verify(task, source);
    const existing = [...task.pages.values()].filter(p => p.temp && !p.temp.controller.signal.aborted);
    const oldest = existing.find(candidate => candidate !== source);
    if (existing.length >= LIMIT && oldest?.temp) await tabs.close(oldest.temp);
    const anchor = source ?? task.pages.get("current") ?? task.pages.values().next().value;
    const win = anchor ? await chrome.windows.get(anchor.windowId) : await chrome.windows.getCurrent();
    if (!win.id || win.incognito || win.type !== "normal") throw new BrowserError(INVALID);
    checkTask(task, source);
    const temp = await tabs.create(win.id, task.controller.signal);
    const page: Page = {
      tabId: temp.tabId, windowId: temp.windowId, temp, page: "t" + ++task.serial, url: "about:blank"
    };
    task.pages.set(page.page, page);
    temp.controller.signal.addEventListener("abort", () => { void release(task, page); }, { once: true });
    try {
      checkTask(task, source);
      await load(task, page, url);
      return page;
    } catch (error) {
      await tabs.close(temp);
      throw error;
    }
  }

  async function snapshot(task: Task, page: Page, op: PageOp = { op: "snapshot" }): Promise<BrowserSnapshot> {
    const reply = await call(task, page, op);
    if (op.op === "search" && reply.href) {
      if (new URL(reply.href).origin !== new URL(page.url).origin) throw new BrowserError(INVALID);
      await load(task, page, reply.href);
      return snapshot(task, page);
    }
    const { url, title, text, notice, approval } = reply;
    return { page: page.page, url, title, text, ...(notice ? { notice } : {}), ...(approval ? { approval } : {}) };
  }

  async function run(task: Task, action: BrowserAction) {
    if (action.op === "navigate") {
      const link = task.links.get(action.ref);
      if (link) return snapshot(task, await open(task, link));
      if (!/^e\d+$/.test(action.ref)) throw new BrowserError(INVALID);
      const source = getPage(task, action.page);
      const resolved = await call(task, source, { op: "resolve", ref: action.ref, action: "navigate" });
      if (resolved.notice) return { ...resolved, page: source.page };
      if (!resolved.href) throw new BrowserError(INVALID);
      return snapshot(task, await open(task, resolved.href, source));
    }
    if (action.op === "search") {
      const url = siteSearch(action.page, action.query);
      if (url) return snapshot(task, await open(task, url));
      const source = getPage(task, action.page);
      const copy = await open(task, source.url, source);
      if (new URL(copy.url).origin !== new URL(source.url).origin) throw new BrowserError(CHANGED);
      return snapshot(task, copy, { op: "search", query: action.query });
    }
    const page = getPage(task, action.page);
    if (action.op === "snapshot") return snapshot(task, page, { op: "snapshot", ...(action.find ? { find: action.find } : {}) });
    if (action.action === "next" && !page.temp) {
      const resolved = await call(task, page, { op: "resolve", ref: action.ref, action: "next" });
      if (resolved.notice) return { ...resolved, page: page.page };
      const copy = await open(task, page.url, page);
      if (copy.url !== page.url) throw new BrowserError(CHANGED);
      const result = await snapshot(task, copy);
      return { ...result, text: "为保留原页已打开后台副本。尚未翻页，请核对副本内容后用新编号翻页。\n" + result.text };
    }
    return snapshot(task, page, action);
  }

  return async function handle(message: BrowserTaskMessage): Promise<BrowserTaskReply> {
    const { taskId } = message;
    const task = tasks.get(taskId);
    try {
      if (message.op === "start") {
        if (task) throw new BrowserError("当前查阅任务已开始，请勿重复启动。");
        const session: Task = {
          id: taskId, pages: new Map(), links: new Map(), denied: new Set(),
          controller: new AbortController(), serial: 0, sequence: 0, busy: true
        };
        tasks.set(taskId, session);
        for (const link of message.links) {
          if (/^[uh]\d+$/.test(link.id) && isBrowsable(link.url)) session.links.set(link.id, link.url);
        }
        const pages = await Promise.all(message.targets.map(bind));
        checkTask(session);
        for (const page of pages) if (page) session.pages.set(page.page, page);
        session.busy = false;
        return { ok: true };
      }
      if (message.op === "stop") {
        if (!task) return { ok: true };
        tasks.delete(taskId);
        task.controller.abort();
        await Promise.allSettled([...task.pages.values()].map(page =>
          page.temp ? tabs.close(page.temp) : release(task, page)));
        return { ok: true };
      }
      if (!task) throw new BrowserError(STOPPED);
      if (message.op === "active") return { ok: true };
      if (task.busy) throw new BrowserError("网页操作尚未结束，请等待本次操作完成。");
      task.busy = true;
      try {
        if (message.op === "confirm") {
          return { ok: true, snapshot: await snapshot(task, getPage(task, message.page), { op: "confirm", id: message.id }) };
        }
        return { ok: true, snapshot: await run(task, message.action) };
      } finally {
        task.busy = false;
      }
    } catch (error) {
      return { ok: false, error: error instanceof BrowserError ? error.message : "网页无法查阅，请跳过此页。" };
    }
  };
}
