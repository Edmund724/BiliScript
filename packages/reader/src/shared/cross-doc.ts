import {
  activeById,
  getActiveReaderDocument,
  getActiveReaderWindow,
  getOpenerDocument,
  getOpenerWindow,
  isReaderDetached,
  onActiveHostChange,
} from "./active-host.js";

export interface ActiveAnimationFrameHandle {
  cancel(): void;
  window: Window;
}

export interface MigratingFrameHandle {
  cancel(): void;
}

export interface ScheduleMigratingFrameOptions {
  targetNode?: Node | null;
  preferredWin?: Window | null;
  fallbackMs?: number;
}

export function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    typeof value.nodeType === "number"
  );
}

export function isElementNode(value: unknown): value is Element {
  return isNode(value) && value.nodeType === 1;
}

export function isHtmlElement(value: unknown): value is HTMLElement {
  return isElementNode(value) && "style" in value && typeof value.style !== "undefined";
}

export function isTextNode(value: unknown): value is Text {
  return isNode(value) && value.nodeType === 3;
}

export function isTagElement<K extends keyof HTMLElementTagNameMap>(
  value: unknown,
  tag: K
): value is HTMLElementTagNameMap[K] {
  return (
    isHtmlElement(value) &&
    typeof value.tagName === "string" &&
    value.tagName.toLowerCase() === tag
  );
}

export function isHtmlButton(value: unknown): value is HTMLButtonElement {
  return isTagElement(value, "button");
}

export function isEditableTarget(value: unknown): boolean {
  if (!isHtmlElement(value)) {
    return false;
  }
  const tag = typeof value.tagName === "string" ? value.tagName.toLowerCase() : "";
  if (tag === "input" || tag === "textarea" || Boolean(value.isContentEditable)) {
    return true;
  }
  const prop = typeof value.contentEditable === "string" ? value.contentEditable.toLowerCase() : "";
  if (prop === "true" || prop === "plaintext-only") {
    return true;
  }
  const attr = value.getAttribute("contenteditable");
  if (attr === null) {
    return false;
  }
  const normalized = attr.toLowerCase();
  return normalized === "" || normalized === "true" || normalized === "plaintext-only";
}

export function isBlobLike(value: unknown): value is Blob {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return true;
  }
  const activeWin = getActiveReaderWindow() as Window & { Blob?: typeof Blob };
  if (typeof activeWin?.Blob === "function" && value instanceof activeWin.Blob) {
    return true;
  }
  return (
    "size" in value &&
    typeof value.size === "number" &&
    "type" in value &&
    typeof value.type === "string" &&
    "arrayBuffer" in value &&
    typeof value.arrayBuffer === "function"
  );
}

export function resolveNodeDocument(node?: Node | null): Document {
  if (node) {
    if (node.nodeType === 9) {
      return node as Document;
    }
    if (node.ownerDocument) {
      return node.ownerDocument;
    }
  }
  return getActiveReaderDocument();
}

export function resolveNodeWindow(node?: Node | null): Window {
  return resolveNodeDocument(node).defaultView ?? getActiveReaderWindow();
}

export function resolveCreationDocument(node?: Node | null): Document {
  const doc = resolveNodeDocument(node);
  if (isReaderDetached() && doc === getActiveReaderDocument()) {
    return getOpenerDocument();
  }
  return doc;
}

// 划词会读取 Range 的文本端点。搬移前需在主文档创建这些节点的 JS 包装，否则端点会持有子窗口。
export function collectOpenerRealmNodes(root: ParentNode): Node[] {
  const walker = resolveNodeDocument(root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node);
  }
  return nodes;
}

export function setInnerHtmlPreservingOpenerRealm(
  container: HTMLElement,
  html: string,
  onBeforeMount?: (staging: HTMLElement) => void
): Node[] {
  const creationDoc = resolveCreationDocument(container);
  if (creationDoc === container.ownerDocument) {
    container.innerHTML = html;
    onBeforeMount?.(container);
    return [];
  }
  const staging = creationDoc.createElement("div");
  staging.innerHTML = html;
  const wrapped = collectOpenerRealmNodes(staging);
  onBeforeMount?.(staging);
  container.replaceChildren(...Array.from(staging.childNodes));
  return wrapped;
}

export function createActiveEvent(
  type: string,
  init?: EventInit,
  target?: Node | null
): Event {
  try {
    const win = target ? resolveNodeWindow(target) : getActiveReaderWindow();
    const EventCtor = (win as (Window & { Event?: typeof Event }) | null)?.Event;
    if (typeof EventCtor === "function") {
      return new EventCtor(type, init);
    }
  } catch {
  }
  return new Event(type, init);
}

export function dispatchCrossDocEvent(
  target: EventTarget,
  type: string,
  init?: EventInit
): boolean {
  const event = createActiveEvent(type, init, isNode(target) ? target : null);
  return target.dispatchEvent(event);
}

export function prefersActiveReducedMotion(target?: Node | null): boolean {
  try {
    const win = target ? resolveNodeWindow(target) : getActiveReaderWindow();
    if (!win || win.closed || typeof win.matchMedia !== "function") {
      return false;
    }
    return Boolean(win.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

export function requireActiveById(id: string): HTMLElement;
export function requireActiveById<K extends keyof HTMLElementTagNameMap>(
  id: string,
  tag: K
): HTMLElementTagNameMap[K];
export function requireActiveById(
  id: string,
  tag?: keyof HTMLElementTagNameMap
): HTMLElement {
  const node = tag !== undefined ? activeById(id, tag) : activeById(id);
  if (!node) {
    throw new Error(`Missing node: ${id}`);
  }
  return node;
}

export function safeRemoveListener(
  target: EventTarget | null | undefined,
  type: string,
  listener: EventListenerOrEventListenerObject | ((event: never) => void) | null | undefined,
  options?: boolean | EventListenerOptions
): void {
  if (!target || !listener) {
    return;
  }
  try {
    target.removeEventListener(type, listener as EventListener, options);
  } catch {
  }
}

export function writeActiveClipboardText(
  text: string,
  preferredWin?: Window | null
): Promise<void> {
  const primaryWin = preferredWin ?? getActiveReaderWindow();
  const openerWin = getOpenerWindow();
  const primaryClipboard = primaryWin?.navigator?.clipboard;
  const fallbackClipboard =
    openerWin !== primaryWin ? openerWin?.navigator?.clipboard : undefined;
  const validFallback =
    fallbackClipboard && typeof fallbackClipboard.writeText === "function"
      ? fallbackClipboard
      : null;

  if (primaryClipboard && typeof primaryClipboard.writeText === "function") {
    try {
      const attempt = Promise.resolve(primaryClipboard.writeText(text));
      if (!validFallback) {
        return attempt;
      }
      return attempt.catch((primaryError) => {
        try {
          return Promise.resolve(validFallback.writeText(text)).catch(() => {
            throw primaryError;
          });
        } catch {
          throw primaryError;
        }
      });
    } catch (error) {
      if (validFallback) {
        try {
          return Promise.resolve(validFallback.writeText(text));
        } catch {
          return Promise.reject(error);
        }
      }
      return Promise.reject(error);
    }
  }
  if (validFallback) {
    try {
      return Promise.resolve(validFallback.writeText(text));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return Promise.reject(new Error("Clipboard API unavailable"));
}

export function scheduleActiveAnimationFrame(
  callback: FrameRequestCallback,
  preferredWin?: Window | null
): ActiveAnimationFrameHandle {
  const targetWin = preferredWin ?? getActiveReaderWindow();
  let usedTargetWin = false;
  let id: number;
  try {
    if (typeof targetWin?.requestAnimationFrame === "function") {
      id = targetWin.requestAnimationFrame(callback);
      usedTargetWin = true;
    } else {
      id = requestAnimationFrame(callback);
    }
  } catch {
    id = requestAnimationFrame(callback);
  }
  let cancelled = false;
  return {
    window: targetWin,
    cancel() {
      if (cancelled) {
        return;
      }
      cancelled = true;
      if (usedTargetWin) {
        try {
          if (typeof targetWin?.cancelAnimationFrame === "function") {
            targetWin.cancelAnimationFrame(id);
            return;
          }
        } catch {
        }
      }
      try {
        cancelAnimationFrame(id);
      } catch {
      }
    },
  };
}

export function scheduleNodeTimeout(node: Node, callback: () => void, delayMs: number): () => void {
  let cancelTimer: (() => void) | undefined;
  let active = true;
  const run = () => {
    if (!active) return;
    active = false;
    cancelTimer = undefined;
    callback();
  };

  try {
    const win = resolveNodeWindow(node);
    if (isLiveWindow(win) && typeof win.setTimeout === "function") {
      const id = win.setTimeout(run, delayMs);
      cancelTimer = () => win.clearTimeout(id);
    }
  } catch {
  }
  if (!cancelTimer) {
    const id = setTimeout(run, delayMs);
    cancelTimer = () => clearTimeout(id);
  }

  return () => {
    if (!active) return;
    active = false;
    try {
      cancelTimer?.();
    } catch {
    }
    cancelTimer = undefined;
  };
}

function isLiveWindow(win: Window | null | undefined): win is Window {
  if (!win) {
    return false;
  }
  try {
    return win.closed !== true;
  } catch {
    return false;
  }
}

function resolveMigratingInitialWindow(options?: ScheduleMigratingFrameOptions): Window | null {
  if (options?.preferredWin) {
    return options.preferredWin;
  }
  if (options?.targetNode && isNode(options.targetNode)) {
    try {
      const nodeWin = resolveNodeWindow(options.targetNode);
      if (isLiveWindow(nodeWin)) {
        return nodeWin;
      }
    } catch {
    }
  }
  return getActiveReaderWindow();
}

function currentTimestamp(): number {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
  } catch {
  }
  return Date.now();
}

export function scheduleMigratingFrame(
  callback: FrameRequestCallback,
  options?: ScheduleMigratingFrameOptions
): MigratingFrameHandle {
  const fallbackMs =
    typeof options?.fallbackMs === "number" && options.fallbackMs >= 0 ? options.fallbackMs : 16;
  let settled = false;
  let attemptId = 0;
  let cancelCurrent: (() => void) | null = null;
  let stopHostWatch: (() => void) | null = null;

  const cleanup = () => {
    stopHostWatch?.();
    stopHostWatch = null;
    const cancel = cancelCurrent;
    cancelCurrent = null;
    if (cancel) {
      try {
        cancel();
      } catch {
      }
    }
  };

  const scheduleOn = (candidateWin: Window | null | undefined) => {
    if (settled) {
      return;
    }
    const prevCancel = cancelCurrent;
    cancelCurrent = null;
    if (prevCancel) {
      try {
        prevCancel();
      } catch {
      }
    }

    const token = ++attemptId;
    const targetWin = isLiveWindow(candidateWin) ? candidateWin : getActiveReaderWindow();
    const onFire = (time: number) => {
      if (settled || token !== attemptId) {
        return;
      }
      settled = true;
      cancelCurrent = null;
      stopHostWatch?.();
      stopHostWatch = null;
      callback(time);
    };

    let hasWinRaf = false;
    try {
      hasWinRaf = isLiveWindow(targetWin) && typeof targetWin.requestAnimationFrame === "function";
    } catch {
      hasWinRaf = false;
    }

    if (hasWinRaf && targetWin) {
      let rafId: number | null = null;
      try {
        rafId = targetWin.requestAnimationFrame(onFire);
      } catch {
        rafId = null;
      }
      if (rafId !== null) {
        const activeRafId = rafId;
        if (!settled && token === attemptId) {
          let cancelledAttempt = false;
          cancelCurrent = () => {
            if (cancelledAttempt) {
              return;
            }
            cancelledAttempt = true;
            try {
              if (typeof targetWin.cancelAnimationFrame === "function") {
                targetWin.cancelAnimationFrame(activeRafId);
                return;
              }
            } catch {
            }
            try {
              cancelAnimationFrame(activeRafId);
            } catch {
            }
          };
        }
        return;
      }
    }

    let winTimerId: number | null = null;
    let globalTimerId: ReturnType<typeof setTimeout> | null = null;
    const runFallback = () => onFire(currentTimestamp());
    try {
      if (isLiveWindow(targetWin) && typeof targetWin.setTimeout === "function") {
        winTimerId = targetWin.setTimeout(runFallback, fallbackMs);
      } else {
        globalTimerId = setTimeout(runFallback, fallbackMs);
      }
    } catch {
      globalTimerId = setTimeout(runFallback, fallbackMs);
    }

    if (!settled && token === attemptId) {
      let cancelledAttempt = false;
      cancelCurrent = () => {
        if (cancelledAttempt) {
          return;
        }
        cancelledAttempt = true;
        if (winTimerId !== null && targetWin) {
          try {
            targetWin.clearTimeout(winTimerId);
            return;
          } catch {
          }
        }
        try {
          if (globalTimerId !== null) {
            clearTimeout(globalTimerId);
          } else if (winTimerId !== null) {
            clearTimeout(winTimerId);
          }
        } catch {
        }
      };
    }
  };

  scheduleOn(resolveMigratingInitialWindow(options));

  if (!settled) {
    stopHostWatch = onActiveHostChange((ctx) => {
      if (settled) {
        stopHostWatch?.();
        stopHostWatch = null;
        return;
      }
      scheduleOn(ctx.win);
    });
  }

  return {
    cancel() {
      if (settled) {
        return;
      }
      settled = true;
      attemptId += 1;
      cleanup();
    },
  };
}

export function yieldToActiveMainThread(): Promise<void> {
  const activeWin = getActiveReaderWindow();
  const liveWin = isLiveWindow(activeWin) ? activeWin : null;
  if (liveWin) {
    try {
      const schedulerApi = (
        liveWin as Window & { scheduler?: { yield?: () => Promise<void> } }
      ).scheduler;
      if (typeof schedulerApi?.yield === "function") {
        return schedulerApi.yield();
      }
    } catch {
    }
  } else {
    try {
      const globalScheduler = (
        globalThis as typeof globalThis & { scheduler?: { yield?: () => Promise<void> } }
      ).scheduler;
      if (typeof globalScheduler?.yield === "function") {
        return globalScheduler.yield();
      }
    } catch {
    }
  }
  return new Promise((resolve) => {
    if (liveWin) {
      try {
        if (typeof liveWin.setTimeout === "function") {
          liveWin.setTimeout(resolve, 0);
          return;
        }
      } catch {
      }
    }
    setTimeout(resolve, 0);
  });
}
