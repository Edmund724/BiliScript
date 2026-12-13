import { ids } from "./state.js";

export function buildReaderTabsHtml(): string {
  return `
              <div class="biliscript-reading-tabs" role="tablist" aria-label="Script 标签" data-active-tab="subtitle" data-segment-count="3" data-active-index="0">
                <button id="${ids.readingTabSubtitle}" type="button" class="biliscript-reading-tab is-active" role="tab" aria-selected="true" tabindex="0">字幕</button>
                <button id="${ids.readingTabOverview}" type="button" class="biliscript-reading-tab" role="tab" aria-selected="false" tabindex="-1">概览</button>
                <button id="${ids.readingTabChat}" type="button" class="biliscript-reading-tab" role="tab" aria-selected="false" tabindex="-1">AI 对话</button>
              </div>
  `;
}

export function requirePanelElement<T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`文摘面板缺少控件 ${selector}，请重新打开。`);
  return node;
}
