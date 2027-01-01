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
  lastOffset?: number | undefined;
  lastTranslate?: string | undefined;
  anim?: Animation | undefined;
  animTravel?: number | undefined;
  pinAnim?: Animation | undefined;
}

interface Area {
  compact: boolean;
  visible: boolean;
  x?: Rail;
  y?: Rail;
}

const EDGE = 12;
const MIN_LENGTH = 24;

function layoutClasses(value: string): string {
  return value.split(/\s+/).filter(name => name !== "is-active" && name !== "hover" && name !== "is-hover").join(" ");
}

function offset(rail: Rail): number {
  return rail.axis === "y" ? rail.owner.scrollTop : Math.abs(rail.owner.scrollLeft);
}

function disposeRail(rail: Rail | undefined): void {
  if (!rail) return;
  rail.anim?.cancel();
  rail.pinAnim?.cancel();
  rail.anim = undefined;
  rail.pinAnim = undefined;
  rail.element.remove();
}

function syncThumbAnim(rail: Rail): void {
  if (typeof rail.element.animate !== "function") return;
  const travel = Math.max(0, rail.travel);
  if (rail.anim && rail.animTravel === travel) return;
  rail.anim?.cancel();
  rail.anim = undefined;
  rail.animTravel = travel;
  rail.lastOffset = undefined;
  try {
    const from = rail.axis === "y" ? "0 0px" : "0px 0";
    const to = rail.axis === "y" ? `0 ${travel}px` : `${travel}px 0`;
    const anim = rail.element.animate(
      [{ translate: from }, { translate: to }],
      { pseudoElement: "::before", duration: Math.max(1, travel), fill: "both", easing: "linear" }
    );
    anim.pause();
    rail.anim = anim;
  } catch {
    rail.anim = undefined;
  }
}

function setPinTranslate(rail: Rail, translate: string): void {
  if (translate === rail.lastTranslate) return;
  rail.lastTranslate = translate;
  if (typeof rail.element.animate === "function") {
    if (!translate) {
      rail.pinAnim?.cancel();
      rail.pinAnim = undefined;
      return;
    }
    try {
      const effect = rail.pinAnim?.effect;
      if (effect && "setKeyframes" in effect && typeof effect.setKeyframes === "function") {
        effect.setKeyframes([{ translate }, { translate }]);
        return;
      }
      const anim = rail.element.animate([{ translate }, { translate }], { duration: 1, fill: "both" });
      anim.pause();
      anim.currentTime = 0;
      rail.pinAnim = anim;
      return;
    } catch {}
  }
  rail.element.style.translate = translate;
}

function moveThumb(rail: Rail, position: number): void {
  const progress = Math.min(1, Math.max(0, position / rail.range));
  const next = Math.round((rail.rtl ? 1 - progress : progress) * rail.travel);
  if (next === rail.lastOffset) return;
  rail.lastOffset = next;
  if (rail.anim) {
    rail.anim.currentTime = Math.min(next, Math.max(0, rail.travel));
  } else {
    rail.element.style.setProperty("--bs-scroll-offset", `${next}px`);
  }
}

function horizontalTranslation(owner: HTMLElement): string {
  const rect = owner.getBoundingClientRect();
  const top = rect.top + owner.clientTop;
  const bottom = top + owner.clientHeight;
  let edge = Math.min(bottom, owner.ownerDocument.documentElement.clientHeight);
  for (let parent = owner.parentElement; parent; parent = parent.parentElement) {
    if (!parent.hasAttribute("data-biliscript-scrollarea")) continue;
    edge = Math.min(edge, parent.getBoundingClientRect().top + parent.clientTop + parent.clientHeight);
    if (parent.hasAttribute("popover")) break;
  }
  return `0 ${Math.min(0, Math.max(top + EDGE, edge) - bottom)}px`;
}

function bindPointer(root: HTMLElement, areas: Map<HTMLElement, Area>, signal: AbortSignal): () => void {
  let hot: Rail | null = null;
  let drag: { rail: Rail; id: number; grab: number } | null = null;
  const rects = new Map<Rail, DOMRect>();
  const invalidate = () => rects.clear();

  function highlight(next: Rail | null): void {
    if (next === hot) return;
    hot?.element.removeAttribute("data-near");
    hot = next;
    hot?.element.setAttribute("data-near", "");
  }

  function hit(event: PointerEvent, margin: number): Rail | null {
    if (!areas.size) return null;
    for (const node of event.composedPath()) {
      if (node === root) break;
      if (!isHtmlElement(node)) continue;
      const area = areas.get(node);
      if (!area) continue;
      for (const rail of [area.y, area.x]) {
        if (!rail) continue;
        let r = rects.get(rail);
        if (!r) {
          r = rail.element.getBoundingClientRect();
          rects.set(rail, r);
        }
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
  root.addEventListener("scroll", invalidate, { ...options, passive: true });
  root.ownerDocument.defaultView?.addEventListener("scroll", invalidate, { signal, passive: true });
  root.ownerDocument.defaultView?.addEventListener("resize", invalidate, { signal });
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
    invalidate();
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

function measureArea(owner: HTMLElement, area: Area, horizontal: Set<Rail>): () => void {
  const width = owner.clientWidth;
  const height = owner.clientHeight;
  const style = owner.ownerDocument.defaultView?.getComputedStyle(owner);
  const visible = width > 0 && height > 0 && style && style.visibility === "visible";
  const x = visible && /^(auto|scroll)$/.test(style.overflowX) ? owner.scrollWidth - width : 0;
  const y = visible && /^(auto|scroll)$/.test(style.overflowY) ? owner.scrollHeight - height : 0;
  const floating = (owner.hasAttribute("popover") && owner.matches(":popover-open")) ||
    (owner.tagName === "DIALOG" && owner.matches(":modal"));
  const rtl = style?.direction === "rtl";
  const rect = floating ? owner.getBoundingClientRect() : null;
  const left = (rect?.left ?? owner.offsetLeft) + owner.clientLeft;
  const top = (rect?.top ?? owner.offsetTop) + owner.clientTop;
  const scrollTop = owner.scrollTop;
  const scrollLeft = Math.abs(owner.scrollLeft);
  const transform = floating ? "none" : style?.transform ?? "none";
  const zIndex = style?.zIndex === "auto" ? "1" : style?.zIndex ?? "1";
  const translate = x > 0 && owner.matches("pre,table,.biliscript-md-table-scroll")
    ? horizontalTranslation(owner) : "";

  function sync(axis: Axis, range: number, crossRange: number): void {
    const vertical = axis === "y";
    const size = vertical ? height : width;
    const inset = Math.min(area.compact ? 10 : 4, Math.floor(size / 8));
    const track = size - inset * 2 - (crossRange > 0 ? EDGE : 0);
    let rail = area[axis];
    if (range <= 0 || track < 2 || !rail?.element.isConnected ||
        rail.element.parentElement !== owner.parentElement || floating !== !!rail.element.popover) {
      disposeRail(rail);
      delete area[axis];
      if (range <= 0 || track < 2) return;
      rail = area[axis] = createRail(owner, axis, floating);
    }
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
    css.transform = transform;
    css.zIndex = zIndex;
    if (!vertical) {
      setPinTranslate(rail, translate);
      if (translate) horizontal.add(rail);
    }
    css.setProperty("--bs-scroll-length", `${length}px`);
    syncThumbAnim(rail);
    moveThumb(rail, vertical ? scrollTop : scrollLeft);
  }
  return () => {
    sync("y", y, x);
    sync("x", x, y);
  };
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
    mutations.observe(node, { attributeFilter: ["style"] });
    resize.observe(node);
    intersection.observe(node);
  }

  function clearRails(area: Area): void {
    if (area.x) horizontal.delete(area.x);
    disposeRail(area.x);
    disposeRail(area.y);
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
    const updates: Array<() => void> = [];
    for (const [node, area] of areas) {
      if (!root.contains(node)) updates.push(() => remove(node, area));
      else if (area.visible) updates.push(measureArea(node, area, horizontal));
    }
    for (const update of updates) update();
    releaseDetached();
  }

  function schedule(): void {
    if (!frame && !signal.aborted) frame = requestFrame(sync);
  }

  function insideArea(target: Node): boolean {
    const element = isHtmlElement(target) ? target : target.parentElement;
    const owner = element?.closest<HTMLElement>("[data-biliscript-scrollarea]");
    return !!owner && areas.has(owner);
  }

  const mutations = new win.MutationObserver(records => {
    for (const record of records) {
      const { target, attributeName } = record;
      if (attributeName === "style" && (!isHtmlElement(target) || !areas.has(target))) continue;
      if (record.type === "characterData" && !insideArea(target)) continue;
      if (attributeName === "class" && isHtmlElement(target)) {
        if (target.classList.contains("biliscript-reading-item") &&
            layoutClasses(record.oldValue ?? "") === layoutClasses(target.className)) continue;
        if (target.matches(selector)) register(target);
        else if (!insideArea(target)) continue;
      }
      if (record.type === "childList") {
        const nodes = [...record.addedNodes, ...record.removedNodes];
        if (nodes.every(node => isHtmlElement(node) && node.hasAttribute("data-biliscript-rail"))) continue;
        if (nodes.every(node => node.nodeType === Node.TEXT_NODE) && !insideArea(target)) continue;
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
    attributeOldValue: true, attributeFilter: ["hidden", "class", "open", "data-open", "data-compact", "data-right"]
  });
  root.querySelectorAll<HTMLElement>(selector).forEach(register);
  resize.observe(root);
  const releaseDetached = bindPointer(root, areas, signal);
  const scrolled = new Set<HTMLElement>();
  let scrollQueued = false;

  function flushScroll(): void {
    scrollQueued = false;
    if (signal.aborted || !scrolled.size) {
      scrolled.clear();
      return;
    }
    const targets = [...scrolled];
    scrolled.clear();
    const resized: Array<() => void> = [];
    const moves: Array<[Rail, number]> = [];
    const translations: Array<[Rail, string]> = [];
    for (const target of targets) {
      const area = areas.get(target);
      if (area?.y && area.y.range !== target.scrollHeight - target.clientHeight) {
        resized.push(measureArea(target, area, horizontal));
        continue;
      }
      if (area?.x) moves.push([area.x, offset(area.x)]);
      if (area?.y) moves.push([area.y, offset(area.y)]);
    }
    for (const rail of horizontal) {
      if (targets.some(target => target !== rail.owner && target.contains(rail.owner))) {
        translations.push([rail, horizontalTranslation(rail.owner)]);
      }
    }
    for (const update of resized) update();
    for (const [rail, position] of moves) moveThumb(rail, position);
    for (const [rail, translate] of translations) setPinTranslate(rail, translate);
  }

  const options = { capture: true, passive: true, signal };
  root.addEventListener("scroll", (event) => {
    if (!isHtmlElement(event.target)) return;
    scrolled.add(event.target);
    if (!scrollQueued) {
      scrollQueued = true;
      queueMicrotask(flushScroll);
    }
  }, options);
  for (const type of ["input", "toggle", "load"]) {
    root.addEventListener(type, schedule, options);
  }
  root.addEventListener("transitionend", event => {
    if (!isHtmlElement(event.target)) return;
    if (/^(?:min-|max-)?(?:height|width)$|^(?:padding|margin|grid-template-|visibility)/.test(event.propertyName) ||
        (["transform", "translate"].includes(event.propertyName) &&
          (areas.has(event.target) || event.target.querySelector("[data-biliscript-scrollarea]")))) schedule();
  }, options);
  root.addEventListener("animationend", event => {
    if (isHtmlElement(event.target) && areas.has(event.target)) schedule();
  }, options);
  win.addEventListener("resize", schedule, { signal });
  return () => {
    scrolled.clear();
    controller.abort();
    mutations.disconnect();
    resize.disconnect();
    intersection.disconnect();
    win.cancelAnimationFrame(frame);
    for (const [node, area] of areas) remove(node, area);
  };
}
