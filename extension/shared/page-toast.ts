export const UNSUPPORTED_PAGE_TOAST_DURATION_MS = 6000;

interface UnsupportedPageToastSlot {
  el: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
}

declare global {
  var __BILISCRIPT_UNSUPPORTED_PAGE_TOAST__: UnsupportedPageToastSlot | undefined;
}

export function renderUnsupportedPageToast(message: string, durationMs: number): void {
  const TOAST_SLOT_KEY = "__BILISCRIPT_UNSUPPORTED_PAGE_TOAST__";
  const previous = globalThis[TOAST_SLOT_KEY];
  if (previous) {
    clearTimeout(previous.timer);
    if (previous.el.isConnected) {
      previous.el.textContent = message;
      previous.timer = setTimeout(() => previous.el.remove(), durationMs);
      return;
    }
  }
  const el = document.createElement("div");
  el.id = "biliscript-unsupported-toast";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.textContent = message;
  el.style.cssText = [
    "position:fixed",
    "top:16px",
    "left:50%",
    "transform:translateX(-50%)",
    "z-index:2147483000",
    "box-sizing:border-box",
    "max-width:80vw",
    "padding:10px 18px",
    "border-radius:8px",
    "corner-shape:superellipse(1.25)",
    "background:rgba(24,25,28,0.92)",
    "color:#ffffff",
    "font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    "box-shadow:0 4px 16px rgba(0,0,0,0.25)",
    "pointer-events:none"
  ].join(";");
  (document.body || document.documentElement).appendChild(el);
  globalThis[TOAST_SLOT_KEY] = {
    el,
    timer: setTimeout(() => el.remove(), durationMs)
  };
}
