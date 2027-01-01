import { PAGE_COUNT_LIMIT, pageFromTab, type GeneralPage } from "./page-source.js";

export function button(text: string, className: string, click: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = text;
  el.addEventListener("click", click);
  return el;
}

function pageDialog<T>(
  root: HTMLElement,
  signal: AbortSignal,
  title: string,
  setup: (dialog: HTMLDialogElement, done: (value: T | null) => void) => void
): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "general-page-dialog";
    dialog.setAttribute("aria-label", title);
    const heading = document.createElement("h2");
    heading.className = "confirm-dialog-title";
    heading.textContent = title;
    dialog.append(heading);
    function done(value: T | null) {
      signal.removeEventListener("abort", cancel);
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    const cancel = () => done(null);
    signal.addEventListener("abort", cancel, { once: true });
    dialog.addEventListener("cancel", cancel);
    dialog.addEventListener("click", e => {
      const r = dialog.getBoundingClientRect();
      if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) cancel();
    });
    setup(dialog, done);
    root.append(dialog);
    dialog.showModal();
  });
}

export function choose(
  root: HTMLElement, signal: AbortSignal, title: string, message: string,
  choices: { label: string; run: () => string | Promise<string> }[],
  cancelLabel = "取消", option?: HTMLLabelElement
) {
  return pageDialog<string | Promise<string>>(root, signal, title, (dialog, done) => {
    const body = document.createElement("p");
    body.className = "confirm-dialog-message";
    body.textContent = message;
    const foot = document.createElement("footer");
    foot.className = "confirm-dialog-foot";
    foot.append(button(cancelLabel, "confirm-dialog-cancel", () => done(null)));
    for (const choice of choices) {
      const kind = choice === choices.at(-1) ? "confirm" : "cancel";
      foot.append(button(choice.label, "confirm-dialog-" + kind, () => done(choice.run())));
    }
    dialog.append(body);
    if (option) dialog.append(option);
    dialog.append(foot);
  });
}

export function automaticSharingOption(checked: boolean) {
  const label = document.createElement("label");
  label.className = "general-page-option";
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = checked;
  label.append(toggle, "新对话自动共享当前页");
  return { label, toggle };
}

interface Options {
  collections?: boolean;
  root: HTMLElement;
  signal: AbortSignal;
  chosen: GeneralPage[];
  query: string;
  automatic: boolean | undefined;
  setAutomatic: (active: boolean) => Promise<boolean>;
}

export async function pickPages({ root, signal, chosen, query, automatic, setAutomatic, collections }: Options) {
  const [tabs, current, filesAllowed] = await Promise.all([
    chrome.tabs.query({ windowType: "normal" }),
    chrome.windows.getCurrent(),
    chrome.extension.isAllowedFileSchemeAccess()
  ]);
  const selected = new Map(chosen.map(p => [p.tabId, p]));
  const files = new Map<number, string>();
  const choices = tabs.flatMap(tab => {
    const page = pageFromTab(tab);
    if (!page || tab.pendingUrl) return [];
    if (page.origin === "file:" && tab.url) files.set(page.tabId, tab.url);
    return [{ page, active: tab.windowId === current.id && tab.active }];
  }).sort((a, b) => Number(!!b.active) - Number(!!a.active));
  return pageDialog<{ pages: GeneralPage[]; files: Map<number, string> } | "folders" | "watchlater">(root, signal, "共享标签页", (dialog, done) => {
    if (collections) {
      const sources = document.createElement("div");
      sources.className = "chat-batch-sources";
      sources.append(button("B 站收藏夹", "", () => done("folders")), button("稍后再看", "", () => done("watchlater")));
      dialog.append(sources);
    }
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "搜索标题或网站";
    search.setAttribute("aria-label", search.placeholder);
    search.autofocus = true;
    search.value = query;
    const list = document.createElement("div");
    list.className = "general-page-list";
    const count = document.createElement("span");
    count.setAttribute("role", "status");
    const { label: options, toggle } = automaticSharingOption(automatic ?? false);
    toggle.addEventListener("change", async () => {
      toggle.disabled = true;
      toggle.checked = await setAutomatic(toggle.checked);
      toggle.disabled = false;
    });
    const empty = document.createElement("p");
    empty.className = "confirm-dialog-message";
    empty.textContent = "没有匹配的普通网页。";
    const rows = choices.map(({ page, active }) => {
      const local = page.origin === "file:";
      const row = document.createElement("label");
      row.className = "general-page-row";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = selected.has(page.tabId);
      check.disabled = local && !filesAllowed;
      const label = document.createElement("span");
      const title = document.createElement("span");
      title.textContent = page.title;
      title.title = page.title;
      const detail = document.createElement("small");
      const site = local ? (filesAllowed ? "本地文件" : "请在扩展权限中开启本地文件访问") : new URL(page.url).host;
      detail.textContent = (active ? "当前页 · " : "") + site;
      label.append(title, detail);
      row.append(check, label);
      check.addEventListener("change", () => {
        if (check.checked) selected.set(page.tabId, page);
        else selected.delete(page.tabId);
        update();
      });
      return { row, check, terms: (page.title + " " + site).toLowerCase(), local };
    });
    function update() {
      const filter = search.value.trim().toLowerCase();
      let any = false;
      for (const { row, check, terms, local } of rows) {
        row.hidden = !terms.includes(filter);
        if (!row.hidden) any = true;
        check.disabled = !check.checked && ((local && !filesAllowed) || selected.size >= PAGE_COUNT_LIMIT);
      }
      empty.hidden = any;
      count.textContent = selected.size + " / " + PAGE_COUNT_LIMIT;
    }
    list.append(...rows.map(({ row }) => row), empty);
    const foot = document.createElement("footer");
    foot.className = "confirm-dialog-foot";
    const commit = () => done({ pages: Array.from(selected.values()), files });
    foot.append(count, button("取消", "confirm-dialog-cancel", () => done(null)),
      button("完成", "confirm-dialog-confirm", commit));
    search.addEventListener("input", update);
    search.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const match = rows.find(r => !r.row.hidden && !r.check.disabled);
      if (!match) return;
      if (!match.check.checked) match.check.click();
      commit();
    });
    update();
    dialog.append(search, list);
    if (automatic !== undefined) dialog.append(options);
    dialog.append(foot);
  });
}
