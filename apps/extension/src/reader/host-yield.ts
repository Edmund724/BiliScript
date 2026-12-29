import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import type { DisposableContext } from "../shared/disposable-context.js";

const TOPBAR = ".top-bar-host, .top-bar-layer, .top-bar-container, .top-bar";
const POPUPS = ".bew-popover, .pinned-panel, #pinned-channels-panel, #search-dropdown, #search-suggestion, .search-popover";
const DRAWERS = ".bew-drawer, .notifications-drawer, dialog[open], [role=dialog]";
const TOOLBAR = ".video-toolbar-right, .bpx-player-control-bottom-right";
const NOTES = ".video-note-sidebar-panel, .video-note-sidebar-content, .note-pc";
const LIGHTBOX = ".pswp";
const VISIBILITY = ["class", "style", "hidden", "aria-expanded", "open"];
const YIELD_ATTR = "data-biliscript-host-yield";

function withoutHideClass(value: string | null): string {
  return (value ?? "").split(/\s+/).filter(name => name && name !== "hide").join(" ");
}

function isFocusVisible(active: Element): boolean {
  try {
    return active.matches(":focus-visible");
  } catch {
    return false;
  }
}

function visible(node: HTMLElement): boolean {
  if (!node.isConnected || node.hidden || node.style.display === "none" || node.getAttribute("aria-hidden") === "true") return false;
  const style = getComputedStyle(node);
  return style.display !== "none" && style.visibility !== "hidden";
}

function hasVisible(root: ParentNode, selector: string): boolean {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).some(visible);
}

function noteOpen(node: HTMLElement): boolean {
  if (node.matches(".video-note-sidebar-content")) return false;
  if (node.matches(".note-pc")) return visible(node);
  const content = node.querySelector<HTMLElement>(".video-note-sidebar-content");
  return !!content && visible(content) && visible(node);
}

export function bindHostYieldController(
  scope: DisposableContext,
  onBewlyHeaderHeight?: (height: number | null) => void
): () => void {
  const body = document.body;
  let bindings: DisposableContext;
  let targets: (Node | null)[] = [];
  let queued = false;
  let resolve: () => "topbar" | "toolbar" | "note" | "lightbox" | null;

  function schedule(): void {
    if (queued || scope.disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (scope.disposed) return;
      const next = resolve();
      if (body.getAttribute(YIELD_ATTR) === next) return;
      if (next) body.setAttribute(YIELD_ATTR, next);
      else body.removeAttribute(YIELD_ATTR);
    });
  }

  function recheckHostYield(): void {
    if (scope.disposed) return;
    const host = document.getElementById("bewly");
    const root = host?.shadowRoot ?? host;
    const bar = (root ?? document).querySelector<HTMLElement>(TOPBAR);
    const bewlyHeader = root?.querySelector<HTMLElement>(".top-bar") ?? null;
    const header = document.querySelector<HTMLElement>(".bili-header__bar");
    const tools = Array.from(document.querySelectorAll<HTMLElement>(TOOLBAR));
    const more = document.querySelector<HTMLElement>(".video-tool-more-popover");
    const notes = Array.from(document.querySelectorAll<HTMLElement>(NOTES));
    const lightboxes = Array.from(document.querySelectorAll<HTMLElement>(LIGHTBOX));
    const parent = bar?.parentElement ?? null;
    const drawers = root ? Array.from(root.querySelectorAll(`${DRAWERS}, dialog`)) : [];
    const containers = host && !host.shadowRoot && !bar ? Array.from(host.children) : [];
    const next = [host, root, bar, bewlyHeader, parent, header, more, ...tools, ...notes, ...lightboxes, ...containers, ...drawers];
    if (next.length === targets.length && next.every((node, i) => node === targets[i])) {
      schedule();
      return;
    }
    targets = next;
    bindings?.dispose();
    bindings = scope.createChild();
    const mount = new MutationObserver(recheckHostYield);
    bindings.track(mount);
    const syncHeaderHeight = () => {
      if (!onBewlyHeaderHeight) return;
      if (!bewlyHeader) return onBewlyHeaderHeight(null);
      onBewlyHeaderHeight(visible(bewlyHeader) ? bewlyHeader.offsetHeight : 0);
    };
    syncHeaderHeight();
    if (bewlyHeader && onBewlyHeaderHeight && typeof ResizeObserver !== "undefined") {
      const size = new ResizeObserver(syncHeaderHeight);
      size.observe(bewlyHeader, { box: "border-box" });
      bindings.track(size);
    }
    const changes = new MutationObserver(records => {
      if (records.some(({ type, target }) =>
        type === "childList" && isElementNode(target) &&
          (target.matches(".video-note-sidebar-panel") || (root && !bewlyHeader?.isConnected && bar?.contains(target)))
      )) {
        recheckHostYield();
        return;
      }
      if (bewlyHeader && records.every(({ type, target, attributeName, oldValue }) =>
        type === "attributes" && target === bewlyHeader && attributeName === "class" &&
        withoutHideClass(oldValue) === withoutHideClass(bewlyHeader.className)
      )) {
        return;
      }
      if (records.some(({ target, attributeName }) =>
        target === bewlyHeader && (attributeName === "class" || attributeName === "style" || attributeName === "hidden")
      )) {
        syncHeaderHeight();
      }
      schedule();
    });
    bindings.track(changes);
    const focus = (node: EventTarget) => {
      bindings.addListener(node, "focusin", schedule);
      bindings.addListener(node, "focusout", schedule);
    };

    if (host) changes.observe(host, { attributes: true, attributeFilter: ["class"] });
    if (bar && bar !== body && bar !== document.documentElement) {
      changes.observe(bar, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: VISIBILITY });
    }
    if (root && root !== body && root !== document.documentElement) {
      mount.observe(root, { childList: true, subtree: !bar && !!host?.shadowRoot });
    }
    if (parent && parent !== root && parent !== body && parent !== document.documentElement) {
      mount.observe(parent, { childList: true });
    }
    for (const child of containers) mount.observe(child, { childList: true });
    for (const drawer of drawers) {
      if (!bar?.contains(drawer)) changes.observe(drawer, { attributes: true, attributeFilter: VISIBILITY });
    }
    const bewly = root ?? bar;
    if (bewly) {
      focus(bewly);
      bindings.addListener(bewly, "toggle", schedule, true);
      const drawerChange = (event: Event) => {
        if (isElementNode(event.target) && event.target.matches(DRAWERS)) schedule();
      };
      bindings.addListener(bewly, "transitionrun", drawerChange, true);
      bindings.addListener(bewly, "transitionend", drawerChange, true);
      bindings.addListener(bewly, "animationstart", drawerChange, true);
    }

    let hovered: Element | null = header?.querySelector(".v-popover-wrap:hover") ?? null;
    if (header) {
      focus(header);
      const trackHover = (event: PointerEvent) => {
        const target = event.type === "pointerover" ? event.target : event.relatedTarget;
        const wrap = isElementNode(target) && header.contains(target) ? target.closest(".v-popover-wrap") : null;
        if (hovered === wrap) return;
        hovered = wrap;
        schedule();
      };
      bindings.addListener(header, "pointerover", trackHover);
      bindings.addListener(header, "pointerout", trackHover);
    }

    const entered = new Set(tools.filter(tool => tool.matches(":hover")));
    for (const tool of tools) {
      focus(tool);
      bindings.addListener(tool, "pointerenter", () => { entered.add(tool); schedule(); });
      bindings.addListener(tool, "pointerleave", () => { entered.delete(tool); schedule(); });
    }
    if (more) changes.observe(more, { attributes: true, attributeFilter: ["aria-hidden"] });
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-biliscript-bili-wide-dock"] });
    for (const node of notes) {
      changes.observe(node, {
        childList: node.matches(".video-note-sidebar-panel"),
        attributes: true, attributeFilter: [...VISIBILITY, "aria-hidden"]
      });
    }
    for (const node of lightboxes) {
      changes.observe(node, { attributes: true, attributeFilter: ["class"] });
    }

    resolve = () => {
      if (notes.some(noteOpen)) return "note";
      const active = document.activeElement;
      if (document.documentElement.dataset.biliscriptBiliWideDock !== "1" &&
          ([...entered].some(tool => tool.isConnected) ||
           (active && tools.some(tool => tool.contains(active)) && isFocusVisible(active)) ||
           more?.getAttribute("aria-hidden") === "false")) {
        return "toolbar";
      }
      if (lightboxes.some(node => node.isConnected && node.classList.contains("pswp--open"))) {
        return "lightbox";
      }
      if (hovered?.isConnected || (header?.contains(active) && active?.closest(".v-popover-wrap, .center-search__bar"))) {
        return "topbar";
      }
      if (host?.classList.contains("settings-open")) return "topbar";
      const focused = host?.shadowRoot?.activeElement ?? active;
      if (bewly?.contains(focused) && focused?.closest("#search-wrap, .search-bar")) return "topbar";
      if (bar?.querySelector(".right-side-item.active, .right-side-item.hover, .logo.activated")) return "topbar";
      return bewly && hasVisible(bewly, `${POPUPS}, ${DRAWERS}`) ? "topbar" : null;
    };
    schedule();
  }

  const mounts = new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
      isElementNode(node) && node.matches(`#bewly, .note-pc, .video-note-sidebar-panel, .video-tool-more-popover, ${LIGHTBOX}, ${TOOLBAR}`)
    ))) recheckHostYield();
  });
  mounts.observe(body, { childList: true, subtree: false });
  scope.track(mounts);
  scope.track(() => body.removeAttribute(YIELD_ATTR));
  recheckHostYield();
  return recheckHostYield;
}
