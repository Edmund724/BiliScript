import { dispatchCrossDocEvent, isHtmlElement } from "../shared/cross-doc.js";

export const SCROLLBAR_START = "biliscript-scrollbar-start";

type Axis = "x" | "y";
interface Rail {
  element: HTMLElement;
  axis: Axis;
  owner: HTMLElement;
  range: number;
  travel: number;
  length: number;
  rtl: boolean;
}

interface Area {
  compact: boolean;
  visible: boolean;
  x?: Rail;
  y?: Rail;
}

const EDGE = 12;
const MIN_LENGTH = 24;

function offset(rail: Rail): number {
  return rail.axis === "y" ? rail.owner.scrollTop : Math.abs(rail.owner.scrollLeft);
}

function moveThumb(rail: Rail): void {
  const progress = Math.min(1, Math.max(0, offset(rail) / rail.range));
  rail.element.style.setProperty("--bs-scroll-offset", `${(rail.rtl ? 1 - progress : progress) * rail.travel}px`);
}

function pinHorizontal({ owner, element }: Rail): void {
  const rect = owner.getBoundingClientRect();
  const top = rect.top + owner.clientTop;
  const bottom = top + owner.clientHeight;
  let edge = Math.min(bottom, owner.ownerDocument.documentElement.clientHeight);
  for (let parent = owner.parentElement; parent; parent = parent.parentElement) {
    if (!parent.hasAttribute("data-biliscript-scrollarea")) continue;
    edge = Math.min(edge, parent.getBoundingClientRect().top + parent.clientTop + parent.clientHeight);
    if (parent.hasAttribute("popover")) break;
  }
  element.style.translate = `0 ${Math.min(0, Math.max(top + EDGE, edge) - bottom)}px`;
}

function bindPointer(root: HTMLElement, areas: Map<HTMLElement, Area>, signal: AbortSignal): () => void {
  let hot: Rail | null = null;
  let drag: { rail: Rail; id: number; grab: number } | null = null;

  function highlight(next: Rail | null): void {
    if (next === hot) return;
    hot?.element.removeAttribute("data-near");
    hot = next;
    hot?.element.setAttribute("data-near", "");
  }

  function hit(event: PointerEvent, margin: number): Rail | null {
    for (const node of event.composedPath()) {
      if (node === root) break;
      if (!isHtmlElement(node)) continue;
      const area = areas.get(node);
      if (!area) continue;
      for (const rail of [area.y, area.x]) {
        if (!rail) continue;
        const r = rail.element.getBoundingClientRect();
        if (event.clientX >= r.left - margin && event.clientX <= r.right + margin &&
            event.clientY >= r.top - margin && event.clientY <= r.bottom + margin) return rail;
      }
    }
    return null;
  }

  function coordinate(event: PointerEvent, rail: Rail): number {
    const rect = rail.element.getBoundingClientRect();
    return rail.axis === "y" ? event.clientY - rect.top : event.clientX - rect.left;
  }

  function seek(rail: Rail, start: number): void {
    const progress = Math.min(1, Math.max(0, start / rail.travel));
    const position = (rail.rtl ? progress - 1 : progress) * rail.range;
    rail.owner.scrollTo(rail.axis === "y"
      ? { top: position, behavior: "instant" }
      : { left: position, behavior: "instant" });
  }

  function release(): void {
    if (drag) {
      const { element } = drag.rail;
      element.removeAttribute("data-dragging");
      if (element.hasPointerCapture(drag.id)) element.releasePointerCapture(drag.id);
      drag = null;
    }
    highlight(null);
  }

  const options = { capture: true, signal };
  root.addEventListener("pointermove", (event) => {
    if (drag) {
      if (drag.id === event.pointerId) seek(drag.rail, coordinate(event, drag.rail) - drag.grab);
      return;
    }
    if (event.pointerType === "mouse") highlight(hit(event, 4));
  }, options);
  root.addEventListener("pointerleave", () => {
    if (!drag) highlight(null);
  }, { signal });
  root.addEventListener("pointerdown", (event) => {
    if (drag || event.button !== 0 || event.pointerType !== "mouse") return;
    const rail = hit(event, 0);
    if (!rail) return;
    const pos = coordinate(event, rail);
    const start = rail.travel * (rail.rtl ? 1 - offset(rail) / rail.range : offset(rail) / rail.range);
    const onThumb = pos >= start && pos <= start + rail.length;
    event.preventDefault();
    event.stopPropagation();
    highlight(rail);
    rail.element.setPointerCapture(event.pointerId);
    rail.element.setAttribute("data-dragging", "");
    drag = { rail, id: event.pointerId, grab: onThumb ? pos - start : rail.length / 2 };
    dispatchCrossDocEvent(rail.owner, SCROLLBAR_START);
    if (!onThumb) seek(rail, pos - drag.grab);
  }, options);
  root.addEventListener("click", (event) => {
    if (isHtmlElement(event.target) && event.target.hasAttribute("data-biliscript-rail")) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, options);
  const finish = (event: PointerEvent): void => {
    if (drag?.id === event.pointerId) release();
  };
  root.addEventListener("lostpointercapture", finish, options);
  root.addEventListener("pointercancel", finish, options);
  root.ownerDocument.defaultView?.addEventListener("blur", release, { signal });
  signal.addEventListener("abort", release, { once: true });
  return () => {
    if (hot && !hot.element.isConnected) release();
  };
}

function createRail(owner: HTMLElement, axis: Axis, floating: boolean): Rail {
  const element = owner.ownerDocument.createElement("span");
  element.setAttribute("aria-hidden", "true");
  element.dataset.biliscriptRail = axis;
  if (floating) element.popover = "manual";
  owner.after(element);
  if (floating) element.showPopover();
  return { element, axis, owner, range: 0, travel: 0, length: 0, rtl: false };
}

function syncArea(owner: HTMLElement, area: Area): void {
  const width = owner.clientWidth;
  const height = owner.clientHeight;
  const style = owner.ownerDocument.defaultView?.getComputedStyle(owner);
  const visible = width > 0 && height > 0 && style && style.visibility === "visible";
  const x = visible && /^(auto|scroll)$/.test(style.overflowX) ? owner.scrollWidth - width : 0;
  const y = visible && /^(auto|scroll)$/.test(style.overflowY) ? owner.scrollHeight - height : 0;
  const floating = owner.hasAttribute("popover") && owner.matches(":popover-open");
  const rtl = style?.direction === "rtl";

  function sync(axis: Axis, range: number, crossRange: number): void {
    const vertical = axis === "y";
    const size = vertical ? height : width;
    const inset = Math.min(area.compact ? 10 : 4, Math.floor(size / 8));
    const track = size - inset * 2 - (crossRange > 0 ? EDGE : 0);
    let rail = area[axis];
    if (range <= 0 || track < 2 || !rail?.element.isConnected ||
        rail.element.parentElement !== owner.parentElement || floating !== !!rail.element.popover) {
      rail?.element.remove();
      delete area[axis];
      if (range <= 0 || track < 2) return;
      rail = area[axis] = createRail(owner, axis, floating);
    }
    const rect = floating ? owner.getBoundingClientRect() : null;
    const left = (rect?.left ?? owner.offsetLeft) + owner.clientLeft;
    const top = (rect?.top ?? owner.offsetTop) + owner.clientTop;
    const limit = area.compact ? track / 2 : track - Math.min(MIN_LENGTH, track / 2);
    const length = Math.min(limit, Math.max(MIN_LENGTH, track * size / (range + size)));
    rail.range = range;
    rail.length = length;
    rail.travel = track - length;
    rail.rtl = rtl && !vertical;
    const css = rail.element.style;
    css.left = `${left + (vertical ? (rtl ? 0 : width - EDGE) : inset + (rtl && crossRange > 0 ? EDGE : 0))}px`;
    css.top = `${top + (vertical ? inset : height - EDGE)}px`;
    css.width = `${vertical ? EDGE : track}px`;
    css.height = `${vertical ? track : EDGE}px`;
    css.transform = floating ? "none" : style?.transform ?? "none";
    css.zIndex = style?.zIndex === "auto" ? "1" : style?.zIndex ?? "1";
    css.setProperty("--bs-scroll-length", `${length}px`);
    moveThumb(rail);
  }
  sync("y", y, x);
  sync("x", x, y);
}

export function bindOverlayScrollbars(root: HTMLElement, selector: string, compact?: string): () => void {
  const win = root.ownerDocument.defaultView;
  if (!win?.ResizeObserver || !win.MutationObserver || !win.IntersectionObserver) return () => {};
  const requestFrame = win.requestAnimationFrame.bind(win);
  const areas = new Map<HTMLElement, Area>();
  const horizontal = new Set<Rail>();
  const controller = new win.AbortController();
  const { signal } = controller;
  let frame = 0;
  const resize = new win.ResizeObserver(schedule);
  const intersection = new win.IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isHtmlElement(target)) continue;
      const area = areas.get(target);
      if (!area) continue;
      area.visible = isIntersecting;
      if (!isIntersecting) clearRails(area);
    }
    schedule();
  });

  function register(node: HTMLElement): void {
    if (areas.has(node)) return;
    areas.set(node, { compact: !!compact && node.matches(compact), visible: false });
    node.setAttribute("data-biliscript-scrollarea", "");
    resize.observe(node);
    intersection.observe(node);
  }

  function clearRails(area: Area): void {
    if (area.x) horizontal.delete(area.x);
    area.x?.element.remove();
    area.y?.element.remove();
    delete area.x;
    delete area.y;
  }

  function remove(node: HTMLElement, area: Area): void {
    resize.unobserve(node);
    intersection.unobserve(node);
    node.removeAttribute("data-biliscript-scrollarea");
    clearRails(area);
    areas.delete(node);
  }

  function sync(): void {
    frame = 0;
    horizontal.clear();
    for (const [node, area] of areas) {
      if (!root.contains(node)) remove(node, area);
      else if (area.visible) {
        syncArea(node, area);
        if (area.x && node.matches("pre,table,.biliscript-md-table-scroll")) horizontal.add(area.x);
      }
    }
    horizontal.forEach(pinHorizontal);
    releaseDetached();
  }

  function schedule(): void {
    if (!frame && !signal.aborted) frame = requestFrame(sync);
  }

  const mutations = new win.MutationObserver(records => {
    for (const record of records) {
      if (record.attributeName === "style" && (!isHtmlElement(record.target) || !areas.has(record.target))) continue;
      if (record.attributeName === "class" && isHtmlElement(record.target) && record.target.matches(selector)) {
        register(record.target);
      }
      for (const node of record.addedNodes) {
        if (!isHtmlElement(node) || node.hasAttribute("data-biliscript-rail")) continue;
        if (node.matches(selector)) register(node);
        if (node.childElementCount) node.querySelectorAll<HTMLElement>(selector).forEach(register);
      }
      schedule();
    }
  });
  mutations.observe(root, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["hidden", "class", "open", "style"]
  });
  root.querySelectorAll<HTMLElement>(selector).forEach(register);
  resize.observe(root);
  const releaseDetached = bindPointer(root, areas, signal);
  const options = { capture: true, passive: true, signal };
  root.addEventListener("scroll", (event) => {
    if (!isHtmlElement(event.target)) return;
    const area = areas.get(event.target);
    if (area?.x) moveThumb(area.x);
    if (area?.y) moveThumb(area.y);
    for (const rail of horizontal) {
      if (event.target !== rail.owner && event.target.contains(rail.owner)) pinHorizontal(rail);
    }
  }, options);
  for (const type of ["input", "toggle", "load", "transitionend", "animationend"]) {
    root.addEventListener(type, schedule, options);
  }
  win.addEventListener("resize", schedule, { signal });
  return () => {
    controller.abort();
    mutations.disconnect();
    resize.disconnect();
    intersection.disconnect();
    win.cancelAnimationFrame(frame);
    for (const [node, area] of areas) remove(node, area);
  };
}
