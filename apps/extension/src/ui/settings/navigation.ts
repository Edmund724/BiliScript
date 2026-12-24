import {
  SETTINGS_SUBPAGE_IDS,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSettingsViewFromDomId,
  type SettingsOpenTarget,
  type SettingsSubpageId,
  type SettingsViewId
} from "@biliscript/reader/ui/settings/sections";
import {
  closeReaderSettingsMode,
  registerReaderSettingsBackInterceptor,
  registerReaderSettingsCloseListener
} from "../../reader/settings-mode.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { activeById, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { resolveNodeDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import { confirmDialog, isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";
import type { AiCredentialLinkTarget } from "../ai-credential-link.js";
import {
  cancelNavTransition,
  runHorizontalLayerTransition,
  supportsWebAnimations,
  type NavDirection
} from "@biliscript/reader/ui/nav-motion";
import { resolveSettingsCapabilities, setStatus, type SettingsCapabilities, type SettingsElements } from "./elements.js";
import { bindSubpageScrollState, type SubpageScrollStateController } from "@biliscript/reader/ui/subpage-scroll-state";
import type { ResolvedSettingsSearchEntry } from "@biliscript/core/settings/search";
import { createSettingsSearchController, type SettingsSearchController } from "./search.js";

export {
  SETTINGS_SUBPAGE_IDS,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSettingsViewFromDomId,
  type SettingsOpenTarget,
  type SettingsSubpageId,
  type SettingsViewId
};

export function resolveSubtitleRecognitionTitle(): string {
  return "字幕识别";
}

export function resolveSubtitleRecognitionSubtitle(
  caps: Pick<SettingsCapabilities, "asrAvailable" | "ocrAvailable"> = resolveSettingsCapabilities()
): string {
  const parts: string[] = [];
  if (caps.asrAvailable) parts.push("语音转写");
  if (caps.ocrAvailable) parts.push("画面字幕");
  return parts.length > 0 ? parts.join(" · ") : "语音转写 · 画面字幕";
}

export function resolveSystemHubTitle(
  caps: Pick<SettingsCapabilities, "agentAvailable"> = resolveSettingsCapabilities()
): string {
  return caps.agentAvailable ? "快捷键、数据与外部连接" : "快捷键与数据管理";
}

export function resolveSystemHubSubtitle(
  caps: Pick<SettingsCapabilities, "agentAvailable"> = resolveSettingsCapabilities()
): string {
  return caps.agentAvailable ? "快捷键 · 缓存备份 · 外部连接" : "快捷键 · 缓存与配置备份";
}

function resolveViewTitle(view: SettingsViewId, caps: SettingsCapabilities = resolveSettingsCapabilities()): string {
  switch (view) {
    case "root": return "设置";
    case "ai-providers": return "AI 模型平台";
    case "subtitle-recognition": return "字幕识别";
    case "live": return "实时伴看";
    case "ai-prompt": return "概览、对话与快捷指令";
    case "subtitle": return "字幕翻译与导出";
    case "notes": return "视频笔记";
    case "appearance": return "外观、朗读与播放器";
    case "system": return resolveSystemHubTitle(caps);
    case "shortcuts": return "快捷键";
    case "agent": return "外部 Agent 与 MCP 连接";
    case "about": return "关于";
    case "agent-address": return "连接地址";
    default: {
      const _exhaustive: never = view;
      throw new Error(`Unhandled settings view: ${String(_exhaustive)}`);
    }
  }
}

function resolveBackAriaLabel(
  view: SettingsViewId,
  parentView: SettingsViewId | null,
  caps: SettingsCapabilities = resolveSettingsCapabilities()
): string {
  if (view === "root" || !parentView) {
    return "返回";
  }
  if (parentView === "root") {
    return "返回设置总览";
  }
  return `返回${resolveViewTitle(parentView, caps)}`;
}

export interface SettingsNavigatorDeps {
  getMounted: () => { host: HTMLElement; elements: SettingsElements } | null;
  ensureRendered: () => Promise<void>;
  onAgentAddressClosed?: (options: { focusButton: boolean }) => void;
  onViewEntered?: (view: SettingsViewId) => void;
  openLinkedCredentialEditor?: (target: AiCredentialLinkTarget) => Promise<void> | void;
}

export interface SettingsDirtyFormGuard {
  readonly view: SettingsViewId;
  isDirty(): boolean;
  discard(): void;
}

export interface SettingsNavigator {
  navigateSettingsView(
    view: SettingsViewId,
    options?: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
    }
  ): void;
  requestNavigateSettingsView(
    view: SettingsViewId,
    options?: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
      onBeforeEnter?: () => void;
      onAfterEnter?: () => void;
    }
  ): void;
  registerDirtyGuard(guard: SettingsDirtyFormGuard): () => void;
  bindSettingsNavigation(host: HTMLElement, elements: SettingsElements): void;
  openSettingsTarget(target: SettingsOpenTarget): Promise<void>;
  focusSettingsView(view: SettingsSubpageId): void;
  syncCapabilities(caps?: SettingsCapabilities): void;
  getActiveSettingsView(): SettingsViewId;
  flushPendingTarget(): void;
  dispose(): void;
}

const SETTINGS_CLOSE_GUARD_KEY = Symbol.for("biliscript.settingsCloseGuard");
interface SettingsCloseGuard {
  hasDirty(): boolean;
  confirmDiscard(): Promise<boolean>;
}
const settingsCloseGuardHost: typeof globalThis & {
  [SETTINGS_CLOSE_GUARD_KEY]?: SettingsCloseGuard | undefined;
} = globalThis;

interface NavStackFrame {
  readonly view: SettingsViewId;
  readonly scrollTop: number;
  readonly returnButton: HTMLButtonElement | null;
}

type SettingsNavView = Exclude<SettingsViewId, "root">;

const SETTINGS_NAV_VIEWS = [...SETTINGS_SUBPAGE_IDS, "agent-address"] as const;

const SETTINGS_ROUTES = {
  "ai-providers": { parent: "root", entry: "openAiProvidersBtn", element: "subpageAiProviders" },
  "subtitle-recognition": { parent: "root", entry: "openSubtitleRecognitionBtn", element: "subpageSubtitleRecognition" },
  live: { parent: "root", entry: "openLiveSettingsBtn", element: "subpageLive" },
  "ai-prompt": { parent: "root", entry: "openAiPromptBtn", element: "subpageAiPrompt" },
  subtitle: { parent: "root", entry: "openSubtitleSettingsBtn", element: "subpageSubtitle" },
  notes: { parent: "root", entry: "openNotesSettingsBtn", element: "subpageNotes" },
  appearance: { parent: "root", entry: "openAppearanceBtn", element: "subpageAppearance" },
  system: { parent: "root", entry: "openSystemHubBtn", element: "subpageSystemHub" },
  shortcuts: { parent: "system", entry: "openShortcutsBtn", element: "subpageShortcuts" },
  agent: { parent: "system", entry: "openAgentSettingsBtn", element: "subpageAgent" },
  about: { parent: "root", entry: "openAboutSettingsBtn", element: "subpageAbout" },
  "agent-address": { parent: "agent", entry: "agentBridgeAddressBtn", element: "agentBridgeAddressView" }
} as const satisfies Record<SettingsNavView, {
  parent: SettingsViewId;
  entry: keyof SettingsElements;
  element: keyof SettingsElements;
}>;

type SettingsRoute = (typeof SETTINGS_ROUTES)[SettingsNavView];

function getSettingsPath(view: SettingsViewId): SettingsRoute[] {
  const path: SettingsRoute[] = [];
  while (view !== "root") {
    const route: SettingsRoute = SETTINGS_ROUTES[view];
    path.unshift(route);
    view = route.parent;
  }
  return path;
}

function isSettingsViewId(value: string | undefined): value is SettingsViewId {
  return value === "root" || SETTINGS_NAV_VIEWS.some((id) => id === value);
}

function querySettingAnchor(host: HTMLElement, key: string): HTMLElement | null {
  const candidates = host.querySelectorAll<HTMLElement>("[data-setting-key]");
  for (const candidate of candidates) {
    if (candidate.dataset.settingKey === key) return candidate;
  }
  return null;
}

function isSettingAnchorHidden(anchor: HTMLElement): boolean {
  let current: HTMLElement | null = anchor;
  while (current) {
    if (current.classList.contains("biliscript-settings-view")) {
      return false;
    }
    if (current.hidden) return true;
    current = current.parentElement;
  }
  return false;
}

function collectAvailableSettingKeys(host: HTMLElement): Set<string> {
  const available = new Set<string>();
  for (const anchor of host.querySelectorAll<HTMLElement>("[data-setting-key]")) {
    const key = anchor.dataset.settingKey;
    if (key && !isSettingAnchorHidden(anchor)) available.add(key);
  }
  return available;
}

const SEARCH_FOCUS_CONTAINER_SELECTOR = [
  ".biliscript-set-row",
  ".biliscript-toggle-row",
  ".biliscript-set-check",
  ".biliscript-shortcut-row",
  ".biliscript-set-inline-input",
  ".search-chain-footer-bar",
  ".biliscript-set-actions",
  ".biliscript-collapsible-content",
  ".biliscript-set-card",
  ".biliscript-set-group"
].join(", ");

function getScrollContainer(host: HTMLElement): HTMLElement {
  return host.closest<HTMLElement>(`#${ids.readingSettingsPanel}`) ?? host;
}

function getViewElement(elements: SettingsElements, view: SettingsViewId): HTMLElement {
  return view === "root" ? elements.settingsRootView : elements[SETTINGS_ROUTES[view].element];
}

function getDefaultReturnButton(
  elements: SettingsElements,
  parentView: SettingsViewId,
  childView: SettingsViewId
): HTMLButtonElement | null {
  const route = getSettingsPath(childView).find(({ parent }) => parent === parentView);
  return route ? elements[route.entry] : null;
}

export function isSettingsViewAllowed(view: SettingsViewId): boolean {
  const caps = resolveSettingsCapabilities();
  if (view === "live") {
    return caps.liveAvailable;
  }
  if (view === "subtitle-recognition") {
    return caps.asrAvailable || caps.ocrAvailable;
  }
  if (view === "agent" || view === "agent-address") {
    return caps.agentAvailable;
  }
  return true;
}

function buildCanonicalParentStack(elements: SettingsElements, targetView: SettingsViewId): NavStackFrame[] {
  return getSettingsPath(targetView).map(({ parent, entry }) => ({
    view: parent,
    scrollTop: 0,
    returnButton: elements[entry]
  }));
}

export function createSettingsNavigator(deps: SettingsNavigatorDeps): SettingsNavigator {
  let pendingSettingsTarget: SettingsOpenTarget | null = null;
  let activeSettingsView: SettingsViewId = "root";
  let navStack: NavStackFrame[] = [];
  let unregisterBackInterceptor: (() => void) | null = null;
  let unregisterCloseListener: (() => void) | null = null;
  let stopHostWatch: (() => void) | null = null;
  let scrollStateController: SubpageScrollStateController | null = null;
  let boundScrollContainer: HTMLElement | null = null;
  let layoutObserver: ResizeObserver | null = null;
  let split = false;
  let searchOpen = false;
  let searchController: SettingsSearchController | null = null;
  let searchReturnScrollTop = 0;
  let searchHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  let searchHighlighted: HTMLElement | null = null;
  let searchScrollTimer: ReturnType<typeof setTimeout> | null = null;
  const dirtyGuards = new Set<SettingsDirtyFormGuard>();
  let discardConfirmPending = false;
  let registeredCloseGuard: SettingsCloseGuard | null = null;

  function collectDirtyGuards(scope: "current-view" | "all"): SettingsDirtyFormGuard[] {
    const out: SettingsDirtyFormGuard[] = [];
    for (const guard of dirtyGuards) {
      if (scope === "current-view" && guard.view !== activeSettingsView) continue;
      if (guard.isDirty()) out.push(guard);
    }
    return out;
  }

  function hasDirtyChanges(scope: "current-view" | "all"): boolean {
    return collectDirtyGuards(scope).length > 0;
  }

  async function confirmDiscardDirty(scope: "current-view" | "all"): Promise<boolean> {
    if (!hasDirtyChanges(scope)) return true;
    if (discardConfirmPending || isConfirmDialogOpen()) return false;
    discardConfirmPending = true;
    try {
      const current = deps.getMounted();
      const doc = current ? resolveNodeDocument(current.host) : document;
      const mountHost =
        activeById(ids.readingView) ?? doc.getElementById(ids.readingView) ?? doc.body ?? undefined;
      const confirmed = await confirmDialog({
        title: "放弃未保存修改",
        message: "当前表单有未保存的修改，离开后将丢失。确定放弃吗？",
        confirmText: "放弃修改",
        cancelText: "继续编辑",
        danger: true,
        ...(mountHost ? { mountHost } : {})
      });
      if (!confirmed) return false;
      for (const guard of collectDirtyGuards(scope)) {
        guard.discard();
      }
      return true;
    } finally {
      discardConfirmPending = false;
    }
  }

  function runWithDirtyGuard(scope: "current-view" | "all", action: () => void): void {
    if (discardConfirmPending || isConfirmDialogOpen()) return;
    if (!hasDirtyChanges(scope)) {
      action();
      return;
    }
    void confirmDiscardDirty(scope).then((confirmed) => {
      if (confirmed) {
        action();
      }
    });
  }

  function unregisterCloseGuard(): void {
    if (!registeredCloseGuard) return;
    if (settingsCloseGuardHost[SETTINGS_CLOSE_GUARD_KEY] === registeredCloseGuard) {
      settingsCloseGuardHost[SETTINGS_CLOSE_GUARD_KEY] = undefined;
    }
    registeredCloseGuard = null;
  }

  function applySearchViewVisibility(elements: SettingsElements): void {
    for (const key of SETTINGS_NAV_VIEWS) {
      getViewElement(elements, key).hidden = searchOpen || key !== activeSettingsView;
    }
    elements.settingsSearchView.hidden = !searchOpen;
    elements.settingsSearchBtn.hidden = searchOpen;
    elements.backBtn
      .closest<HTMLElement>(".biliscript-settings-nav-bar")
      ?.classList.toggle("biliscript-subpage-nav-bar--s0", searchOpen);
    elements.settingsRootView.hidden = searchOpen ? !split : !split && activeSettingsView !== "root";
  }

  function clearSearchHighlight(): void {
    if (searchHighlightTimer) {
      clearTimeout(searchHighlightTimer);
      searchHighlightTimer = null;
    }
    searchHighlighted?.classList.remove("is-search-highlight");
    searchHighlighted?.removeAttribute("data-search-highlight");
    searchHighlighted = null;
  }

  function highlightSearchTarget(target: HTMLElement): void {
    clearSearchHighlight();
    searchHighlighted = target;
    target.classList.add("is-search-highlight");
    target.setAttribute("data-search-highlight", "true");
    searchHighlightTimer = setTimeout(() => {
      searchHighlightTimer = null;
      target.classList.remove("is-search-highlight");
      target.removeAttribute("data-search-highlight");
      if (searchHighlighted === target) searchHighlighted = null;
    }, 1600);
  }

  function syncNavigation(elements: SettingsElements, caps: SettingsCapabilities): void {
    const view = activeSettingsView;
    const parent = navStack.at(-1)?.view ?? null;
    const root = elements.settingsRootView;
    root.hidden = !split && view !== "root";
    elements.resetBtn.hidden = root.hidden;
    root.querySelector("[aria-current]")?.removeAttribute("aria-current");
    if (split) getDefaultReturnButton(elements, "root", view)?.setAttribute("aria-current", "page");
    if (searchOpen) {
      root.hidden = !split;
      elements.resetBtn.hidden = root.hidden;
      elements.settingsTitle.textContent = "搜索设置";
      elements.backBtn.setAttribute("aria-label", "退出搜索");
      return;
    }
    elements.settingsTitle.textContent = resolveViewTitle(view, caps);
    elements.backBtn.setAttribute(
      "aria-label",
      resolveBackAriaLabel(view, split && parent === "root" ? null : parent, caps)
    );
  }

  function ensureScrollStateBinding(
    scrollContainer: HTMLElement,
    forceRebind = false
  ): SubpageScrollStateController {
    if (!forceRebind && scrollStateController && boundScrollContainer === scrollContainer) {
      return scrollStateController;
    }
    scrollStateController?.destroy();
    boundScrollContainer = scrollContainer;
    scrollStateController = bindSubpageScrollState(scrollContainer, {
      attribute: "data-biliscript-settings-scrolled",
      extraAttributes: ["data-biliscript-scrolled"]
    });
    return scrollStateController;
  }

  function syncScrollHeaderState(scrollContainer: HTMLElement): void {
    ensureScrollStateBinding(scrollContainer).sync();
  }

  function navigateView(
    host: HTMLElement,
    elements: SettingsElements,
    view: SettingsViewId,
    options: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
      stackOverride?: NavStackFrame[];
      popFrame?: NavStackFrame | null;
    } = {}
  ): void {
    const caps = resolveSettingsCapabilities();
    const scrollContainer = getScrollContainer(host);
    if (searchOpen) {
      searchOpen = false;
      searchController?.reset();
    }
    const requested = isSettingsViewAllowed(view) ? view : "root";
    const targetView = split && requested === "root" && !scrollContainer.hidden ? "ai-providers" : requested;
    const previousView = activeSettingsView;
    const prevDepth = getSettingsPath(previousView).length;
    const targetDepth = getSettingsPath(targetView).length;

    cancelNavTransition(host);

    const shouldAnimate =
      options.animate !== false
      && !split
      && previousView !== targetView
      && !scrollContainer.hidden
      && supportsWebAnimations(host);
    const prevEl = shouldAnimate ? getViewElement(elements, previousView) : null;
    const oldScrollTop = shouldAnimate ? scrollContainer.scrollTop : 0;
    const prevTop = prevEl ? prevEl.offsetTop : 0;

    if (options.stackOverride) {
      navStack = [...options.stackOverride];
    } else if (!options.popFrame) {
      if (targetView === "root") {
        navStack = [];
      } else if (targetView !== previousView) {
        if (targetDepth > prevDepth) {
          navStack.push({
            view: previousView,
            scrollTop: scrollContainer.scrollTop,
            returnButton: options.returnButton ?? getDefaultReturnButton(elements, previousView, targetView)
          });
        } else {
          while (navStack.length > 0) {
            const top = navStack[navStack.length - 1];
            if (!top || getSettingsPath(top.view).length < targetDepth) break;
            navStack.pop();
          }
        }
      }
    }

    activeSettingsView = targetView;
    applySearchViewVisibility(elements);

    if (previousView !== targetView) {
      setStatus(elements, "");
    }

    deps.onViewEntered?.(targetView);

    syncNavigation(elements, caps);

    const shouldFocus = options.focusOnEnter !== false;
    if (previousView === "agent-address" && targetView !== "agent-address") {
      deps.onAgentAddressClosed?.({ focusButton: false });
    }

    if (options.popFrame) {
      scrollContainer.scrollTop = options.popFrame.scrollTop;
      const returnTarget =
        options.popFrame.returnButton?.isConnected && !options.popFrame.returnButton.hidden
          ? options.popFrame.returnButton
          : null;
      if (shouldFocus) {
        (returnTarget ?? elements.backBtn)?.focus({ preventScroll: true });
      }
    } else if (targetView === "root") {
      scrollContainer.scrollTop = 0;
      if (shouldFocus) {
        elements.backBtn?.focus({ preventScroll: true });
      }
    } else {
      scrollContainer.scrollTop = 0;
      if (shouldFocus && targetView !== "agent-address") {
        const viewEl = getViewElement(elements, targetView);
        const firstFocusable = viewEl.querySelector<HTMLElement>(
          "button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden])"
        );
        (firstFocusable ?? elements.backBtn)?.focus({ preventScroll: true });
      }
    }
    syncScrollHeaderState(scrollContainer);

    if (shouldAnimate && prevEl) {
      const targetEl = getViewElement(elements, targetView);
      const direction: NavDirection = options.popFrame
        ? "backward"
        : targetDepth >= prevDepth
          ? "forward"
          : "backward";
      const actualScrollTop = scrollContainer.scrollTop;
      const deltaY = actualScrollTop - oldScrollTop;
      const viewportClipHeight =
        scrollContainer.clientHeight > 0
          ? Math.max(0, scrollContainer.clientHeight + oldScrollTop - prevTop)
          : 0;

      prevEl.setAttribute("data-settings-view-leaving", direction);
      prevEl.style.top = `${prevTop}px`;
      if (viewportClipHeight > 0) {
        prevEl.style.maxHeight = `${viewportClipHeight}px`;
      }

      runHorizontalLayerTransition({
        scope: host,
        direction,
        outgoing: [{ el: prevEl, offsetY: deltaY, distancePx: direction === "forward" ? 16 : 20 }],
        incoming: [{ el: targetEl, distancePx: direction === "forward" ? 20 : 16 }],
        title: elements.settingsTitle,
        durationEnterMs: direction === "forward" ? 220 : 200,
        durationExitMs: 100,
        enterDelayMs: 24,
        onExitDone: () => {
          prevEl.removeAttribute("data-settings-view-leaving");
          prevEl.style.top = "";
          prevEl.style.maxHeight = "";
        }
      });
    }
  }

  function navigateSettingsView(
    view: SettingsViewId,
    options: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
    } = {}
  ): void {
    const current = deps.getMounted();
    if (!current) return;
    navigateView(current.host, current.elements, view, options);
  }

  function requestNavigateSettingsView(
    view: SettingsViewId,
    options: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
      onBeforeEnter?: () => void;
      onAfterEnter?: () => void;
    } = {}
  ): void {
    if (!isSettingsViewAllowed(view)) return;
    const execute = () => {
      const current = deps.getMounted();
      if (!current) return;
      options.onBeforeEnter?.();
      navigateView(current.host, current.elements, view, options);
      options.onAfterEnter?.();
    };
    if (view === activeSettingsView && !searchOpen) {
      execute();
      return;
    }
    runWithDirtyGuard("current-view", execute);
  }

  function registerDirtyGuard(guard: SettingsDirtyFormGuard): () => void {
    dirtyGuards.add(guard);
    return () => {
      dirtyGuards.delete(guard);
    };
  }

  function openSearch(): void {
    const current = deps.getMounted();
    if (!current) return;
    const { host, elements } = current;
    if (searchOpen) {
      searchController?.focus();
      return;
    }
    setStatus(elements, "");
    searchOpen = true;
    const scrollContainer = getScrollContainer(host);
    searchReturnScrollTop = scrollContainer.scrollTop;
    searchController?.reset();
    applySearchViewVisibility(elements);
    syncNavigation(elements, resolveSettingsCapabilities());
    scrollContainer.scrollTop = 0;
    syncScrollHeaderState(scrollContainer);
    searchController?.focus();
  }

  function closeSearch(options: { restoreScroll?: boolean; focusSearchButton?: boolean } = {}): void {
    const current = deps.getMounted();
    if (!current || !searchOpen) return;
    const { host, elements } = current;
    setStatus(elements, "");
    searchOpen = false;
    searchController?.reset();
    applySearchViewVisibility(elements);
    syncNavigation(elements, resolveSettingsCapabilities());
    const scrollContainer = getScrollContainer(host);
    if (options.restoreScroll !== false) {
      scrollContainer.scrollTop = searchReturnScrollTop;
    }
    if (options.focusSearchButton !== false) {
      elements.settingsSearchBtn.focus({ preventScroll: true });
    }
    syncScrollHeaderState(scrollContainer);
  }

  function jumpToSearchResult(entry: ResolvedSettingsSearchEntry): void {
    const current = deps.getMounted();
    if (!current) return;
    const { host, elements } = current;
    const caps = resolveSettingsCapabilities();
    if (searchOpen) {
      searchOpen = false;
      searchController?.reset();
    }
    const view = entry.meta.view;
    if (!isSettingsViewId(view)) {
      applySearchViewVisibility(elements);
      syncNavigation(elements, caps);
      return;
    }
    if (view === "root") {
      if (!split) {
        navigateView(host, elements, "root", { focusOnEnter: false, animate: false });
      } else {
        applySearchViewVisibility(elements);
        syncNavigation(elements, caps);
      }
    } else {
      navigateView(host, elements, view, {
        focusOnEnter: false,
        animate: false,
        stackOverride: buildCanonicalParentStack(elements, view)
      });
    }
    const anchor = querySettingAnchor(host, entry.item.id);
    if (!anchor || isSettingAnchorHidden(anchor)) {
      const fallback = getViewElement(elements, activeSettingsView);
      if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
      fallback.focus({ preventScroll: true });
      return;
    }
    const collapsible = anchor.closest<HTMLElement>("[data-settings-collapsible]");
    if (collapsible && collapsible.getAttribute("data-expanded") !== "true") {
      collapsible.querySelector<HTMLButtonElement>(".biliscript-collapsible-trigger")?.click();
    }
    const details = anchor.closest<HTMLDetailsElement>("details");
    if (details && !details.open) details.open = true;
    highlightSearchTarget(anchor);
    const scrollContainer = getScrollContainer(host);
    const scrollTarget = (): void => {
      anchor.scrollIntoView?.({ block: "center", behavior: "auto" });
      syncScrollHeaderState(scrollContainer);
    };
    scrollTarget();
    if (searchScrollTimer) clearTimeout(searchScrollTimer);
    searchScrollTimer = setTimeout(() => {
      searchScrollTimer = null;
      scrollTarget();
    }, 220);
    const needsContainer = anchor.matches("input, select, textarea, :disabled");
    const container = needsContainer ? anchor.closest<HTMLElement>(SEARCH_FOCUS_CONTAINER_SELECTOR) : null;
    const focusTarget = container ?? anchor;
    if (!focusTarget.hasAttribute("tabindex") && !focusTarget.matches("button, a, input, select, textarea")) {
      focusTarget.setAttribute("tabindex", "-1");
    }
    focusTarget.focus({ preventScroll: true });
  }

  function syncSplitLayout(host: HTMLElement, elements: SettingsElements): void {
    const win = resolveNodeWindow(host);
    const next =
      win?.getComputedStyle(host).getPropertyValue("--bs-settings-split").trim() === "1" &&
      host.clientWidth > 0;
    if (split === next) return;
    split = next;
    cancelNavTransition(host);
    if (split && activeSettingsView === "root" && !searchOpen) {
      navigateView(host, elements, "ai-providers", { focusOnEnter: false, animate: false });
      return;
    }
    applySearchViewVisibility(elements);
    syncNavigation(elements, resolveSettingsCapabilities());
  }

  function bindLayoutObserver(host: HTMLElement, elements: SettingsElements): void {
    layoutObserver?.disconnect();
    layoutObserver = null;
    const win = resolveNodeDocument(host).defaultView;
    const ResizeObserverCtor = win?.ResizeObserver;
    if (typeof ResizeObserverCtor !== "function") return;
    const observer = new ResizeObserverCtor(() => {
      syncSplitLayout(host, elements);
    });
    layoutObserver = observer;
    observer.observe(host);
  }

  function bindSettingsNavigation(host: HTMLElement, elements: SettingsElements): void {
    layoutObserver?.disconnect();
    layoutObserver = null;
    stopHostWatch?.();
    stopHostWatch = null;
    unregisterCloseGuard();
    dirtyGuards.clear();
    discardConfirmPending = false;
    split = false;
    activeSettingsView = "root";
    navStack = [];
    searchOpen = false;
    clearSearchHighlight();
    if (searchScrollTimer) {
      clearTimeout(searchScrollTimer);
      searchScrollTimer = null;
    }
    scrollStateController?.destroy();
    scrollStateController = null;
    boundScrollContainer = null;
    ensureScrollStateBinding(getScrollContainer(host));
    searchController?.dispose();
    searchController = createSettingsSearchController({
      elements,
      resolveCapabilities: resolveSettingsCapabilities,
      resolveAvailableIds: () => {
        const mountedNow = deps.getMounted();
        return mountedNow ? collectAvailableSettingKeys(mountedNow.host) : new Set<string>();
      },
      onSelect: (entry) => jumpToSearchResult(entry),
      onExit: () => closeSearch()
    });
    navigateView(host, elements, "root", { focusOnEnter: false, animate: false });
    elements.settingsSearchBtn.addEventListener("click", () => {
      runWithDirtyGuard("current-view", openSearch);
    });

    const closeGuard: SettingsCloseGuard = {
      hasDirty: () => hasDirtyChanges("all"),
      confirmDiscard: () => confirmDiscardDirty("all")
    };
    registeredCloseGuard = closeGuard;
    settingsCloseGuardHost[SETTINGS_CLOSE_GUARD_KEY] = closeGuard;

    bindLayoutObserver(host, elements);
    stopHostWatch = onActiveHostChange(() => {
      const mountedNow = deps.getMounted();
      if (!mountedNow || mountedNow.host !== host || !host.isConnected) return;
      const scrollContainer = getScrollContainer(host);
      ensureScrollStateBinding(scrollContainer, true);
      bindLayoutObserver(host, elements);
      syncSplitLayout(host, elements);
      syncScrollHeaderState(scrollContainer);
    });

    for (const view of SETTINGS_SUBPAGE_IDS) {
      const button = elements[SETTINGS_ROUTES[view].entry];
      button.addEventListener("click", () => {
        if (!isSettingsViewAllowed(view)) return;
        if (view === activeSettingsView && !searchOpen) return;
        const fromRail = split && elements.settingsRootView.contains(button);
        runWithDirtyGuard("current-view", () => {
          navigateView(host, elements, view, {
            returnButton: button,
            focusOnEnter: true,
            ...(fromRail ? { stackOverride: buildCanonicalParentStack(elements, view) } : {})
          });
        });
      });
    }

    unregisterBackInterceptor?.();
    unregisterBackInterceptor = registerReaderSettingsBackInterceptor(() => {
      if (discardConfirmPending || isConfirmDialogOpen()) {
        return true;
      }
      if (searchOpen) {
        closeSearch();
        return true;
      }
      const willCloseSettings =
        activeSettingsView === "root" || (split && SETTINGS_ROUTES[activeSettingsView].parent === "root");
      const guardScope = willCloseSettings ? "all" : "current-view";
      if (hasDirtyChanges(guardScope)) {
        void confirmDiscardDirty(guardScope).then((confirmed) => {
          if (!confirmed) return;
          if (willCloseSettings) {
            closeReaderSettingsMode();
            return;
          }
          const frame: NavStackFrame = navStack.pop() ?? {
            view: "root",
            scrollTop: 0,
            returnButton: getDefaultReturnButton(elements, "root", activeSettingsView)
          };
          navigateView(host, elements, frame.view, {
            focusOnEnter: true,
            popFrame: frame
          });
        });
        return true;
      }
      if (willCloseSettings) return false;
      const frame: NavStackFrame = navStack.pop() ?? {
        view: "root",
        scrollTop: 0,
        returnButton: getDefaultReturnButton(elements, "root", activeSettingsView)
      };
      navigateView(host, elements, frame.view, {
        focusOnEnter: true,
        popFrame: frame
      });
      return true;
    });

    unregisterCloseListener?.();
    unregisterCloseListener = registerReaderSettingsCloseListener(() => {
      const shouldResetView = activeSettingsView !== "root" || searchOpen;
      setStatus(elements, "");
      for (const guard of dirtyGuards) {
        if (guard.isDirty()) guard.discard();
      }
      navStack = [];
      searchOpen = false;
      searchController?.reset();
      clearSearchHighlight();
      const scrollContainer = getScrollContainer(host);
      scrollContainer.scrollTop = 0;
      syncScrollHeaderState(scrollContainer);
      if (shouldResetView) {
        navigateView(host, elements, "root", { focusOnEnter: false, animate: false });
      }
    });
  }

  function revealSectionHeading(
    current: { host: HTMLElement; elements: SettingsElements },
    heading: HTMLElement | null
  ): void {
    const viewEl = getViewElement(current.elements, activeSettingsView);
    let target = heading;
    if (target && isSettingAnchorHidden(target)) target = null;
    target ??= viewEl.querySelector<HTMLElement>(".biliscript-set-h") ?? viewEl;
    target.scrollIntoView?.({ behavior: "auto", block: "start" });
    syncScrollHeaderState(getScrollContainer(current.host));
    target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }

  async function openSettingsTarget(target: SettingsOpenTarget): Promise<void> {
    const caps = resolveSettingsCapabilities();
    if ((target === "live" || target === "gemini-key") && !caps.liveAvailable) {
      return;
    }
    if ((target === "asr" || target === "asr-settings") && !caps.asrAvailable) {
      return;
    }
    if (target === "ocr" && !caps.ocrAvailable) {
      return;
    }
    if (target === "tts" && !caps.ttsAvailable) {
      return;
    }
    if ((target === "agent" || target === "agent-address") && !isSettingsViewAllowed(target)) {
      return;
    }
    const existing = deps.getMounted();
    const host = existing?.host ?? activeById(ids.readingSettingsHost);
    if (!host) return;
    pendingSettingsTarget = target;
    if (!host.dataset.biliscriptSettingsRendered) {
      await deps.ensureRendered();
      return;
    }
    pendingSettingsTarget = null;
    let current = existing && existing.host === host ? existing : null;
    if (!current) {
      await deps.ensureRendered();
      current = deps.getMounted();
    }
    if (!current) return;

    let view: SettingsViewId;
    switch (target) {
      case "asr":
      case "asr-settings":
      case "ocr":
        view = "subtitle-recognition";
        break;
      case "tts":
      case "appearance":
        view = "appearance";
        break;
      case "search":
        view = "ai-prompt";
        break;
      case "live":
      case "gemini-key":
        view = "live";
        break;
      case "note-export":
        view = "notes";
        break;
      case "shortcuts":
        view = "shortcuts";
        break;
      case "agent":
        view = "agent";
        break;
      case "agent-address":
        view = "agent-address";
        break;
      case "about":
        view = "about";
        break;
      default: {
        const _exhaustive: never = target;
        throw new Error(`Unhandled settings target: ${String(_exhaustive)}`);
      }
    }

    navigateView(current.host, current.elements, view, {
      focusOnEnter: target === "shortcuts" || target === "agent" || target === "about",
      animate: false,
      stackOverride: buildCanonicalParentStack(current.elements, view)
    });

    if (target === "agent-address") {
      current.elements.agentBridgeUrl.focus({ preventScroll: true });
      return;
    }
    if (target === "shortcuts" || target === "agent" || target === "about") {
      return;
    }

    if (target === "appearance" || target === "note-export") {
      const sectionHeading =
        target === "appearance"
          ? current.elements.chatPreferencesHeading
          : current.host.querySelector<HTMLElement>(
              `.biliscript-set-group[data-settings-section="note-export"] .biliscript-set-h`
            );
      const scrollTarget =
        sectionHeading?.closest<HTMLElement>("[data-settings-subgroup], [data-settings-section]") ?? sectionHeading;
      const reducedMotion = Boolean(
        resolveNodeWindow(current.host)?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      );
      scrollTarget?.scrollIntoView?.({
        behavior: target === "note-export" && !reducedMotion ? "smooth" : "auto",
        block: "start"
      });
      syncScrollHeaderState(getScrollContainer(current.host));
      sectionHeading?.setAttribute("tabindex", "-1");
      sectionHeading?.focus({ preventScroll: true });
      return;
    }

    let sectionHeading: HTMLElement | null;
    switch (target) {
      case "asr":
      case "asr-settings":
        sectionHeading = current.host.querySelector<HTMLElement>(
          `[data-settings-section="asr"] .biliscript-set-h`
        );
        break;
      case "ocr":
        sectionHeading = current.elements.ocrPreferences.querySelector<HTMLElement>(".biliscript-set-h");
        break;
      case "tts":
        sectionHeading = current.elements.ttsSettingsHost.querySelector<HTMLElement>(".biliscript-set-h");
        break;
      case "search":
        sectionHeading = current.host.querySelector<HTMLElement>(
          `[data-settings-section="search"] .biliscript-set-h`
        );
        break;
      case "live":
      case "gemini-key":
        sectionHeading = current.host.querySelector<HTMLElement>(
          `[data-settings-section="live"] .biliscript-set-h`
        );
        break;
      default: {
        const _exhaustive: never = target;
        void _exhaustive;
        sectionHeading = null;
        break;
      }
    }

    revealSectionHeading(current, sectionHeading);
    if (target === "gemini-key") {
      await deps.openLinkedCredentialEditor?.("gemini-live");
    }
  }

  function focusSettingsView(view: SettingsSubpageId): void {
    if (!isSettingsViewAllowed(view)) return;
    const current = deps.getMounted();
    if (!current || !current.host.dataset.biliscriptSettingsRendered) return;
    navigateView(current.host, current.elements, view, {
      focusOnEnter: false,
      animate: false,
      stackOverride: buildCanonicalParentStack(current.elements, view)
    });
  }

  function syncCapabilities(caps: SettingsCapabilities = resolveSettingsCapabilities()): void {
    const current = deps.getMounted();
    if (!current) return;
    if (!isSettingsViewAllowed(activeSettingsView)) {
      navigateView(current.host, current.elements, "root", { focusOnEnter: false, animate: false });
      return;
    }
    syncNavigation(current.elements, caps);
  }

  function flushPendingTarget(): void {
    const pendingTarget = pendingSettingsTarget;
    pendingSettingsTarget = null;
    if (pendingTarget) {
      void openSettingsTarget(pendingTarget);
    }
  }

  function dispose(): void {
    layoutObserver?.disconnect();
    layoutObserver = null;
    stopHostWatch?.();
    stopHostWatch = null;
    cancelNavTransition(deps.getMounted()?.host ?? null);
    pendingSettingsTarget = null;
    activeSettingsView = "root";
    navStack = [];
    searchOpen = false;
    searchController?.dispose();
    searchController = null;
    clearSearchHighlight();
    if (searchScrollTimer) {
      clearTimeout(searchScrollTimer);
      searchScrollTimer = null;
    }
    unregisterBackInterceptor?.();
    unregisterBackInterceptor = null;
    unregisterCloseListener?.();
    unregisterCloseListener = null;
    unregisterCloseGuard();
    dirtyGuards.clear();
    discardConfirmPending = false;
    scrollStateController?.destroy();
    scrollStateController = null;
    boundScrollContainer = null;
  }

  return {
    navigateSettingsView,
    requestNavigateSettingsView,
    registerDirtyGuard,
    bindSettingsNavigation,
    openSettingsTarget,
    focusSettingsView,
    syncCapabilities,
    getActiveSettingsView: () => activeSettingsView,
    flushPendingTarget,
    dispose
  };
}
