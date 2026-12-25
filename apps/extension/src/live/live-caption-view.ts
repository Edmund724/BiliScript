import { SENSEVOICE_SMALL_INT8_SPEC } from "../asr/offline-model-registry.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { captionStyles } from "./live-caption-view-styles.js";

const HISTORY_MS = 30_000;

function element<T extends keyof HTMLElementTagNameMap>(tag: T, name: string) {
  const node = document.createElement(tag);
  node.className = "biliscript-live-caption-" + name;
  return node;
}

function button(name: string, label: string, click: () => void) {
  const node = element("button", name);
  node.type = "button";
  node.textContent = label;
  node.addEventListener("click", (event) => {
    if (event.isTrusted) click();
  });
  return node;
}

function bindDrag(handle: HTMLElement, panel: HTMLElement, stage: HTMLElement, toggle: () => void): void {
  let pointer: { id: number; x: number; y: number; left: number; top: number } | null = null;
  let moved = false;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const rect = panel.getBoundingClientRect();
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    moved = false;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
    }
  });
  handle.addEventListener("pointermove", (event) => {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    const host = stage.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    const percent = (value: number, range: number) => Math.min(100, Math.max(0, 100 * value / Math.max(1, range))) + "%";
    panel.style.setProperty("--lc-x", percent(pointer.left + dx - host.left, host.width - rect.width));
    panel.style.setProperty("--lc-y", percent(pointer.top + dy - host.top, host.height - rect.height));
  });
  handle.addEventListener("lostpointercapture", () => { pointer = null; });
  handle.addEventListener("click", (event) => {
    if (event.detail === 0 || !moved) toggle();
  });
}

export interface CaptionViewShowOptions {
  missing?: boolean;
  source?: string;
  retryable?: boolean;
  canSwitch?: boolean;
  error?: boolean;
}

export function createCaptionView(
  toggle: () => void,
  download: () => void,
  stop: () => void,
  retry: () => void,
  switchPlatform: () => void
) {
  const style = document.createElement("style");
  style.textContent = captionStyles;
  document.head.append(style);
  const controls = element("div", "controls");
  const stage = element("div", "stage");
  for (const root of [controls, stage]) {
    root.dataset.biliscriptExtensionNode = "live-caption";
    for (const type of ["click", "dblclick", "pointerdown", "mousedown", "keydown", "keyup"]) {
      root.addEventListener(type, (event) => event.stopPropagation());
    }
  }
  const trigger = button("toggle", "字幕", toggle);
  trigger.setAttribute("aria-label", "本地实时字幕");
  trigger.setAttribute("aria-pressed", "false");
  const options = element("div", "options");
  const panel = element("div", "overlay");
  const source = element("div", "source");
  source.hidden = true;
  const history = element("div", "history");
  const line = element("button", "text");
  line.type = "button";
  line.title = "拖动调整位置，点击回看最近 30 秒";
  const words = document.createElement("span");
  line.append(words);
  const notice = element("div", "notice");
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const modelMiB = Math.round(SENSEVOICE_SMALL_INT8_SPEC.totalBytes / (1024 * 1024));
  const install = button("download", "下载模型（约 " + modelMiB + " MiB）", download);
  const retryButton = button("retry", "重试", retry);
  retryButton.hidden = true;
  const switchButton = button("switch", "切换平台", switchPlatform);
  switchButton.hidden = true;
  const dismiss = button("dismiss", "关闭", stop);
  notice.append(status, install, retryButton, switchButton, dismiss);
  panel.append(source, history, line, notice);
  stage.append(panel);
  const sizes = [["小", 0.85], ["中", 1], ["大", 1.3]] as const;
  for (const [name, factor] of sizes) {
    const choice = button("size", name, () => {
      panel.style.setProperty("--lc-scale", String(factor));
      for (const btn of options.querySelectorAll(".biliscript-live-caption-size")) {
        btn.setAttribute("aria-pressed", String(btn === choice));
      }
    });
    choice.setAttribute("aria-label", "字幕字号" + name);
    choice.setAttribute("aria-pressed", String(factor === 1));
    options.append(choice);
  }
  const solid = button("solid", "实底", () => {
    solid.setAttribute("aria-pressed", String(panel.toggleAttribute("data-solid")));
  });
  solid.setAttribute("aria-pressed", "false");
  options.append(solid);
  controls.append(trigger, options);
  trigger.addEventListener("keydown", (event) => {
    if (!controls.hasAttribute("data-dismissed")) return;
    if (event.key === "ArrowDown" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      controls.removeAttribute("data-dismissed");
      controls.setAttribute("data-focus-open", "");
      options.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  });
  controls.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    controls.setAttribute("data-dismissed", "");
    trigger.focus({ preventScroll: true });
  });
  controls.addEventListener("mouseenter", () => controls.removeAttribute("data-dismissed"));
  controls.addEventListener("focusin", (event) => {
    controls.toggleAttribute("data-focus-open", event.target !== trigger || trigger.matches(":focus-visible"));
  });
  controls.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && controls.contains(event.relatedTarget)) return;
    controls.removeAttribute("data-focus-open");
    controls.removeAttribute("data-dismissed");
  });

  const setReduced = (value: unknown) => panel.toggleAttribute("data-reduced", value === true);
  void chrome.storage.sync.get("reduceTransparency").then((r) => setReduced(r.reduceTransparency), () => {});
  const unwatch = watchStorageKeys((changes) => setReduced(changes.reduceTransparency?.newValue), {
    sync: ["reduceTransparency"]
  });

  const entries: { at: number; text: string }[] = [];
  const finalizedIds = new Set<string>();
  let draft = "";
  let expiry: number | undefined;
  let expanded = false;
  let sourceLabel = "";

  function render() {
    const now = performance.now();
    window.clearTimeout(expiry);
    while (entries[0] && now - entries[0].at >= HISTORY_MS) entries.shift();
    const oldest = entries[0];
    if (oldest) expiry = window.setTimeout(render, Math.ceil(HISTORY_MS - (now - oldest.at)));
    const latest = entries.slice(draft ? -1 : -2).map((entry) => entry.text);
    if (draft) latest.push(draft);
    if (!latest.length) expanded = false;
    const showHistory = expanded && latest.length > 0;
    history.hidden = !showHistory;
    history.textContent = showHistory ? [...entries.map((entry) => entry.text), draft].filter(Boolean).join("\n") : "";
    line.setAttribute("aria-expanded", String(expanded));
    line.hidden = !latest.length;
    words.textContent = expanded ? "返回实时字幕" : latest.join("\n");
    panel.hidden = line.hidden && notice.hidden && source.hidden;
  }

  function show(message: string, options: CaptionViewShowOptions = {}) {
    if (options.source !== undefined) {
      sourceLabel = options.source;
      source.textContent = sourceLabel;
      source.hidden = !sourceLabel;
    }
    notice.hidden = !message;
    notice.dataset.error = options.error === true ? "true" : "false";
    status.textContent = message;
    install.hidden = options.missing !== true;
    retryButton.hidden = options.retryable !== true;
    switchButton.hidden = options.canSwitch !== true;
    render();
  }

  bindDrag(line, panel, stage, () => {
    expanded = !expanded;
    render();
    if (expanded) history.scrollTop = history.scrollHeight;
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !expanded) return;
    event.preventDefault();
    expanded = false;
    render();
    line.focus({ preventScroll: true });
  });

  function clear() {
    entries.length = 0;
    finalizedIds.clear();
    draft = "";
    expanded = false;
    sourceLabel = "";
    source.textContent = "";
    source.hidden = true;
    show("");
  }
  clear();

  return {
    controls,
    stage,
    show,
    clear,
    setActive(enabled: boolean) {
      trigger.setAttribute("aria-pressed", String(enabled));
    },
    caption(text: string, final: boolean, id?: string) {
      const captionId = typeof id === "string" && id ? id : "";
      if (captionId && finalizedIds.has(captionId)) return;
      if (final) {
        if (captionId) finalizedIds.add(captionId);
        if (text) entries.push({ at: performance.now(), text });
        draft = "";
      } else {
        draft = text;
      }
      show("");
    },
    dispose() {
      clear();
      unwatch();
      controls.remove();
      stage.remove();
      style.remove();
    }
  };
}
