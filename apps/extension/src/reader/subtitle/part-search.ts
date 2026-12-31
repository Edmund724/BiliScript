import { fetchBiliPartDirectory } from "@biliscript/core/bilibili/part-directory";
import { parseBvid } from "@biliscript/core/shared/brand";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { activeById } from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { contentFetchJson } from "../../bilibili/content-transport.js";
import { findPartHits, partHitLabel, partHitUrl, type PartHit } from "../../bilibili/part-search.js";
import { getSubtitlePageCacheRecord } from "../../subtitle/cache.js";
import { jumpReadingTarget } from "../sync.js";
import { showSubtitleNotice } from "./notice.js";

type Scope = "video" | "season";

function renderHits(list: HTMLElement, hits: PartHit[], scope: Scope) {
  const more = list.ownerDocument.createElement("button");
  more.className = "biliscript-reading-mini-btn";
  more.type = "button";
  more.textContent = "显示更多";
  let count = 0;
  function appendPage() {
    const fragment = list.ownerDocument.createDocumentFragment();
    for (const item of hits.slice(count, count + 30)) {
      const { entry, hit } = item;
      const link = list.ownerDocument.createElement("a");
      link.href = partHitUrl(item);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const heading = list.ownerDocument.createElement("strong");
      heading.textContent = partHitLabel(item, scope) + " · " + entry.title;
      link.append(heading, hit.content);
      link.onclick = event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (state.clip.bvid !== entry.bvid || state.clip.cid !== entry.cid) return;
        event.preventDefault();
        void jumpReadingTarget(hit.from);
      };
      fragment.append(link);
      count++;
    }
    list.insertBefore(fragment, more);
    more.hidden = count === hits.length;
  }
  more.onclick = appendPage;
  list.append(more);
  appendPage();
}

export function bindPartSearch(input: HTMLInputElement) {
  const button = activeById("biliscript-reading-search-parts", "button");
  const panel = activeById("biliscript-part-search");
  const video = panel?.querySelector<HTMLButtonElement>('[data-scope="video"]');
  const season = panel?.querySelector<HTMLButtonElement>('[data-scope="season"]');
  const status = panel?.querySelector<HTMLElement>('[role="status"]');
  const list = panel?.querySelector<HTMLElement>(".biliscript-part-hits");
  const close = panel?.querySelector<HTMLButtonElement>("[data-close]");
  if (!button || !panel || !video || !season || !status || !list || !close) return null;

  let active: AbortController | undefined;
  let anchor = "";
  const current = () => [state.clip.site, state.clip.bvid, state.clip.cid].join(":");
  const clear = () => {
    active?.abort();
    active = undefined;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    list.replaceChildren();
  };
  const refresh = () => {
    const { site, contentKind, bvid, pageCount, seasonId } = state.clip;
    const multi = pageCount > 1;
    button.hidden = site !== "bilibili" || contentKind !== "ugc" || !parseBvid(bvid) || (!multi && !seasonId);
    video.hidden = season.hidden = !multi || !seasonId;
    button.textContent = multi ? "跨 P 搜索" : "跨集搜索";
    button.title = multi ? "用当前关键词搜索所有分 P 的字幕" : "用当前关键词搜索整个合集的字幕";
    if (active && (button.hidden || anchor !== current())) clear();
  };
  const search = async (scope: Scope) => {
    const keyword = input.value.trim();
    clear();
    if (!keyword) {
      input.focus();
      showSubtitleNotice("请先输入字幕关键词。");
      return;
    }
    anchor = current();
    active = new AbortController();
    const { signal } = active;
    video.setAttribute("aria-pressed", String(scope === "video"));
    season.setAttribute("aria-pressed", String(scope === "season"));
    button.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    status.textContent = "正在读取目录…";
    close.textContent = "取消";
    try {
      const directory = await fetchBiliPartDirectory(contentFetchJson, { kind: scope, bvid: state.clip.bvid }, signal);
      if (signal.aborted || anchor !== current()) return;
      status.textContent = `正在搜索 ${directory.entries.length} 项…`;
      const { coverage, hits } = await findPartHits(contentFetchJson, { keyword, directory, signal }, getSubtitlePageCacheRecord);
      if (signal.aborted || anchor !== current()) return;
      status.textContent = [
        `命中 ${hits.length} 处`, `已查 ${coverage.covered} 项`,
        coverage["no-subtitles"] && `无字幕 ${coverage["no-subtitles"]}`,
        coverage.blocked && `受限 ${coverage.blocked}`, coverage.failed && `失败 ${coverage.failed}`
      ].filter(Boolean).join(" · ");
      if (hits.length) renderHits(list, hits, scope);
    } catch (error) {
      if (!signal.aborted) status.textContent = getErrorMessage(error);
    } finally {
      if (!signal.aborted) close.textContent = "收起";
    }
  };
  button.onclick = () => { void search(state.clip.pageCount > 1 ? "video" : "season"); };
  video.onclick = () => { void search("video"); };
  season.onclick = () => { void search("season"); };
  close.onclick = () => {
    clear();
    button.focus();
  };
  refresh();
  return { refresh, clear };
}
