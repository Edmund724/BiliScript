import { observePlayerContainer } from "./player-control-mount.js";
import { BILI_HOST_SELECTORS, PLAYBACK_RATE_CONTAINER_SELECTOR } from "./host-adapter.js";
import { DEFAULT_SETTINGS } from "../core/defaults.js";
import { state } from "../core/state.js";
import { createLazyLoader } from "../shared/lazy-import.js";
import { getSiteCapabilities } from "../shared/site.js";
import { createDisposableContext, type DisposableContext } from "../shared/typed-event-bus.js";
import { ensureInterpretSubtitleStyles, ensurePlayerAiStyles } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

const ENHANCED_ATTR = "data-biliscript-subtitle-enhanced";
const ACTIVE_ATTR = "data-biliscript-subtitle-active";
const CONNECTING_ATTR = "data-biliscript-subtitle-connecting";
const FALLBACK_NODE_VALUE = "enhanced-subtitle-host";
const SUBTITLE_RESULT_CLASS = "bpx-player-ctrl-subtitle-result";
const MENU_ID = "biliscript-interpret-menu";
const CLOSE_DELAY_MS = 180;
const FALLBACK_READY_ANCHOR_SELECTOR = [
  ".bpx-player-ctrl-playbackrate",
  BILI_HOST_SELECTORS.playerVolumeControl,
  BILI_HOST_SELECTORS.playerQualityControl,
  ".bpx-player-ctrl-btn:not([data-biliscript-extension-node]):not(.bpx-player-ctrl-subtitle)"
].join(", ");

type PlayerInterpretModule = typeof import("../live/player-interpret.js");
const playerInterpretLoader = createLazyLoader<PlayerInterpretModule>(
  () => import("../live/player-interpret.js")
);
let loadedInterpret: PlayerInterpretModule | null = null;

async function loadPlayerInterpret(): Promise<PlayerInterpretModule> {
  const mod = await playerInterpretLoader.load();
  loadedInterpret = mod;
  return mod;
}

interface SubtitleHostBinding {
  host: HTMLElement;
  isFallback: boolean;
  scope: DisposableContext;
  closeTimer: number;
  isPointerInside: boolean;
  originalTitle: string | null;
  originalResultText: string;
}

let isRunning = false;
let featureInitialized = false;
let initGeneration = 0;
let storageUnwatch: (() => void) | null = null;
let runtimeScope: DisposableContext | null = null;
let fullscreenTimer = 0;
let rAFScheduled = false;

const hostBindings = new Map<HTMLElement, SubtitleHostBinding>();

function isNativeHostVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) {
    return false;
  }
  if (el.classList.contains("bpx-state-disabled")) {
    return false;
  }
  if (el.style.display === "none" || el.style.visibility === "hidden") {
    return false;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = window.getComputedStyle(el);
    if (
      computed.display === "none" ||
      computed.visibility === "hidden" ||
      computed.opacity === "0"
    ) {
      return false;
    }
  }
  return true;
}

function isControlBarReadyForFallback(controlBar: HTMLElement): boolean {
  if (!isNativeHostVisible(controlBar)) {
    return false;
  }
  const anchors = controlBar.querySelectorAll<HTMLElement>(FALLBACK_READY_ANCHOR_SELECTOR);
  for (const anchor of anchors) {
    if (
      anchor.closest("[data-biliscript-extension-node]") ||
      anchor.classList.contains("bpx-player-ctrl-subtitle")
    ) {
      continue;
    }
    if (isNativeHostVisible(anchor)) {
      return true;
    }
  }
  return false;
}

function removeFallbackHost(fallbackEl: HTMLElement | null): void {
  if (!fallbackEl) {
    return;
  }
  const fbBinding = hostBindings.get(fallbackEl);
  if (fbBinding) {
    unbindHost(fbBinding);
  } else {
    fallbackEl.remove();
  }
}

function clearCloseTimer(binding: SubtitleHostBinding): void {
  if (binding.closeTimer) {
    binding.scope.clearTimeout(binding.closeTimer);
    binding.closeTimer = 0;
  }
}

function scheduleClose(binding: SubtitleHostBinding): void {
  clearCloseTimer(binding);
  binding.closeTimer = binding.scope.setTimeout(() => {
    binding.closeTimer = 0;
    if (binding.isPointerInside) {
      return;
    }
    if (loadedInterpret?.isInterpretSubtitleMenuInteracting()) {
      return;
    }
    const menu = document.getElementById(MENU_ID);
    if (menu && binding.host.contains(menu)) {
      loadedInterpret?.closePlayerInterpretMenu();
    }
  }, CLOSE_DELAY_MS);
}

function ensureFallbackHost(controlBar: HTMLElement): HTMLElement {
  let fallback = controlBar.querySelector<HTMLElement>(
    `[data-biliscript-extension-node="${FALLBACK_NODE_VALUE}"]`
  );
  if (!fallback) {
    fallback = document.createElement("div");
    fallback.className = "bpx-player-ctrl-btn bpx-player-ctrl-subtitle biliscript-subtitle-fallback-host";
    fallback.setAttribute("data-biliscript-extension-node", FALLBACK_NODE_VALUE);
    fallback.setAttribute("role", "button");
    fallback.tabIndex = 0;
    const result = document.createElement("div");
    result.className = SUBTITLE_RESULT_CLASS;
    result.textContent = "字幕";
    fallback.appendChild(result);
  }
  const playbackRate = controlBar.querySelector<HTMLElement>(".bpx-player-ctrl-playbackrate");
  if (playbackRate?.parentElement === controlBar) {
    if (playbackRate.nextElementSibling !== fallback) {
      playbackRate.insertAdjacentElement("afterend", fallback);
    }
    return fallback;
  }
  const volume = controlBar.querySelector<HTMLElement>(BILI_HOST_SELECTORS.playerVolumeControl);
  if (volume?.parentElement === controlBar) {
    if (fallback.nextElementSibling !== volume) {
      controlBar.insertBefore(fallback, volume);
    }
    return fallback;
  }
  if (fallback.parentElement !== controlBar) {
    controlBar.appendChild(fallback);
  }
  return fallback;
}

function bindHost(host: HTMLElement, isFallback: boolean): SubtitleHostBinding | null {
  const existing = hostBindings.get(host);
  if (existing) {
    return existing;
  }
  if (!runtimeScope || runtimeScope.isDisposed()) {
    return null;
  }

  const scope = runtimeScope.createChild();
  const originalTitle = host.getAttribute("title");
  const resultEl = host.querySelector<HTMLElement>(`.${SUBTITLE_RESULT_CLASS}`);
  const originalResultText = resultEl?.textContent || "字幕";

  host.setAttribute(ENHANCED_ATTR, "true");
  host.removeAttribute("title");
  host.setAttribute("aria-haspopup", "menu");
  host.setAttribute("aria-expanded", "false");
  host.setAttribute("aria-label", "字幕");
  if (resultEl && resultEl.textContent !== "字幕") {
    resultEl.textContent = "字幕";
  }

  const binding: SubtitleHostBinding = {
    host,
    isFallback,
    scope,
    closeTimer: 0,
    isPointerInside: false,
    originalTitle,
    originalResultText
  };

  scope.addListener(host, "mouseenter", () => {
    binding.isPointerInside = true;
    clearCloseTimer(binding);
    void loadPlayerInterpret()
      .then((mod) => {
        if (!isRunning || !binding.isPointerInside || !host.isConnected) {
          return;
        }
        return mod.openPlayerInterpretMenu(host);
      })
      .catch(() => {});
  });

  scope.addListener(host, "mouseleave", () => {
    binding.isPointerInside = false;
    scheduleClose(binding);
  });

  scope.addListener(
    host,
    "click",
    (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      const menu = document.getElementById(MENU_ID);
      if (target && menu?.contains(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void loadPlayerInterpret()
        .then((mod) => {
          if (!isRunning || !host.isConnected) {
            return;
          }
          return mod.quickTogglePlayerSubtitle(host);
        })
        .catch(() => {});
    },
    true
  );

  scope.addListener(host, "keydown", (event: Event) => {
    const target = event.target instanceof Node ? event.target : null;
    const menu = document.getElementById(MENU_ID);
    if (target && menu?.contains(target)) {
      return;
    }
    const key = "key" in event && typeof event.key === "string" ? event.key : "";
    if (key !== "Enter" && key !== " ") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void loadPlayerInterpret()
      .then((mod) => {
        if (!isRunning || !host.isConnected) {
          return;
        }
        return mod.togglePlayerInterpretMenu(host);
      })
      .catch(() => {});
  });

  hostBindings.set(host, binding);
  loadedInterpret?.syncPlayerInterpretQuickAction();
  return binding;
}

function unbindHost(binding: SubtitleHostBinding): void {
  clearCloseTimer(binding);
  binding.scope.dispose();
  const menu = document.getElementById(MENU_ID);
  if (menu && binding.host.contains(menu)) {
    loadedInterpret?.closePlayerInterpretMenu();
  }
  binding.host.removeAttribute(ENHANCED_ATTR);
  binding.host.removeAttribute(ACTIVE_ATTR);
  binding.host.removeAttribute(CONNECTING_ATTR);
  binding.host.removeAttribute("aria-haspopup");
  binding.host.removeAttribute("aria-expanded");
  binding.host.removeAttribute("aria-pressed");
  binding.host.removeAttribute("aria-busy");

  if (binding.isFallback) {
    binding.host.remove();
  } else {
    if (binding.originalTitle === null) {
      binding.host.removeAttribute("title");
    } else {
      binding.host.setAttribute("title", binding.originalTitle);
    }
    const resultEl = binding.host.querySelector<HTMLElement>(`.${SUBTITLE_RESULT_CLASS}`);
    if (resultEl) {
      resultEl.removeAttribute(ACTIVE_ATTR);
      resultEl.textContent = binding.originalResultText;
    }
  }
  hostBindings.delete(binding.host);
}

function syncHosts(): void {
  if (!isRunning) {
    return;
  }
  const controlBars = Array.from(
    document.querySelectorAll<HTMLElement>(BILI_HOST_SELECTORS.playerControlBottomRight)
  );
  const desiredHosts = new Set<HTMLElement>();

  for (const bar of controlBars) {
    const nativeSubtitles = Array.from(
      bar.querySelectorAll<HTMLElement>(
        ".bpx-player-ctrl-subtitle:not([data-biliscript-extension-node])"
      )
    );
    const visibleNative = nativeSubtitles.find((el) => isNativeHostVisible(el)) ?? null;
    const fallbackEl = bar.querySelector<HTMLElement>(
      `[data-biliscript-extension-node="${FALLBACK_NODE_VALUE}"]`
    );

    if (visibleNative) {
      removeFallbackHost(fallbackEl);
      desiredHosts.add(visibleNative);
      bindHost(visibleNative, false);
    } else if (isControlBarReadyForFallback(bar)) {
      const nextFallback = ensureFallbackHost(bar);
      desiredHosts.add(nextFallback);
      bindHost(nextFallback, true);
    } else {
      removeFallbackHost(fallbackEl);
    }
  }

  hostBindings.forEach((binding, host) => {
    if (!host.isConnected || !desiredHosts.has(host)) {
      unbindHost(binding);
    }
  });
}

function scheduleSync(): void {
  if (rAFScheduled || !isRunning || !runtimeScope || runtimeScope.isDisposed()) {
    return;
  }
  rAFScheduled = true;
  runtimeScope.requestAnimationFrame(() => {
    rAFScheduled = false;
    syncHosts();
  });
}

function handleFullscreenChange(): void {
  if (!runtimeScope || runtimeScope.isDisposed()) {
    return;
  }
  if (fullscreenTimer) {
    runtimeScope.clearTimeout(fullscreenTimer);
    fullscreenTimer = 0;
  }
  fullscreenTimer = runtimeScope.setTimeout(() => {
    fullscreenTimer = 0;
    if (isRunning) {
      syncHosts();
    }
  }, 300);
}

export function startEnhancedSubtitleControl(): void {
  if (isRunning) {
    return;
  }
  isRunning = true;
  const scope = createDisposableContext();
  runtimeScope = scope;

  ensurePlayerAiStyles();
  ensureInterpretSubtitleStyles();
  syncHosts();

  scope.addListener(document, "fullscreenchange", handleFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", handleFullscreenChange);

  observePlayerContainer({
    containerSelector: PLAYBACK_RATE_CONTAINER_SELECTOR,
    containerObserveOptions: {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"]
    },
    signal: scope.signal,
    onMutations: () => {
      scheduleSync();
    }
  });
}

export function stopEnhancedSubtitleControl(): void {
  initGeneration += 1;
  if (!isRunning) {
    return;
  }
  isRunning = false;
  rAFScheduled = false;
  fullscreenTimer = 0;

  Array.from(hostBindings.values()).forEach((binding) => {
    unbindHost(binding);
  });
  hostBindings.clear();

  document
    .querySelectorAll<HTMLElement>(`[data-biliscript-extension-node="${FALLBACK_NODE_VALUE}"]`)
    .forEach((node) => node.remove());

  runtimeScope?.dispose();
  runtimeScope = null;

  if (playerInterpretLoader.isLoaded()) {
    void loadPlayerInterpret()
      .then((mod) => mod.stopPlayerInterpretSession())
      .catch(() => {});
  }
}

export function disposeEnhancedSubtitleControl(): void {
  stopEnhancedSubtitleControl();
  storageUnwatch?.();
  storageUnwatch = null;
  featureInitialized = false;
}

export function initEnhancedSubtitleControl(): void {
  if (featureInitialized || !getSiteCapabilities(state.clip.site).supportsEnhancedPlayerSubtitles) {
    return;
  }
  featureInitialized = true;
  const generation = ++initGeneration;
  storageUnwatch = watchStorageKeys(
    (changes) => {
      const change = changes["enableEnhancedPlayerSubtitles"];
      if (!change) return;
      initGeneration += 1;
      const enabled =
        change.newValue === undefined
          ? DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles
          : Boolean(change.newValue);
      state.patchSettings({ enableEnhancedPlayerSubtitles: enabled });
      if (enabled && getSiteCapabilities(state.clip.site).supportsEnhancedPlayerSubtitles) {
        startEnhancedSubtitleControl();
      } else {
        stopEnhancedSubtitleControl();
      }
    },
    { sync: ["enableEnhancedPlayerSubtitles"] }
  );

  void (async () => {
    try {
      const data = await chrome.storage?.sync?.get?.("enableEnhancedPlayerSubtitles");
      if (generation !== initGeneration) {
        return;
      }
      const raw = data?.["enableEnhancedPlayerSubtitles"];
      const enabled =
        raw === undefined ? DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles : Boolean(raw);
      state.patchSettings({ enableEnhancedPlayerSubtitles: enabled });
      if (enabled && getSiteCapabilities(state.clip.site).supportsEnhancedPlayerSubtitles) {
        startEnhancedSubtitleControl();
      }
    } catch {
      if (generation !== initGeneration) {
        return;
      }
      if (DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles) {
        startEnhancedSubtitleControl();
      }
    }
  })();
}
