import { sanitizeBrowserSourceUrl, type BrowserSource } from "@biliscript/core/ai/browser-receipt";
import { resolveNodeDocument } from "../../shared/cross-doc.js";
import { mountPanelModalShell, type PanelModalShell } from "../../ui/focus-scope.js";
import { READING_CLOSE_ICON } from "../../ui/reading-icons.js";
import { resolveSourceSiteBadge, type ResolvedSourceSiteBadge } from "../../ui/source-site-icons.js";
import type { ChatSearchSource } from "../search-sources.js";
import type { SourcePreviewController } from "./source-preview.js";

export function renderBrowserSources(node: HTMLDivElement, sources: BrowserSource[]): void {
  node.querySelector(":scope > .chat-browser-sources")?.remove();
  if (!sources.length) return;
  const doc = resolveNodeDocument(node);
  const list = doc.createElement("div");
  list.className = "chat-browser-sources";
  const indexed = new Map(sources.map(source => [source.index, source]));
  for (const { index, title, url } of [...indexed.values()].sort((a, b) => a.index - b.index)) {
    const row = doc.createElement("a");
    const href = sanitizeBrowserSourceUrl(url);
    if (href) {
      row.href = href;
      row.rel = "noopener noreferrer";
      row.target = "_blank";
    }
    row.textContent = `[${index}] ${title || href || "网页"}`;
    row.title = title;
    list.append(row);
  }
  node.insertBefore(list, node.querySelector(":scope > :is(.chat-msg-actions, .chat-sources-button)"));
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
  badge: ResolvedSourceSiteBadge;
}

function uniqueSources(sources: readonly ChatSearchSource[]): SourceRow[] {
  const rows = new Map<string, SourceRow>();
  for (const source of sources) {
    const url = source.url.trim();
    const first = rows.get(url);
    if (first) {
      if (source.paid && !first.source.paid) first.source = { ...first.source, paid: true };
      continue;
    }
    const badge = resolveSourceSiteBadge(url);
    if (badge) rows.set(url, { source, badge });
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
    const rows = sources.map(({ source, badge }) => {
      const row = doc.createElement("button");
      row.type = "button";
      row.className = "chat-search-source-row";
      const meta = doc.createElement("span");
      meta.className = "chat-search-source-meta";
      const domain = doc.createElement("span");
      domain.className = "chat-search-source-host";
      domain.textContent = badge.host;
      meta.append(siteBadge(doc, badge), domain);
      if (source.paid) {
        const paid = doc.createElement("span");
        paid.className = "chat-search-source-paid";
        paid.textContent = "付费";
        meta.appendChild(paid);
      }
      const title = doc.createElement("span");
      title.className = "chat-search-source-title";
      title.textContent = source.title || source.url;
      row.append(meta, title);
      row.addEventListener("click", () => {
        close();
        preview.openUrl(source.url);
      });
      preview.bindAnchor(row, source, host);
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
    let button: HTMLButtonElement | undefined;
    let sources: SourceRow[] = [];
    return (results: ChatSearchSource[]) => {
      if (!results.length && !button) return;
      const next = uniqueSources(results);
      const changed = next.length !== sources.length || next.some(({ source }, i) => source !== sources[i]?.source);
      sources = next;
      if (!sources.length) {
        if (button && activeButton === button) close(false);
        button?.remove();
        return;
      }
      const doc = resolveNodeDocument(node);
      if (!button) {
        const trigger = doc.createElement("button");
        trigger.type = "button";
        trigger.className = "chat-sources-button";
        trigger.setAttribute("aria-haspopup", "dialog");
        trigger.addEventListener("click", () => open(trigger, sources));
        button = trigger;
      }
      const parent = node.querySelector(":scope > .chat-msg-actions") ?? node;
      if (button.parentNode !== parent) parent.appendChild(button);
      if (!changed) return;
      const stack = doc.createElement("span");
      stack.className = "chat-source-stack";
      const seen = new Set<string>();
      for (const { badge } of sources) {
        const key = badge.kind === "icon" ? badge.site : badge.host;
        if (seen.has(key)) continue;
        seen.add(key);
        stack.appendChild(siteBadge(doc, badge));
        if (seen.size === 3) break;
      }
      button.replaceChildren(stack, "来源");
      if (sheet && activeButton === button) renderList(sheet.host, sources);
    };
  }

  return { bindTurn, close };
}
