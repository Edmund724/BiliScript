import {
  activeById,
  getActiveReaderDocument,
  getActiveReaderWindow,
  getOpenerDocument,
  registerDetachedDocumentCleanup,
} from "../shared/active-host.js";
import type { ReaderClient } from "../host/session.js";
import {
  isElementNode,
  isHtmlButton,
  isHtmlElement,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow,
  scheduleActiveAnimationFrame,
  type ActiveAnimationFrameHandle,
} from "../shared/cross-doc.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  READING_CLOSE_ICON,
  READING_COPY_ICON,
  READING_CHECK_ICON,
  READING_DOWNLOAD_ICON
} from "../ui/reading-icons.js";
import {
  QUOTE_CARD_CANONICAL_HEIGHT,
  QUOTE_CARD_CANONICAL_RADIUS,
  QUOTE_CARD_CANONICAL_WIDTH,
  QUOTE_CARD_PATTERNS,
  QUOTE_CARD_PRESETS,
  type QuoteCardExportOptions,
  type QuoteCardTextMeasurer,
  type QuotePatternId,
  buildContinuousCornerSvgPath,
  createQuoteCardTextMeasurer,
  getQuoteShareNoiseDataUrl,
  getQuoteSharePatternSvg,
  layoutQuoteCardText,
  renderQuoteCardBase64,
  renderQuoteCardBlob,
  copyQuoteCardBlobToClipboard,
  downloadQuoteCardBlob
} from "./quote-share-export.js";
import { ids } from "./state.js";
import { mountPanelModalShell, type PanelModalShell } from "../ui/focus-scope.js";

export interface OpenQuoteShareModalOptions {
  content: string;
  preset?: string;
  pattern?: QuotePatternId;
  triggerEl?: HTMLElement | null;
  exportImage?: (mode: "clipboard" | "download") => Promise<boolean>;
}

interface SpringPoint2D {
  x: number;
  y: number;
}

interface Spring2DInstance {
  setTarget(x: number, y: number): void;
  stop(): void;
}

interface QuoteShareModalState {
  open: boolean;
  content: string;
  activePreset: string;
  activePattern: QuotePatternId;
  host: HTMLElement | null;
  shell: PanelModalShell | null;
  spring: Spring2DInstance | null;
  resizeObserver: ResizeObserver | null;
  lastCardWidth: number;
  lastCardHeight: number;
  copying: boolean;
  downloading: boolean;
  stopDocCleanup: (() => void) | null;
  sessionEpoch: number;
  feedbackTimers: Set<ReturnType<typeof setTimeout>>;
}

const state: QuoteShareModalState = {
  open: false,
  content: "",
  activePreset: "mist-deep-sea",
  activePattern: "none",
  host: null,
  shell: null,
  spring: null,
  resizeObserver: null,
  lastCardWidth: 0,
  lastCardHeight: 0,
  copying: false,
  downloading: false,
  stopDocCleanup: null,
  sessionEpoch: 0,
  feedbackTimers: new Set()
};

function solveSpring1D(
  current: number,
  velocity: number,
  target: number,
  dt: number,
  stiffness = 70,
  dampingRatio = 0.86
): [newPos: number, newVel: number] {
  if (dt <= 0) {
    return [current, velocity];
  }

  const p0 = current - target;
  const v0 = velocity;
  const w0 = Math.sqrt(Math.max(0.0001, stiffness));
  const alpha = dampingRatio * w0;

  if (dampingRatio < 1) {
    const wd = w0 * Math.sqrt(1 - dampingRatio * dampingRatio);
    const decay = Math.exp(-alpha * dt);
    const cosVal = Math.cos(wd * dt);
    const sinVal = Math.sin(wd * dt);

    const b = (v0 + alpha * p0) / wd;
    const pNew = decay * (p0 * cosVal + b * sinVal);
    const vNew = -alpha * pNew + decay * (-p0 * wd * sinVal + (v0 + alpha * p0) * cosVal);

    return [target + pNew, vNew];
  }

  if (dampingRatio === 1) {
    const decay = Math.exp(-alpha * dt);
    const c1 = p0;
    const c2 = v0 + alpha * p0;
    const pNew = decay * (c1 + c2 * dt);
    const vNew = decay * (v0 - alpha * c2 * dt);
    return [target + pNew, vNew];
  }

  const w1 = w0 * Math.sqrt(dampingRatio * dampingRatio - 1);
  const r1 = -alpha + w1;
  const r2 = -alpha - w1;
  const c2 = (v0 - r1 * p0) / (r2 - r1);
  const c1 = p0 - c2;
  const pNew = c1 * Math.exp(r1 * dt) + c2 * Math.exp(r2 * dt);
  const vNew = c1 * r1 * Math.exp(r1 * dt) + c2 * r2 * Math.exp(r2 * dt);
  return [target + pNew, vNew];
}

function createSpring2D(options: {
  stiffness?: number;
  dampingRatio?: number;
  precision?: number;
  velocityPrecision?: number;
  getWindow?: () => Window;
  onUpdate?: (pos: SpringPoint2D) => void;
}): Spring2DInstance {
  const stiffness = options.stiffness ?? 70;
  const dampingRatio = options.dampingRatio ?? 0.86;
  const precision = options.precision ?? 0.002;
  const velPrecision = options.velocityPrecision ?? 0.005;

  let currentX = 0;
  let currentY = 0;
  let targetX = 0;
  let targetY = 0;
  let velX = 0;
  let velY = 0;
  let settled = true;
  let rafHandle: ActiveAnimationFrameHandle | null = null;
  let lastTimestamp = 0;

  function step(dt: number): void {
    if (settled) {
      return;
    }

    const safeDt = Math.max(0.001, Math.min(0.064, dt));
    const [nextX, nextVx] = solveSpring1D(currentX, velX, targetX, safeDt, stiffness, dampingRatio);
    const [nextY, nextVy] = solveSpring1D(currentY, velY, targetY, safeDt, stiffness, dampingRatio);

    currentX = nextX;
    velX = nextVx;
    currentY = nextY;
    velY = nextVy;

    const diffX = Math.abs(currentX - targetX);
    const diffY = Math.abs(currentY - targetY);
    const speedX = Math.abs(velX);
    const speedY = Math.abs(velY);

    if (diffX < precision && diffY < precision && speedX < velPrecision && speedY < velPrecision) {
      currentX = targetX;
      currentY = targetY;
      velX = 0;
      velY = 0;
      settled = true;
    }
  }

  function tick(timestamp: number): void {
    if (lastTimestamp === 0) {
      lastTimestamp = timestamp;
    }
    const dt = (timestamp - lastTimestamp) / 1000;
    lastTimestamp = timestamp;

    step(dt);
    options.onUpdate?.({ x: currentX, y: currentY });

    if (settled) {
      rafHandle = null;
      lastTimestamp = 0;
      return;
    }

    rafHandle = scheduleActiveAnimationFrame(tick, options.getWindow?.() ?? getActiveReaderWindow());
  }

  function setTarget(x: number, y: number): void {
    if (targetX === x && targetY === y) {
      return;
    }
    targetX = x;
    targetY = y;
    settled = false;
    if (rafHandle === null) {
      lastTimestamp = 0;
      rafHandle = scheduleActiveAnimationFrame(tick, options.getWindow?.() ?? getActiveReaderWindow());
    }
  }

  function stop(): void {
    if (rafHandle !== null) {
      rafHandle.cancel();
      rafHandle = null;
    }
    lastTimestamp = 0;
  }

  return {
    setTarget,
    stop
  };
}

function prefersReducedMotion(target?: Element | null): boolean {
  return prefersActiveReducedMotion(target);
}

export function isQuoteShareModalOpen(): boolean {
  return state.open;
}

function setActiveQuoteCardPreset(presetId: string): void {
  const matched = QUOTE_CARD_PRESETS.some((p) => p.id === presetId);
  if (!matched || state.activePreset === presetId) {
    return;
  }
  state.activePreset = presetId;
  updatePresetSelectionInDom(presetId);
}

function setActiveQuoteCardPattern(patternId: QuotePatternId): void {
  const matched = QUOTE_CARD_PATTERNS.some((p) => p.id === patternId);
  if (!matched || state.activePattern === patternId) {
    return;
  }
  state.activePattern = patternId;
  updatePatternSelectionInDom(patternId);
}

function updatePresetSelectionInDom(presetId: string): void {
  if (!state.host) {
    return;
  }
  const card = state.host.querySelector<HTMLElement>(".biliscript-quote-card");
  if (card) {
    card.dataset.preset = presetId;
  }
  const matched = QUOTE_CARD_PRESETS.find((preset) => preset.id === presetId);
  const currentLabel = state.host.querySelector<HTMLElement>(".biliscript-quote-preset-current");
  if (currentLabel && matched) {
    currentLabel.textContent = matched.name;
  }
  const buttons = state.host.querySelectorAll<HTMLElement>(".biliscript-quote-preset-btn[data-preset]");
  buttons.forEach((btn) => {
    const isActive = btn.dataset.preset === presetId;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

function updatePatternSelectionInDom(patternId: QuotePatternId): void {
  if (!state.host) {
    return;
  }
  const card = state.host.querySelector<HTMLElement>(".biliscript-quote-card");
  if (card) {
    card.dataset.pattern = patternId;
  }
  const patternEl = state.host.querySelector<HTMLElement>(".biliscript-quote-card-pattern");
  if (patternEl) {
    patternEl.innerHTML = getQuoteSharePatternSvg(patternId);
  }
  const buttons = state.host.querySelectorAll<HTMLElement>(".biliscript-quote-pattern-btn[data-pattern]");
  buttons.forEach((btn) => {
    const isActive = btn.dataset.pattern === patternId;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

export function openQuoteShareModal(options: OpenQuoteShareModalOptions): void {
  const activeDoc = getActiveReaderDocument();
  const activeEl = activeDoc.activeElement;
  const triggerEl =
    options.triggerEl ??
    (isHtmlElement(activeEl) && activeEl !== activeDoc.body && activeEl !== activeDoc.documentElement
      ? activeEl
      : null);
  closeQuoteShareModal({ restoreFocus: false });

  const content = String(options.content || "").trim();
  if (!content) {
    return;
  }

  state.sessionEpoch += 1;
  state.open = true;
  state.content = content;
  if (options.preset && QUOTE_CARD_PRESETS.some((p) => p.id === options.preset)) {
    state.activePreset = options.preset;
  } else {
    state.activePreset = "mist-deep-sea";
  }
  if (options.pattern && QUOTE_CARD_PATTERNS.some((p) => p.id === options.pattern)) {
    state.activePattern = options.pattern;
  } else {
    state.activePattern = "none";
  }

  const container = activeById(ids.readingView) || activeDoc.body;
  const shell = mountPanelModalShell({
    hostClassName: "biliscript-quote-share-host",
    html: buildModalHtml(),
    dialogSelector: ".biliscript-quote-share-dialog",
    maskSelector: ".biliscript-quote-share-mask",
    mountHost: container,
    returnFocus: triggerEl,
    isolateSiblings: container.id === ids.readingView,
    closeOnOutsideClick: false,
    closeOnSettingsHidden: false,
    skipDetachedExitAnimation: true,
    enterMotion: { scale: 0.93, durationMs: 200 },
    exitMotion: { scale: 0.94, durationMs: 140 },
    resolveInitialFocus: (_host, dialog) =>
      dialog.querySelector<HTMLElement>("[data-action='copy-image']") ??
      dialog.querySelector<HTMLElement>(".biliscript-quote-share-close") ??
      dialog,
    onRequestDismiss: () => {
      closeQuoteShareModal();
    },
    onForceDismiss: () => {
      closeQuoteShareModal({ restoreFocus: false });
    }
  });
  const host = shell.host;
  state.shell = shell;
  state.host = host;

  bindModalEvents(host, options.exportImage);
  setupMotionAndParallax(host);
  fitQuoteCardText(host);
  observeCardResize(host);

  state.stopDocCleanup?.();
  state.stopDocCleanup = registerDetachedDocumentCleanup((targetDoc) => {
    if (!state.open) {
      return;
    }
    if (state.host?.ownerDocument === targetDoc) {
      closeQuoteShareModal({ restoreFocus: false });
    }
  });
}

export function closeQuoteShareModal(options?: { restoreFocus?: boolean }): void {
  if (!state.open && !state.shell && !state.host) {
    return;
  }
  state.open = false;
  state.sessionEpoch += 1;
  state.copying = false;
  state.downloading = false;
  for (const timer of state.feedbackTimers) {
    clearTimeout(timer);
  }
  state.feedbackTimers.clear();

  if (state.spring) {
    state.spring.stop();
    state.spring = null;
  }
  if (state.resizeObserver) {
    try {
      state.resizeObserver.disconnect();
    } catch {
    }
    state.resizeObserver = null;
  }
  state.lastCardWidth = 0;
  state.lastCardHeight = 0;

  state.stopDocCleanup?.();
  state.stopDocCleanup = null;
  const closingShell = state.shell;
  state.shell = null;
  state.host = null;
  closingShell?.dispose(options?.restoreFocus !== false);
}

let quoteTextMeasurer: QuoteCardTextMeasurer | null | undefined;

function getQuoteTextMeasurer(): QuoteCardTextMeasurer | null {
  if (quoteTextMeasurer !== undefined) {
    return quoteTextMeasurer;
  }
  try {
    let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
    if (typeof OffscreenCanvas !== "undefined") {
      try {
        ctx = new OffscreenCanvas(1, 1).getContext("2d");
      } catch {
        ctx = null;
      }
    }
    if (!ctx) {
      ctx = getOpenerDocument().createElement("canvas").getContext("2d");
    }
    quoteTextMeasurer = createQuoteCardTextMeasurer(ctx);
  } catch {
    quoteTextMeasurer = null;
  }
  return quoteTextMeasurer;
}

const QUOTE_CARD_BORDER_SVG_CLASS = "biliscript-quote-card-border-svg";
const SVG_NS = "http://www.w3.org/2000/svg";

export function supportsCssCornerShape(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("corner-shape", "superellipse(1.25)")
  );
}

function syncContinuousCornerFallback(card: HTMLElement, width: number, height: number): void {
  if (supportsCssCornerShape()) {
    return;
  }
  const radius = QUOTE_CARD_CANONICAL_RADIUS * (width / QUOTE_CARD_CANONICAL_WIDTH);
  const d = buildContinuousCornerSvgPath(width, height, radius);
  if (!d) {
    return;
  }

  card.style.clipPath = `path("${d}")`;
  card.style.borderRadius = "0";
  card.style.boxShadow = "none";

  let svg = card.querySelector<SVGSVGElement>(`.${QUOTE_CARD_BORDER_SVG_CLASS}`);
  if (!svg) {
    const svgDoc = resolveNodeDocument(card);
    svg = svgDoc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", QUOTE_CARD_BORDER_SVG_CLASS);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.style.position = "absolute";
    svg.style.inset = "0";
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.pointerEvents = "none";
    svg.style.zIndex = "3";

    const path = svgDoc.createElementNS(SVG_NS, "path");
    path.setAttribute("stroke", "rgba(0, 0, 0, 0.12)");
    path.setAttribute("stroke-width", "1");
    svg.appendChild(path);
    card.appendChild(svg);
  }

  svg.setAttribute("viewBox", `0 0 ${Number(width.toFixed(2))} ${Number(height.toFixed(2))}`);
  svg.querySelector("path")?.setAttribute("d", d);
}

function fitQuoteCardText(host: HTMLElement): void {
  const card = host.querySelector<HTMLElement>(".biliscript-quote-card");
  const textInner = host.querySelector<HTMLElement>(".biliscript-quote-card-text-inner");
  if (!card || !textInner) {
    return;
  }

  const rect = card.getBoundingClientRect();
  const cardWidth = rect.width || QUOTE_CARD_CANONICAL_WIDTH;
  const cardHeight =
    rect.height || (cardWidth * QUOTE_CARD_CANONICAL_HEIGHT) / QUOTE_CARD_CANONICAL_WIDTH;
  const layout = layoutQuoteCardText(state.content, getQuoteTextMeasurer());
  const domScale = cardWidth / QUOTE_CARD_CANONICAL_WIDTH;

  card.style.setProperty("--quote-fit-size", `${(layout.fontSize * domScale).toFixed(2)}px`);
  card.style.setProperty("--quote-text-left", `${(layout.textLeft * domScale).toFixed(2)}px`);
  textInner.innerHTML = layout.lines.map((line) => escapeHtml(line)).join("<br>");
  state.lastCardWidth = cardWidth;
  state.lastCardHeight = cardHeight;

  syncContinuousCornerFallback(card, cardWidth, cardHeight);
}

function observeCardResize(host: HTMLElement): void {
  const win = resolveNodeWindow(host) as Window & {
    ResizeObserver?: typeof ResizeObserver;
  };
  const Obs = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
  if (typeof Obs !== "function") {
    return;
  }
  const card = host.querySelector<HTMLElement>(".biliscript-quote-card");
  if (!card) {
    return;
  }
  state.resizeObserver = new Obs(() => {
    if (!state.host) {
      return;
    }
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    if (
      Math.abs(rect.width - state.lastCardWidth) < 0.5 &&
      Math.abs(rect.height - state.lastCardHeight) < 0.5
    ) {
      return;
    }
    fitQuoteCardText(state.host);
  });
  state.resizeObserver.observe(card);
}

function setupMotionAndParallax(host: HTMLElement): void {
  const card = host.querySelector<HTMLElement>(".biliscript-quote-card");
  if (!card) {
    return;
  }

  const spring = createSpring2D({
    stiffness: 70,
    dampingRatio: 0.86,
    getWindow: () => resolveNodeWindow(host),
    onUpdate: ({ x, y }) => {
      card.style.setProperty("--quote-spring-x", x.toFixed(4));
      card.style.setProperty("--quote-spring-y", y.toFixed(4));
    }
  });
  state.spring = spring;

  card.addEventListener("mousemove", (event) => {
    if (prefersReducedMotion(card)) {
      return;
    }
    const rect = card.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const halfW = rect.width / 2 || 200;
    const halfH = rect.height / 2 || 150;
    const nx = Math.max(-1, Math.min(1, (x - halfW) / halfW));
    const ny = Math.max(-1, Math.min(1, (y - halfH) / halfH));

    card.style.setProperty("--quote-glow-x", `${x.toFixed(1)}px`);
    card.style.setProperty("--quote-glow-y", `${y.toFixed(1)}px`);
    card.classList.add("is-hovered");

    spring.setTarget(nx, ny);
  });

  card.addEventListener("mouseleave", () => {
    card.classList.remove("is-hovered");
    spring.setTarget(0, 0);
  });
}

function isQuotePatternId(value: string | undefined): value is QuotePatternId {
  return typeof value === "string" && QUOTE_CARD_PATTERNS.some((item) => item.id === value);
}

function setupToolbarKeyboardFallback(host: HTMLElement): void {
  const win = resolveNodeWindow(host);
  if ("focusGroup" in host) {
    return;
  }
  const toolbars = host.querySelectorAll<HTMLElement>('[role="toolbar"]');
  toolbars.forEach((bar) => {
    const items = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"));
    if (items.length === 0) {
      return;
    }
    const activeIndex = Math.max(
      0,
      items.findIndex((item) => item.getAttribute("aria-pressed") === "true")
    );
    items.forEach((item, index) => {
      item.tabIndex = index === activeIndex ? 0 : -1;
    });
    bar.addEventListener("focusin", (event) => {
      const target = isElementNode(event.target) ? event.target.closest<HTMLButtonElement>("button") : null;
      if (!target || !items.includes(target)) {
        return;
      }
      items.forEach((item) => {
        item.tabIndex = item === target ? 0 : -1;
      });
    });
    bar.addEventListener("keydown", (event) => {
      const target = isElementNode(event.target) ? event.target.closest<HTMLButtonElement>("button") : null;
      if (!target) {
        return;
      }
      const currentIndex = items.indexOf(target);
      if (currentIndex < 0) {
        return;
      }
      const rtl = win.getComputedStyle(bar).direction === "rtl";
      let nextIndex: number | null = null;
      if (event.key === "ArrowRight") {
        nextIndex = (currentIndex + (rtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (currentIndex + (rtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = items.length - 1;
      }
      if (nextIndex === null) {
        return;
      }
      event.preventDefault();
      items[nextIndex]?.focus();
    });
  });
}

export function openReaderQuote(content: string, client: ReaderClient, clipKey: string, triggerEl: HTMLElement): void {
  openQuoteShareModal({
    content,
    triggerEl,
    async exportImage(mode) {
      const epoch = state.sessionEpoch;
      const pngBase64 = await renderQuoteCardBase64(buildExportOptions());
      if (epoch !== state.sessionEpoch) return false;
      const result = await client.host.exportArtifact({
        kind: "quote",
        clipKey,
        fileName: `biliscript-quote-${Date.now()}.png`,
        mode,
        pngBase64
      });
      return result.ok;
    }
  });
}

function bindModalEvents(host: HTMLElement, exportImage: OpenQuoteShareModalOptions["exportImage"]): void {
  setupToolbarKeyboardFallback(host);
  host.addEventListener("click", async (event) => {
    event.stopPropagation();
    const target = isElementNode(event.target)
      ? event.target.closest<HTMLElement>(
          "[data-action], .biliscript-quote-preset-btn[data-preset], .biliscript-quote-pattern-btn[data-pattern]"
        )
      : null;
    if (!target) {
      return;
    }
    const action = target.dataset.action;
    if (action === "close") {
      closeQuoteShareModal();
      return;
    }
    if (action === "copy-image") {
      if (isHtmlButton(target)) {
        await handleCopyImageAction(target, exportImage);
      }
      return;
    }
    if (action === "download-image") {
      if (isHtmlButton(target)) {
        await handleDownloadImageAction(target, exportImage);
      }
      return;
    }
    const preset = target.dataset.preset;
    if (preset) {
      setActiveQuoteCardPreset(preset);
      return;
    }
    const pattern = target.dataset.pattern;
    if (isQuotePatternId(pattern)) {
      setActiveQuoteCardPattern(pattern);
      return;
    }
  });
}

function buildExportOptions(): QuoteCardExportOptions {
  return {
    content: state.content,
    preset: state.activePreset,
    pattern: state.activePattern
  };
}

interface AsyncButtonFeedbackOptions {
  btn: HTMLButtonElement;
  busyKey: "copying" | "downloading";
  loadingText: string;
  action: () => Promise<boolean | void>;
  successText: string;
  failureText?: string;
  errorText: string;
  successDuration?: number;
  failureDuration?: number;
}

function buildActionIconStackHtml(iconHtml: string): string {
  return `<span class="biliscript-quote-action-icon biliscript-copy-icon-stack" aria-hidden="true"><span class="biliscript-copy-icon-layer biliscript-copy-icon-original">${iconHtml.trim()}</span><span class="biliscript-copy-icon-layer biliscript-copy-icon-check">${READING_CHECK_ICON.trim()}</span></span>`;
}

async function runAsyncButtonAction(options: AsyncButtonFeedbackOptions): Promise<void> {
  const {
    btn,
    busyKey,
    loadingText,
    action,
    successText,
    failureText,
    errorText,
    successDuration = 1500,
    failureDuration = 2000
  } = options;

  if (state[busyKey]) {
    return;
  }
  const epoch = state.sessionEpoch;
  state[busyKey] = true;

  const textEl = btn.querySelector<HTMLElement>(".biliscript-quote-action-text");
  const origText = textEl?.textContent || "";

  btn.classList.remove("is-success", "is-copied");
  if (textEl) {
    textEl.textContent = loadingText;
  }
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");

  const resetState = (delay: number) => {
    const timer = setTimeout(() => {
      state.feedbackTimers.delete(timer);
      if (!state.open || state.sessionEpoch !== epoch) {
        return;
      }
      btn.classList.remove("is-success", "is-copied");
      if (textEl) {
        textEl.textContent = origText;
      }
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      state[busyKey] = false;
    }, delay);
    state.feedbackTimers.add(timer);
  };

  try {
    const result = await action();
    btn.removeAttribute("aria-busy");
    if (!state.open || state.sessionEpoch !== epoch) {
      return;
    }
    if (result !== false) {
      btn.classList.add("is-success", "is-copied");
      if (textEl) {
        textEl.textContent = successText;
      }
      resetState(successDuration);
    } else {
      if (textEl && failureText) {
        textEl.textContent = failureText;
      }
      resetState(failureDuration);
    }
  } catch {
    btn.removeAttribute("aria-busy");
    if (!state.open || state.sessionEpoch !== epoch) {
      return;
    }
    if (textEl) {
      textEl.textContent = errorText;
    }
    resetState(failureDuration);
  }
}

async function handleCopyImageAction(
  btn: HTMLButtonElement,
  exportImage: OpenQuoteShareModalOptions["exportImage"]
): Promise<void> {
  await runAsyncButtonAction({
    btn,
    busyKey: "copying",
    loadingText: "生成中...",
    action: async () => {
      if (exportImage) return exportImage("clipboard");
      let renderError: unknown = null;
      const blobPromise = renderQuoteCardBlob(buildExportOptions()).catch((err) => {
        renderError = err;
        throw err;
      });
      blobPromise.catch(() => {});
      const copied = await copyQuoteCardBlobToClipboard(blobPromise, "image/png");
      if (!copied && renderError !== null) {
        throw renderError;
      }
      return copied;
    },
    successText: "已复制 ✓",
    failureText: "复制失败，建议直接保存图片",
    errorText: "生成失败",
    successDuration: 2000,
    failureDuration: 2500
  });
}

async function handleDownloadImageAction(
  btn: HTMLButtonElement,
  exportImage: OpenQuoteShareModalOptions["exportImage"]
): Promise<void> {
  await runAsyncButtonAction({
    btn,
    busyKey: "downloading",
    loadingText: "导出中...",
    action: async () => {
      if (exportImage) return exportImage("download");
      const blob = await renderQuoteCardBlob(buildExportOptions());
      const filename = `biliscript-quote-${Date.now()}.png`;
      downloadQuoteCardBlob(blob, filename);
      return true;
    },
    successText: "已保存 ✓",
    failureText: "导出失败，请重试",
    errorText: "导出失败",
    successDuration: 1500,
    failureDuration: 2000
  });
}

function buildModalHtml(): string {
  const noiseUrl = getQuoteShareNoiseDataUrl();
  const activePresetObj =
    QUOTE_CARD_PRESETS.find((preset) => preset.id === state.activePreset) ?? QUOTE_CARD_PRESETS[0];

  const presetsHtml = QUOTE_CARD_PRESETS.map((preset) => {
    const isActive = preset.id === state.activePreset;
    return `
      <button type="button" class="biliscript-quote-preset-btn${isActive ? " is-active" : ""}" data-preset="${preset.id}" aria-label="${escapeHtml(preset.name)}" aria-pressed="${isActive ? "true" : "false"}" title="${escapeHtml(preset.name)}">
        <span class="biliscript-quote-preset-dot" style="background: ${preset.dotColor};" aria-hidden="true"></span>
      </button>
    `;
  }).join("");

  const patternsHtml = QUOTE_CARD_PATTERNS.map((pattern) => {
    const isActive = pattern.id === state.activePattern;
    return `
      <button type="button" class="biliscript-quote-pattern-btn${isActive ? " is-active" : ""}" data-pattern="${pattern.id}" aria-pressed="${isActive ? "true" : "false"}" title="${escapeHtml(pattern.name)}">
        <span>${escapeHtml(pattern.name)}</span>
      </button>
    `;
  }).join("");

  return `
    <div class="biliscript-quote-share-mask" data-action="close"></div>
    <section class="biliscript-quote-share-dialog" role="dialog" aria-modal="true" aria-label="分享金句卡片" tabindex="-1">
      <header class="biliscript-quote-share-header">
        <h3 class="biliscript-quote-share-title">分享金句卡片</h3>
        <button type="button" class="biliscript-quote-share-close" data-action="close" aria-label="关闭" title="关闭">
          ${READING_CLOSE_ICON}
        </button>
      </header>
      <div class="biliscript-quote-share-preview">
        <div class="biliscript-quote-card-sheet">
          <div class="biliscript-quote-card biliscript-quote-share-card" data-preset="${state.activePreset}" data-pattern="${state.activePattern}">
            <div class="biliscript-quote-card-bg">
              <div class="biliscript-quote-card-blobs-layer">
                <div class="biliscript-quote-card-blobs"></div>
              </div>
              <div class="biliscript-quote-card-pattern" aria-hidden="true">${getQuoteSharePatternSvg(state.activePattern)}</div>
              <div class="biliscript-quote-card-glow" aria-hidden="true"></div>
              <div class="biliscript-quote-card-noise" style="background-image: url('${noiseUrl}');"></div>
            </div>
            <div class="biliscript-quote-card-scrim" aria-hidden="true"></div>
            <div class="biliscript-quote-card-content">
              <div class="biliscript-quote-card-quote-mark" aria-hidden="true">“</div>
              <p class="biliscript-quote-card-text"><span class="biliscript-quote-card-text-inner">${escapeHtml(state.content)}</span></p>
            </div>
          </div>
          <div class="biliscript-quote-card-brand">BiliScript</div>
          <span class="biliscript-quote-card-motif" aria-hidden="true">
            <span class="biliscript-quote-card-motif-bar is-lead"></span>
            <span class="biliscript-quote-card-motif-bar is-track"></span>
          </span>
        </div>
      </div>
      <div class="biliscript-quote-share-controls">
        <div class="biliscript-quote-share-presets-row">
          <div class="biliscript-quote-share-presets" role="toolbar" focusgroup="toolbar wrap" aria-label="渐变配色切换">
            ${presetsHtml}
          </div>
          <span class="biliscript-quote-preset-current" aria-live="polite">${escapeHtml(activePresetObj.name)}</span>
        </div>
        <div class="biliscript-quote-share-patterns" role="toolbar" focusgroup="toolbar wrap" aria-label="几何纹样切换">
          ${patternsHtml}
        </div>
      </div>
      <footer class="biliscript-quote-share-actions">
        <button type="button" class="biliscript-quote-action-btn biliscript-quote-copy-btn" data-action="copy-image" title="复制卡片图片到剪贴板">
          ${buildActionIconStackHtml(READING_COPY_ICON)}
          <span class="biliscript-quote-action-text">复制图片</span>
        </button>
        <button type="button" class="biliscript-quote-action-btn biliscript-quote-download-btn is-primary" data-action="download-image" title="保存卡片为 PNG 图片">
          ${buildActionIconStackHtml(READING_DOWNLOAD_ICON)}
          <span class="biliscript-quote-action-text">保存 PNG</span>
        </button>
      </footer>
    </section>
  `;
}
