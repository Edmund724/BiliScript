import { ids } from "../shared/dom-ids.js";

export function buildSubtitleSearchHtml(shortcuts: boolean): string {
  return `
              <div class="biliscript-reading-search">
                <input
                  id="${ids.readingSearchInput}"
                  class="biliscript-reading-search-input"
                  type="text"
                  placeholder="搜索字幕…"
                  aria-label="搜索字幕"
                />
                <button
                  id="${ids.readingSearchClearBtn}"
                  type="button"
                  class="biliscript-reading-search-clear"
                  title="清空搜索"
                  aria-label="清空搜索"
                  hidden
                >×</button>
                <span id="${ids.readingSearchCount}" class="biliscript-reading-search-count" aria-live="polite"></span>
                <button
                  id="${ids.readingSearchPrevBtn}"
                  type="button"
                  class="biliscript-reading-search-nav"
                  title="上一条${shortcuts ? "（Shift+Enter）" : ""}"
                  aria-label="上一条搜索结果"
                  disabled
                >↑</button>
                <button
                  id="${ids.readingSearchNextBtn}"
                  type="button"
                  class="biliscript-reading-search-nav"
                  title="下一条${shortcuts ? "（Enter）" : ""}"
                  aria-label="下一条搜索结果"
                  disabled
                >↓</button>
              </div>
  `;
}
