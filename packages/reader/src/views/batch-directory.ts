import type { BackgroundBatchPart, BatchDirectoryHost } from "@biliscript/core/ai/batch-summary";
import type { BiliDirectorySource } from "@biliscript/core/bilibili/part-directory";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { isTagElement } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";

type BatchVideo = NonNullable<ReturnType<BatchDirectoryHost["getBatchVideo"]>>;

function seriesSource(input: string, author?: string): BiliDirectorySource | null {
  const text = input.trim();
  if (author && /^[1-9]\d*$/.test(author) && /^[1-9]\d*$/.test(text)) {
    return { kind: "series", mid: author, seriesId: text };
  }
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.host === "space.bilibili.com") {
    const list = /^\/([1-9]\d*)\/lists\/([1-9]\d*)\/?$/.exec(url.pathname);
    if (list?.[1] && list[2] && url.searchParams.get("type") === "series") {
      return { kind: "series", mid: list[1], seriesId: list[2] };
    }
  }
  const mid = url.host === "space.bilibili.com"
    ? /^\/([1-9]\d*)\/channel\/seriesdetail\/?$/.exec(url.pathname)?.[1]
    : url.host === "www.bilibili.com" && !url.searchParams.has("season_id")
      ? /^\/list\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1]
      : undefined;
  const seriesId = url.searchParams.get("sid");
  return mid && seriesId && /^[1-9]\d*$/.test(seriesId) ? { kind: "series", mid, seriesId } : null;
}

export function createBatchDirectory(
  root: HTMLElement,
  host: BatchDirectoryHost,
  video: BatchVideo,
  changed: () => void,
  pickCollection?: (source: "folders" | "watchlater") => void
) {
  const episode = decodeBiliEpisodeStorageKey(video.bvid);
  const course = episode?.kind === "cheese" ? episode : null;
  const unit = course ? "课" : "集";
  const sources = course ? "" : `
    <div class="chat-batch-sources" role="group" aria-label="视频目录">
      <button type="button" data-batch-source="video">分 P</button>
      <button type="button" data-batch-source="season">合集</button>
      <button type="button" data-batch-source="series">系列</button>
      ${pickCollection ? `<button type="button" data-batch-source="folders">收藏夹</button>
      <button type="button" data-batch-source="watchlater">稍后再看</button>` : ""}
    </div>
    <div class="chat-batch-series" hidden>
      <input class="chat-batch-input" data-batch-series aria-label="系列链接或编号" placeholder="${video.mid ? "系列链接或当前 UP 主的系列编号" : "粘贴 B 站空间的系列链接"}" autocomplete="off" />
      <button class="chat-batch-btn-secondary" type="button" data-batch-read>读取</button>
    </div>
  `;
  root.innerHTML = `
    ${sources}
    <div class="chat-batch-picker" hidden>
      <div class="biliscript-reading-search">
        ${renderUiIcon("search", { size: 16 })}
        <input type="text" role="searchbox" class="biliscript-reading-search-input" data-batch-search aria-label="搜索标题" placeholder="搜索标题" autocomplete="off" spellcheck="false" enterkeyhint="search" />
        <button type="button" class="biliscript-reading-search-clear" data-batch-search-clear aria-label="清空搜索" hidden>${renderUiIcon("close", { size: 14 })}</button>
      </div>
      <div class="chat-batch-select">
        <label class="chat-batch-check"><input type="checkbox" data-batch-all /><span>全选</span></label>
        <button class="chat-batch-btn-secondary" type="button" data-batch-invert>反选</button>
        <button class="chat-batch-btn-secondary" type="button" data-batch-from>从当前${unit}开始</button>
      </div>
      <div class="chat-batch-parts"></div>
      <div class="chat-batch-label" data-batch-count role="status"></div>
    </div>
    <div class="chat-batch-label" data-batch-message role="status"></div>
  `;
  const scope = new AbortController();
  const { signal } = scope;
  const find = <T extends HTMLElement>(selector: string) => {
    const el = root.querySelector<T>(selector);
    if (!el) throw new Error(`未找到选集控件 ${selector}`);
    return el;
  };
  const group = root.querySelector<HTMLElement>(".chat-batch-series");
  const series = root.querySelector<HTMLInputElement>("[data-batch-series]");
  const search = find<HTMLInputElement>("[data-batch-search]");
  const searchClear = find<HTMLButtonElement>("[data-batch-search-clear]");
  const all = find<HTMLInputElement>("[data-batch-all]");
  const from = find<HTMLButtonElement>("[data-batch-from]");
  const invert = find<HTMLButtonElement>("[data-batch-invert]");
  const picker = find(".chat-batch-picker");
  const list = find(".chat-batch-parts");
  const count = find("[data-batch-count]");
  const status = find("[data-batch-message]");
  let request: AbortController | undefined;
  let current = -1;
  let anchor = -1;
  let parts: BackgroundBatchPart[] = [];
  let inputs: HTMLInputElement[] = [];

  function selected() {
    return parts.filter((_, index) => inputs[index]?.checked);
  }

  function visible(input: HTMLInputElement) {
    return !input.disabled && !input.parentElement?.hidden;
  }

  function sync() {
    const shown = inputs.filter(visible);
    const checked = shown.filter(input => input.checked).length;
    all.disabled = invert.disabled = !shown.length;
    all.checked = checked > 0 && checked === shown.length;
    all.indeterminate = checked > 0 && checked < shown.length;
    const chosen = selected();
    const time = chosen.reduce((sum, part) => sum + part.duration, 0);
    const progress = `已选 ${chosen.length}/${parts.length} ${unit} · ${formatClock(time, { hours: "auto" })}`;
    count.textContent = search.value.trim()
      ? `匹配 ${inputs.filter(input => !input.parentElement?.hidden).length} ${unit} · ${progress}`
      : progress;
    changed();
  }

  function selectRange(start: number, end: number, checked: boolean) {
    inputs.slice(Math.min(start, end), Math.max(start, end) + 1).filter(visible).forEach(input => {
      input.checked = checked;
    });
    sync();
  }

  function clear() {
    request?.abort();
    search.value = "";
    searchClear.hidden = true;
    parts = [];
    inputs = [];
    current = anchor = -1;
    picker.hidden = true;
    list.replaceChildren();
    status.textContent = "";
    changed();
  }

  async function load(kind: BiliDirectorySource["kind"]) {
    clear();
    root.querySelectorAll<HTMLButtonElement>("[data-batch-source]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.batchSource === kind));
    });
    if (group) group.hidden = kind !== "series";
    const source = kind === "cheese"
      ? course && { kind, epId: course.epId }
      : kind === "series" ? seriesSource(series?.value ?? "", video.mid) : { kind, bvid: video.bvid };
    if (!source) {
      if (series?.value.trim()) status.textContent = "无法识别系列，请复制 B 站空间的系列链接。";
      series?.focus();
      return;
    }
    request = new AbortController();
    const loadSignal = request.signal;
    status.textContent = "正在读取目录…";
    try {
      const entries = await host.loadDirectory(source, loadSignal);
      if (loadSignal.aborted) return;
      if (!entries.length) {
        status.textContent = "目录中没有视频，请选择其他目录。";
        return;
      }
      parts = entries;
      current = parts.findIndex(p => p.bvid === video.bvid &&
        (course !== null || (video.cid ? p.cid === video.cid : p.pageIndex === video.pageIndex)));
      list.innerHTML = parts.map((part, index) => {
        const title = escapeHtml(part.title || part.bvid);
        const label = course ? `第 ${part.index} 课`
          : kind === "video" ? `P${part.pageIndex}` : `${part.index}${part.pageIndex > 1 ? " · P" + part.pageIndex : ""}`;
        const marker = part.blocked ? "受限" : part.existingSummaryId ? "已总结" : "";
        return `<label class="chat-batch-check chat-batch-part"${index === current ? ' aria-current="true"' : ""} title="${title}">
          <input type="checkbox" data-batch-part="${index}" ${part.blocked ? "disabled" : index === current ? "checked" : ""} />
          <span>${label}</span>
          <span class="chat-batch-part-title">${title}</span>
          ${marker ? `<span>${marker}</span>` : ""}
          <span>${formatClock(part.duration, { hours: "auto" })}</span>
        </label>`;
      }).join("");
      inputs = Array.from(list.querySelectorAll<HTMLInputElement>("input"));
      from.hidden = current < 0;
      picker.hidden = false;
      status.textContent = "";
      sync();
      const row = inputs[current]?.parentElement;
      list.scrollTop = row ? row.offsetTop - (list.clientHeight - row.offsetHeight) / 2 : 0;
    } catch (error) {
      if (!loadSignal.aborted) status.textContent = error instanceof Error ? error.message : "读取目录失败，请重试。";
    }
  }

  root.addEventListener("click", event => {
    const target = event.target;
    if (isTagElement(target, "button")) {
      const kind = target.dataset.batchSource;
      if (kind === "video" || kind === "season" || kind === "series") void load(kind);
      else if (kind === "folders" || kind === "watchlater") pickCollection?.(kind);
      else if (target.hasAttribute("data-batch-read")) void load("series");
      else if (target === from) selectRange(current, inputs.length - 1, true);
      else if (target === invert) {
        inputs.filter(visible).forEach(input => { input.checked = !input.checked; });
        sync();
      }
    } else if (target === all) {
      selectRange(0, inputs.length - 1, all.checked);
    } else if (isTagElement(target, "input") && target.dataset.batchPart !== undefined) {
      const index = Number(target.dataset.batchPart);
      if (event.shiftKey && anchor >= 0) selectRange(anchor, index, target.checked);
      else sync();
      anchor = index;
    }
  }, { signal });
  root.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || !isTagElement(event.target, "input")) return;
    event.preventDefault();
    if (event.target === series) void load("series");
  }, { signal });
  series?.addEventListener("input", clear, { signal });
  function filterParts() {
    const query = search.value.trim().toLowerCase();
    searchClear.hidden = !search.value;
    inputs.forEach((input, index) => {
      const label = input.parentElement;
      if (label) label.hidden = !parts[index]?.title.toLowerCase().includes(query);
    });
    anchor = -1;
    list.scrollTop = 0;
    sync();
  }
  search.addEventListener("input", filterParts, { signal });
  searchClear.addEventListener("click", () => {
    search.value = "";
    filterParts();
    search.focus();
  }, { signal });

  function reset() {
    if (series) series.value = seriesSource(video.url) ? video.url : "";
    void load(course ? "cheese" : series?.value ? "series" : "video");
  }

  return {
    unit,
    selected,
    reset,
    dispose() {
      request?.abort();
      scope.abort();
    }
  };
}
