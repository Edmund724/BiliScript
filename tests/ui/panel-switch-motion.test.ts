// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { saveVideoNoteDraft, type VideoNoteDraftTarget } from "../../apps/extension/src/notes/note-draft-store.js";
import { resetReaderUndoControllerForTests } from "../../apps/extension/src/reader/undo-controller.js";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat-note-draft-drawer.js";
import { ids } from "../../packages/reader/src/reader/state.js";
import { resetActiveReaderHost, setActiveReaderHost } from "../../packages/reader/src/shared/active-host.js";
import { SPRING_LINEAR_PRESETS } from "../../packages/reader/src/ui/spring-motion.js";
import {
  cancelAllPanelOverlapTransitions,
  PANEL_SWITCH_EXIT_DURATION_MS
} from "../../packages/reader/src/ui/panel-switch-motion.js";
import * as uiRenderer from "../../apps/extension/src/ui/ui-renderer.js";

interface FakeAnimationRecord {
  target: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
}

function installFakeWaapi(): FakeAnimationRecord[] {
  const records: FakeAnimationRecord[] = [];
  const animateMock = vi.fn(function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ) {
    const listeners = new Map<string, Set<() => void>>();
    let done = false;
    const emit = (type: string) => {
      if (done) return;
      done = true;
      const cbs = Array.from(listeners.get(type) ?? []);
      for (const cb of cbs) {
        cb();
      }
    };
    const cancel = vi.fn(() => emit("cancel"));
    const finish = () => emit("finish");
    const anim = {
      cancel,
      finish,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      })
    };
    records.push({
      target: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === "number" ? { duration: options } : (options ?? {}),
      cancel,
      finish
    });
    return anim;
  });
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: animateMock
  });
  return records;
}

function mockMatchMedia(overrides: Record<string, boolean> = {}): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: Boolean(overrides[query]),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }))
  });
}

function mockRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }): void {
  el.getBoundingClientRect = () => ({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    toJSON: () => ({})
  });
}

function createPointerEvent(type: string, init: { clientX: number; pointerId?: number; button?: number }): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: init.clientX },
    pointerId: { value: init.pointerId ?? 1 },
    button: { value: init.button ?? 0 }
  });
  return event;
}

function mountOpenReader(options: { palette?: "flyme" | "editorial"; theme?: "light" | "dark" } = {}) {
  uiRenderer.ensureUiReady({ forceRecreate: true });
  const view = document.getElementById(ids.readingView);
  if (!view) {
    throw new Error("missing readingView");
  }
  view.hidden = false;
  view.setAttribute("data-palette", options.palette ?? "flyme");
  view.setAttribute("data-theme", options.theme ?? "light");
  const subtitleBody = document.getElementById(ids.readingTabBodySubtitle);
  const overviewBody = document.getElementById(ids.readingTabBodyOverview);
  const chatBody = document.getElementById(ids.readingTabBodyChat);
  const subtitleList = document.getElementById(ids.readingSubtitleList);
  const overviewScroll = document.getElementById(ids.readingOverviewBody);
  const chatMessages = document.getElementById(ids.readingChatMessages);
  if (!subtitleBody || !overviewBody || !chatBody || !subtitleList || !overviewScroll || !chatMessages) {
    throw new Error("missing tab elements");
  }
  return {
    view,
    subtitleBody,
    overviewBody,
    chatBody,
    subtitleList,
    overviewScroll,
    chatMessages
  };
}

function createNoteDraftDom(options: { palette?: "flyme" | "editorial"; theme?: "light" | "dark" } = {}) {
  const host = document.createElement("div");
  host.id = "biliscript-reading-view";
  host.setAttribute("data-palette", options.palette ?? "flyme");
  host.setAttribute("data-theme", options.theme ?? "light");
  host.innerHTML = `
    <div class="biliscript-reading-tabs-tools">
      <button id="biliscript-reading-chat-note-draft-btn" type="button" class="chat-note-draft-trigger" aria-expanded="false" hidden>
        <span id="biliscript-reading-chat-note-draft-badge" class="chat-note-draft-badge" hidden></span>
      </button>
      <button id="biliscript-reading-chat-more-btn" type="button"></button>
      <div id="biliscript-reading-chat-more-menu" hidden>
        <button id="biliscript-reading-chat-more-note-draft-btn" type="button">笔记草稿</button>
      </div>
    </div>
    <section id="biliscript-reading-chat-note-draft-drawer" class="chat-note-draft-drawer" hidden>
      <div class="chat-note-draft-head">
        <button id="biliscript-reading-chat-note-draft-back-btn" type="button"></button>
        <span id="biliscript-reading-chat-note-draft-count"></span>
        <div class="chat-note-draft-mode-group" role="tablist" aria-label="草稿视图" data-mode="preview" data-segment-count="2" data-active-index="0">
          <button id="biliscript-reading-chat-note-draft-mode-preview" type="button" class="chat-note-draft-mode-btn is-active" role="tab" aria-selected="true" tabindex="0">预览</button>
          <button id="biliscript-reading-chat-note-draft-mode-edit" type="button" class="chat-note-draft-mode-btn" role="tab" aria-selected="false" tabindex="-1">编辑</button>
        </div>
      </div>
      <div class="chat-note-draft-body">
        <div id="biliscript-reading-chat-note-draft-preview" class="chat-note-draft-preview markdown-body"></div>
        <textarea id="biliscript-reading-chat-note-draft-editor" class="chat-note-draft-editor" hidden></textarea>
      </div>
      <button id="biliscript-reading-chat-note-draft-clear-btn" type="button" disabled>清空</button>
      <button id="biliscript-reading-chat-note-draft-copy-btn" type="button" disabled>复制</button>
      <button id="biliscript-reading-chat-note-draft-export-btn" type="button" disabled>导出 .md</button>
    </section>
    <main id="biliscript-reading-chat-messages"></main>
  `;
  document.body.appendChild(host);
  const modeGroup = host.querySelector<HTMLElement>(".chat-note-draft-mode-group");
  const previewModeBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-mode-preview");
  const editModeBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-mode-edit");
  const previewEl = host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-preview");
  const editorEl = host.querySelector<HTMLTextAreaElement>("#biliscript-reading-chat-note-draft-editor");
  const drawer = host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-drawer");
  const messages = host.querySelector<HTMLElement>("#biliscript-reading-chat-messages");
  if (!modeGroup || !previewModeBtn || !editModeBtn || !previewEl || !editorEl || !drawer || !messages) {
    throw new Error("missing note draft elements");
  }
  mockRect(modeGroup, { left: 200, top: 20, width: 128, height: 36 });
  mockRect(previewModeBtn, { left: 204, top: 24, width: 58, height: 28 });
  mockRect(editModeBtn, { left: 266, top: 24, width: 58, height: 28 });

  return {
    host,
    modeGroup,
    messages,
    els: {
      triggerBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-btn"),
      triggerBadge: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-badge"),
      moreBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-more-btn"),
      moreNoteDraftBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-more-note-draft-btn"),
      drawer,
      backBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-back-btn"),
      countEl: host.querySelector<HTMLElement>("#biliscript-reading-chat-note-draft-count"),
      previewModeBtn,
      editModeBtn,
      previewEl,
      editorEl,
      clearBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-clear-btn"),
      copyBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-copy-btn"),
      exportBtn: host.querySelector<HTMLButtonElement>("#biliscript-reading-chat-note-draft-export-btn")
    }
  };
}

describe("Phase 4.1：顶层三标签与笔记草稿双态视图交叠转场与分段弹簧", () => {
  const origAnimate = HTMLElement.prototype.animate;
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    resetActiveReaderHost();
    mockMatchMedia();
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-phase41-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
  });

  afterEach(() => {
    cancelAllPanelOverlapTransitions();
    resetActiveReaderHost();
    resetReaderUndoControllerForTests();
    resetSubtitleStoreClientForTests();
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value: origAnimate
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: origMatchMedia
    });
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("顶层三标签按方向执行双层交叠转场：旧层逻辑隐藏并不可交互退场，新层使用 spring-crisp 与 flyme 瞬态模糊", () => {
    const records = installFakeWaapi();
    const { subtitleBody, overviewBody, chatBody } = mountOpenReader({ palette: "flyme", theme: "light" });

    uiRenderer.setReaderScriptTab("overview");

    expect(subtitleBody.hidden).toBe(true);
    expect(subtitleBody.classList.contains("is-active")).toBe(false);
    expect(subtitleBody.getAttribute("data-biliscript-closing")).toBe("1");
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.style.pointerEvents).toBe("none");
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");

    expect(overviewBody.hidden).toBe(false);
    expect(overviewBody.classList.contains("is-active")).toBe(true);
    expect(overviewBody.getAttribute("data-biliscript-closing")).toBeNull();
    expect(overviewBody.inert).toBe(false);

    const exitRec = records.find((r) => r.target === subtitleBody);
    const enterRec = records.find((r) => r.target === overviewBody);
    expect(exitRec).toBeDefined();
    expect(enterRec).toBeDefined();
    expect(exitRec?.options.duration).toBe(PANEL_SWITCH_EXIT_DURATION_MS);
    expect(exitRec?.keyframes[1]?.transform).toBe("translate3d(-10px, 0, 0)");
    expect(exitRec?.keyframes[0]?.filter).toBeUndefined();

    expect(enterRec?.options.easing).toBe(SPRING_LINEAR_PRESETS.crisp.easing);
    expect(enterRec?.options.duration).toBe(SPRING_LINEAR_PRESETS.crisp.durationMs);
    expect(enterRec?.keyframes[0]?.transform).toBe("translate3d(14px, 0, 0)");
    expect(enterRec?.keyframes[0]?.filter).toBe("blur(2px)");
    expect(enterRec?.keyframes[1]?.filter).toBe("blur(0px)");

    exitRec?.finish();
    expect(subtitleBody.getAttribute("data-biliscript-closing")).toBeNull();
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.style.pointerEvents).toBe("");
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");

    enterRec?.finish();
    records.length = 0;

    uiRenderer.setReaderScriptTab("chat");
    records.forEach((r) => r.finish());
    records.length = 0;

    uiRenderer.setReaderScriptTab("subtitle");
    expect(subtitleBody.inert).toBe(false);
    expect(subtitleBody.getAttribute("aria-hidden")).toBeNull();
    const chatExit = records.find((r) => r.target === chatBody);
    const subEnter = records.find((r) => r.target === subtitleBody);
    expect(chatExit?.keyframes[1]?.transform).toBe("translate3d(10px, 0, 0)");
    expect(subEnter?.keyframes[0]?.transform).toBe("translate3d(-14px, 0, 0)");
    records.forEach((r) => r.finish());
    expect(chatBody.inert).toBe(false);
    expect(chatBody.getAttribute("aria-hidden")).toBeNull();
  });

  it("连续快速切换顶层标签立即中断旧转场、清除过期退场标记，且各标签独立保留滚动位置", () => {
    const records = installFakeWaapi();
    const { subtitleBody, overviewBody, chatBody, subtitleList, overviewScroll, chatMessages } = mountOpenReader();

    subtitleList.scrollTop = 240;
    uiRenderer.setReaderScriptTab("overview");
    expect(subtitleBody.getAttribute("data-biliscript-closing")).toBe("1");

    overviewScroll.scrollTop = 150;
    uiRenderer.setReaderScriptTab("chat");
    expect(subtitleBody.getAttribute("data-biliscript-closing")).toBeNull();
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");
    expect(overviewBody.getAttribute("data-biliscript-closing")).toBe("1");
    expect(overviewBody.inert).toBe(true);
    expect(chatBody.hidden).toBe(false);

    chatMessages.scrollTop = 410;
    uiRenderer.setReaderScriptTab("overview");
    expect(overviewBody.hidden).toBe(false);
    expect(overviewBody.getAttribute("data-biliscript-closing")).toBeNull();
    expect(overviewBody.inert).toBe(false);
    expect(overviewBody.style.pointerEvents).toBe("");
    expect(overviewScroll.scrollTop).toBe(150);
    expect(chatBody.getAttribute("data-biliscript-closing")).toBe("1");

    records.forEach((r) => r.finish());

    subtitleList.scrollTop = 0;
    uiRenderer.setReaderScriptTab("subtitle");
    expect(subtitleList.scrollTop).toBe(240);

    chatMessages.scrollTop = 0;
    uiRenderer.setReaderScriptTab("chat");
    expect(chatMessages.scrollTop).toBe(410);
  });

  it("笔记草稿抽屉接入共享分段弹簧控件与预览/编辑可打断双层交叠转场，并独立保留滚动位置", async () => {
    const records = installFakeWaapi();
    const { modeGroup, messages, els } = createNoteDraftDom({ palette: "flyme", theme: "dark" });
    const target: VideoNoteDraftTarget = { site: "bilibili", bvid: "BV1p4100001", cid: "1" };
    await saveVideoNoteDraft(target, "## 标题\n\n第一段\n\n第二段");

    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => target,
      getTimestampNavDeps: () => ({
        contextUrl: "https://www.bilibili.com/video/BV1p4100001",
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: messages
      })
    });

    try {
      expect(modeGroup.getAttribute("data-segmented-control")).toBe("1");
      expect(modeGroup.querySelector(":scope > .biliscript-seg-indicator")).not.toBeNull();

      await drawer.open({ mode: "preview" });
      records.length = 0;

      els.previewEl.scrollTop = 180;
      els.editModeBtn.click();

      expect(modeGroup.getAttribute("data-mode")).toBe("edit");
      expect(modeGroup.getAttribute("data-active-index")).toBe("1");
      expect(els.previewEl.hidden).toBe(true);
      expect(els.previewEl.getAttribute("data-biliscript-closing")).toBe("1");
      expect(els.previewEl.inert).toBe(true);
      expect(els.previewEl.style.pointerEvents).toBe("none");
      expect(els.editorEl.hidden).toBe(false);

      const previewExit = records.find((r) => r.target === els.previewEl);
      const editorEnter = records.find((r) => r.target === els.editorEl);
      expect(previewExit?.keyframes[1]?.transform).toBe("translate3d(-10px, 0, 0)");
      expect(editorEnter?.keyframes[0]?.transform).toBe("translate3d(14px, 0, 0)");
      expect(editorEnter?.keyframes[0]?.filter).toBe("blur(2px)");
      expect(editorEnter?.options.easing).toBe(SPRING_LINEAR_PRESETS.crisp.easing);

      els.editorEl.scrollTop = 95;
      els.previewModeBtn.click();
      expect(els.previewEl.hidden).toBe(false);
      expect(els.previewEl.getAttribute("data-biliscript-closing")).toBeNull();
      expect(els.previewEl.inert).toBe(false);
      expect(els.previewEl.scrollTop).toBe(180);
      expect(els.editorEl.hidden).toBe(true);
      expect(els.editorEl.getAttribute("data-biliscript-closing")).toBe("1");

      records.forEach((r) => r.finish());

      els.previewModeBtn.dispatchEvent(createPointerEvent("pointerdown", { clientX: 220, pointerId: 9 }));
      modeGroup.dispatchEvent(createPointerEvent("pointermove", { clientX: 295, pointerId: 9 }));
      expect(modeGroup.getAttribute("data-seg-dragging")).toBe("1");
      modeGroup.dispatchEvent(createPointerEvent("pointerup", { clientX: 295, pointerId: 9 }));
      expect(modeGroup.getAttribute("data-mode")).toBe("edit");
      expect(els.editorEl.hidden).toBe(false);
      expect(els.editorEl.scrollTop).toBe(95);

      await drawer.close({ restoreFocus: false });
      expect(els.previewEl.getAttribute("data-biliscript-closing")).toBeNull();
      expect(els.editorEl.getAttribute("data-biliscript-closing")).toBeNull();
    } finally {
      drawer.dispose();
    }
  });

  it("editorial 色板与减少透明保留前景瞬态模糊，强制配色下瞬态模糊严格为 0；减少动效与面板缩放时瞬时落定无位移", () => {
    const records = installFakeWaapi();

    const { view, overviewBody, chatBody } = mountOpenReader({ palette: "editorial", theme: "light" });
    uiRenderer.setReaderScriptTab("overview");
    const editorialLightEnter = records.find((r) => r.target === overviewBody);
    expect(editorialLightEnter?.keyframes[0]?.filter).toBe("blur(2px)");
    expect(editorialLightEnter?.keyframes[1]?.filter).toBe("blur(0px)");
    records.forEach((r) => r.finish());
    records.length = 0;

    view.setAttribute("data-theme", "dark");
    uiRenderer.setReaderScriptTab("chat");
    const editorialDarkEnter = records.find((r) => r.target === chatBody);
    expect(editorialDarkEnter?.keyframes[0]?.filter).toBe("blur(2px)");
    records.forEach((r) => r.finish());
    records.length = 0;

    view.setAttribute("data-palette", "flyme");
    view.setAttribute("data-biliscript-reduce-transparency", "1");
    uiRenderer.setReaderScriptTab("overview");
    expect(records.find((r) => r.target === overviewBody)?.keyframes[0]?.filter).toBe("blur(2px)");
    records.forEach((r) => r.finish());
    records.length = 0;

    view.removeAttribute("data-biliscript-reduce-transparency");
    mockMatchMedia({ "(prefers-reduced-transparency: reduce)": true });
    uiRenderer.setReaderScriptTab("chat");
    expect(records.find((r) => r.target === chatBody)?.keyframes[0]?.filter).toBe("blur(2px)");
    records.forEach((r) => r.finish());
    records.length = 0;

    mockMatchMedia({ "(forced-colors: active)": true });
    uiRenderer.setReaderScriptTab("overview");
    expect(records.find((r) => r.target === overviewBody)?.keyframes[0]?.filter).toBeUndefined();
    records.forEach((r) => r.finish());
    records.length = 0;

    mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    uiRenderer.setReaderScriptTab("subtitle");
    expect(records).toHaveLength(0);
    expect(overviewBody.getAttribute("data-biliscript-closing")).toBeNull();

    mockMatchMedia();
    view.setAttribute("data-biliscript-script-resizing", "1");
    uiRenderer.setReaderScriptTab("overview");
    expect(records).toHaveLength(0);
    view.removeAttribute("data-biliscript-script-resizing");

    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    uiRenderer.setReaderScriptTab("chat");
    expect(records).toHaveLength(0);
    expect(overviewBody.getAttribute("data-biliscript-closing")).toBeNull();
  });

  it("跨文档迁移与关闭阅读器时彻底清理退场标记、动画句柄与兜底定时器", () => {
    vi.useFakeTimers();
    const records = installFakeWaapi();
    const { subtitleBody, overviewBody } = mountOpenReader();

    try {
      uiRenderer.setReaderScriptTab("overview");
      expect(subtitleBody.getAttribute("data-biliscript-closing")).toBe("1");
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      const detachedDoc = document.implementation.createHTMLDocument("Detached");
      const fakeDetachedWin = Object.create(window);
      setActiveReaderHost(detachedDoc, fakeDetachedWin);

      expect(subtitleBody.getAttribute("data-biliscript-closing")).toBeNull();
      expect(subtitleBody.inert).toBe(true);
      expect(subtitleBody.style.pointerEvents).toBe("");
      expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");
      expect(records.every((r) => r.cancel.mock.calls.length >= 1)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      resetActiveReaderHost();
      records.length = 0;

      uiRenderer.setReaderScriptTab("subtitle");
      expect(overviewBody.getAttribute("data-biliscript-closing")).toBe("1");
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      cancelAllPanelOverlapTransitions();
      expect(overviewBody.getAttribute("data-biliscript-closing")).toBeNull();
      expect(overviewBody.inert).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("scriptPanel 同步 data-active-tab、非激活字幕 Tab 始终保持 inert/aria-hidden 隔离，且无偏差时跳过 scrollTop/scrollLeft 写入", () => {
    const { view, subtitleBody, subtitleList } = mountOpenReader();
    const scriptPanel = document.getElementById(ids.readingScriptPanel)!;
    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    subtitleList.appendChild(focusBtn);
    focusBtn.focus();
    expect(document.activeElement).toBe(focusBtn);

    expect(scriptPanel.getAttribute("data-active-tab")).toBe("subtitle");
    expect(Boolean(subtitleBody.inert)).toBe(false);
    expect(subtitleBody.getAttribute("aria-hidden")).toBeNull();

    let scrollTopValue = 180;
    let scrollLeftValue = 12;
    let scrollTopWrites = 0;
    let scrollLeftWrites = 0;
    Object.defineProperty(subtitleList, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value: number) => {
        scrollTopWrites += 1;
        scrollTopValue = value;
      }
    });
    Object.defineProperty(subtitleList, "scrollLeft", {
      configurable: true,
      get: () => scrollLeftValue,
      set: (value: number) => {
        scrollLeftWrites += 1;
        scrollLeftValue = value;
      }
    });

    mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    uiRenderer.setReaderScriptTab("chat");
    expect(scriptPanel.getAttribute("data-active-tab")).toBe("chat");
    expect(subtitleBody.hidden).toBe(true);
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).not.toBe(focusBtn);

    uiRenderer.setReaderScriptTab("subtitle");
    expect(scriptPanel.getAttribute("data-active-tab")).toBe("subtitle");
    expect(subtitleBody.hidden).toBe(false);
    expect(subtitleBody.inert).toBe(false);
    expect(subtitleBody.getAttribute("aria-hidden")).toBeNull();
    expect(scrollTopWrites).toBe(0);
    expect(scrollLeftWrites).toBe(0);

    uiRenderer.setReaderScriptTab("overview");
    expect(scriptPanel.getAttribute("data-active-tab")).toBe("overview");
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");

    scrollTopValue = 180.5;
    scrollLeftValue = 12.4;
    uiRenderer.setReaderScriptTab("subtitle");
    expect(scrollTopWrites).toBe(0);
    expect(scrollLeftWrites).toBe(0);

    view.hidden = true;
    uiRenderer.setReaderScriptTab("chat");
    expect(subtitleBody.inert).toBe(true);
    expect(subtitleBody.getAttribute("aria-hidden")).toBe("true");

    scrollTopValue = 0;
    scrollLeftValue = 0;
    uiRenderer.setReaderScriptTab("subtitle");
    expect(subtitleBody.inert).toBe(false);
    expect(subtitleBody.getAttribute("aria-hidden")).toBeNull();
    expect(scrollTopWrites).toBe(1);
    expect(scrollLeftWrites).toBe(1);
    expect(scrollTopValue).toBe(180.5);
    expect(scrollLeftValue).toBe(12.4);
  });
});
