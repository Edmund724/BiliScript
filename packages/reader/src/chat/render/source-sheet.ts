import { sanitizeBrowserSourceUrl, type BrowserSource } from "@biliscript/core/ai/browser-receipt";
import type { WebSource } from "@biliscript/core/ai/conversation-types";
import { isTagElement, resolveNodeDocument } from "../../shared/cross-doc.js";
import { mountPanelModalShell, type PanelModalShell } from "../../ui/focus-scope.js";
import { READING_CLOSE_ICON } from "../../ui/reading-icons.js";
import { resolveSourceSiteBadge, type ResolvedSourceSiteBadge } from "../../ui/source-site-icons.js";
import type { ChatSearchSource } from "../search-sources.js";
import type { SourcePreviewController } from "./source-preview.js";

export function collectNumberedPages(shared: readonly WebSource[], browsed: readonly BrowserSource[]): Map<number, WebSource> {
  const pages = new Map(shared.map((source, i) => [i + 1, source]));
  for (const { index, title, url } of browsed) {
    pages.set(index, { title, url: sanitizeBrowserSourceUrl(url) });
  }
  return pages;
}

function siteBadge(doc: Document, badge: ResolvedSourceSiteBadge): HTMLElement {
  const icon = doc.createElement("span");
  icon.className = "chat-source-badge";
  icon.setAttribute("aria-hidden", "true");
  icon.dataset.host = badge.host;
  if (badge.kind === "icon") {
    icon.dataset.site = badge.site;
    icon.innerHTML = badge.svg;
  } else {
    icon.dataset.tone = badge.tone;
    icon.textContent = badge.letter;
  }
  return icon;
}

interface SourceRow {
  source: ChatSearchSource;
  badge: ResolvedSourceSiteBadge | null;
  indices: number[];
}

function uniqueSources(sources: readonly ChatSearchSource[], pages: ReadonlyMap<number, WebSource>): SourceRow[] {
  const rows = new Map<string | number, SourceRow>();
  for (const [index, page] of [...pages].sort(([a], [b]) => a - b)) {
    const key = page.url || index;
    const first = rows.get(key);
    if (first) {
      first.indices.push(index);
      continue;
    }
    rows.set(key, { source: { ...page, snippet: "" }, badge: resolveSourceSiteBadge(page.url), indices: [index] });
  }
  for (const source of sources) {
    const url = source.url.trim();
    const first = rows.get(url);
    if (first) {
      if (source.paid && !first.source.paid) first.source = { ...first.source, paid: true };
      continue;
    }
    const badge = resolveSourceSiteBadge(url);
    if (badge) rows.set(url, { source, badge, indices: [] });
  }
  return [...rows.values()];
}

export function createSourceSheet(messages: HTMLElement, preview: SourcePreviewController) {
  let sheet: PanelModalShell | undefined;
  let activeButton: HTMLButtonElement | undefined;

  function close(restore = true): void {
    sheet?.dispose(restore);
    sheet = undefined;
    activeButton = undefined;
  }

  function renderList(host: HTMLElement, sources: SourceRow[]): void {
    const doc = resolveNodeDocument(host);
    const list = host.querySelector<HTMLElement>(".chat-search-sources");
    if (!list) return;
    const rows = sources.map(({ source, badge, indices }) => {
      const row = doc.createElement(!badge ? "div" : indices.length ? "a" : "button");
      row.className = "chat-search-source-row";
      const meta = doc.createElement("span");
      meta.className = "chat-search-source-meta";
      if (badge) {
        const domain = doc.createElement("span");
        domain.className = "chat-search-source-host";
        domain.textContent = badge.host;
        meta.append(siteBadge(doc, badge), domain);
      }
      if (indices.length) {
        const numbers = doc.createElement("span");
        numbers.className = "chat-source-indices";
        numbers.textContent = indices.join("、");
        meta.append(numbers);
      }
      if (source.paid) {
        const paid = doc.createElement("span");
        paid.className = "chat-search-source-paid";
        paid.textContent = "付费";
        meta.appendChild(paid);
      }
      const title = doc.createElement("span");
      title.className = "chat-search-source-title";
      title.textContent = source.title || source.url || "网页";
      row.append(meta, title);
      if (isTagElement(row, "a")) {
        row.href = source.url;
        row.rel = "noopener noreferrer";
        row.target = "_blank";
        row.addEventListener("click", () => close());
      } else if (isTagElement(row, "button")) {
        row.type = "button";
        row.addEventListener("click", () => {
          close();
          preview.openUrl(source.url);
        });
        preview.bindAnchor(row, source, host);
      }
      return row;
    });
    const focused = Array.from(list.children).findIndex((item) => item === doc.activeElement);
    preview.hide(host);
    list.replaceChildren(...rows);
    rows[focused]?.focus({ preventScroll: true });
  }

  function open(button: HTMLButtonElement, sources: SourceRow[]): void {
    close(false);
    preview.hide();
    activeButton = button;
    sheet = mountPanelModalShell({
      mountHost: messages.closest<HTMLElement>(".biliscript-reading-chat") ?? messages,
      hostClassName: "chat-sources-layer",
      dialogSelector: ".chat-sources-sheet",
      maskSelector: ".chat-sources-mask",
      html: `<div class="chat-sources-mask"></div>
        <section class="chat-sources-sheet" role="dialog" aria-modal="true" aria-label="来源" tabindex="-1">
          <header><span>来源</span><button type="button" class="chat-msg-action-btn" aria-label="关闭来源">${READING_CLOSE_ICON}</button></header>
          <div class="chat-search-sources"></div>
        </section>`,
      trigger: button,
      returnFocus: button,
      closeOnSettingsHidden: false,
      onRequestDismiss: () => close(),
      onForceDismiss: () => close(false)
    });
    const { host } = sheet;
    host.querySelector(".chat-sources-mask")?.addEventListener("click", () => close());
    host.querySelector("button")?.addEventListener("click", () => close());
    host.querySelector(".chat-search-sources")?.addEventListener("scroll", () => preview.hide(host), { passive: true });
    renderList(host, sources);
  }

  function bindTurn(node: HTMLDivElement) {
    let entry: { row: HTMLDivElement; button: HTMLButtonElement } | undefined;
    let sources: SourceRow[] = [];
    return (results: ChatSearchSource[], pages: ReadonlyMap<number, WebSource>) => {
      if (!results.length && !pages.size && !entry) return;
      const next = uniqueSources(results, pages);
      const changed = next.length !== sources.length || next.some(({ source, indices }, i) => {
        const prev = sources[i];
        return !prev || source.url !== prev.source.url || source.title !== prev.source.title ||
          source.snippet !== prev.source.snippet || source.paid !== prev.source.paid || indices.join() !== prev.indices.join();
      });
      sources = next;
      if (!sources.length) {
        if (entry && activeButton === entry.button) close(false);
        entry?.row.remove();
        return;
      }
      const doc = resolveNodeDocument(node);
      if (!entry) {
        const row = doc.createElement("div");
        row.className = "chat-sources-row";
        const trigger = doc.createElement("button");
        trigger.type = "button";
        trigger.className = "chat-sources-button";
        trigger.setAttribute("aria-haspopup", "dialog");
        trigger.addEventListener("click", () => open(trigger, sources));
        row.appendChild(trigger);
        entry = { row, button: trigger };
      }
      const { row, button } = entry;
      const actions = node.querySelector(":scope > .chat-msg-actions");
      if (actions && row.parentNode !== actions) actions.prepend(row);
      if (!actions && row.parentNode !== node) node.appendChild(row);
      if (!changed) return;
      const stack = doc.createElement("span");
      stack.className = "chat-source-stack";
      const seen = new Set<string>();
      for (const { badge } of sources) {
        if (!badge) continue;
        const key = badge.kind === "icon" ? badge.site : badge.host;
        if (seen.has(key)) continue;
        seen.add(key);
        stack.appendChild(siteBadge(doc, badge));
        if (seen.size === 3) break;
      }
      button.replaceChildren(...(seen.size ? [stack] : []), "来源");
      if (sheet && activeButton === button) renderList(sheet.host, sources);
    };
  }

  return { bindTurn, close };
}
