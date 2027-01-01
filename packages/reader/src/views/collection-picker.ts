import type {
  CollectionFolderSummary, CollectionsQueryInput, CollectionsQueryResult, CollectionVideoItem
} from "@biliscript/core/bilibili/collections-api";
import { parseBvid } from "@biliscript/core/shared/brand";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { isTagElement } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { initCustomSelect, rebuildCustomSelectOptions, setCustomSelectValue } from "../ui/custom-select.js";

interface PickerOptions {
  root: HTMLElement;
  source: "folders" | "watchlater";
  query(input: CollectionsQueryInput, signal: AbortSignal): Promise<CollectionsQueryResult>;
  signal: AbortSignal;
}

const groups = [
  ["created_folder", "我创建的收藏夹"],
  ["collected_folder", "我订阅的收藏夹"],
  ["collected_season", "订阅合集"]
] as const;

function folderUrl(folder: CollectionFolderSummary) {
  const query = folder.kind === "collected_season"
    ? "season_id=" + folder.id
    : "fid=" + folder.id + "&ftype=" + (folder.kind === "created_folder" ? "create" : "collect");
  return "https://space.bilibili.com/favlist?" + query;
}

function fillFolders(select: HTMLSelectElement, folders: CollectionFolderSummary[]) {
  const doc = select.ownerDocument;
  const options = new Map<string, CollectionFolderSummary>();
  select.replaceChildren();
  for (const [kind, label] of groups) {
    for (const folder of folders) {
      const key = kind + ":" + folder.id;
      if (folder.kind !== kind || options.has(key)) continue;
      const option = doc.createElement("option");
      option.value = key;
      option.textContent = folder.title + " · " + folder.mediaCount;
      option.dataset.group = label;
      select.append(option);
      options.set(key, folder);
    }
  }
  const later = doc.createElement("option");
  later.value = "watchlater";
  later.textContent = "稍后再看";
  select.append(later);
  rebuildCustomSelectOptions(select);
  return options;
}

function card(item: CollectionVideoItem) {
  const title = escapeHtml(item.title);
  const id = parseBvid(item.bvid);
  const available = id && !item.invalid;
  const meta = [
    item.author, item.pageCount && item.pageCount > 1 ? item.pageCount + " P" : "",
    available ? formatClock(item.durationSec, { hours: "auto" }) : "已失效"
  ].filter(Boolean).join(" · ");
  return `<label class="chat-batch-check collection-video">
    <input type="checkbox" data-collection-video="${id ?? ""}" value="${id ?? ""}" ${available ? "" : "disabled"} />
    <span><span title="${title}">${title}</span><small>${escapeHtml(meta)}</small></span>
  </label>`;
}

function createPicker(root: HTMLElement) {
  const dialog = root.ownerDocument.createElement("dialog");
  dialog.className = "biliscript-collection-picker";
  dialog.setAttribute("aria-label", "选择 B 站视频");
  dialog.innerHTML = `
    <h2 class="confirm-dialog-title">选择 B 站视频</h2>
    <div class="collection-tools">
      <select class="chat-batch-input" aria-label="视频来源" data-collection-source>
        <option value="folders">收藏夹</option><option value="watchlater">稍后再看</option>
      </select>
      <select class="chat-batch-input" aria-label="排序" data-collection-order>
        <option value="mtime">最近收藏</option><option value="pubtime">最近投稿</option><option value="view">最多播放</option>
      </select>
    </div>
    <div class="collection-tools">
      <div class="biliscript-reading-search">
        ${renderUiIcon("search", { size: 16 })}
        <input class="biliscript-reading-search-input" type="text" role="searchbox" aria-label="搜索视频" placeholder="搜索当前片单" autocomplete="off" spellcheck="false" enterkeyhint="search" data-collection-search />
        <button type="button" class="biliscript-reading-search-clear" aria-label="清空搜索" data-collection-search-clear hidden>${renderUiIcon("close", { size: 14 })}</button>
      </div>
      <button type="button" class="chat-batch-btn-secondary" data-collection-submit>搜索</button>
    </div>
    <div class="collection-tools">
      <label class="chat-batch-check"><input type="checkbox" data-collection-all />全选当前页</label>
      <button type="button" class="chat-batch-btn-secondary" data-collection-invert>反选</button>
      <button type="button" class="chat-batch-btn-secondary" data-collection-match>选中全部匹配</button>
    </div>
    <div class="collection-scope" data-collection-scope></div>
    <div class="collection-status" role="status" data-collection-status></div>
    <button type="button" class="chat-batch-btn-secondary" data-collection-retry hidden>重试</button>
    <div class="collection-videos" data-collection-list></div>
    <div class="collection-tools collection-pages" data-collection-pages>
      <button type="button" class="chat-batch-btn-secondary" data-collection-prev>上一页</button>
      <span data-collection-page></span>
      <button type="button" class="chat-batch-btn-secondary" data-collection-next>下一页</button>
    </div>
    <footer class="confirm-dialog-foot">
      <span role="status" data-collection-count></span>
      <button type="button" class="chat-batch-btn-secondary" data-collection-clear>清空</button>
      <button type="button" class="confirm-dialog-cancel" data-collection-cancel>取消</button>
      <button type="button" class="confirm-dialog-confirm" data-collection-continue>下一步</button>
    </footer>`;
  const get = <T extends HTMLElement = HTMLElement>(name: string) => {
    const el = dialog.querySelector<T>("[data-collection-" + name + "]");
    if (!el) throw new Error("缺少片单控件 " + name);
    return el;
  };
  const button = (name: string) => get<HTMLButtonElement>(name);
  return {
    dialog, source: get<HTMLSelectElement>("source"), order: get<HTMLSelectElement>("order"),
    search: get<HTMLInputElement>("search"), searchClear: button("search-clear"), submit: button("submit"), all: get<HTMLInputElement>("all"),
    invert: button("invert"), match: button("match"), scope: get("scope"), status: get("status"),
    retry: button("retry"), list: get("list"), pages: get("pages"), prev: button("prev"), next: button("next"),
    page: get("page"), count: get("count"), clear: button("clear"), cancel: button("cancel"), proceed: button("continue")
  };
}

export function pickCollectionVideos(input: PickerOptions): Promise<string[] | null> {
  if (input.signal.aborted) return Promise.resolve(null);
  const ui = createPicker(input.root);
  const { dialog, source, search, order } = ui;
  const selected = new Map<string, number>();
  let folders = new Map<string, CollectionFolderSummary>();
  let current: CollectionsQueryResult | undefined;
  let account: number | undefined;
  let keyword = "";
  let request: AbortController | undefined;
  let anchor = -1;
  let rows: HTMLInputElement[] = [];

  function sync() {
    let visible = 0;
    for (const row of rows) {
      row.checked = selected.has(row.value);
      if (row.checked) visible++;
    }
    const busy = !!request;
    ui.all.checked = !!rows.length && visible === rows.length;
    ui.all.indeterminate = visible > 0 && visible < rows.length;
    ui.all.disabled = ui.invert.disabled = busy || !rows.length;
    ui.match.disabled = busy || !current || search.value.trim() !== keyword ||
      (!rows.length && !current.hasMore && current.page === 1);
    ui.prev.disabled = busy || !current || current.page === 1;
    ui.next.disabled = busy || !current?.hasMore;
    ui.pages.hidden = !current || (!current.hasMore && current.page === 1);
    ui.clear.hidden = !selected.size;
    ui.clear.disabled = busy;
    ui.proceed.disabled = busy || !selected.size;
    const duration = Array.from(selected.values()).reduce((a, b) => a + b, 0);
    ui.count.textContent = "已选 " + selected.size + " 个" + (duration ? " · " + formatClock(duration, { hours: "auto" }) : "");
  }

  function display(result?: CollectionsQueryResult) {
    current = result;
    anchor = -1;
    const items = result?.items ?? [];
    ui.list.innerHTML = items.map(card).join("");
    ui.list.scrollTop = 0;
    rows = Array.from(ui.list.querySelectorAll<HTMLInputElement>("input:enabled"));
    ui.page.textContent = result ? "第 " + result.page + " 页" : "";
    ui.scope.textContent = result?.scopeNotice ?? "";
    ui.match.textContent = result?.scopeNotice ? "选中范围内匹配" : "选中全部匹配";
    ui.status.textContent = !result || items.length ? "" : keyword ? "没有匹配的视频。" : "当前片单没有视频。";
  }

  function updateRows(inputs: HTMLInputElement[], mode: "invert" | boolean) {
    const durations = new Map(current?.items.map(item => [item.bvid, item.durationSec]));
    for (const row of inputs) {
      if (mode === "invert" ? !row.checked : mode) selected.set(row.value, durations.get(row.value) ?? 0);
      else selected.delete(row.value);
    }
    sync();
  }

  async function query(args: CollectionsQueryInput, signal: AbortSignal) {
    const result = await input.query(args, signal);
    signal.throwIfAborted();
    if (account && account !== result.account?.mid) {
      selected.clear();
      display();
      throw new Error("B 站账号已变更，请关闭后重新选择。");
    }
    account = result.account?.mid;
    return result;
  }

  function readPage(page: number, signal: AbortSignal) {
    const folder = folders.get(source.value);
    const sort = order.value;
    return query({
      ...(folder ? { source: "folder", folder: folderUrl(folder) } : { source: "watchlater" }),
      keyword, page, includeInvalid: true,
      order: sort === "pubtime" || sort === "view" ? sort : "mtime"
    }, signal);
  }

  async function selectMatches(signal: AbortSignal) {
    const matches = new Map<string, number>();
    let page = 1;
    let skipped = 0;
    while (true) {
      ui.status.textContent = "正在读取第 " + page + " 页…";
      const result = current?.page === page ? current : await readPage(page, signal);
      signal.throwIfAborted();
      for (const item of result.items) {
        const id = parseBvid(item.bvid);
        if (!id || item.invalid) skipped++;
        else matches.set(id, item.durationSec);
      }
      if (!result.hasMore) break;
      if (!result.items.length || !result.nextPage || result.nextPage <= page) throw new Error("分页信息不完整，请重试。");
      page = result.nextPage;
    }
    for (const [id, duration] of matches) selected.set(id, duration);
    ui.status.textContent = "已选中 " + matches.size + " 个匹配视频" + (skipped ? "，跳过 " + skipped + " 个失效条目。" : "。");
  }

  async function load(page: number | "matches") {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    ui.retry.hidden = true;
    ui.order.hidden = source.value === "watchlater";
    if (page !== "matches") display();
    ui.status.textContent = "正在读取片单…";
    ui.list.inert = true;
    dialog.setAttribute("aria-busy", "true");
    sync();
    try {
      if (page === "matches") {
        await selectMatches(signal);
        return;
      }
      if (source.value === "folders") {
        const result = await query({ source: "folders" }, signal);
        signal.throwIfAborted();
        if (!result.folders?.length) {
          ui.status.textContent = "暂无收藏夹，可切换到稍后再看。";
          return;
        }
        folders = fillFolders(source, result.folders);
      }
      const result = await readPage(page, signal);
      signal.throwIfAborted();
      display(result);
    } catch (error) {
      if (signal.aborted) return;
      ui.status.textContent = error instanceof Error ? error.message : "读取片单失败，请重试。";
      ui.retry.hidden = false;
      ui.retry.onclick = () => void load(page);
    } finally {
      if (!signal.aborted) {
        request = undefined;
        ui.list.inert = false;
        dialog.removeAttribute("aria-busy");
        sync();
      }
    }
  }

  source.value = input.source;
  initCustomSelect(source, "custom-select-wrapper", { searchable: true });
  initCustomSelect(order, "custom-select-wrapper collection-order");
  return new Promise(resolve => {
    const cancel = () => finish(null);
    function finish(value: string[] | null) {
      input.signal.removeEventListener("abort", cancel);
      request?.abort();
      dialog.onclose = null;
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    const searchNow = () => {
      keyword = search.value.trim();
      void load(1);
    };
    source.onchange = () => {
      selected.clear();
      setCustomSelectValue(order, "mtime");
      search.value = "";
      ui.searchClear.hidden = true;
      searchNow();
    };
    order.onchange = searchNow;
    ui.submit.onclick = searchNow;
    ui.searchClear.onclick = () => {
      search.value = "";
      ui.searchClear.hidden = true;
      if (keyword) searchNow();
      else sync();
      search.focus();
    };
    search.oninput = () => {
      ui.searchClear.hidden = !search.value;
      if (!search.value && keyword) searchNow();
      else sync();
    };
    search.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      searchNow();
    };
    ui.list.onclick = event => {
      if (request) return;
      const row = event.target;
      if (!isTagElement(row, "input") || row.disabled) return;
      const end = rows.indexOf(row);
      const start = event.shiftKey && anchor >= 0 ? anchor : end;
      updateRows(rows.slice(Math.min(start, end), Math.max(start, end) + 1), row.checked);
      anchor = end;
    };
    ui.all.onclick = () => updateRows(rows, ui.all.checked);
    ui.invert.onclick = () => updateRows(rows, "invert");
    ui.match.onclick = () => void load("matches");
    ui.clear.onclick = () => { selected.clear(); sync(); };
    ui.prev.onclick = () => void load((current?.page ?? 1) - 1);
    ui.next.onclick = () => { if (current?.nextPage) void load(current.nextPage); };
    ui.proceed.onclick = () => finish(Array.from(selected.keys()));
    ui.cancel.onclick = cancel;
    dialog.oncancel = cancel;
    dialog.onclose = cancel;
    dialog.onclick = event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) cancel();
    };
    input.signal.addEventListener("abort", cancel, { once: true });
    input.root.append(dialog);
    dialog.showModal();
    void load(1);
  });
}
