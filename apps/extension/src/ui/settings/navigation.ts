import {
  SETTINGS_SUBPAGE_IDS,
  VOICE_SEARCH_LIVE_SEGMENTS,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSettingsViewFromDomId,
  resolveVoiceSearchLiveSegment,
  type SettingsOpenTarget,
  type SettingsSubpageId,
  type SettingsViewId,
  type VoiceSearchLiveSegment
} from "@biliscript/reader/ui/settings/sections";
import {
  registerReaderSettingsBackInterceptor,
  registerReaderSettingsCloseListener
} from "../../reader/settings-mode.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { activeById } from "@biliscript/reader/shared/active-host";
import type { AiCredentialLinkTarget } from "../ai-credential-link.js";
import {
  cancelNavTransition,
  runHorizontalLayerTransition,
  supportsWebAnimations,
  type NavDirection
} from "@biliscript/reader/ui/nav-motion";
import { resolveSettingsCapabilities, type SettingsCapabilities, type SettingsElements } from "./elements.js";
import { attachSegmentedControl, type SegmentedControlHandle } from "@biliscript/reader/ui/segmented-control";
import { bindSubpageScrollState, type SubpageScrollStateController } from "@biliscript/reader/ui/subpage-scroll-state";

export {
  SETTINGS_SUBPAGE_IDS,
  VOICE_SEARCH_LIVE_SEGMENTS,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSettingsViewFromDomId,
  resolveVoiceSearchLiveSegment,
  type SettingsOpenTarget,
  type SettingsSubpageId,
  type SettingsViewId,
  type VoiceSearchLiveSegment
};

export function resolveVoiceSearchLiveTitle(
  caps: Pick<SettingsCapabilities, "liveAvailable"> = resolveSettingsCapabilities()
): string {
  return caps.liveAvailable ? "语音、搜索与伴看" : "语音与联网搜索";
}

export function resolveVoiceSearchLiveSubtitle(
  caps: Pick<SettingsCapabilities, "asrAvailable" | "liveAvailable"> = resolveSettingsCapabilities()
): string {
  const parts: string[] = [];
  if (caps.asrAvailable) parts.push("语音转写");
  parts.push("联网搜索");
  if (caps.liveAvailable) parts.push("实时伴看");
  return parts.join(" · ");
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
    case "voice-search-live": return resolveVoiceSearchLiveTitle(caps);
    case "ai-prompt": return "概览、对话与快捷指令";
    case "subtitle": return "字幕翻译与导出";
    case "notes": return "视频笔记";
    case "tts": return "语音合成";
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
  onViewEntered?: (view: SettingsViewId, context?: { segment?: VoiceSearchLiveSegment }) => void;
  onVoiceSearchLiveSegmentEntered?: (segment: VoiceSearchLiveSegment) => void;
  openLinkedCredentialEditor?: (target: AiCredentialLinkTarget) => Promise<void> | void;
}

export interface SettingsNavigator {
  navigateSettingsView(
    view: SettingsViewId,
    options?: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
      segment?: VoiceSearchLiveSegment;
    }
  ): void;
  bindSettingsNavigation(host: HTMLElement, elements: SettingsElements): void;
  openSettingsTarget(target: SettingsOpenTarget): Promise<void>;
  focusSettingsView(view: SettingsSubpageId, options?: { segment?: VoiceSearchLiveSegment }): void;
  syncCapabilities(caps?: SettingsCapabilities): void;
  getActiveSettingsView(): SettingsViewId;
  getActiveVoiceSearchLiveSegment(): VoiceSearchLiveSegment;
  flushPendingTarget(): void;
  dispose(): void;
}

interface NavStackFrame {
  readonly view: SettingsViewId;
  readonly scrollTop: number;
  readonly returnButton: HTMLButtonElement | null;
}

function getSettingsViewDepth(view: SettingsViewId): number {
  if (view === "root") return 0;
  if (view === "shortcuts" || view === "agent") return 2;
  if (view === "agent-address") return 3;
  return 1;
}

function getScrollContainer(host: HTMLElement): HTMLElement {
  return host.closest<HTMLElement>(`#${ids.readingSettingsPanel}`) ?? host;
}

function getViewElement(elements: SettingsElements, view: SettingsViewId): HTMLElement {
  switch (view) {
    case "root": return elements.settingsRootView;
    case "ai-providers": return elements.subpageAiProviders;
    case "voice-search-live": return elements.subpageVoiceSearchLive;
    case "ai-prompt": return elements.subpageAiPrompt;
    case "subtitle": return elements.subpageSubtitle;
    case "notes": return elements.subpageNotes;
    case "tts": return elements.subpageTts;
    case "appearance": return elements.subpageAppearance;
    case "system": return elements.subpageSystemHub;
    case "shortcuts": return elements.subpageShortcuts;
    case "agent": return elements.subpageAgent;
    case "about": return elements.subpageAbout;
    case "agent-address": return elements.agentBridgeAddressView;
    default: {
      const _exhaustive: never = view;
      throw new Error(`Unhandled settings view: ${String(_exhaustive)}`);
    }
  }
}

function getDefaultReturnButton(
  elements: SettingsElements,
  parentView: SettingsViewId,
  childView: SettingsViewId
): HTMLButtonElement | null {
  if (parentView === "root") {
    switch (childView) {
      case "root": return null;
      case "ai-providers": return elements.openAiProvidersBtn;
      case "voice-search-live": return elements.openVoiceSearchLiveBtn;
      case "ai-prompt": return elements.openAiPromptBtn;
      case "subtitle": return elements.openSubtitleSettingsBtn;
      case "notes": return elements.openNotesSettingsBtn;
      case "tts": return elements.openTtsBtn;
      case "appearance": return elements.openAppearanceBtn;
      case "system":
      case "shortcuts":
      case "agent":
      case "agent-address":
        return elements.openSystemHubBtn;
      case "about":
        return elements.openAboutSettingsBtn;
      default: {
        const _exhaustive: never = childView;
        throw new Error(`Unhandled settings view: ${String(_exhaustive)}`);
      }
    }
  }
  if (parentView === "system") {
    if (childView === "shortcuts") return elements.openShortcutsBtn;
    if (childView === "agent" || childView === "agent-address") return elements.openAgentSettingsBtn;
  }
  if (parentView === "agent" && childView === "agent-address") {
    return elements.agentBridgeAddressBtn;
  }
  return null;
}

function getSegmentTab(elements: SettingsElements, segment: VoiceSearchLiveSegment): HTMLButtonElement {
  switch (segment) {
    case "asr": return elements.voiceSearchLiveTabAsr;
    case "search": return elements.voiceSearchLiveTabSearch;
    case "live": return elements.voiceSearchLiveTabLive;
    default: {
      const _exhaustive: never = segment;
      throw new Error(`Unhandled voice-search-live segment: ${String(_exhaustive)}`);
    }
  }
}

function getSegmentPanel(elements: SettingsElements, segment: VoiceSearchLiveSegment): HTMLElement {
  switch (segment) {
    case "asr": return elements.voiceSearchLivePanelAsr;
    case "search": return elements.voiceSearchLivePanelSearch;
    case "live": return elements.voiceSearchLivePanelLive;
    default: {
      const _exhaustive: never = segment;
      throw new Error(`Unhandled voice-search-live segment: ${String(_exhaustive)}`);
    }
  }
}

export function isVoiceSearchLiveSegmentAllowed(
  segment: VoiceSearchLiveSegment,
  caps: SettingsCapabilities = resolveSettingsCapabilities()
): boolean {
  if (segment === "live") return caps.liveAvailable;
  if (segment === "asr") return caps.asrAvailable;
  return true;
}

function getDefaultVoiceSearchLiveSegment(
  caps: SettingsCapabilities = resolveSettingsCapabilities()
): VoiceSearchLiveSegment {
  if (caps.asrAvailable) return "asr";
  return "search";
}

export function isSettingsViewAllowed(view: SettingsViewId): boolean {
  const caps = resolveSettingsCapabilities();
  if (view === "agent" || view === "agent-address") {
    return caps.agentAvailable;
  }
  return true;
}

function buildCanonicalParentStack(elements: SettingsElements, targetView: SettingsViewId): NavStackFrame[] {
  switch (targetView) {
    case "root":
      return [];
    case "ai-providers":
    case "voice-search-live":
    case "ai-prompt":
    case "subtitle":
    case "notes":
    case "tts":
    case "appearance":
    case "system":
    case "about":
      return [
        {
          view: "root",
          scrollTop: 0,
          returnButton: getDefaultReturnButton(elements, "root", targetView)
        }
      ];
    case "shortcuts":
      return [
        { view: "root", scrollTop: 0, returnButton: elements.openSystemHubBtn },
        { view: "system", scrollTop: 0, returnButton: elements.openShortcutsBtn }
      ];
    case "agent":
      return [
        { view: "root", scrollTop: 0, returnButton: elements.openSystemHubBtn },
        { view: "system", scrollTop: 0, returnButton: elements.openAgentSettingsBtn }
      ];
    case "agent-address":
      return [
        { view: "root", scrollTop: 0, returnButton: elements.openSystemHubBtn },
        { view: "system", scrollTop: 0, returnButton: elements.openAgentSettingsBtn },
        { view: "agent", scrollTop: 0, returnButton: elements.agentBridgeAddressBtn }
      ];
    default: {
      const _exhaustive: never = targetView;
      throw new Error(`Unhandled settings view: ${String(_exhaustive)}`);
    }
  }
}

export function createSettingsNavigator(deps: SettingsNavigatorDeps): SettingsNavigator {
  let pendingSettingsTarget: SettingsOpenTarget | null = null;
  let activeSettingsView: SettingsViewId = "root";
  let activeVoiceSearchLiveSegment: VoiceSearchLiveSegment = "asr";
  let navStack: NavStackFrame[] = [];
  let unregisterBackInterceptor: (() => void) | null = null;
  let unregisterCloseListener: (() => void) | null = null;
  let scrollStateController: SubpageScrollStateController | null = null;
  let boundScrollContainer: HTMLElement | null = null;
  let layoutObserver: ResizeObserver | null = null;
  let split = false;

  function syncNavigation(elements: SettingsElements, caps: SettingsCapabilities): void {
    const view = activeSettingsView;
    const parent = navStack.at(-1)?.view ?? null;
    const root = elements.settingsRootView;
    root.hidden = !split && view !== "root";
    elements.resetBtn.hidden = root.hidden;
    root.querySelector("[aria-current]")?.removeAttribute("aria-current");
    if (split) getDefaultReturnButton(elements, "root", view)?.setAttribute("aria-current", "page");
    elements.settingsTitle.textContent = resolveViewTitle(view, caps);
    elements.backBtn.setAttribute(
      "aria-label",
      resolveBackAriaLabel(view, split && parent === "root" ? null : parent, caps)
    );
  }

  function ensureScrollStateBinding(scrollContainer: HTMLElement): SubpageScrollStateController {
    if (scrollStateController && boundScrollContainer === scrollContainer) {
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

  function applyVoiceSearchLiveSegment(
    elements: SettingsElements,
    requested: VoiceSearchLiveSegment,
    options: { focusTab?: boolean; notify?: boolean; animate?: boolean; caps?: SettingsCapabilities } = {}
  ): VoiceSearchLiveSegment {
    const caps = options.caps ?? resolveSettingsCapabilities();
    const previous = activeVoiceSearchLiveSegment;
    const resolved: VoiceSearchLiveSegment = isVoiceSearchLiveSegmentAllowed(requested, caps)
      ? requested
      : getDefaultVoiceSearchLiveSegment(caps);

    const visibleSegments = VOICE_SEARCH_LIVE_SEGMENTS.filter((seg) =>
      isVoiceSearchLiveSegmentAllowed(seg, caps)
    );
    const prevIndex = visibleSegments.indexOf(previous);
    const nextIndex = Math.max(0, visibleSegments.indexOf(resolved));
    const dir =
      options.animate === true && prevIndex >= 0 && prevIndex !== nextIndex
        ? nextIndex > prevIndex
          ? "forward"
          : "backward"
        : null;

    activeVoiceSearchLiveSegment = resolved;
    elements.voiceSearchLiveTabs.setAttribute("data-segment-count", String(visibleSegments.length));
    elements.voiceSearchLiveTabs.setAttribute("data-active-index", String(nextIndex));

    for (const seg of VOICE_SEARCH_LIVE_SEGMENTS) {
      const tab = getSegmentTab(elements, seg);
      const panel = getSegmentPanel(elements, seg);
      const allowed = isVoiceSearchLiveSegmentAllowed(seg, caps);
      const isSelected = allowed && seg === resolved;
      tab.classList.toggle("is-active", isSelected);
      tab.setAttribute("aria-selected", isSelected ? "true" : "false");
      tab.tabIndex = isSelected ? 0 : -1;
      if (isSelected) {
        if (dir) {
          panel.setAttribute("data-tab-dir", dir);
        } else {
          panel.removeAttribute("data-tab-dir");
        }
        panel.hidden = false;
      } else {
        panel.removeAttribute("data-tab-dir");
        panel.hidden = true;
      }
    }

    if (options.focusTab) {
      getSegmentTab(elements, resolved).focus({ preventScroll: true });
    }
    voiceSearchLiveControl?.sync({ animate: options.animate === true });
    if (options.notify !== false && activeSettingsView === "voice-search-live") {
      deps.onVoiceSearchLiveSegmentEntered?.(resolved);
    }
    return resolved;
  }

  function navigateView(
    host: HTMLElement,
    elements: SettingsElements,
    view: SettingsViewId,
    options: {
      returnButton?: HTMLButtonElement | null;
      focusOnEnter?: boolean;
      animate?: boolean;
      segment?: VoiceSearchLiveSegment;
      stackOverride?: NavStackFrame[];
      popFrame?: NavStackFrame | null;
    } = {}
  ): void {
    const caps = resolveSettingsCapabilities();
    const scrollContainer = getScrollContainer(host);
    const requested = isSettingsViewAllowed(view) ? view : "root";
    const targetView = split && requested === "root" && !scrollContainer.hidden ? "ai-providers" : requested;
    const previousView = activeSettingsView;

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
        const prevDepth = getSettingsViewDepth(previousView);
        const targetDepth = getSettingsViewDepth(targetView);
        if (targetDepth > prevDepth) {
          navStack.push({
            view: previousView,
            scrollTop: scrollContainer.scrollTop,
            returnButton: options.returnButton ?? getDefaultReturnButton(elements, previousView, targetView)
          });
        } else {
          while (navStack.length > 0) {
            const top = navStack[navStack.length - 1];
            if (!top || getSettingsViewDepth(top.view) < targetDepth) break;
            navStack.pop();
          }
        }
      }
    }

    const allViews: SettingsViewId[] = [
      "ai-providers",
      "voice-search-live",
      "ai-prompt",
      "subtitle",
      "notes",
      "tts",
      "appearance",
      "system",
      "shortcuts",
      "agent",
      "about",
      "agent-address"
    ];
    for (const key of allViews) {
      getViewElement(elements, key).hidden = key !== targetView;
    }

    activeSettingsView = targetView;

    let resolvedSegment: VoiceSearchLiveSegment | undefined;
    if (targetView === "voice-search-live") {
      const nextSegment =
        options.segment
        ?? (previousView === "voice-search-live"
          ? activeVoiceSearchLiveSegment
          : getDefaultVoiceSearchLiveSegment(caps));
      resolvedSegment = applyVoiceSearchLiveSegment(elements, nextSegment, {
        focusTab: false,
        notify: false,
        caps
      });
    }

    deps.onViewEntered?.(
      targetView,
      resolvedSegment !== undefined ? { segment: resolvedSegment } : undefined
    );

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
        const firstFocusable =
          targetView === "voice-search-live" && resolvedSegment
            ? getSegmentTab(elements, resolvedSegment)
            : viewEl.querySelector<HTMLElement>(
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
        : getSettingsViewDepth(targetView) >= getSettingsViewDepth(previousView)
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
      segment?: VoiceSearchLiveSegment;
    } = {}
  ): void {
    const current = deps.getMounted();
    if (!current) return;
    navigateView(current.host, current.elements, view, options);
  }

  let voiceSearchLiveControl: SegmentedControlHandle | null = null;

  function bindVoiceSearchLiveTabs(elements: SettingsElements): void {
    for (const seg of VOICE_SEARCH_LIVE_SEGMENTS) {
      const tab = getSegmentTab(elements, seg);
      tab.addEventListener("click", () => {
        if (!isVoiceSearchLiveSegmentAllowed(seg)) return;
        applyVoiceSearchLiveSegment(elements, seg, { focusTab: false, notify: true, animate: true });
      });
    }

    voiceSearchLiveControl?.destroy();
    voiceSearchLiveControl = attachSegmentedControl({
      tablist: elements.voiceSearchLiveTabs,
      getTabs: () => {
        const caps = resolveSettingsCapabilities();
        return VOICE_SEARCH_LIVE_SEGMENTS
          .filter((seg) => isVoiceSearchLiveSegmentAllowed(seg, caps))
          .map((seg) => getSegmentTab(elements, seg));
      },
      getActiveIndex: () => {
        const caps = resolveSettingsCapabilities();
        const visibleSegments = VOICE_SEARCH_LIVE_SEGMENTS.filter((seg) =>
          isVoiceSearchLiveSegmentAllowed(seg, caps)
        );
        return Math.max(0, visibleSegments.indexOf(activeVoiceSearchLiveSegment));
      },
      onSelect: (index, { moveFocus }) => {
        const caps = resolveSettingsCapabilities();
        const visibleSegments = VOICE_SEARCH_LIVE_SEGMENTS.filter((seg) =>
          isVoiceSearchLiveSegmentAllowed(seg, caps)
        );
        const nextSegment = visibleSegments[index];
        if (!nextSegment) return;
        applyVoiceSearchLiveSegment(elements, nextSegment, {
          focusTab: moveFocus,
          notify: true,
          animate: true,
          caps
        });
      }
    });
  }

  function bindSettingsNavigation(host: HTMLElement, elements: SettingsElements): void {
    layoutObserver?.disconnect();
    split = false;
    activeSettingsView = "root";
    activeVoiceSearchLiveSegment = getDefaultVoiceSearchLiveSegment();
    navStack = [];
    scrollStateController?.destroy();
    scrollStateController = null;
    boundScrollContainer = null;
    ensureScrollStateBinding(getScrollContainer(host));
    applyVoiceSearchLiveSegment(elements, activeVoiceSearchLiveSegment, { focusTab: false, notify: false });
    navigateView(host, elements, "root", { focusOnEnter: false, animate: false });

    const win = host.ownerDocument.defaultView;
    if (win?.ResizeObserver) {
      layoutObserver = new win.ResizeObserver(() => {
        const next = host.ownerDocument.defaultView?.getComputedStyle(host)
          .getPropertyValue("--bs-settings-split").trim() === "1" && host.clientWidth > 0;
        if (split === next) return;
        split = next;
        cancelNavTransition(host);
        if (split && activeSettingsView === "root") {
          navigateView(host, elements, "ai-providers", { focusOnEnter: false, animate: false });
          return;
        }
        syncNavigation(elements, resolveSettingsCapabilities());
      });
      layoutObserver.observe(host);
    }

    bindVoiceSearchLiveTabs(elements);

    const entries: ReadonlyArray<[HTMLButtonElement, SettingsSubpageId]> = [
      [elements.openAiProvidersBtn, "ai-providers"],
      [elements.openVoiceSearchLiveBtn, "voice-search-live"],
      [elements.openAiPromptBtn, "ai-prompt"],
      [elements.openSubtitleSettingsBtn, "subtitle"],
      [elements.openNotesSettingsBtn, "notes"],
      [elements.openTtsBtn, "tts"],
      [elements.openAppearanceBtn, "appearance"],
      [elements.openSystemHubBtn, "system"],
      [elements.openShortcutsBtn, "shortcuts"],
      [elements.openAgentSettingsBtn, "agent"],
      [elements.openAboutSettingsBtn, "about"]
    ];

    for (const [button, view] of entries) {
      button.addEventListener("click", () => {
        if (!isSettingsViewAllowed(view)) return;
        const fromRail = split && elements.settingsRootView.contains(button);
        navigateView(host, elements, view, {
          returnButton: button,
          focusOnEnter: true,
          ...(fromRail ? { stackOverride: buildCanonicalParentStack(elements, view) } : {})
        });
      });
    }

    unregisterBackInterceptor?.();
    unregisterBackInterceptor = registerReaderSettingsBackInterceptor(() => {
      if (activeSettingsView === "root" || (split && getSettingsViewDepth(activeSettingsView) === 1)) return false;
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
      navStack = [];
      const scrollContainer = getScrollContainer(host);
      scrollContainer.scrollTop = 0;
      syncScrollHeaderState(scrollContainer);
      if (activeSettingsView !== "root") {
        navigateView(host, elements, "root", { focusOnEnter: false, animate: false });
      }
    });
  }

  async function openSettingsTarget(target: SettingsOpenTarget): Promise<void> {
    if ((target === "live" || target === "gemini-key") && !isVoiceSearchLiveSegmentAllowed("live")) {
      return;
    }
    if (target === "asr" && !isVoiceSearchLiveSegmentAllowed("asr")) {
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

    const view: SettingsViewId =
      target === "appearance"
        ? "appearance"
        : target === "note-export"
          ? "notes"
          : target === "shortcuts"
            ? "shortcuts"
            : target === "agent"
              ? "agent"
              : target === "agent-address"
                ? "agent-address"
                : target === "about"
                  ? "about"
                  : "voice-search-live";

    const segment: VoiceSearchLiveSegment | undefined =
      target === "asr"
        ? "asr"
        : target === "search"
          ? "search"
          : target === "live" || target === "gemini-key"
            ? "live"
            : undefined;

    navigateView(current.host, current.elements, view, {
      focusOnEnter: target === "shortcuts" || target === "agent" || target === "about",
      animate: false,
      stackOverride: buildCanonicalParentStack(current.elements, view),
      ...(segment !== undefined ? { segment } : {})
    });

    if (target === "agent-address") {
      current.elements.agentBridgeUrl.focus({ preventScroll: true });
      return;
    }
    if (target === "shortcuts" || target === "agent" || target === "about") {
      return;
    }

    const sectionHeading =
      target === "appearance"
        ? current.elements.chatPreferencesHeading
        : target === "note-export"
          ? current.host.querySelector<HTMLElement>(
              `.biliscript-set-group[data-settings-section="note-export"] .biliscript-set-h`
            )
          : target === "asr"
            ? current.host.querySelector<HTMLElement>(
                `.biliscript-set-group[data-settings-section="asr"] .biliscript-set-h`
              )
            : target === "search"
              ? current.host.querySelector<HTMLElement>(
                  `.biliscript-set-group[data-settings-section="search"] .biliscript-set-h`
                )
              : current.host.querySelector<HTMLElement>(
                  `.biliscript-set-group[data-settings-section="live"] .biliscript-set-h`
                );

    if (target === "appearance" || target === "note-export") {
      const scrollTarget =
        sectionHeading?.closest<HTMLElement>("[data-settings-subgroup], [data-settings-section]") ?? sectionHeading;
      const reducedMotion = Boolean(
        current.host.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      );
      scrollTarget?.scrollIntoView?.({
        behavior: target === "note-export" && !reducedMotion ? "smooth" : "auto",
        block: "start"
      });
      syncScrollHeaderState(getScrollContainer(current.host));
    }
    if (target === "gemini-key") {
      await deps.openLinkedCredentialEditor?.("gemini-live");
      return;
    }
    sectionHeading?.setAttribute("tabindex", "-1");
    sectionHeading?.focus({ preventScroll: true });
  }

  function focusSettingsView(
    view: SettingsSubpageId,
    options: { segment?: VoiceSearchLiveSegment } = {}
  ): void {
    if (!isSettingsViewAllowed(view)) return;
    if (view === "voice-search-live" && options.segment && !isVoiceSearchLiveSegmentAllowed(options.segment)) {
      return;
    }
    const current = deps.getMounted();
    if (!current || !current.host.dataset.biliscriptSettingsRendered) return;
    navigateView(current.host, current.elements, view, {
      focusOnEnter: false,
      animate: false,
      stackOverride: buildCanonicalParentStack(current.elements, view),
      ...(options.segment !== undefined ? { segment: options.segment } : {})
    });
  }

  function syncCapabilities(caps: SettingsCapabilities = resolveSettingsCapabilities()): void {
    const current = deps.getMounted();
    if (!current) return;
    if (!isSettingsViewAllowed(activeSettingsView)) {
      navigateView(current.host, current.elements, "root", { focusOnEnter: false, animate: false });
      return;
    }
    applyVoiceSearchLiveSegment(current.elements, activeVoiceSearchLiveSegment, {
      focusTab: false,
      notify: false,
      caps
    });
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
    cancelNavTransition(deps.getMounted()?.host ?? null);
    pendingSettingsTarget = null;
    activeSettingsView = "root";
    activeVoiceSearchLiveSegment = "asr";
    navStack = [];
    unregisterBackInterceptor?.();
    unregisterBackInterceptor = null;
    unregisterCloseListener?.();
    unregisterCloseListener = null;
    scrollStateController?.destroy();
    scrollStateController = null;
    boundScrollContainer = null;
  }

  return {
    navigateSettingsView,
    bindSettingsNavigation,
    openSettingsTarget,
    focusSettingsView,
    syncCapabilities,
    getActiveSettingsView: () => activeSettingsView,
    getActiveVoiceSearchLiveSegment: () => activeVoiceSearchLiveSegment,
    flushPendingTarget,
    dispose
  };
}
