import {
  isControlBarElementVisible,
  isControlBarReady,
  observePlayerControls
} from "./player-control-mount.js";
import { BILI_HOST_SELECTORS } from "./host-adapter.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import { subscribeReaderPresenter } from "../reader/event-bus.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { ensureInterpretSubtitleStyles } from "../shared/style-injector.js";
import { releasePlayerAiStyles, retainPlayerAiStyles } from "../ui/player-host-probe.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

const ENHANCED_ATTR = "data-biliscript-subtitle-enhanced";
const ACTIVE_ATTR = "data-biliscript-subtitle-active";
const CONNECTING_ATTR = "data-biliscript-subtitle-connecting";
const FALLBACK_NODE_VALUE = "enhanced-subtitle-host";
const SUBTITLE_RESULT_CLASS = "bpx-player-ctrl-subtitle-result";
const MENU_ID = "biliscript-interpret-menu";
const CLOSE_DELAY_MS = 180;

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
  lastPointerType: string;
  originalTitle: string | null;
  originalRole: string | null;
  originalTabIndex: string | null;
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
let featureInitialized = false;
let initGeneration = 0;
let storageUnwatch: (() => void) | null = null;
let runtimeScope: DisposableContext | null = null;
let fullscreenTimer = 0;
let rAFScheduled = false;

const hostBindings = new Map<HTMLElement, SubtitleHostBinding>();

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

function bindAsrShortcutControls(host: HTMLElement, scope: DisposableContext): void {
  const box = document.createElement("div");
  box.className = "bpx-player-ctrl-subtitle-box bpx-player-ctrl-subtitle-major";
  box.hidden = true;
  const close = document.createElement("div");
  close.className = "bpx-player-ctrl-subtitle-close-switch";
  const language = document.createElement("div");
  language.className = "bpx-player-ctrl-subtitle-language-item";
  box.append(close, language);
  const sync = () => {
    const clip = state.clip;
    const track = clip.subtitles.find(item => item.id === clip.selectedSubtitleId);
    if (clip.subtitleFetchState !== "ready" || track?.origin !== "asr" || !clip.subtitleBody.length) {
      box.remove();
      return;
    }
    close.classList.toggle("bpx-state-active", host.getAttribute(ACTIVE_ATTR) !== "true");
    if (!box.isConnected) host.appendChild(box);
  };
  sync();
  scope.track(subscribeReaderPresenter((event) => {
    if (event.kind === "subtitle-ready" || event.kind === "reset") sync();
  }));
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
  if (isFallback) bindAsrShortcutControls(host, scope);
  const originalTitle = host.getAttribute("title");
  const originalRole = host.getAttribute("role");
  const originalTabIndex = host.getAttribute("tabindex");
  const resultEl = host.querySelector<HTMLElement>(`.${SUBTITLE_RESULT_CLASS}`);
  const originalResultText = resultEl?.textContent || "字幕";

  host.setAttribute(ENHANCED_ATTR, "true");
  host.removeAttribute("title");
  if (!isFallback) {
    if (!originalRole) {
      host.setAttribute("role", "button");
    }
    if (originalTabIndex === null) {
      host.tabIndex = 0;
    }
  }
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
    lastPointerType: "",
    originalTitle,
    originalRole,
    originalTabIndex,
    originalResultText
  };

  scope.addListener(
    host,
    "pointerdown",
    (event: Event) => {
      if ("pointerType" in event && typeof event.pointerType === "string") {
        binding.lastPointerType = event.pointerType;
      }
    },
    true
  );

  scope.addListener(host, "pointerenter", (event: Event) => {
    if ("pointerType" in event && typeof event.pointerType === "string") {
      binding.lastPointerType = event.pointerType;
    }
  });

  scope.addListener(host, "mouseenter", () => {
    if (isTouchInteraction(binding.lastPointerType)) {
      return;
    }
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
    if (isTouchInteraction(binding.lastPointerType)) {
      return;
    }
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
      const pointerType =
        "pointerType" in event && typeof event.pointerType === "string" && event.pointerType
          ? event.pointerType
          : binding.lastPointerType;
      const useTouchMenu = isTouchInteraction(pointerType);
      event.preventDefault();
      event.stopPropagation();
      void loadPlayerInterpret()
        .then((mod) => {
          if (!isRunning || !host.isConnected || scope.isDisposed()) {
            return;
          }
          if (isFallback && target instanceof HTMLElement) {
            if (target.classList.contains("bpx-player-ctrl-subtitle-close-switch")) {
              return mod.applyInterpretMenuChoice({ kind: "off" });
            }
            if (target.classList.contains("bpx-player-ctrl-subtitle-language-item")) {
              return mod.applyInterpretMenuChoice({ kind: "asr-single" });
            }
          }
          if (useTouchMenu) {
            return mod.togglePlayerInterpretMenu(host);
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
    if (binding.originalRole === null) {
      binding.host.removeAttribute("role");
    } else {
      binding.host.setAttribute("role", binding.originalRole);
    }
    if (binding.originalTabIndex === null) {
      binding.host.removeAttribute("tabindex");
    } else {
      binding.host.setAttribute("tabindex", binding.originalTabIndex);
    }
    const resultEl = binding.host.querySelector<HTMLElement>(`.${SUBTITLE_RESULT_CLASS}`);
    if (resultEl) {
      resultEl.removeAttribute(ACTIVE_ATTR);
      resultEl.textContent = binding.originalResultText;
    }
  }
  hostBindings.delete(binding.host);
}

let nativeVisibilityObserver: MutationObserver | null = null;

function syncHosts(): void {
  if (!isRunning) {
    return;
  }
  const controlBars = Array.from(
    document.querySelectorAll<HTMLElement>(BILI_HOST_SELECTORS.playerControlBottomRight)
  );
  const desiredHosts = new Set<HTMLElement>();
  nativeVisibilityObserver?.disconnect();

  for (const bar of controlBars) {
    for (const anchor of bar.querySelectorAll(".bpx-player-ctrl-btn:not([data-biliscript-extension-node])")) {
      nativeVisibilityObserver?.observe(anchor, {
        attributes: true,
        attributeFilter: ["class", "hidden", "style", "data-control-collapsed"]
      });
    }
    const nativeSubtitles = Array.from(
      bar.querySelectorAll<HTMLElement>(
        ".bpx-player-ctrl-subtitle:not([data-biliscript-extension-node])"
      )
    );
    const visibleNative = nativeSubtitles.find((el) => isControlBarElementVisible(el)) ?? null;
    const collapsedNative =
      visibleNative
        ? null
        : nativeSubtitles.find((el) => el.getAttribute("data-control-collapsed") === "true") ?? null;
    const fallbackEl = bar.querySelector<HTMLElement>(
      `[data-biliscript-extension-node="${FALLBACK_NODE_VALUE}"]`
    );

    if (visibleNative) {
      removeFallbackHost(fallbackEl);
      desiredHosts.add(visibleNative);
      bindHost(visibleNative, false);
    } else if (collapsedNative) {
      removeFallbackHost(fallbackEl);
    } else if (isControlBarReady(bar, { excludeSubtitle: true })) {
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

  retainPlayerAiStyles("enhanced-subtitle");
  ensureInterpretSubtitleStyles();
  if (typeof MutationObserver !== "undefined") {
    nativeVisibilityObserver = new MutationObserver(scheduleSync);
  }
  syncHosts();

  scope.addListener(document, "fullscreenchange", handleFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", handleFullscreenChange);

  observePlayerControls({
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
  nativeVisibilityObserver?.disconnect();
  nativeVisibilityObserver = null;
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
  releasePlayerAiStyles("enhanced-subtitle");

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
