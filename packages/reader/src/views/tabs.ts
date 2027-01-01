import { ids } from "../shared/dom-ids.js";

export function buildReaderTabsHtml(): string {
  return `
    <div class="biliscript-reading-tabs" role="group" data-segment-count="2" data-active-tab="chat" aria-label="视频阅读">
      <button id="${ids.readingTabSubtitle}" type="button" class="biliscript-reading-tab" aria-pressed="false" aria-controls="${ids.readingTabBodySubtitle}">字幕</button>
      <button id="${ids.readingTabOverview}" type="button" class="biliscript-reading-tab" aria-pressed="false" aria-controls="${ids.readingTabBodyOverview}">概览</button>
    </div>
  `;
}
