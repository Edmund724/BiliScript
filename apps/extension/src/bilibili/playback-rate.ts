import { getRuntimeVideoElement } from "./video-probe.js";
import { observePlayerContainer } from "./player-control-mount.js";
import { prefersActiveReducedMotion } from "@biliscript/reader/shared/cross-doc";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { ensurePlaybackRateStyles, removePlaybackRateStyles } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { renderPlayerIcon } from "@biliscript/reader/ui/icon-svg";
import { createNumberFlow, type NumberFlowController } from "@biliscript/reader/ui/number-flow";

const ENHANCED_ATTR = "data-biliscript-rate-enhanced";
const ACTIVE_RATE_ATTR = "data-biliscript-rate-active";
const POPOVER_CLASS = "biliscript-rate-popover";
const RATE_RESULT_CLASS = "bpx-player-ctrl-playbackrate-result";
const LAST_RATE_LOCAL_STORAGE_KEY = "biliscript:last-playback-rate";
export const LAST_PLAYBACK_RATE_STORAGE_KEY = "biliscript_last_playback_rate_v1";

export const PLAYBACK_RATE_MIN = 0.25;
export const PLAYBACK_RATE_MAX = 8;
export const PLAYBACK_RATE_STEP = 0.05;
export const PLAYBACK_RATE_PRESETS = [1, 1.25, 1.5, 2, 3, 4, 8] as const;

const NATIVE_BILI_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const NATIVE_RATE_EPSILON = 1e-3;
const DEFAULT_QUICK_TOGGLE_RATE = 2;
const CLOSE_DELAY_MS = 180;
const RATE_EPSILON = 0.005;
const VIEWPORT_EDGE_GAP_PX = 8;
const POPOVER_ENTER_DURATION_MS = 320;
const POPOVER_EXIT_DURATION_MS = 130;
const POPOVER_ENTER_EASING =
  "linear(0, 0.0688, 0.2105, 0.3661, 0.5088, 0.6289, 0.7248, 0.7989, 0.8547, 0.896, 0.9261, 0.9479, 0.9634, 0.9745, 0.9822, 0.9877, 0.9915, 0.9942, 0.996, 0.9973, 0.9981, 0.9987, 0.9991, 0.9994, 1)";
const POPOVER_EXIT_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const POPOVER_CLOSED_TRANSFORM = "translate3d(0, 6px, 0) scale(0.94)";
const POPOVER_OPEN_TRANSFORM = "translate3d(0, 0, 0) scale(1)";

interface HostBinding {
  host: HTMLElement;
  popover: HTMLElement;
  valueEl: HTMLElement;
  valueFlow: NumberFlowController;
  sliderEl: HTMLInputElement;
  decreaseBtn: HTMLButtonElement;
  increaseBtn: HTMLButtonElement;
  presetBtns: HTMLButtonElement[];
  scope: DisposableContext;
  openScope: DisposableContext | null;
  closeTimer: number;
  exitTimer: number;
  popoverAnim: Animation | null;
  isOpen: boolean;
  isPointerInside: boolean;
  isDraggingSlider: boolean;
  isKeyboardFocus: boolean;
  pointerFocusPending: boolean;
  lastPointerType: string;
  originalTitle: string | null;
  originalResultText: string;
}

function isTouchInteraction(lastPointerType: string): boolean {
  if (lastPointerType === "mouse") {
    return false;
  }
  if (lastPointerType === "touch") {
    return true;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(hover: none), (pointer: coarse)")?.matches);
}

let isRunning = false;
let lastNonOneRate = DEFAULT_QUICK_TOGGLE_RATE;
let lastPersistedRate: number | null = null;
let rememberedRateRevision = 0;
let currentBoundVideo: HTMLVideoElement | null = null;
let videoScope: DisposableContext | null = null;
let runtimeScope: DisposableContext | null = null;
let fullscreenTimer = 0;
let rAFScheduled = false;

const hostBindings = new Map<HTMLElement, HostBinding>();

function clampAndSnapRate(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  const clamped = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, raw));
  return Number((Math.round(clamped / PLAYBACK_RATE_STEP) * PLAYBACK_RATE_STEP).toFixed(2));
}

function isNormalRate(rate: number): boolean {
  return Math.abs(rate - 1) < RATE_EPSILON;
}

function isNativeBiliPlaybackRate(rate: number): boolean {
  return NATIVE_BILI_PLAYBACK_RATES.some((native) => Math.abs(rate - native) < NATIVE_RATE_EPSILON);
}

function formatPanelRate(rate: number): string {
  return `${rate.toFixed(2)}x`;
}

function formatButtonRate(rate: number): string {
  if (isNormalRate(rate)) return "倍速";
  const rounded = Math.round(rate * 100) / 100;
  if (Number.isInteger(rounded)) {
    return `${rounded}.0x`;
  }
  return `${Number(rounded.toFixed(2))}x`;
}

function formatPresetRate(rate: number): string {
  if (Number.isInteger(rate)) {
    return `${rate}.0`;
  }
  return String(rate);
}

function parseRememberedRate(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return null;
  const parsed = clampAndSnapRate(num);
  return isNormalRate(parsed) ? null : parsed;
}

function readLocalMirrorRate(): number | null {
  try {
    return parseRememberedRate(window.localStorage?.getItem(LAST_RATE_LOCAL_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeLocalMirrorRate(rate: number): void {
  try {
    window.localStorage?.setItem(LAST_RATE_LOCAL_STORAGE_KEY, String(rate));
  } catch {
  }
}

function loadRememberedRateSync(): number {
  return readLocalMirrorRate() ?? DEFAULT_QUICK_TOGGLE_RATE;
}

function applyExternalRememberedRate(rate: number, syncLocalMirror: boolean): void {
  rememberedRateRevision += 1;
  lastPersistedRate = rate;
  if (syncLocalMirror) {
    writeLocalMirrorRate(rate);
  }
  if (Math.abs(lastNonOneRate - rate) < RATE_EPSILON) {
    return;
  }
  lastNonOneRate = rate;
  refreshHostBindings();
}

function hydrateRememberedRate(expectedRevision: number): void {
  const storage = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!storage?.get) return;
  try {
    void Promise.resolve(storage.get(LAST_PLAYBACK_RATE_STORAGE_KEY))
      .then((result) => {
        if (!isRunning || rememberedRateRevision !== expectedRevision) return;
        const parsed = parseRememberedRate(result?.[LAST_PLAYBACK_RATE_STORAGE_KEY]);
        if (parsed !== null) {
          applyExternalRememberedRate(parsed, true);
        }
      })
      .catch(() => {});
  } catch {
  }
}

function saveRememberedRate(rate: number): void {
  const normalized = clampAndSnapRate(rate);
  if (isNormalRate(normalized)) return;
  lastNonOneRate = normalized;
  if (lastPersistedRate !== null && Math.abs(lastPersistedRate - normalized) < RATE_EPSILON) {
    return;
  }
  rememberedRateRevision += 1;
  lastPersistedRate = normalized;
  writeLocalMirrorRate(normalized);
  const storage = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!storage?.set) return;
  try {
    void Promise.resolve(storage.set({ [LAST_PLAYBACK_RATE_STORAGE_KEY]: normalized })).catch(() => {});
  } catch {
  }
}

function getVideo(): HTMLVideoElement | null {
  const v = getRuntimeVideoElement();
  if (v && v.isConnected) {
    return v;
  }
  return document.querySelector<HTMLVideoElement>("video");
}

function getCurrentRate(): number {
  const v = getVideo();
  if (!v || !Number.isFinite(v.playbackRate) || v.playbackRate <= 0) {
    return 1;
  }
  return Math.round(v.playbackRate * 100) / 100;
}

function applyPlaybackRate(nextRaw: number, immediate = false): void {
  const v = getVideo();
  if (!v) return;
  const next = clampAndSnapRate(nextRaw);
  if (!isNormalRate(next)) {
    saveRememberedRate(next);
  }
  if (Math.abs(v.playbackRate - next) >= 0.001) {
    v.playbackRate = next;
  }
  updateAllBindings(immediate);
}

function toggleQuickRate(): void {
  const current = getCurrentRate();
  if (isNormalRate(current)) {
    applyPlaybackRate(lastNonOneRate);
  } else {
    saveRememberedRate(current);
    applyPlaybackRate(1);
  }
}

function adjustPopoverHorizontalOffset(binding: HostBinding): void {
  const popWidth = binding.popover.offsetWidth;
  if (popWidth <= 0) return;

  const hostRect = binding.host.getBoundingClientRect();
  if (hostRect.width <= 0) return;

  const naturalCenter = hostRect.left + hostRect.width / 2;
  const naturalLeft = naturalCenter - popWidth / 2;
  const naturalRight = naturalCenter + popWidth / 2;

  const boundaryEl = binding.host.closest<HTMLElement>(
    ".bpx-player-container, .bpx-player-primary-area, #bilibili-player"
  );
  const boundaryRect = boundaryEl?.getBoundingClientRect();
  const minLeft =
    boundaryRect && boundaryRect.width > 0
      ? boundaryRect.left + VIEWPORT_EDGE_GAP_PX
      : VIEWPORT_EDGE_GAP_PX;
  const maxRight =
    boundaryRect && boundaryRect.width > 0
      ? boundaryRect.right - VIEWPORT_EDGE_GAP_PX
      : window.innerWidth - VIEWPORT_EDGE_GAP_PX;

  let shiftX = 0;
  if (naturalRight > maxRight) {
    shiftX = maxRight - naturalRight;
  } else if (naturalLeft < minLeft) {
    shiftX = minLeft - naturalLeft;
  }

  binding.popover.style.setProperty("--biliscript-rate-shift-x", `${Math.round(shiftX)}px`);
}

function clearCloseTimer(binding: HostBinding): void {
  if (binding.closeTimer) {
    binding.scope.clearTimeout(binding.closeTimer);
    binding.closeTimer = 0;
  }
}

function isPanelResizingFor(el: HTMLElement): boolean {
  const doc = el.ownerDocument ?? document;
  if (doc.documentElement?.getAttribute("data-biliscript-panel-resizing") === "1") {
    return true;
  }
  return doc.getElementById("biliscript-reading-view")?.getAttribute("data-biliscript-script-resizing") === "1";
}

function shouldSkipPopoverMotion(popover: HTMLElement): boolean {
  return (
    prefersActiveReducedMotion(popover) ||
    isPanelResizingFor(popover) ||
    typeof popover.animate !== "function"
  );
}

function readPopoverLivePose(
  popover: HTMLElement,
  fallbackOpacity: number,
  fallbackTransform: string
): { opacity: number; transform: string } {
  try {
    const view = popover.ownerDocument?.defaultView ?? window;
    const style = view.getComputedStyle(popover);
    const parsedOpacity = Number.parseFloat(style.opacity);
    const opacity = Number.isFinite(parsedOpacity) ? Math.min(1, Math.max(0, parsedOpacity)) : fallbackOpacity;
    const rawTransform = style.transform;
    const transform = rawTransform && rawTransform !== "none" ? rawTransform : fallbackTransform;
    return { opacity, transform };
  } catch {
    return { opacity: fallbackOpacity, transform: fallbackTransform };
  }
}

function clearPopoverClosingAttrs(popover: HTMLElement): void {
  popover.removeAttribute("data-biliscript-closing");
  popover.inert = false;
  popover.style.pointerEvents = "";
  if (popover.getAttribute("aria-hidden") === "true") {
    popover.removeAttribute("aria-hidden");
  }
}

function stopPopoverMotion(binding: HostBinding): void {
  if (binding.exitTimer) {
    binding.scope.clearTimeout(binding.exitTimer);
    binding.exitTimer = 0;
  }
  const anim = binding.popoverAnim;
  binding.popoverAnim = null;
  if (anim) {
    try {
      anim.cancel();
    } catch {
    }
  }
  clearPopoverClosingAttrs(binding.popover);
}

function runPopoverEnterMotion(binding: HostBinding): void {
  const popover = binding.popover;
  const interrupting = binding.popoverAnim !== null || popover.getAttribute("data-biliscript-closing") === "1";
  const startPose = interrupting
    ? readPopoverLivePose(popover, 0, POPOVER_CLOSED_TRANSFORM)
    : { opacity: 0, transform: POPOVER_CLOSED_TRANSFORM };

  stopPopoverMotion(binding);
  if (shouldSkipPopoverMotion(popover)) {
    return;
  }

  try {
    const anim = popover.animate(
      [
        { opacity: startPose.opacity, transform: startPose.transform },
        { opacity: 1, transform: POPOVER_OPEN_TRANSFORM }
      ],
      {
        duration: POPOVER_ENTER_DURATION_MS,
        easing: POPOVER_ENTER_EASING,
        fill: "none"
      }
    );
    binding.popoverAnim = anim;
    const clear = (): void => {
      if (binding.popoverAnim === anim) {
        binding.popoverAnim = null;
      }
    };
    anim.addEventListener("finish", clear, { once: true });
    anim.addEventListener("cancel", clear, { once: true });
  } catch {
    binding.popoverAnim = null;
  }
}

function runPopoverExitMotion(binding: HostBinding): void {
  const popover = binding.popover;
  const interrupting = binding.popoverAnim !== null;
  const startPose = interrupting
    ? readPopoverLivePose(popover, 1, POPOVER_OPEN_TRANSFORM)
    : { opacity: 1, transform: POPOVER_OPEN_TRANSFORM };

  stopPopoverMotion(binding);
  if (shouldSkipPopoverMotion(popover)) {
    return;
  }

  popover.setAttribute("data-biliscript-closing", "1");
  popover.inert = true;
  popover.style.pointerEvents = "none";
  popover.setAttribute("aria-hidden", "true");

  let settled = false;
  const finish = (): void => {
    if (settled) return;
    settled = true;
    stopPopoverMotion(binding);
  };

  try {
    const anim = popover.animate(
      [
        { opacity: startPose.opacity, transform: startPose.transform },
        { opacity: 0, transform: POPOVER_CLOSED_TRANSFORM }
      ],
      {
        duration: POPOVER_EXIT_DURATION_MS,
        easing: POPOVER_EXIT_EASING,
        fill: "forwards"
      }
    );
    binding.popoverAnim = anim;
    anim.addEventListener("finish", finish, { once: true });
    anim.addEventListener("cancel", finish, { once: true });
    if (!settled) {
      binding.exitTimer = binding.scope.setTimeout(finish, POPOVER_EXIT_DURATION_MS + 80);
    }
  } catch {
    finish();
  }
}

function disposeOpenScope(binding: HostBinding): void {
  if (!binding.openScope) return;
  binding.openScope.dispose();
  binding.openScope = null;
}

function isPointInsideRect(x: number, y: number, rect: DOMRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.left &&
    x <= rect.right &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

function isPointInsideBinding(binding: HostBinding, x: number, y: number): boolean | null {
  const hostRect = binding.host.getBoundingClientRect();
  const popoverRect = binding.popover.getBoundingClientRect();
  if (hostRect.width <= 0 && popoverRect.width <= 0) {
    return null;
  }
  return isPointInsideRect(x, y, hostRect) || isPointInsideRect(x, y, popoverRect);
}

function forceClosePopover(binding: HostBinding): void {
  binding.isPointerInside = false;
  binding.isDraggingSlider = false;
  binding.isKeyboardFocus = false;
  binding.pointerFocusPending = false;
  binding.popover.removeAttribute("data-dragging");
  setPopoverOpen(binding, false);
}

function attachOpenScope(binding: HostBinding): void {
  if (binding.openScope || binding.scope.isDisposed()) return;
  const openScope = binding.scope.createChild();
  binding.openScope = openScope;

  openScope.addListener(document, "pointerover", (e: Event) => {
    if (binding.isDraggingSlider) return;
    const pointerType = "pointerType" in e && typeof e.pointerType === "string" ? e.pointerType : "";
    if (isTouchInteraction(pointerType || binding.lastPointerType)) return;
    const target = e.target;
    if (target instanceof Node && binding.host.contains(target)) return;
    binding.isPointerInside = false;
    schedulePopoverClose(binding);
  });

  openScope.addListener(
    document,
    "pointerdown",
    (e: Event) => {
      const target = e.target;
      if (target instanceof Node && binding.host.contains(target)) return;
      forceClosePopover(binding);
    },
    { capture: true }
  );

  openScope.addListener(document, "mouseleave", () => {
    if (binding.isDraggingSlider || isTouchInteraction(binding.lastPointerType)) return;
    binding.isPointerInside = false;
    schedulePopoverClose(binding);
  });

  openScope.addListener(window, "blur", () => {
    forceClosePopover(binding);
  });

  openScope.addListener(document, "visibilitychange", () => {
    if (document.hidden) {
      forceClosePopover(binding);
    }
  });
}

function setPopoverOpen(binding: HostBinding, open: boolean, restoreFocus = false): void {
  clearCloseTimer(binding);
  if (open) {
    adjustPopoverHorizontalOffset(binding);
  }
  if (binding.isOpen === open) {
    return;
  }
  binding.isOpen = open;
  binding.popover.setAttribute("data-open", open ? "true" : "false");
  binding.host.setAttribute("data-biliscript-rate-open", open ? "true" : "false");
  if (open) {
    attachOpenScope(binding);
    runPopoverEnterMotion(binding);
  } else {
    disposeOpenScope(binding);
    binding.isKeyboardFocus = false;
    binding.pointerFocusPending = false;
    if (
      document.activeElement instanceof HTMLElement &&
      binding.popover.contains(document.activeElement)
    ) {
      if (restoreFocus && binding.host.isConnected) {
        binding.host.focus({ preventScroll: true });
      } else {
        document.activeElement.blur();
      }
    }
    runPopoverExitMotion(binding);
  }
}

function schedulePopoverClose(binding: HostBinding): void {
  clearCloseTimer(binding);
  if (binding.isDraggingSlider || binding.isPointerInside || binding.isKeyboardFocus) return;
  binding.closeTimer = binding.scope.setTimeout(() => {
    binding.closeTimer = 0;
    if (binding.isDraggingSlider || binding.isPointerInside || binding.isKeyboardFocus) return;
    setPopoverOpen(binding, false);
  }, CLOSE_DELAY_MS);
}

function syncResultText(binding: HostBinding, rate: number): void {
  const resultEl = binding.host.querySelector<HTMLElement>(`.${RATE_RESULT_CLASS}`);
  if (!resultEl) return;

  const expectedText = formatButtonRate(rate);
  if (resultEl.textContent !== expectedText) {
    resultEl.textContent = expectedText;
  }
  if (isNormalRate(rate)) {
    resultEl.removeAttribute(ACTIVE_RATE_ATTR);
  } else {
    resultEl.setAttribute(ACTIVE_RATE_ATTR, "true");
  }
}

function updateBinding(binding: HostBinding, rate: number, immediate = false): void {
  const clamped = clampAndSnapRate(rate);
  const formattedPanel = formatPanelRate(clamped);

  binding.valueFlow.setNumeric(clamped, formatPanelRate, {
    immediate: immediate || binding.isDraggingSlider || !binding.isOpen
  });
  binding.valueEl.setAttribute("data-active", isNormalRate(clamped) ? "false" : "true");

  const sliderStr = String(clamped);
  if (binding.sliderEl.value !== sliderStr) {
    binding.sliderEl.value = sliderStr;
  }
  binding.sliderEl.setAttribute("aria-valuetext", formattedPanel);
  binding.sliderEl.style.setProperty("--attr-min", String(PLAYBACK_RATE_MIN));
  binding.sliderEl.style.setProperty("--attr-max", String(PLAYBACK_RATE_MAX));
  binding.sliderEl.style.setProperty("--control-value", sliderStr);

  binding.decreaseBtn.disabled = clamped <= PLAYBACK_RATE_MIN + 0.001;
  binding.increaseBtn.disabled = clamped >= PLAYBACK_RATE_MAX - 0.001;

  for (const presetBtn of binding.presetBtns) {
    const presetVal = Number(presetBtn.dataset.ratePreset);
    const active = Number.isFinite(presetVal) && Math.abs(presetVal - clamped) < 0.001;
    presetBtn.classList.toggle("is-active", active);
    presetBtn.toggleAttribute("data-active", active);
    presetBtn.setAttribute("aria-pressed", String(active));
  }

  const nextToggleRate = isNormalRate(clamped) ? lastNonOneRate : 1;
  binding.host.title = isNormalRate(clamped)
    ? `点击切换 ${formatButtonRate(nextToggleRate)}`
    : "点击恢复 1.0x";

  syncResultText(binding, clamped);
}

function refreshHostBindings(): void {
  const rate = getCurrentRate();
  hostBindings.forEach((binding) => {
    updateBinding(binding, rate);
  });
}

function updateAllBindings(immediate = false): void {
  const rate = getCurrentRate();
  if (!isNormalRate(rate)) {
    saveRememberedRate(rate);
  }
  hostBindings.forEach((binding) => {
    updateBinding(binding, rate, immediate);
  });
}

function createPopoverDom(): {
  popover: HTMLElement;
  valueEl: HTMLElement;
  sliderEl: HTMLInputElement;
  decreaseBtn: HTMLButtonElement;
  increaseBtn: HTMLButtonElement;
  presetBtns: HTMLButtonElement[];
} {
  const popover = document.createElement("div");
  popover.className = POPOVER_CLASS;
  popover.setAttribute("role", "group");
  popover.setAttribute("aria-label", "播放速度控制");
  popover.setAttribute("data-open", "false");

  const titleEl = document.createElement("div");
  titleEl.className = "biliscript-rate-title";
  titleEl.textContent = "播放速度";
  popover.appendChild(titleEl);

  const valueEl = document.createElement("div");
  valueEl.className = "biliscript-rate-value";
  popover.appendChild(valueEl);

  const sliderRow = document.createElement("div");
  sliderRow.className = "biliscript-rate-slider-row";

  const decreaseBtn = document.createElement("button");
  decreaseBtn.type = "button";
  decreaseBtn.className = "biliscript-rate-step";
  decreaseBtn.dataset.rateStep = String(-PLAYBACK_RATE_STEP);
  decreaseBtn.setAttribute("aria-label", `降低倍速 ${PLAYBACK_RATE_STEP}x`);
  decreaseBtn.innerHTML = renderPlayerIcon("minimize", { size: 12, strokeWidth: 2 });

  const sliderEl = document.createElement("input");
  sliderEl.type = "range";
  sliderEl.className = "biliscript-rate-slider";
  sliderEl.min = String(PLAYBACK_RATE_MIN);
  sliderEl.max = String(PLAYBACK_RATE_MAX);
  sliderEl.step = String(PLAYBACK_RATE_STEP);
  sliderEl.value = "1";
  sliderEl.setAttribute("aria-label", "播放速度");
  sliderEl.setAttribute("aria-valuetext", formatPanelRate(1));

  const increaseBtn = document.createElement("button");
  increaseBtn.type = "button";
  increaseBtn.className = "biliscript-rate-step";
  increaseBtn.dataset.rateStep = String(PLAYBACK_RATE_STEP);
  increaseBtn.setAttribute("aria-label", `提高倍速 ${PLAYBACK_RATE_STEP}x`);
  increaseBtn.innerHTML = renderPlayerIcon("plus", { size: 12, strokeWidth: 2 });

  sliderRow.append(decreaseBtn, sliderEl, increaseBtn);
  popover.appendChild(sliderRow);

  const presetsRow = document.createElement("div");
  presetsRow.className = "biliscript-rate-presets";

  const presetBtns: HTMLButtonElement[] = [];
  for (const preset of PLAYBACK_RATE_PRESETS) {
    const presetBtn = document.createElement("button");
    presetBtn.type = "button";
    presetBtn.className = "biliscript-rate-preset";
    presetBtn.dataset.ratePreset = String(preset);
    presetBtn.textContent = formatPresetRate(preset);
    presetBtn.setAttribute("aria-label", `${preset}x 倍速`);
    presetsRow.appendChild(presetBtn);
    presetBtns.push(presetBtn);
  }
  popover.appendChild(presetsRow);

  return { popover, valueEl, sliderEl, decreaseBtn, increaseBtn, presetBtns };
}

function bindHost(host: HTMLElement): HostBinding | null {
  if (!runtimeScope || runtimeScope.isDisposed()) return null;

  const existing = hostBindings.get(host);
  if (existing) {
    if (!host.contains(existing.popover)) {
      host.appendChild(existing.popover);
    }
    return existing;
  }

  host.querySelectorAll(`.${POPOVER_CLASS}`).forEach((stale) => stale.remove());

  const scope = runtimeScope.createChild();
  const resultEl = host.querySelector<HTMLElement>(`.${RATE_RESULT_CLASS}`);
  const originalTitle = host.getAttribute("title");
  const rawResultText = (resultEl?.textContent || "").trim();
  const originalResultText =
    rawResultText && !/^\d+(?:\.\d+)?x$/i.test(rawResultText) ? rawResultText : "倍速";

  const { popover, valueEl, sliderEl, decreaseBtn, increaseBtn, presetBtns } = createPopoverDom();
  const valueFlow = createNumberFlow(valueEl);

  const binding: HostBinding = {
    host,
    popover,
    valueEl,
    valueFlow,
    sliderEl,
    decreaseBtn,
    increaseBtn,
    presetBtns,
    scope,
    openScope: null,
    closeTimer: 0,
    exitTimer: 0,
    popoverAnim: null,
    isOpen: false,
    isPointerInside: false,
    isDraggingSlider: false,
    isKeyboardFocus: false,
    pointerFocusPending: false,
    lastPointerType: "",
    originalTitle,
    originalResultText
  };

  host.setAttribute(ENHANCED_ATTR, "true");
  host.setAttribute("data-biliscript-rate-open", "false");
  host.appendChild(popover);

  const stopBubble = (e: Event): void => {
    e.stopPropagation();
  };

  scope.addListener(
    host,
    "pointerdown",
    (e: Event) => {
      binding.pointerFocusPending = true;
      binding.isKeyboardFocus = false;
      if ("pointerType" in e && typeof e.pointerType === "string") {
        binding.lastPointerType = e.pointerType;
      }
    },
    { capture: true }
  );

  scope.addListener(popover, "click", stopBubble);
  scope.addListener(popover, "dblclick", stopBubble);
  scope.addListener(popover, "mousedown", stopBubble);
  scope.addListener(popover, "pointerdown", (e: Event) => {
    e.stopPropagation();
    binding.isPointerInside = true;
    clearCloseTimer(binding);
  });
  scope.addListener(popover, "pointerenter", () => {
    binding.isPointerInside = true;
    clearCloseTimer(binding);
  });

  scope.addListener(popover, "keydown", (e: Event) => {
    const key = "key" in e && typeof e.key === "string" ? e.key : "";
    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setPopoverOpen(binding, false, true);
      return;
    }
    if (
      key === "Tab" ||
      key === "ArrowLeft" ||
      key === "ArrowRight" ||
      key === "ArrowUp" ||
      key === "ArrowDown" ||
      key === "Home" ||
      key === "End" ||
      key === " "
    ) {
      binding.isKeyboardFocus = true;
      binding.pointerFocusPending = false;
      if (key !== "Tab") {
        e.stopPropagation();
      }
    }
  });

  scope.addListener(host, "pointerenter", (e: Event) => {
    const pointerType = "pointerType" in e && typeof e.pointerType === "string" ? e.pointerType : "";
    if (pointerType) {
      binding.lastPointerType = pointerType;
    }
    if (isTouchInteraction(binding.lastPointerType)) {
      return;
    }
    binding.isPointerInside = true;
    setPopoverOpen(binding, true);
  });

  scope.addListener(host, "pointerleave", (e: Event) => {
    const pointerType = "pointerType" in e && typeof e.pointerType === "string" ? e.pointerType : "";
    if (isTouchInteraction(pointerType || binding.lastPointerType)) {
      return;
    }
    binding.isPointerInside = false;
    schedulePopoverClose(binding);
  });

  scope.addListener(host, "focusin", () => {
    if (binding.pointerFocusPending) {
      binding.pointerFocusPending = false;
      binding.isKeyboardFocus = false;
      if (isTouchInteraction(binding.lastPointerType)) {
        return;
      }
    } else {
      binding.isKeyboardFocus = true;
    }
    setPopoverOpen(binding, true);
  });

  scope.addListener(host, "focusout", (e: Event) => {
    const nextTarget = "relatedTarget" in e ? e.relatedTarget : null;
    if (nextTarget instanceof Node && host.contains(nextTarget)) return;
    binding.isKeyboardFocus = false;
    binding.pointerFocusPending = false;
    if (binding.isDraggingSlider || binding.isPointerInside) return;
    setPopoverOpen(binding, false);
  });

  scope.addListener(host, "click", (e: Event) => {
    const target = e.target;
    if (target instanceof Node && popover.contains(target)) return;
    e.stopPropagation();
    const pointerType = "pointerType" in e && typeof e.pointerType === "string" ? e.pointerType : "";
    if (isTouchInteraction(pointerType || binding.lastPointerType)) {
      setPopoverOpen(binding, !binding.isOpen);
      return;
    }
    toggleQuickRate();
  });

  const endSliderDrag = (e?: Event): void => {
    binding.pointerFocusPending = false;
    if (!binding.isDraggingSlider) return;
    binding.isDraggingSlider = false;
    binding.popover.removeAttribute("data-dragging");
    if (isTouchInteraction(binding.lastPointerType)) return;
    if (
      e &&
      "clientX" in e &&
      "clientY" in e &&
      typeof e.clientX === "number" &&
      typeof e.clientY === "number" &&
      Number.isFinite(e.clientX) &&
      Number.isFinite(e.clientY)
    ) {
      const inside = isPointInsideBinding(binding, e.clientX, e.clientY);
      if (inside !== null) {
        binding.isPointerInside = inside;
      }
    }
    if (!binding.isPointerInside) {
      schedulePopoverClose(binding);
    }
  };

  scope.addListener(sliderEl, "pointerdown", (e: Event) => {
    binding.isDraggingSlider = true;
    binding.popover.setAttribute("data-dragging", "true");
    clearCloseTimer(binding);
    if (
      typeof sliderEl.setPointerCapture === "function" &&
      "pointerId" in e &&
      typeof e.pointerId === "number"
    ) {
      try {
        sliderEl.setPointerCapture(e.pointerId);
      } catch {
      }
    }
  });

  scope.addListener(sliderEl, "pointerup", endSliderDrag);
  scope.addListener(sliderEl, "pointercancel", endSliderDrag);
  scope.addListener(sliderEl, "lostpointercapture", endSliderDrag);
  scope.addListener(window, "pointerup", endSliderDrag);
  scope.addListener(window, "pointercancel", endSliderDrag);

  scope.addListener(sliderEl, "input", () => {
    applyPlaybackRate(Number(sliderEl.value), binding.isDraggingSlider);
  });

  scope.addListener(decreaseBtn, "click", (e: Event) => {
    e.stopPropagation();
    applyPlaybackRate(getCurrentRate() - PLAYBACK_RATE_STEP);
  });

  scope.addListener(increaseBtn, "click", (e: Event) => {
    e.stopPropagation();
    applyPlaybackRate(getCurrentRate() + PLAYBACK_RATE_STEP);
  });

  for (const presetBtn of presetBtns) {
    scope.addListener(presetBtn, "click", (e: Event) => {
      e.stopPropagation();
      const targetRate = Number(presetBtn.dataset.ratePreset);
      applyPlaybackRate(targetRate);
    });
  }

  if (resultEl) {
    const textObserver = new MutationObserver(() => {
      syncResultText(binding, getCurrentRate());
    });
    textObserver.observe(resultEl, { characterData: true, childList: true, subtree: true });
    scope.track(textObserver);
  }

  hostBindings.set(host, binding);
  updateBinding(binding, getCurrentRate(), true);
  return binding;
}

function unbindHost(binding: HostBinding): void {
  clearCloseTimer(binding);
  disposeOpenScope(binding);
  stopPopoverMotion(binding);
  binding.valueFlow.destroy();
  binding.scope.dispose();
  binding.popover.remove();
  binding.host.removeAttribute(ENHANCED_ATTR);
  binding.host.removeAttribute("data-biliscript-rate-open");

  if (binding.originalTitle === null) {
    binding.host.removeAttribute("title");
  } else {
    binding.host.setAttribute("title", binding.originalTitle);
  }

  const resultEl = binding.host.querySelector<HTMLElement>(`.${RATE_RESULT_CLASS}`);
  if (resultEl) {
    resultEl.removeAttribute(ACTIVE_RATE_ATTR);
    const rate = getCurrentRate();
    resultEl.textContent = isNormalRate(rate) ? binding.originalResultText : formatButtonRate(rate);
  }

  hostBindings.delete(binding.host);
}

function syncHosts(): void {
  const activeHosts = new Set(
    document.querySelectorAll<HTMLElement>(".bpx-player-ctrl-playbackrate")
  );

  hostBindings.forEach((binding, host) => {
    if (!host.isConnected || !activeHosts.has(host)) {
      unbindHost(binding);
    }
  });

  activeHosts.forEach((host) => {
    bindHost(host);
  });
}

function checkVideoChange(): void {
  const v = getVideo();
  if (!v) return;
  updateAllBindings(true);
}

function handleRateChange(): void {
  if (!isRunning) return;
  updateAllBindings();
}

function handleLoadedMetadata(): void {
  checkVideoChange();
}

function unbindCurrentVideo(): void {
  videoScope?.dispose();
  videoScope = null;
  currentBoundVideo = null;
}

function bindVideoEvents(): void {
  const v = getVideo();
  if (v === currentBoundVideo) return;

  unbindCurrentVideo();
  currentBoundVideo = v;
  if (!v || !runtimeScope || runtimeScope.isDisposed()) return;

  const scope = runtimeScope.createChild();
  videoScope = scope;

  scope.addListener(v, "ratechange", handleRateChange);
  scope.addListener(v, "loadedmetadata", handleLoadedMetadata);
  scope.addListener(v, "emptied", handleLoadedMetadata);

  const srcObserver = new MutationObserver(() => {
    checkVideoChange();
  });
  srcObserver.observe(v, {
    attributes: true,
    attributeFilter: ["src"]
  });
  scope.track(srcObserver);
}

function syncPlaybackRateControls(): void {
  if (!isRunning) return;
  syncHosts();
  bindVideoEvents();
  checkVideoChange();
}

function scheduleSync(): void {
  if (rAFScheduled || !isRunning || !runtimeScope || runtimeScope.isDisposed()) return;
  rAFScheduled = true;
  runtimeScope.requestAnimationFrame(() => {
    rAFScheduled = false;
    syncPlaybackRateControls();
  });
}

function handleFullscreenChange(): void {
  if (!runtimeScope || runtimeScope.isDisposed()) return;
  if (fullscreenTimer) {
    runtimeScope.clearTimeout(fullscreenTimer);
    fullscreenTimer = 0;
  }
  fullscreenTimer = runtimeScope.setTimeout(() => {
    fullscreenTimer = 0;
    if (isRunning) {
      syncPlaybackRateControls();
      hostBindings.forEach((binding) => {
        if (binding.isOpen) adjustPopoverHorizontalOffset(binding);
      });
    }
  }, 300);
}

export function startPlaybackRateButtons(): void {
  if (isRunning) return;
  isRunning = true;
  lastPersistedRate = null;
  lastNonOneRate = loadRememberedRateSync();
  const hydrateRevision = ++rememberedRateRevision;

  const scope = createDisposableContext();
  runtimeScope = scope;

  ensurePlaybackRateStyles();
  syncPlaybackRateControls();
  hydrateRememberedRate(hydrateRevision);

  scope.track(
    watchStorageKeys(
      (changes) => {
        if (!isRunning) return;
        const parsed = parseRememberedRate(changes[LAST_PLAYBACK_RATE_STORAGE_KEY]?.newValue);
        if (parsed !== null) {
          applyExternalRememberedRate(parsed, true);
        }
      },
      { local: [LAST_PLAYBACK_RATE_STORAGE_KEY] }
    )
  );

  scope.addListener(window, "storage", (e: Event) => {
    if (!isRunning) return;
    if (!("key" in e) || e.key !== LAST_RATE_LOCAL_STORAGE_KEY || !("newValue" in e)) return;
    const parsed = parseRememberedRate(e.newValue);
    if (parsed !== null) {
      applyExternalRememberedRate(parsed, false);
    }
  });

  scope.addListener(document, "fullscreenchange", handleFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", handleFullscreenChange);

  scope.addListener(document, "loadedmetadata", scheduleSync, { capture: true });
  observePlayerContainer({
    containerSelector: ".bpx-player-ctrl-playbackrate",
    containerObserveOptions: { childList: true },
    signal: scope.signal,
    onMutations: () => {
      scheduleSync();
    }
  });
}

export function stopPlaybackRateButtons(): void {
  if (!isRunning) return;
  isRunning = false;
  rAFScheduled = false;
  fullscreenTimer = 0;
  lastPersistedRate = null;

  unbindCurrentVideo();
  const v = getVideo();
  if (
    v &&
    Number.isFinite(v.playbackRate) &&
    v.playbackRate > 0 &&
    !isNativeBiliPlaybackRate(v.playbackRate)
  ) {
    v.playbackRate = 1;
  }

  Array.from(hostBindings.values()).forEach((binding) => {
    unbindHost(binding);
  });

  runtimeScope?.dispose();
  runtimeScope = null;

  removePlaybackRateStyles();
}
