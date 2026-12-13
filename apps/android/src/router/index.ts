import { native } from "../plugins/reader.js";

interface Page {
  element: HTMLElement;
  dispose?(): void;
  back?(): boolean;
  trigger?: HTMLElement;
}

export function createRouter(app: HTMLElement, report: (error: unknown) => void) {
  const stack: Page[] = [];

  function removeTop() {
    const page = stack.pop();
    page?.dispose?.();
    page?.element.remove();
    return page;
  }

  function push(page: Page, replace = false) {
    if (replace) removeTop();
    const current = stack.at(-1);
    if (current) {
      if (document.activeElement instanceof HTMLElement) current.trigger = document.activeElement;
      current.element.hidden = true;
    }
    stack.push(page);
    app.append(page.element);
    page.element.tabIndex = -1;
    page.element.focus();
  }

  function back() {
    if (stack.at(-1)?.back?.()) return;
    if (stack.length <= 1) {
      void native.finish().catch(report);
      return;
    }
    removeTop();
    const current = stack.at(-1);
    if (!current) return;
    current.element.hidden = false;
    (current.trigger ?? current.element).focus({ preventScroll: true });
  }

  function clear() {
    while (stack.length) removeTop();
  }

  return { push, back, clear, current: () => stack.at(-1)?.element };
}
