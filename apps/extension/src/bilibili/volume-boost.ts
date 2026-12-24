import { getRuntimeVideoElement } from "./video-probe.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { ensureVolumeBoostStyles, removeVolumeBoostStyles } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

const ENHANCED_ATTR = "data-biliscript-volume-enhanced";
const OPEN_ATTR = "data-biliscript-volume-open";
const POPOVER_CLASS = "biliscript-volume-popover";
const LAST_VOLUME_LOCAL_STORAGE_KEY = "biliscript:last-volume";
export const LAST_VOLUME_STORAGE_KEY = "biliscript_last_volume_v1";

export const VOLUME_BOOST_MIN = 0;
export const VOLUME_BOOST_MAX = 200;

const VOD_HOST_SELECTOR = ".bpx-player-ctrl-volume";
const LIVE_HOST_SELECTOR = "#live-player .control-area .volume";
const PLAYER_CONTAINER_SELECTOR =
  ".bpx-player-container, #bilibili-player, #live-player, .live-player-mounter, #live-player-ctnr";
const CLOSE_DELAY_MS = 180;
const VOLUME_EPSILON = 0.001;
const CONTAINER_WAIT_TIMEOUT_MS = 10_000;
const CONTAINER_WAIT_RETRY_MS = 200;

type BoostRequestResult = "applied" | "pending" | "unavailable";

interface HostBinding {
  host: HTMLElement;
  popover: HTMLElement;
  valueEl: HTMLElement;
  sliderEl: HTMLInputElement;
  statusEl: HTMLElement;
  scope: DisposableContext;
  openScope: DisposableContext | null;
  closeTimer: number;
  isOpen: boolean;
  isPointerInside: boolean;
  isDraggingSlider: boolean;
  isKeyboardFocus: boolean;
  pointerFocusPending: boolean;
}

interface VideoAudioNodes {
  source: MediaElementAudioSourceNode;
  gain: GainNode;
}

let isRunning = false;
let rememberedVolume: number | null = null;
let lastPersistedVolume: number | null = null;
let rememberedRevision = 0;
let currentBoundVideo: HTMLVideoElement | null = null;
let videoScope: DisposableContext | null = null;
let runtimeScope: DisposableContext | null = null;
let rAFScheduled = false;
let fullscreenTimer = 0;
let sharedAudioContext: AudioContext | null = null;
let pendingBoostVideo: HTMLVideoElement | null = null;
let pendingBoostPercent: number | null = null;
let pendingBoostToken = 0;
let hostObserver: MutationObserver | null = null;
let observedContainer: Element | null = null;
let hostWaitTimer = 0;

const hostBindings = new Map<HTMLElement, HostBinding>();
const videoAudioNodes = new WeakMap<HTMLVideoElement, VideoAudioNodes>();
const audioUnavailableVideos = new WeakSet<HTMLVideoElement>();

function normalizeVolumePercent(raw: number): number {
  if (!Number.isFinite(raw)) return 100;
  return Math.min(VOLUME_BOOST_MAX, Math.max(VOLUME_BOOST_MIN, Math.round(raw)));
}

function parseRememberedVolume(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return null;
  return normalizeVolumePercent(num);
}

function readLocalMirrorVolume(): number | null {
  try {
    return parseRememberedVolume(window.localStorage?.getItem(LAST_VOLUME_LOCAL_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeLocalMirrorVolume(percent: number): void {
  try {
    window.localStorage?.setItem(LAST_VOLUME_LOCAL_STORAGE_KEY, String(percent));
  } catch {
  }
}

function applyExternalRememberedVolume(percent: number, syncLocalMirror: boolean): void {
  rememberedRevision += 1;
  lastPersistedVolume = percent;
  rememberedVolume = percent;
  if (syncLocalMirror) {
    writeLocalMirrorVolume(percent);
  }
}

function hydrateRememberedVolume(expectedRevision: number): void {
  const storage = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!storage?.get) return;
  try {
    void Promise.resolve(storage.get(LAST_VOLUME_STORAGE_KEY))
      .then((result) => {
        if (!isRunning || rememberedRevision !== expectedRevision) return;
        const parsed = parseRememberedVolume(result?.[LAST_VOLUME_STORAGE_KEY]);
        if (parsed === null) return;
        applyExternalRememberedVolume(parsed, true);
        applyRememberedToVideo(getVideo(), false);
      })
      .catch(() => {});
  } catch {
  }
}

function saveRememberedVolume(percent: number): void {
  rememberedVolume = percent;
  if (lastPersistedVolume !== null && lastPersistedVolume === percent) {
    return;
  }
  rememberedRevision += 1;
  lastPersistedVolume = percent;
  writeLocalMirrorVolume(percent);
  const storage = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!storage?.set) return;
  try {
    void Promise.resolve(storage.set({ [LAST_VOLUME_STORAGE_KEY]: percent })).catch(() => {});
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

function getAudioContext(): AudioContext | null {
  if (sharedAudioContext) return sharedAudioContext;
  if (typeof AudioContext !== "function") return null;
  try {
    sharedAudioContext = new AudioContext();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

function getVideoGainValue(video: HTMLVideoElement): number {
  const nodes = videoAudioNodes.get(video);
  if (!nodes) return 1;
  const value = nodes.gain.gain.value;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function getEffectivePercent(video: HTMLVideoElement | null): number {
  if (!video) return 100;
  if (video.muted) return 0;
  const volume = Number.isFinite(video.volume) ? Math.min(1, Math.max(0, video.volume)) : 1;
  return normalizeVolumePercent(volume * getVideoGainValue(video) * 100);
}

function setVideoVolume(video: HTMLVideoElement, nextVolume: number): void {
  const clamped = Math.min(1, Math.max(0, nextVolume));
  if (!Number.isFinite(video.volume) || Math.abs(video.volume - clamped) >= VOLUME_EPSILON) {
    try {
      video.volume = clamped;
    } catch {
    }
  }
}

function createVideoAudioNodes(video: HTMLVideoElement, context: AudioContext): VideoAudioNodes | null {
  const existing = videoAudioNodes.get(video);
  if (existing) return existing;
  if (audioUnavailableVideos.has(video)) return null;
  if (typeof context.createMediaElementSource !== "function" || typeof context.createGain !== "function") {
    audioUnavailableVideos.add(video);
    return null;
  }
  try {
    const source = context.createMediaElementSource(video);
    const gain = context.createGain();
    gain.gain.value = 1;
    source.connect(gain);
    gain.connect(context.destination);
    const nodes: VideoAudioNodes = { source, gain };
    videoAudioNodes.set(video, nodes);
    return nodes;
  } catch {
    audioUnavailableVideos.add(video);
    return null;
  }
}

function clearPendingBoost(): void {
  pendingBoostToken += 1;
  pendingBoostVideo = null;
  pendingBoostPercent = null;
}

function attachPendingBoost(video: HTMLVideoElement, context: AudioContext, token: number): boolean {
  if (!isRunning || token !== pendingBoostToken) return false;
  if (pendingBoostVideo !== video || pendingBoostPercent === null) return false;
  if (context.state && context.state !== "running") return false;
  const nodes = createVideoAudioNodes(video, context);
  if (!nodes) {
    clearPendingBoost();
    setAllBindingsStatus("当前无法增强音量");
    updateAllBindings();
    return false;
  }
  nodes.gain.gain.value = pendingBoostPercent / 100;
  pendingBoostVideo = null;
  pendingBoostPercent = null;
  setAllBindingsStatus("");
  updateAllBindings();
  return true;
}

function requestBoost(
  video: HTMLVideoElement,
  percent: number,
  userInitiated: boolean
): BoostRequestResult {
  setVideoVolume(video, 1);
  const context = getAudioContext();
  if (!context) return "unavailable";
  const existing = videoAudioNodes.get(video);
  if (existing) {
    existing.gain.gain.value = percent / 100;
    if (context.state === "suspended" && typeof context.resume === "function") {
      try {
        void context.resume().catch(() => {});
      } catch {
      }
    }
    return "applied";
  }
  if (audioUnavailableVideos.has(video)) return "unavailable";
  if (!context.state || context.state === "running") {
    const nodes = createVideoAudioNodes(video, context);
    if (!nodes) return "unavailable";
    nodes.gain.gain.value = percent / 100;
    return "applied";
  }
  if (!userInitiated || typeof context.resume !== "function") {
    pendingBoostToken += 1;
    pendingBoostVideo = video;
    pendingBoostPercent = percent;
    return "pending";
  }
  const token = ++pendingBoostToken;
  pendingBoostVideo = video;
  pendingBoostPercent = percent;
  try {
    const resumeResult = context.resume();
    if (resumeResult && typeof resumeResult.then === "function") {
      void resumeResult
        .then(() => {
          attachPendingBoost(video, context, token);
        })
        .catch(() => {
          if (!isRunning || token !== pendingBoostToken) return;
          updateAllBindings();
        });
    } else {
      attachPendingBoost(video, context, token);
    }
  } catch {
    updateAllBindings();
    return "unavailable";
  }
  return "pending";
}

function retryPendingBoost(userInitiated: boolean): void {
  if (!isRunning || pendingBoostPercent === null || !pendingBoostVideo) return;
  const video = pendingBoostVideo;
  if (!video.isConnected || getVideo() !== video) {
    clearPendingBoost();
    updateAllBindings();
    return;
  }
  const percent = pendingBoostPercent;
  const result = requestBoost(video, percent, userInitiated);
  if (result === "applied") {
    updateAllBindings();
  }
}

function applyRememberedToVideo(video: HTMLVideoElement | null, userInitiated: boolean): void {
  if (rememberedVolume === null) return;
  const target = rememberedVolume;
  if (!video) {
    updateAllBindings();
    return;
  }
  if (target <= 100) {
    clearPendingBoost();
    const nodes = videoAudioNodes.get(video);
    if (nodes) {
      nodes.gain.gain.value = 1;
    }
    setVideoVolume(video, target / 100);
    updateAllBindings();
    return;
  }
  requestBoost(video, target, userInitiated);
  updateAllBindings();
}

function applyUserVolume(rawPercent: number): void {
  const target = normalizeVolumePercent(rawPercent);
  saveRememberedVolume(target);
  const video = getVideo();
  if (!video) {
    updateAllBindings();
    return;
  }
  if (target > 0 && video.muted) {
    try {
      video.muted = false;
    } catch {
    }
  }
  if (target > 100) {
    const result = requestBoost(video, target, true);
    if (result === "applied") {
      setAllBindingsStatus("");
      updateAllBindings();
    } else if (result === "pending") {
      setAllBindingsStatus("播放后生效");
      updateAllBindings();
    } else {
      setAllBindingsStatus("当前无法增强音量");
      updateAllBindings();
    }
    return;
  }
  clearPendingBoost();
  setAllBindingsStatus("");
  const nodes = videoAudioNodes.get(video);
  if (nodes) {
    nodes.gain.gain.value = 1;
  }
  setVideoVolume(video, target / 100);
  updateAllBindings();
}

function clearCloseTimer(binding: HostBinding): void {
  if (binding.closeTimer) {
    binding.scope.clearTimeout(binding.closeTimer);
    binding.closeTimer = 0;
  }
}

function disposeOpenScope(binding: HostBinding): void {
  if (!binding.openScope) return;
  binding.openScope.dispose();
  binding.openScope = null;
}

function forceClosePopover(binding: HostBinding): void {
  binding.isPointerInside = false;
  binding.isDraggingSlider = false;
  binding.isKeyboardFocus = false;
  binding.pointerFocusPending = false;
  setPopoverOpen(binding, false);
}

function attachOpenScope(binding: HostBinding): void {
  if (binding.openScope || binding.scope.isDisposed()) return;
  const openScope = binding.scope.createChild();
  binding.openScope = openScope;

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

  openScope.addListener(window, "blur", () => {
    forceClosePopover(binding);
  });

  openScope.addListener(document, "visibilitychange", () => {
    if (document.hidden) {
      forceClosePopover(binding);
    }
  });
}

function setPopoverOpen(binding: HostBinding, open: boolean): void {
  clearCloseTimer(binding);
  if (binding.isOpen === open) {
    return;
  }
  binding.isOpen = open;
  binding.popover.setAttribute("data-open", open ? "true" : "false");
  binding.host.setAttribute(OPEN_ATTR, open ? "true" : "false");
  if (open) {
    attachOpenScope(binding);
    return;
  }
  disposeOpenScope(binding);
  binding.isKeyboardFocus = false;
  binding.pointerFocusPending = false;
  if (
    document.activeElement instanceof HTMLElement &&
    binding.popover.contains(document.activeElement)
  ) {
    document.activeElement.blur();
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

function updateBinding(binding: HostBinding, percent: number): void {
  const label = String(percent);
  if (binding.valueEl.textContent !== label) {
    binding.valueEl.textContent = label;
  }

  const sliderStr = String(percent);
  if (binding.sliderEl.value !== sliderStr) {
    binding.sliderEl.value = sliderStr;
  }
  binding.sliderEl.setAttribute("aria-valuetext", `${percent}%`);
  binding.sliderEl.style.setProperty("--control-value", sliderStr);
}

function setAllBindingsStatus(message: string): void {
  hostBindings.forEach((binding) => {
    binding.statusEl.textContent = message;
    if (message) {
      binding.statusEl.hidden = false;
      if (binding.statusEl.parentElement !== binding.popover) {
        binding.popover.appendChild(binding.statusEl);
      }
    } else {
      binding.statusEl.hidden = true;
      binding.statusEl.remove();
    }
  });
}

function updateAllBindings(): void {
  const percent = getEffectivePercent(getVideo());
  hostBindings.forEach((binding) => {
    updateBinding(binding, percent);
  });
}

function createPopoverDom(): {
  popover: HTMLElement;
  valueEl: HTMLElement;
  sliderEl: HTMLInputElement;
  statusEl: HTMLElement;
} {
  const popover = document.createElement("div");
  popover.className = POPOVER_CLASS;
  popover.setAttribute("role", "group");
  popover.setAttribute("aria-label", "音量控制");
  popover.setAttribute("data-open", "false");

  const valueEl = document.createElement("div");
  valueEl.className = "biliscript-volume-value";
  valueEl.textContent = "100";
  popover.appendChild(valueEl);

  const statusEl = document.createElement("div");
  statusEl.className = "biliscript-volume-status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.hidden = true;

  const sliderWrap = document.createElement("div");
  sliderWrap.className = "biliscript-volume-slider-wrap";

  const sliderEl = document.createElement("input");
  sliderEl.type = "range";
  sliderEl.className = "biliscript-volume-slider";
  sliderEl.min = String(VOLUME_BOOST_MIN);
  sliderEl.max = String(VOLUME_BOOST_MAX);
  sliderEl.step = "1";
  sliderEl.value = "100";
  sliderEl.setAttribute("aria-label", "音量");
  sliderEl.setAttribute("aria-valuetext", "100%");
  sliderEl.setAttribute("aria-orientation", "vertical");

  sliderWrap.appendChild(sliderEl);
  popover.appendChild(sliderWrap);

  return { popover, valueEl, sliderEl, statusEl };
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
  ensureVolumeBoostStyles();

  const scope = runtimeScope.createChild();
  const { popover, valueEl, sliderEl, statusEl } = createPopoverDom();
  const binding: HostBinding = {
    host,
    popover,
    valueEl,
    sliderEl,
    statusEl,
    scope,
    openScope: null,
    closeTimer: 0,
    isOpen: false,
    isPointerInside: false,
    isDraggingSlider: false,
    isKeyboardFocus: false,
    pointerFocusPending: false
  };

  host.setAttribute(ENHANCED_ATTR, "true");
  host.setAttribute(OPEN_ATTR, "false");
  host.appendChild(popover);

  const stopBubble = (e: Event): void => {
    e.stopPropagation();
  };

  scope.addListener(
    host,
    "pointerdown",
    () => {
      binding.pointerFocusPending = true;
      binding.isKeyboardFocus = false;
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

  scope.addListener(popover, "keydown", (e: Event) => {
    const key = "key" in e && typeof e.key === "string" ? e.key : "";
    if (key === "Escape") {
      e.stopPropagation();
      setPopoverOpen(binding, false);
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

  scope.addListener(host, "pointerenter", () => {
    binding.isPointerInside = true;
    setPopoverOpen(binding, true);
  });

  scope.addListener(host, "pointerleave", (e: Event) => {
    const nextTarget = "relatedTarget" in e ? e.relatedTarget : null;
    if (nextTarget instanceof Node && host.contains(nextTarget)) return;
    binding.isPointerInside = false;
    schedulePopoverClose(binding);
  });

  scope.addListener(popover, "pointerenter", () => {
    binding.isPointerInside = true;
    clearCloseTimer(binding);
  });

  scope.addListener(popover, "pointerleave", (e: Event) => {
    const nextTarget = "relatedTarget" in e ? e.relatedTarget : null;
    if (nextTarget instanceof Node && host.contains(nextTarget)) return;
    binding.isPointerInside = false;
    schedulePopoverClose(binding);
  });

  scope.addListener(host, "focusin", () => {
    if (binding.pointerFocusPending) {
      binding.pointerFocusPending = false;
      binding.isKeyboardFocus = false;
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

  const isPointInsideBinding = (e?: Event): boolean | null => {
    if (!e || !("clientX" in e) || !("clientY" in e)) return null;
    const x = e.clientX;
    const y = e.clientY;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }
    const inRect = (rect: DOMRect) =>
      rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    if (inRect(binding.host.getBoundingClientRect()) || inRect(binding.popover.getBoundingClientRect())) {
      return true;
    }
    if (typeof document.elementFromPoint === "function") {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && binding.host.contains(hit));
    }
    return false;
  };

  const endSliderDrag = (e?: Event): void => {
    binding.pointerFocusPending = false;
    if (!binding.isDraggingSlider) return;
    binding.isDraggingSlider = false;
    const stillInside = isPointInsideBinding(e);
    if (stillInside === false) {
      binding.isPointerInside = false;
    }
    if (!binding.isPointerInside) {
      schedulePopoverClose(binding);
    }
  };

  scope.addListener(sliderEl, "pointerdown", (e: Event) => {
    binding.isDraggingSlider = true;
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
    applyUserVolume(Number(sliderEl.value));
  });

  hostBindings.set(host, binding);
  updateBinding(binding, getEffectivePercent(getVideo()));
  return binding;
}

function unbindHost(binding: HostBinding): void {
  clearCloseTimer(binding);
  disposeOpenScope(binding);
  binding.scope.dispose();
  binding.popover.remove();
  binding.host.removeAttribute(ENHANCED_ATTR);
  binding.host.removeAttribute(OPEN_ATTR);
  hostBindings.delete(binding.host);
}

function collectActiveHosts(): HTMLElement[] {
  const active: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  document.querySelectorAll<HTMLElement>(VOD_HOST_SELECTOR).forEach((host) => {
    if (seen.has(host)) return;
    seen.add(host);
    active.push(host);
  });
  document.querySelectorAll<HTMLElement>(LIVE_HOST_SELECTOR).forEach((host) => {
    if (seen.has(host)) return;
    seen.add(host);
    active.push(host);
  });
  return active;
}

function syncHosts(): void {
  const activeHosts = collectActiveHosts();
  const activeSet = new Set(activeHosts);

  hostBindings.forEach((binding, host) => {
    if (!host.isConnected || !activeSet.has(host)) {
      unbindHost(binding);
    }
  });

  activeHosts.forEach((host) => {
    bindHost(host);
  });
}

function unbindCurrentVideo(): void {
  clearPendingBoost();
  if (currentBoundVideo) {
    const nodes = videoAudioNodes.get(currentBoundVideo);
    if (nodes) {
      const effectiveBase = Math.min(
        1,
        Math.max(0, (Number.isFinite(currentBoundVideo.volume) ? currentBoundVideo.volume : 1) * nodes.gain.gain.value)
      );
      nodes.gain.gain.value = 1;
      setVideoVolume(currentBoundVideo, effectiveBase);
    }
  }
  videoScope?.dispose();
  videoScope = null;
  currentBoundVideo = null;
}

function handleVolumeChange(): void {
  if (!isRunning) return;
  updateAllBindings();
}

function handleVideoMetadata(): void {
  if (!isRunning) return;
  updateAllBindings();
}

function handleVideoPlay(): void {
  if (!isRunning) return;
  updateAllBindings();
  if (pendingBoostVideo && pendingBoostPercent !== null) {
    retryPendingBoost(true);
  }
}

function bindVideoEvents(): void {
  const v = getVideo();
  if (v === currentBoundVideo) return;

  unbindCurrentVideo();
  currentBoundVideo = v;
  if (!v || !runtimeScope || runtimeScope.isDisposed()) return;

  const scope = runtimeScope.createChild();
  videoScope = scope;

  scope.addListener(v, "volumechange", handleVolumeChange);
  scope.addListener(v, "loadedmetadata", handleVideoMetadata);
  scope.addListener(v, "emptied", handleVideoMetadata);
  scope.addListener(v, "play", handleVideoPlay);

  const srcObserver = new MutationObserver(() => {
    handleVideoMetadata();
  });
  srcObserver.observe(v, {
    attributes: true,
    attributeFilter: ["src"]
  });
  scope.track(srcObserver);

  applyRememberedToVideo(v, false);
}

function syncVolumeControls(): void {
  if (!isRunning) return;
  syncHosts();
  bindVideoEvents();
  updateAllBindings();
}

function scheduleSync(): void {
  if (rAFScheduled || !isRunning || !runtimeScope || runtimeScope.isDisposed()) return;
  rAFScheduled = true;
  runtimeScope.requestAnimationFrame(() => {
    rAFScheduled = false;
    syncVolumeControls();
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
      syncVolumeControls();
    }
  }, 300);
}

function handleHostMutations(): void {
  if (!isRunning || !runtimeScope || runtimeScope.isDisposed()) return;
  if (!observedContainer || !observedContainer.isConnected) {
    observedContainer = null;
    if (!bindHostObserver(runtimeScope)) {
      scheduleHostWait(runtimeScope);
    }
  }
  scheduleSync();
}

function bindHostObserver(scope: DisposableContext): boolean {
  if (!isRunning) return false;
  const container = document.querySelector<HTMLElement>(PLAYER_CONTAINER_SELECTOR);
  if (!container) return false;
  if (hostWaitTimer) {
    scope.clearTimeout(hostWaitTimer);
    hostWaitTimer = 0;
  }
  if (container === observedContainer && hostObserver) {
    return true;
  }
  observedContainer = container;
  hostObserver ??= new MutationObserver(handleHostMutations);
  hostObserver.disconnect();
  hostObserver.observe(container, { childList: true, subtree: true });
  for (let parent = container.parentElement; parent; parent = parent.parentElement) {
    hostObserver.observe(parent, { childList: true });
    if (parent === document.body) break;
  }
  return true;
}

function scheduleHostWait(scope: DisposableContext): void {
  if (hostWaitTimer) return;
  const deadline = Date.now() + CONTAINER_WAIT_TIMEOUT_MS;
  const check = (): void => {
    hostWaitTimer = 0;
    if (!isRunning || !runtimeScope || runtimeScope.isDisposed()) return;
    if (bindHostObserver(scope)) {
      scheduleSync();
      return;
    }
    if (Date.now() < deadline) {
      hostWaitTimer = scope.setTimeout(check, CONTAINER_WAIT_RETRY_MS);
    }
  };
  hostWaitTimer = scope.setTimeout(check, CONTAINER_WAIT_RETRY_MS);
}

function observeVolumeHosts(scope: DisposableContext): void {
  if (typeof MutationObserver === "undefined" || !document.documentElement) return;
  if (!bindHostObserver(scope)) {
    scheduleHostWait(scope);
  }
}

export function startVolumeBoost(): void {
  if (isRunning) return;
  isRunning = true;
  rAFScheduled = false;
  fullscreenTimer = 0;
  lastPersistedVolume = null;
  rememberedRevision += 1;
  const hydrateRevision = rememberedRevision;
  rememberedVolume = readLocalMirrorVolume();

  const scope = createDisposableContext();
  runtimeScope = scope;

  syncVolumeControls();
  hydrateRememberedVolume(hydrateRevision);

  scope.track(
    watchStorageKeys(
      (changes) => {
        if (!isRunning) return;
        const parsed = parseRememberedVolume(changes[LAST_VOLUME_STORAGE_KEY]?.newValue);
        if (parsed === null || parsed === lastPersistedVolume) return;
        applyExternalRememberedVolume(parsed, true);
        applyRememberedToVideo(getVideo(), false);
      },
      { local: [LAST_VOLUME_STORAGE_KEY] }
    )
  );

  scope.addListener(window, "storage", (e: Event) => {
    if (!isRunning) return;
    if (!("key" in e) || e.key !== LAST_VOLUME_LOCAL_STORAGE_KEY || !("newValue" in e)) return;
    const parsed = parseRememberedVolume(e.newValue);
    if (parsed === null || parsed === rememberedVolume) return;
    applyExternalRememberedVolume(parsed, false);
    applyRememberedToVideo(getVideo(), false);
  });

  scope.addListener(document, "fullscreenchange", handleFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", handleFullscreenChange);

  scope.addListener(document, "loadedmetadata", scheduleSync, { capture: true });
  scope.addListener(
    document,
    "pointerdown",
    () => {
      retryPendingBoost(true);
    },
    { capture: true }
  );
  scope.addListener(
    document,
    "keydown",
    () => {
      retryPendingBoost(true);
    },
    { capture: true }
  );

  observeVolumeHosts(scope);
}

export function stopVolumeBoost(): void {
  if (!isRunning) return;
  isRunning = false;
  rAFScheduled = false;
  fullscreenTimer = 0;
  lastPersistedVolume = null;
  hostObserver?.disconnect();
  hostObserver = null;
  observedContainer = null;
  if (hostWaitTimer && runtimeScope) {
    runtimeScope.clearTimeout(hostWaitTimer);
  }
  hostWaitTimer = 0;
  clearPendingBoost();
  unbindCurrentVideo();

  Array.from(hostBindings.values()).forEach((binding) => {
    unbindHost(binding);
  });

  runtimeScope?.dispose();
  runtimeScope = null;

  removeVolumeBoostStyles();
}
