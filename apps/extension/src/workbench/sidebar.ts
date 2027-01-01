import { renderUiIcon, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import { element } from "./controls.js";

const WIDTH_STORAGE_KEY = "biliscript.workbench.sidebarWidth";
const COLLAPSED_STORAGE_KEY = "biliscript.workbench.sidebarCollapsed";
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_DEFAULT_WIDTH = 256;
const KEYBOARD_STEP = 16;
const WIDTH_PROPERTY = "--wb-sidebar-user-width";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
  }
}

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, width)));
}

function renderToggleIcon(button: HTMLButtonElement, collapsed: boolean): void {
  const icon: UiIconName = collapsed ? "panelLeftOpen" : "panelLeftClose";
  button.replaceChildren();
  button.insertAdjacentHTML("afterbegin", renderUiIcon(icon, { size: 18 }));
}

export function mountSidebar(): void {
  const body = document.body;
  const sidebar = element("sidebar");
  const resizer = element("sidebar-resizer");
  const collapse = element<HTMLButtonElement>("collapse");

  function renderedWidth(): number {
    const rect = sidebar.getBoundingClientRect().width;
    if (rect > 0) return Math.round(rect);
    const inline = Number.parseFloat(body.style.getPropertyValue(WIDTH_PROPERTY));
    if (Number.isFinite(inline) && inline > 0) return Math.round(inline);
    return SIDEBAR_DEFAULT_WIDTH;
  }

  function applyWidth(width: number, persist: boolean): number {
    const clamped = clampSidebarWidth(width);
    body.style.setProperty(WIDTH_PROPERTY, clamped + "px");
    resizer.setAttribute("aria-valuenow", String(clamped));
    if (persist) writeStored(WIDTH_STORAGE_KEY, String(clamped));
    return clamped;
  }

  function syncToggle(collapsed: boolean): void {
    const label = collapsed ? "展开侧栏" : "收起侧栏";
    collapse.setAttribute("aria-label", label);
    collapse.title = label;
    collapse.setAttribute("aria-expanded", String(!collapsed));
    renderToggleIcon(collapse, collapsed);
  }

  function setCollapsed(collapsed: boolean, persist: boolean): void {
    if (collapsed) body.dataset.sidebarCollapsed = "1";
    else delete body.dataset.sidebarCollapsed;
    syncToggle(collapsed);
    if (persist) writeStored(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  }

  let session: { pointerId: number; startX: number; startWidth: number } | null = null;

  function endDrag(event: PointerEvent, persist: boolean): void {
    if (!session || event.pointerId !== session.pointerId) return;
    const width = persist ? renderedWidth() : session.startWidth;
    const current = applyWidth(width, persist);
    session = null;
    delete body.dataset.sidebarResizing;
    try {
      resizer.releasePointerCapture(event.pointerId);
    } catch {
    }
    resizer.setAttribute("aria-valuenow", String(current));
  }

  resizer.addEventListener("pointerdown", event => {
    if (event.button !== 0 || body.dataset.sidebarCollapsed === "1") return;
    if (window.matchMedia?.("(max-width: 720px)")?.matches) return;
    session = { pointerId: event.pointerId, startX: event.clientX, startWidth: renderedWidth() };
    body.dataset.sidebarResizing = "1";
    try {
      resizer.setPointerCapture(event.pointerId);
    } catch {
    }
    event.preventDefault();
  });

  window.addEventListener("pointermove", event => {
    if (!session || event.pointerId !== session.pointerId) return;
    applyWidth(session.startWidth + event.clientX - session.startX, false);
    event.preventDefault();
  });

  window.addEventListener("pointerup", event => endDrag(event, true));
  window.addEventListener("pointercancel", event => endDrag(event, true));

  resizer.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? KEYBOARD_STEP : -KEYBOARD_STEP;
    applyWidth(renderedWidth() + delta, true);
  });

  collapse.onclick = () => setCollapsed(body.dataset.sidebarCollapsed !== "1", true);

  const storedWidth = Number(readStored(WIDTH_STORAGE_KEY));
  if (Number.isFinite(storedWidth) && storedWidth > 0) applyWidth(storedWidth, false);
  setCollapsed(readStored(COLLAPSED_STORAGE_KEY) === "1", false);
  resizer.setAttribute("aria-valuenow", String(renderedWidth()));
}
