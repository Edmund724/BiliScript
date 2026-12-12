import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";
import type { SubtitleTrack } from "../../apps/extension/src/bilibili/gateway.js";

interface RecordedAnimateCall {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions | number | undefined;
  animation: MockAnimationHandle;
}

interface MockAnimationHandle {
  cancel: ReturnType<typeof vi.fn<() => void>>;
  finish: ReturnType<typeof vi.fn<() => void>>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  triggerFinish: () => void;
  triggerCancel: () => void;
  playState: AnimationPlayState;
}

function installMockWebAnimations(): {
  calls: RecordedAnimateCall[];
  restore: () => void;
} {
  const calls: RecordedAnimateCall[] = [];
  const original = Element.prototype.animate;

  Element.prototype.animate = function mockAnimate(
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const listeners = new Map<string, Set<() => void>>();
    const handle: MockAnimationHandle = {
      playState: "running",
      cancel: vi.fn(() => {
        if (handle.playState === "idle") return;
        handle.playState = "idle";
        for (const cb of [...(listeners.get("cancel") ?? [])]) {
          cb();
        }
        listeners.get("cancel")?.clear();
        listeners.get("finish")?.clear();
      }),
      finish: vi.fn(() => {
        if (handle.playState === "finished") return;
        handle.playState = "finished";
        for (const cb of [...(listeners.get("finish") ?? [])]) {
          cb();
        }
        listeners.get("finish")?.clear();
        listeners.get("cancel")?.clear();
      }),
      addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb !== "function") return;
        let bucket = listeners.get(type);
        if (!bucket) {
          bucket = new Set();
          listeners.set(type, bucket);
        }
        bucket.add(() => cb(new Event(type)));
      }),
      removeEventListener: vi.fn(),
      triggerFinish: () => handle.finish(),
      triggerCancel: () => handle.cancel()
    };

    const frames = Array.isArray(keyframes) ? keyframes : [];
    calls.push({
      target: this,
      keyframes: frames,
      options,
      animation: handle
    });
    return handle as unknown as Animation;
  };

  return {
    calls,
    restore: () => {
      Element.prototype.animate = original;
    }
  };
}

function mockGridTransitionDuration(duration = "0.32s") {
  const original = window.getComputedStyle;
  return vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const base = original.call(window, el, pseudo);
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "transitionDuration") {
          return duration;
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  });
}

function dispatchRowsTransitionEnd(el: HTMLElement): void {
  const evt = new Event("transitionend");
  Object.defineProperty(evt, "propertyName", { value: "grid-template-rows" });
  el.dispatchEvent(evt);
}

describe("Phase 4.5 (#177): 悬浮回位按钮对称入退场与撤销胶囊同帧避让", () => {
  let restoreAnimate: (() => void) | null = null;

  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
    setLocationUrl(READER_MODE_URL);
  });

  afterEach(async () => {
    restoreAnimate?.();
    restoreAnimate = null;
    const { resetActiveReaderHost } = await import("../../apps/extension/src/shared/active-host.js");
    const { resetReaderUndoControllerForTests } = await import("../../apps/extension/src/reader/undo-controller.js");
    resetReaderUndoControllerForTests();
    resetActiveReaderHost();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("对话回底按钮与字幕回位胶囊退场时立即标记 data-biliscript-closing=1 且撤销胶囊同帧避让忽略退场中按钮", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;

    const { ids } = await import("../../apps/extension/src/reader/state.js");
    const { createScrollFollowController } = await import("../../apps/extension/src/reader/chat-scroll-follow.js");
    const { projectReaderFollowUi } = await import("../../apps/extension/src/reader/subtitle-scroll-follow.js");
    const {
      computeReaderUndoBottomOffsetPx,
      ensureReaderUndoCapsule,
      pushReaderUndoAction
    } = await import("../../apps/extension/src/reader/undo-controller.js");
    const { UNDO_CAPSULE_BOTTOM_OFFSET_VAR } = await import("../../apps/extension/src/ui/undo-capsule.js");

    const view = document.createElement("div");
    view.id = ids.readingView;
    view.classList.add("open");
    view.setAttribute("data-palette", "flyme");
    view.innerHTML = `
      <div id="${ids.readingTabBodySubtitle}" class="is-active">
        <button id="${ids.readingFollowBtn}" type="button" class="biliscript-reading-follow-btn">回到当前播放</button>
      </div>
      <div id="${ids.readingTabBodyChat}" hidden>
        <div id="${ids.readingChatMessages}"></div>
        <footer class="chat-footer">
          <button id="${ids.readingChatScrollBottomBtn}" type="button" class="chat-scroll-bottom" hidden>↓</button>
        </footer>
      </div>
    `;
    document.body.appendChild(view);

    const followBtn = document.getElementById(ids.readingFollowBtn) as HTMLButtonElement;
    const chatBody = document.getElementById(ids.readingTabBodyChat) as HTMLElement;
    const subBody = document.getElementById(ids.readingTabBodySubtitle) as HTMLElement;
    const chatMessages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const chatFooter = view.querySelector<HTMLElement>(".chat-footer")!;
    const scrollBottomBtn = document.getElementById(ids.readingChatScrollBottomBtn) as HTMLButtonElement;

    vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 420, 720));
    vi.spyOn(followBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(140, 660, 140, 36));
    vi.spyOn(chatFooter, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 660, 420, 60));
    vi.spyOn(scrollBottomBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(370, 610, 34, 34));

    const undoCtrl = ensureReaderUndoCapsule(view)!;
    pushReaderUndoAction({
      kind: "subtitle-highlight",
      label: "已取消高亮",
      onUndo: async () => {}
    });

    projectReaderFollowUi("manual", 12);
    expect(view.getAttribute("data-biliscript-reader-follow")).toBe("manual");
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("72px");
    const followEnter = waapi.calls.find((c) => c.target === followBtn);
    expect(followEnter).toBeTruthy();
    expect(followEnter!.keyframes[0]?.filter).toContain("blur(");

    projectReaderFollowUi("auto");
    expect(view.getAttribute("data-biliscript-reader-follow")).toBe("auto");
    expect(followBtn.getAttribute("data-biliscript-closing")).toBe("1");
    expect(followBtn.inert).toBe(true);
    expect(followBtn.style.pointerEvents).toBe("none");
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("16px");
    expect(computeReaderUndoBottomOffsetPx(view)).toBe(16);

    const followExit = waapi.calls.filter((c) => c.target === followBtn).at(-1)!;
    followExit.animation.triggerFinish();
    expect(followBtn.getAttribute("data-biliscript-closing")).toBeNull();
    expect(followBtn.inert).toBe(false);
    expect(followBtn.style.pointerEvents).toBe("");

    subBody.classList.remove("is-active");
    subBody.hidden = true;
    chatBody.classList.add("is-active");
    chatBody.hidden = false;

    let scrollTop = 0;
    Object.defineProperty(chatMessages, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(chatMessages, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(chatMessages, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v;
      }
    });

    const frames: Array<() => void> = [];
    const scrollCtrl = createScrollFollowController({
      messages: chatMessages,
      scrollBottomBtn,
      setAutoScroll: vi.fn(),
      scrollToBottom: vi.fn(),
      requestFrame: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      cancelFrame: vi.fn()
    });
    scrollCtrl.bind();

    scrollTop = 200;
    scrollCtrl.notifyScrolled();
    frames.shift()?.();
    expect(scrollBottomBtn.hidden).toBe(false);
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("122px");

    scrollCtrl.scrollBottomClicked();
    expect(scrollBottomBtn.hidden).toBe(true);
    expect(scrollBottomBtn.getAttribute("data-biliscript-closing")).toBe("1");
    expect(scrollBottomBtn.inert).toBe(true);
    expect(scrollBottomBtn.style.pointerEvents).toBe("none");
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("72px");

    scrollCtrl.destroy();
    expect(scrollBottomBtn.getAttribute("data-biliscript-closing")).toBeNull();
  });

  it("editorial 零模糊、面板缩放零位移及跨文档切换立即清理残留状态", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;

    const { ids } = await import("../../apps/extension/src/reader/state.js");
    const { projectReaderFollowUi } = await import("../../apps/extension/src/reader/subtitle-scroll-follow.js");
    const { setActiveReaderHost } = await import("../../apps/extension/src/shared/active-host.js");

    const view = document.createElement("div");
    view.id = ids.readingView;
    view.setAttribute("data-palette", "editorial");
    view.innerHTML = `
      <div id="${ids.readingTabBodySubtitle}" class="is-active">
        <button id="${ids.readingFollowBtn}" type="button" class="biliscript-reading-follow-btn">回到当前播放</button>
      </div>
    `;
    document.body.appendChild(view);
    const followBtn = document.getElementById(ids.readingFollowBtn) as HTMLButtonElement;

    projectReaderFollowUi("manual", 5);
    const editorialCall = waapi.calls.find((c) => c.target === followBtn);
    expect(editorialCall).toBeTruthy();
    expect(editorialCall!.keyframes[0]?.filter).toContain("blur(");

    projectReaderFollowUi("auto");
    expect(followBtn.getAttribute("data-biliscript-closing")).toBe("1");

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = { document: detachedDoc, closed: false } as unknown as Window;
    setActiveReaderHost(detachedDoc, detachedWin);
    expect(followBtn.getAttribute("data-biliscript-closing")).toBeNull();

    setActiveReaderHost(document, window);
    view.setAttribute("data-biliscript-script-resizing", "1");
    const callsBeforeResize = waapi.calls.length;
    projectReaderFollowUi("manual", 10);
    projectReaderFollowUi("auto");
    expect(waapi.calls.length).toBe(callsBeforeResize);
    expect(followBtn.getAttribute("data-biliscript-closing")).toBeNull();
  });
});

describe("Phase 4.5 (#177): 动态通知与功能横幅 Grid 0fr <-> 1fr 与就地文案交叉淡换", () => {
  let restoreAnimate: (() => void) | null = null;

  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
    setLocationUrl(READER_MODE_URL);
  });

  afterEach(async () => {
    restoreAnimate?.();
    restoreAnimate = null;
    const { resetActiveReaderHost } = await import("../../apps/extension/src/shared/active-host.js");
    resetActiveReaderHost();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("chat-notices 初次显隐走 Grid 0fr <-> 1fr，已展开连续更新复用原容器并做就地文案交叉淡换", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;
    mockGridTransitionDuration("0.32s");

    const { createReaderChatFeedback } = await import("../../apps/extension/src/reader/chat-notices.js");
    const messages = document.createElement("div");
    const inputCard = document.createElement("div");
    document.body.append(messages, inputCard);

    const feedback = createReaderChatFeedback({
      messages,
      inputCard,
      setTimer: vi.fn(() => 1),
      clearTimer: vi.fn(),
      scrollToBottom: vi.fn(),
      onOpenSettings: vi.fn()
    });

    feedback.messagesNotice.show("第一条提示", 0);
    const firstShell = messages.querySelector<HTMLElement>(".chat-notice-shell")!;
    const firstNotice = messages.querySelector<HTMLElement>(".chat-context-notice")!;
    expect(firstShell).not.toBeNull();
    expect(firstShell.dataset.bannerState).toBe("expanding");
    dispatchRowsTransitionEnd(firstShell);
    expect(firstShell.dataset.bannerState).toBe("expanded");

    const animCountBeforeUpdate = waapi.calls.length;
    feedback.messagesNotice.show("第二条提示", 0);
    expect(messages.querySelector<HTMLElement>(".chat-notice-shell")).toBe(firstShell);
    expect(messages.querySelector<HTMLElement>(".chat-context-notice")).toBe(firstNotice);
    expect(firstNotice.textContent).toBe("第二条提示");
    expect(firstShell.dataset.bannerState).toBe("expanded");
    expect(waapi.calls.length).toBe(animCountBeforeUpdate + 1);
    expect(waapi.calls.at(-1)!.target).toBe(firstNotice);

    feedback.messagesNotice.clear();
    expect(firstShell.hidden).toBe(true);
    expect(firstShell.getAttribute("data-biliscript-closing")).toBe("1");
    expect(firstShell.dataset.bannerState).toBe("collapsing");
    dispatchRowsTransitionEnd(firstShell);
    expect(firstShell.isConnected).toBe(false);
  });

  it("字幕提示、AB 循环条与原生视频栏支持初次 Grid 展开、已展开就地交叉淡换及面板缩放零动画降级", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;
    mockGridTransitionDuration("0.32s");

    const { ids } = await import("../../apps/extension/src/reader/state.js");
    const { showSubtitleNotice, clearSubtitleNotice } = await import("../../apps/extension/src/reader/subtitle-notice.js");
    const { createPlayerLoopBar } = await import("../../apps/extension/src/reader/player-loop-bar.js");
    const { syncNativeVideoToggleBar } = await import("../../apps/extension/src/reader/native-video-state.js");

    const view = document.createElement("div");
    view.id = ids.readingView;
    view.innerHTML = `
      <p id="${ids.readingSubtitleNotice}" class="biliscript-reading-subtitle-notice" role="alert" hidden><span class="biliscript-reading-subtitle-notice-text"></span></p>
      <div id="loop-host"></div>
      <div id="native-bar" class="chat-native-video-bar" hidden>
        <div class="chat-native-video-bar-inner">
          <button id="native-toggle" type="button"></button>
          <span id="native-reason" hidden></span>
          <span id="native-notice" hidden></span>
        </div>
      </div>
    `;
    document.body.appendChild(view);

    const subNotice = document.getElementById(ids.readingSubtitleNotice) as HTMLElement;
    showSubtitleNotice("首次提示");
    expect(subNotice.hidden).toBe(false);
    expect(subNotice.dataset.bannerState).toBe("expanding");
    dispatchRowsTransitionEnd(subNotice);
    expect(subNotice.dataset.bannerState).toBe("expanded");

    const subText = subNotice.querySelector<HTMLElement>(".biliscript-reading-subtitle-notice-text")!;
    showSubtitleNotice("二次更新提示");
    expect(subText.textContent).toBe("二次更新提示");
    expect(waapi.calls.some((c) => c.target === subText)).toBe(true);
    clearSubtitleNotice();
    expect(subNotice.hidden).toBe(true);
    expect(subNotice.getAttribute("data-biliscript-closing")).toBe("1");
    dispatchRowsTransitionEnd(subNotice);
    expect(subNotice.getAttribute("data-biliscript-closing")).toBeNull();

    const loopHost = document.getElementById("loop-host") as HTMLElement;
    const loopBar = createPlayerLoopBar({ host: loopHost, onExit: vi.fn() });
    loopBar.sync({
      mode: "ab-loop",
      from: 10,
      to: 20,
      rangeLabel: "00:10 - 00:20",
      label: "第一段",
      videoKey: "bilibili|BV1|1"
    });
    const loopRoot = loopBar.getElement()!;
    expect(loopRoot.dataset.bannerState).toBe("expanding");
    dispatchRowsTransitionEnd(loopRoot);
    loopBar.sync({
      mode: "ab-loop",
      from: 20,
      to: 35,
      rangeLabel: "00:20 - 00:35",
      label: "第二段",
      videoKey: "bilibili|BV1|1"
    });
    const loopText = loopRoot.querySelector<HTMLElement>(".chat-player-loop-text")!;
    expect(waapi.calls.some((c) => c.target === loopText)).toBe(true);
    loopBar.dispose();

    const nativeBar = document.getElementById("native-bar") as HTMLElement;
    const nativeToggle = document.getElementById("native-toggle") as HTMLButtonElement;
    const nativeReason = document.getElementById("native-reason") as HTMLElement;
    const nativeNotice = document.getElementById("native-notice") as HTMLElement;
    syncNativeVideoToggleBar(
      { bar: nativeBar, toggle: nativeToggle, reason: nativeReason, notice: nativeNotice },
      {
        enabled: false,
        clipSignature: "yt|1",
        eligibility: { visible: true, eligible: true, videoUrl: "https://www.youtube.com/watch?v=abc" },
        chatEligibility: { visible: true, eligible: true, videoUrl: "https://www.youtube.com/watch?v=abc" }
      },
      "chat"
    );
    expect(nativeBar.dataset.bannerState).toBe("expanding");
    dispatchRowsTransitionEnd(nativeBar);

    syncNativeVideoToggleBar(
      { bar: nativeBar, toggle: nativeToggle, reason: nativeReason, notice: nativeNotice },
      {
        enabled: true,
        clipSignature: "yt|1",
        eligibility: { visible: true, eligible: true, videoUrl: "https://www.youtube.com/watch?v=abc" },
        chatEligibility: { visible: true, eligible: true, videoUrl: "https://www.youtube.com/watch?v=abc" }
      },
      "chat"
    );
    expect(waapi.calls.some((c) => c.target === nativeNotice)).toBe(true);

    view.setAttribute("data-biliscript-script-resizing", "1");
    syncNativeVideoToggleBar(
      { bar: nativeBar, toggle: nativeToggle, reason: nativeReason, notice: nativeNotice },
      undefined,
      "chat"
    );
    expect(nativeBar.hidden).toBe(true);
    expect(nativeBar.getAttribute("data-biliscript-closing")).toBeNull();
    expect(nativeBar.dataset.bannerState).toBe("collapsed");
  });

  it("跨文档切换时自动收口进行中的横幅折展与清理 data-biliscript-closing", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;
    mockGridTransitionDuration("0.32s");

    const { expandBanner, collapseBanner } = await import("../../apps/extension/src/ui/banner-motion.js");
    const { setActiveReaderHost } = await import("../../apps/extension/src/shared/active-host.js");

    const banner = document.createElement("div");
    banner.hidden = true;
    document.body.appendChild(banner);

    expandBanner(banner);
    expect(banner.dataset.bannerState).toBe("expanding");
    collapseBanner(banner);
    expect(banner.getAttribute("data-biliscript-closing")).toBe("1");
    expect(banner.dataset.bannerState).toBe("collapsing");

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = { document: detachedDoc, closed: false } as unknown as Window;
    setActiveReaderHost(detachedDoc, detachedWin);
    expect(banner.getAttribute("data-biliscript-closing")).toBeNull();
    expect(banner.dataset.bannerState).toBe("collapsed");
    expect(banner.inert).toBe(false);
  });

  it("transcribe-banner 与 offline-asr-banner 支持初次 Grid 展开、已展开就地刷新交叉淡换与收起", async () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;
    mockGridTransitionDuration("0.32s");

    const { ids } = await import("../../apps/extension/src/reader/state.js");
    const { state } = await import("../../apps/extension/src/core/state.js");
    const { publishSubtitleStatusPhase } = await import("../../apps/extension/src/shared/subtitle-status-bus.js");
    const { syncTranscribeStatus } = await import("../../apps/extension/src/reader/transcribe-banner.js");
    const {
      READING_OFFLINE_ASR_BANNER_ID,
      resetOfflineAsrBannerState,
      syncOfflineAsrBanner
    } = await import("../../apps/extension/src/reader/offline-asr-banner.js");

    const view = document.createElement("div");
    view.id = ids.readingView;
    view.innerHTML = `
      <div id="${ids.readingTabBodySubtitle}" class="is-active">
        <div id="${ids.readingTranscribeBanner}" class="biliscript-reading-asr-banner" hidden>
          <div class="biliscript-reading-asr-banner-inner">
            <div id="${ids.readingTranscribeBannerTitle}" class="biliscript-reading-asr-title"></div>
            <div class="biliscript-reading-asr-track"><div class="biliscript-reading-asr-fill"></div></div>
            <div id="${ids.readingTranscribeProgress}"></div>
          </div>
        </div>
        <div id="${ids.readingSubtitleList}"></div>
      </div>
    `;
    document.body.appendChild(view);

    try {
      const transcribeBanner = document.getElementById(ids.readingTranscribeBanner) as HTMLElement;
      const progressNode = document.getElementById(ids.readingTranscribeProgress) as HTMLElement;

      state.ui.setStatusText("正在语音转写…");
      publishSubtitleStatusPhase("asr-transcribing");
      syncTranscribeStatus();
      expect(transcribeBanner.hidden).toBe(false);
      expect(transcribeBanner.dataset.bannerState).toBe("expanding");
      dispatchRowsTransitionEnd(transcribeBanner);
      expect(transcribeBanner.dataset.bannerState).toBe("expanded");

      const callsBeforeTranscribeUpdate = waapi.calls.length;
      state.ui.setStatusText("已转写 1 / 2 片");
      syncTranscribeStatus();
      expect(progressNode.textContent).toBe("已转写 1 / 2 片");
      expect(transcribeBanner.dataset.bannerState).toBe("expanded");
      expect(waapi.calls.length).toBe(callsBeforeTranscribeUpdate + 1);
      expect(waapi.calls.at(-1)!.target).toBe(progressNode);

      publishSubtitleStatusPhase("idle");
      syncTranscribeStatus();
      expect(transcribeBanner.hidden).toBe(true);
      expect(transcribeBanner.getAttribute("data-biliscript-closing")).toBe("1");
      expect(transcribeBanner.dataset.bannerState).toBe("collapsing");
      dispatchRowsTransitionEnd(transcribeBanner);
      expect(transcribeBanner.getAttribute("data-biliscript-closing")).toBeNull();
      expect(transcribeBanner.dataset.bannerState).toBe("collapsed");

      const offlineRuntime = {
        activeProvider: {
          id: "builtin-offline-asr",
          name: "离线语音识别",
          type: "builtin-offline",
          model: "sensevoice-small-int8"
        }
      };
      let phase: "not-installed" | "error" | "ready" = "not-installed";
      let errorMsg = "";
      const offlineDeps = {
        resolveRuntime: async () => offlineRuntime as never,
        readSettings: async () => ({}),
        sendModelOp: async () => ({
          ok: true as const,
          status: {
            modelId: "sensevoice-small-int8" as const,
            phase,
            sourceId: "huggingface" as const,
            installedBytes: 0,
            totalBytes: 240 * 1024 * 1024,
            downloadedBytes: 0,
            currentFile: "",
            progress: 0,
            speedBytesPerSec: 0,
            activeBackend: null,
            ...(errorMsg ? { error: errorMsg } : {})
          }
        }),
        requestOrigins: async () => ({ ok: true }),
        connectProgressPort: () => null,
        startTranscribe: vi.fn(),
        getVideoKey: () => "bilibili|BV1|1",
        getFetchRunId: () => 1,
        isTranscribing: () => false,
        hasSubtitles: () => false,
        getSubtitleFetchState: () => "empty" as const,
        getNoSubtitleReason: () => "asr-offline-model-required" as const,
        clearOfflineModelRequiredReason: vi.fn(),
        notifyHostRefresh: vi.fn(),
        supportsAsr: () => true
      };

      const shownFirst = await syncOfflineAsrBanner(offlineDeps);
      expect(shownFirst).toBe(true);
      const offlineBanner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID) as HTMLElement;
      expect(offlineBanner).not.toBeNull();
      expect(offlineBanner.hidden).toBe(false);
      expect(offlineBanner.dataset.bannerState).toBe("expanding");
      dispatchRowsTransitionEnd(offlineBanner);
      expect(offlineBanner.dataset.bannerState).toBe("expanded");

      const callsBeforeOfflineUpdate = waapi.calls.length;
      phase = "error";
      errorMsg = "网络连接中断";
      const shownSecond = await syncOfflineAsrBanner(offlineDeps);
      expect(shownSecond).toBe(true);
      expect(offlineBanner.dataset.bannerState).toBe("expanded");
      const nextTitle = offlineBanner.querySelector<HTMLElement>(".biliscript-reading-asr-title")!;
      const nextErr = offlineBanner.querySelector<HTMLElement>(".biliscript-reading-offline-asr-error")!;
      expect(nextErr.textContent).toBe("网络连接中断");
      const newTargets = waapi.calls.slice(callsBeforeOfflineUpdate).map((c) => c.target);
      expect(newTargets).toContain(nextTitle);
      expect(newTargets).toContain(nextErr);

      phase = "ready";
      const shownThird = await syncOfflineAsrBanner(offlineDeps);
      expect(shownThird).toBe(false);
      expect(offlineBanner.hidden).toBe(true);
      expect(offlineBanner.getAttribute("data-biliscript-closing")).toBe("1");
      expect(offlineBanner.dataset.bannerState).toBe("collapsing");
      dispatchRowsTransitionEnd(offlineBanner);
      expect(offlineBanner.getAttribute("data-biliscript-closing")).toBeNull();
      expect(offlineBanner.dataset.bannerState).toBe("collapsed");
    } finally {
      resetOfflineAsrBannerState();
    }
  });
});

describe("Phase 4.5 (#177): 双语字幕下拉清理旧规则冲突与右缘锚定平滑单双栏扩缩", () => {
  let restoreAnimate: (() => void) | null = null;
  let state: TestState;
  let ids: typeof import("../../apps/extension/src/reader/state.js").ids;
  let shell: typeof import("../../apps/extension/src/reader/index.js");

  const SAMPLE_TRACKS: SubtitleTrack[] = [
    { id: "t-zh", lan: "ai-zh", lanDoc: "中文", subtitleUrl: "https://sub/zh.json", source: "player" },
    { id: "t-en", lan: "ai-en", lanDoc: "English", subtitleUrl: "https://sub/en.json", source: "player" }
  ];

  beforeEach(async () => {
    resetModuleState();
    document.body.innerHTML = "";
    setLocationUrl(READER_MODE_URL);
    state = (await import("../../apps/extension/src/core/state.js")).state as TestState;
    ids = (await import("../../apps/extension/src/reader/state.js")).ids;
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    shell = await import("../../apps/extension/src/reader/index.js");
    uiRenderer.ensureUiReady({ forceRecreate: true });
    mountPlayerChain();
    state.clip.setSubtitles(SAMPLE_TRACKS as never);
    state.clip.setSelectedSubtitleId("t-zh");
    state.clip.setSelectedSubtitleUrl("https://sub/zh.json");
    state.clip.setSelectedSubtitleLang("中文");
    state.clip.setSubtitleBody([{ from: 0, to: 10, content: "中文正文" }] as never);
    state.clip.setSubtitleFetchState("ready");
    state.clip.setNoSubtitleReason(null);
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: false, secondarySubtitleLang: "en-US" });
    shell.renderReadingView();
  });

  afterEach(async () => {
    restoreAnimate?.();
    restoreAnimate = null;
    const { resetActiveReaderHost } = await import("../../apps/extension/src/shared/active-host.js");
    resetActiveReaderHost();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("bilingual-subtitles.css 清除冲突的 [hidden] allow-discrete 旧过渡并保留退场态 display: flex", () => {
    const css = readFileSync(
      resolve(process.cwd(), "apps/extension/src/entry/styles/bilingual-subtitles.css"),
      "utf8"
    );
    expect(css).not.toContain("allow-discrete");
    expect(css).toContain('[hidden]:not([data-biliscript-closing="1"])');
    expect(css).toContain('[hidden][data-biliscript-closing="1"]');
  });

  it("浮层展开时切换单双栏以右缘锚定通过 WAAPI spring-crisp 驱动宽度与副栏平滑过渡，editorial 严格零模糊", () => {
    const waapi = installMockWebAnimations();
    restoreAnimate = waapi.restore;

    const view = document.getElementById(ids.readingView) as HTMLElement;
    view.setAttribute("data-palette", "flyme");
    const select = document.getElementById(ids.readingSubtitleSelect) as HTMLSelectElement;
    const wrapper = select.closest<HTMLElement>(".biliscript-reading-track-picker")!;
    const dropdown = wrapper.querySelector<HTMLElement>(".custom-select-dropdown")!;
    const subCol = dropdown.querySelector<HTMLElement>('.biliscript-bilingual-col[data-col="sub"]')!;

    dropdown.hidden = false;
    dropdown.dataset.floating = "true";
    const rightEdge = 400;
    vi.spyOn(dropdown, "getBoundingClientRect").mockImplementation(() => {
      const dual = wrapper.dataset.bilingual === "true";
      const width = dual ? 340 : 180;
      const left = rightEdge - width;
      return new DOMRect(left, 60, width, 240);
    });

    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true, secondarySubtitleLang: "en-US" });
    shell.renderReadingView();

    const widthCall = waapi.calls.find((c) => c.target === dropdown);
    expect(widthCall).toBeTruthy();
    expect(widthCall!.keyframes).toEqual([
      { width: "180px", left: "220px" },
      { width: "340px", left: "60px" }
    ]);
    expect(dropdown.style.left).toBe("60px");
    expect(dropdown.style.right).toBe("auto");

    const subCall = waapi.calls.find((c) => c.target === subCol);
    expect(subCall).toBeTruthy();
    expect(subCall!.keyframes[0]?.filter).toBe("blur(2px)");

    waapi.calls.length = 0;
    state.reader.setPalette("editorial");
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerPalette: "editorial",
      bilingualSubtitles: false,
      secondarySubtitleLang: "en-US"
    });
    shell.renderReadingView();
    const collapseCall = waapi.calls.find((c) => c.target === dropdown);
    expect(collapseCall).toBeTruthy();
    expect(collapseCall!.keyframes).toEqual([
      { width: "340px", left: "60px" },
      { width: "180px", left: "220px" }
    ]);

    waapi.calls.length = 0;
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerPalette: "editorial",
      bilingualSubtitles: true,
      secondarySubtitleLang: "en-US"
    });
    shell.renderReadingView();
    expect(view.getAttribute("data-palette")).toBe("editorial");
    const editorialSubCall = waapi.calls.find((c) => c.target === subCol);
    expect(editorialSubCall).toBeTruthy();
    expect(editorialSubCall!.keyframes[0]?.filter).toBe("blur(2px)");

    waapi.calls.length = 0;
    view.setAttribute("data-biliscript-script-resizing", "1");
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: false, secondarySubtitleLang: "en-US" });
    shell.renderReadingView();
    expect(waapi.calls.length).toBe(0);
    expect(dropdown.style.left).toBe("220px");
  });
});
