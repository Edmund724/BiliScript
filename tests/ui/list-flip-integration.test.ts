// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { clipState } from "@biliscript/reader/state/page-state";
import { getSpringLinearPreset, sampleSpringLinear } from "@biliscript/reader/ui/spring-motion";
import {
  animateFlipExit,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot,
  hasActiveFlipAnimation
} from "@biliscript/reader/ui/flip-motion";
import { resetActiveReaderHost, setActiveReaderHost } from "@biliscript/reader/shared/active-host";
import { ROW_REORDER_SPRING, wireProviderRowDrag } from "@biliscript/reader/ui/provider-row-drag";
import { createProviderRow } from "@biliscript/reader/ui/provider-row";
import { createReaderChatLists } from "../../apps/extension/src/reader/chat/lists.js";
import {
  chatSessionState,
  resetChatSessionStateForTests,
  setSavedConversations
} from "@biliscript/reader/chat/chat-state";
import {
  addSubtitleItemHighlight,
  refreshSubtitleHighlightsFromStore,
  removeSubtitleItemHighlight,
  resetSubtitleHighlightsUiForTests
} from "../../apps/extension/src/reader/subtitle/highlights-ui.js";
import { resetHighlightMemoryStoreForTests } from "../../apps/extension/src/notes/highlights-store.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat/note-draft-drawer.js";
import { saveVideoNoteDraft, type VideoNoteDraftTarget } from "../../apps/extension/src/notes/note-draft-store.js";

interface FakeAnimation {
  cancel: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
  oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
  emitFinish(): void;
  emitCancel(): void;
}

interface RecordedAnimation {
  readonly element: Element;
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  readonly anim: FakeAnimation;
}

function makeRect(left: number, top: number, width = 240, height = 44): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
    }
  };
}

function createFakeAnimation(): FakeAnimation {
  const listeners = new Map<string, Set<() => void>>();
  const fire = (type: "finish" | "cancel"): void => {
    const callbacks = listeners.get(type);
    if (callbacks) {
      const snapshot = Array.from(callbacks);
      callbacks.clear();
      for (const cb of snapshot) {
        cb();
      }
    }
  };
  const anim: FakeAnimation = {
    onfinish: null,
    oncancel: null,
    cancel: vi.fn(() => {
      fire("cancel");
    }),
    addEventListener: vi.fn((type: string, cb: () => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    }),
    emitFinish() {
      fire("finish");
    },
    emitCancel() {
      fire("cancel");
    }
  };
  return anim;
}

function installPrototypeAnimate(records: RecordedAnimation[], proto: Element = HTMLElement.prototype): () => void {
  const original = Object.getOwnPropertyDescriptor(proto, "animate");
  const spy = vi.fn(function onAnimate(
    this: Element,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions
  ) {
    const anim = createFakeAnimation();
    records.push({ element: this, keyframes, options, anim });
    return anim;
  });
  Object.defineProperty(proto, "animate", {
    configurable: true,
    writable: true,
    value: spy
  });
  return () => {
    if (original) {
      Object.defineProperty(proto, "animate", original);
    } else {
      Reflect.deleteProperty(proto, "animate");
    }
  };
}

function mockMatchMedia(overrides: Record<string, boolean> = {}, targetWin: Window = window): void {
  const fn: typeof window.matchMedia = (query: string) => ({
    matches: Boolean(overrides[query]),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  });
  targetWin.matchMedia = vi.fn(fn);
}

function makePointerEvent(type: string, y: number): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientY: y,
    pointerId: 1
  });
}

describe("Issue #164：三类高频列表 FLIP 布局补位与平滑删退", () => {
  const origMatchMedia = window.matchMedia;
  let records: RecordedAnimation[] = [];
  let restoreAnimate: () => void = () => {};

  beforeEach(() => {
    records = [];
    resetModuleState();
    resetChatSessionStateForTests();
    resetHighlightMemoryStoreForTests();
    resetSubtitleHighlightsUiForTests();
    installChromeHost();
    mockMatchMedia();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.body.innerHTML = "";
    restoreAnimate = installPrototypeAnimate(records);
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreAnimate();
    window.matchMedia = origMatchMedia;
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    resetSubtitleHighlightsUiForTests();
    resetHighlightMemoryStoreForTests();
    resetSubtitleStoreClientForTests();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  describe("1. Provider 列表（拖拽排序 + 新增/删除 FLIP 与删退）", () => {
    it("拖拽重排与连续快速拖拽使用高阻尼让位弹簧 FLIP、被拖行跟手轻抬并可干净打断在途动画", () => {
      document.body.innerHTML = '<div id="biliscript-reading-view"><div id="list"></div></div>';
      const list = document.getElementById("list")!;
      const rowIds = ["a", "b", "c"];
      const handles: Record<string, HTMLElement> = {};
      for (const id of rowIds) {
        const row = document.createElement("div");
        row.className = "search-provider-row";
        row.dataset.providerId = `search_${id}`;
        row.innerHTML = `<div class="provider-row-line"><span class="provider-row-name">${id}</span><button type="button" class="provider-row-drag-handle"></button></div>`;
        list.appendChild(row);
        handles[id] = row.querySelector<HTMLElement>(".provider-row-drag-handle")!;
      }
      const rows = Array.from(list.querySelectorAll<HTMLElement>(".search-provider-row"));
      for (const row of rows) {
        vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
          const idx = Array.from(list.querySelectorAll(".search-provider-row")).indexOf(row);
          return makeRect(0, idx * 44, 260, 44);
        });
      }

      wireProviderRowDrag(list, { onCommit: vi.fn() });
      const reorderSpring = sampleSpringLinear(ROW_REORDER_SPRING);
      vi.useFakeTimers();

      handles.a.dispatchEvent(makePointerEvent("pointerdown", 20));
      handles.a.dispatchEvent(makePointerEvent("pointermove", 70));
      vi.advanceTimersToNextFrame();

      expect(rows[0]!.style.transform).toBe("translate3d(0px, 6px, 0px) scale(1.008)");
      const firstFlip = records.find((r) => r.element === rows[1]);
      expect(firstFlip).toBeDefined();
      expect(firstFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, 44px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(firstFlip?.options).toEqual({
        duration: reorderSpring.durationMs,
        easing: reorderSpring.easing,
        fill: "none"
      });
      expect(hasActiveFlipAnimation(rows[0])).toBe(false);
      expect(hasActiveFlipAnimation(rows[1])).toBe(true);

      handles.a.dispatchEvent(makePointerEvent("pointermove", 120));
      vi.advanceTimersToNextFrame();
      expect(firstFlip?.anim.cancel).toHaveBeenCalledTimes(1);
      const cFlip = records.find((r) => r.element === rows[2]);
      expect(cFlip).toBeDefined();
      expect(cFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, 44px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);

      handles.a.dispatchEvent(makePointerEvent("pointerup", 120));
      expect(rows[0]!.style.transform).toBe("");
      const dropSettle = records.find((r) => r.element === rows[0]);
      expect(dropSettle).toBeDefined();
      expect(dropSettle?.keyframes).toEqual([
        { transform: "translate3d(0px, 12px, 0) scale(1.008)" },
        { transform: "translate3d(0px, 0px, 0) scale(1)" }
      ]);
      expect(dropSettle?.options).toEqual({
        duration: reorderSpring.durationMs,
        easing: reorderSpring.easing,
        fill: "none"
      });
    });

    it("新增与删除 Provider 行触发兄弟行 keyed FLIP、无模糊删退幽灵，并支持连续删除与清理", () => {
      document.body.innerHTML = '<div id="biliscript-reading-view"><div id="list"></div><p id="empty"></p></div>';
      const host = document.getElementById("biliscript-reading-view")!;
      const list = document.getElementById("list")!;
      const empty = document.getElementById("empty")!;

      const controller = createProviderRow({
        rowClass: "ai-provider-row",
        editClass: "provider-row-edit",
        removeClass: "provider-row-remove",
        idPrefix: "p_",
        resolvePreset: () => null,
        displayName: (item) => String(item.name || ""),
        displayModel: () => "",
        onRowEdit: () => {},
        onRowDelete: async () => ({ ok: true })
      });

      const attachRects = (): void => {
        Array.from(list.children).forEach((child, idx) => {
          vi.spyOn(child, "getBoundingClientRect").mockImplementation(() => {
            const currentIdx = Array.from(list.children).indexOf(child);
            const resolved = currentIdx >= 0 ? currentIdx : idx;
            return makeRect(12, resolved * 48, 280, 48);
          });
        });
      };

      controller.render(list, empty, [
        { id: "p1", name: "A" },
        { id: "p2", name: "B" },
        { id: "p3", name: "C" }
      ]);
      attachRects();
      expect(records).toHaveLength(0);

      const prevCount = records.length;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.classList.contains("ai-provider-row")) {
          const idx = Array.from(list.children).indexOf(this);
          if (idx >= 0) return makeRect(12, idx * 48, 280, 48);
        }
        return makeRect(0, 0, 320, 400);
      });

      controller.render(list, empty, [
        { id: "p2", name: "B" },
        { id: "p3", name: "C" }
      ]);

      const crisp = getSpringLinearPreset("crisp");
      const newRecords = records.slice(prevCount);
      const ghosts = host.querySelectorAll('[data-biliscript-flip-ghost="1"]');
      expect(ghosts).toHaveLength(1);
      expect(list.querySelectorAll(".ai-provider-row")).toHaveLength(2);
      expect(ghosts[0]?.getAttribute("data-provider-id")).toBeNull();
      expect(ghosts[0]?.getAttribute("aria-hidden")).toBe("true");

      const exitRecord = newRecords.find((r) => r.element === ghosts[0]);
      expect(exitRecord).toBeDefined();
      expect(exitRecord?.keyframes).toEqual([
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(0.96)" }
      ]);
      expect(JSON.stringify(exitRecord?.keyframes)).not.toContain("blur");

      const p2Row = list.querySelector('.ai-provider-row[data-provider-id="p2"]')!;
      const p3Row = list.querySelector('.ai-provider-row[data-provider-id="p3"]')!;
      const p2Flip = newRecords.find((r) => r.element === p2Row);
      const p3Flip = newRecords.find((r) => r.element === p3Row);
      expect(p2Flip?.keyframes).toEqual([
        { transform: "translate3d(0px, 48px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(p2Flip?.options.easing).toBe(crisp.easing);
      expect(p3Flip?.keyframes).toEqual([
        { transform: "translate3d(0px, 48px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);

      controller.render(list, empty, [
        { id: "p4", name: "D" },
        { id: "p2", name: "B" },
        { id: "p3", name: "C" }
      ]);
      const p4Row = list.querySelector('.ai-provider-row[data-provider-id="p4"]')!;
      const p4Enter = records.find((r) => r.element === p4Row);
      expect(p4Enter?.keyframes[0]).toMatchObject({ opacity: 0 });
      expect(p2Flip?.anim.cancel).toHaveBeenCalledTimes(1);

      exitRecord?.anim.emitFinish();
      expect(host.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    });

    it("reduced-motion 与面板拖拽缩放期间跳过 Provider 列表位移动画与退场幽灵", () => {
      document.body.innerHTML = '<div id="biliscript-reading-view"><div id="list"></div><p id="empty"></p></div>';
      const host = document.getElementById("biliscript-reading-view")!;
      const list = document.getElementById("list")!;
      const empty = document.getElementById("empty")!;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.classList.contains("ai-provider-row")) {
          const idx = Array.from(list.children).indexOf(this);
          if (idx >= 0) return makeRect(0, idx * 48, 280, 48);
        }
        return makeRect(0, 0, 320, 400);
      });

      const controller = createProviderRow({
        rowClass: "ai-provider-row",
        editClass: "provider-row-edit",
        removeClass: "provider-row-remove",
        idPrefix: "p_",
        resolvePreset: () => null,
        displayName: (item) => String(item.name || ""),
        displayModel: () => "",
        onRowEdit: () => {},
        onRowDelete: async () => ({ ok: true })
      });

      controller.render(list, empty, [
        { id: "p1", name: "A" },
        { id: "p2", name: "B" }
      ]);

      mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      controller.render(list, empty, [{ id: "p2", name: "B" }]);
      expect(records).toHaveLength(0);
      expect(host.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);

      mockMatchMedia({});
      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      controller.render(list, empty, [
        { id: "p1", name: "A" },
        { id: "p2", name: "B" }
      ]);
      expect(records).toHaveLength(0);
      expect(host.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    });
  });

  describe("2. 对话历史列表（平滑删除退出、兄弟上移 FLIP、连删打断与视图清理）", () => {
    function conv(id: string) {
      return {
        id: mustConversationId(id),
        kind: "chat" as const,
        title: `会话 ${id}`,
        contextKey: "",
        contextTitle: "",
        contextUrl: "",
        isVideoContext: true,
        createdAt: 0,
        updatedAt: 0,
        contextRef: null,
        messages: []
      };
    }

    it("连续删除历史会话播放退场缩放淡出并触发兄弟项 FLIP 补位，resetLiveHistoryDetail 同步清理幽灵", async () => {
      document.body.innerHTML =
        '<div id="biliscript-reading-view"><div class="biliscript-reading-chat"><section class="chat-history-popover"><div id="history-list" class="chat-history-list"></div><button id="clear-btn"></button></section></div></div>';
      const popover = document.querySelector<HTMLElement>(".chat-history-popover")!;
      const historyList = document.getElementById("history-list")!;
      const clearBtn = document.getElementById("clear-btn") as HTMLButtonElement;

      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.classList.contains("chat-history-item")) {
          const idx = Array.from(historyList.querySelectorAll(".chat-history-item")).indexOf(this);
          if (idx >= 0) return makeRect(0, idx * 56, 300, 56);
        }
        return makeRect(0, 0, 320, 400);
      });

      setSavedConversations([conv("c1"), conv("c2"), conv("c3")]);
      const lists = createReaderChatLists({
        historyList,
        historyClearBtn: clearBtn,
        applyById: vi.fn(),
        deleteById: vi.fn(async (id) => {
          setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
          return { id, undo: vi.fn(async () => {}) };
        }),
        isTurnActive: () => false,
        confirmDeleteCurrent: async () => true,
        startNewConversation: async () => true,
        hideHistoryPopover: vi.fn()
      });

      lists.renderHistoryList();
      expect(records).toHaveLength(0);

      historyList.querySelector<HTMLElement>('.chat-history-remove[data-id="c1"]')!.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(historyList.querySelectorAll(".chat-history-item")).toHaveLength(2);
      const firstGhosts = popover.querySelectorAll('[data-biliscript-flip-ghost="1"]');
      expect(firstGhosts).toHaveLength(1);
      const c2AfterFirst = historyList.querySelector<HTMLElement>('.chat-history-item[data-id="c2"]')!;
      const c3AfterFirst = historyList.querySelector<HTMLElement>('.chat-history-item[data-id="c3"]')!;
      const c2Flip = records.find((r) => r.element === c2AfterFirst);
      const c3Flip = records.find((r) => r.element === c3AfterFirst);
      expect(c2Flip?.keyframes).toEqual([
        { transform: "translate3d(0px, 56px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(c3Flip?.keyframes).toEqual([
        { transform: "translate3d(0px, 56px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);

      historyList.querySelector<HTMLElement>('.chat-history-remove[data-id="c2"]')!.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(historyList.querySelectorAll(".chat-history-item")).toHaveLength(1);
      expect(c3Flip?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(popover.querySelectorAll('[data-biliscript-flip-ghost="1"]').length).toBeGreaterThanOrEqual(1);

      lists.resetLiveHistoryDetail();
      expect(popover.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    });
  });

  describe("3. 字幕高亮与笔记草稿列表（FLIP 补位、删退幽灵与跨文档清理）", () => {
    it("增删字幕高亮徽标同步触发退场幽灵与后续字幕行 FLIP 补位，且不破坏同步 DOM 状态", async () => {
      document.body.innerHTML = `
        <div id="biliscript-reading-view">
          <div class="biliscript-reading-subtitle-wrap">
            <div id="${ids.readingSubtitleList}" class="biliscript-reading-subtitle">
              <div class="biliscript-reading-item" data-index="0"><span class="biliscript-reading-text">第一句</span></div>
              <div class="biliscript-reading-item" data-index="1"><span class="biliscript-reading-text">第二句</span></div>
              <div class="biliscript-reading-item" data-index="2"><span class="biliscript-reading-text">第三句</span></div>
            </div>
          </div>
        </div>
      `;
      const wrap = document.querySelector<HTMLElement>(".biliscript-reading-subtitle-wrap")!;
      const listEl = document.getElementById(ids.readingSubtitleList)!;
      const item0 = listEl.querySelector<HTMLElement>('[data-index="0"]')!;
      const item1 = listEl.querySelector<HTMLElement>('[data-index="1"]')!;
      const item2 = listEl.querySelector<HTMLElement>('[data-index="2"]')!;

      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.classList.contains("biliscript-reading-note-badge")) {
          return makeRect(180, 28, 44, 22);
        }
        if (this.classList.contains("biliscript-reading-item")) {
          const all = Array.from(listEl.querySelectorAll<HTMLElement>(".biliscript-reading-item"));
          let top = 0;
          for (const el of all) {
            const h = el.querySelector(".biliscript-reading-note-badge") ? 64 : 40;
            if (el === this) return makeRect(0, top, 300, h);
            top += h;
          }
        }
        return makeRect(0, 0, 320, 400);
      });

      clipState.setBvid("BV1flip00001");
      await refreshSubtitleHighlightsFromStore();

      const addPromise = addSubtitleItemHighlight({
        text: "第一句",
        from: 10,
        source: "subtitle",
        subtitleIndex: 0
      });

      expect(item0.querySelector(".biliscript-reading-note-badge")).not.toBeNull();
      const item1AddFlip = records.find((r) => r.element === item1);
      const item2AddFlip = records.find((r) => r.element === item2);
      expect(item1AddFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, -24px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(item2AddFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, -24px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      await addPromise;

      const beforeRemove = records.length;
      const removePromise = removeSubtitleItemHighlight(0);

      expect(item0.querySelector(".biliscript-reading-note-badge")).toBeNull();
      const ghosts = wrap.querySelectorAll('[data-biliscript-flip-ghost="1"]');
      expect(ghosts).toHaveLength(1);
      const removeRecords = records.slice(beforeRemove);
      const item1RemoveFlip = removeRecords.find((r) => r.element === item1);
      expect(item1RemoveFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, 24px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      await removePromise;

      resetSubtitleHighlightsUiForTests();
      expect(wrap.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    });

    it("笔记草稿预览列表增删条目标记 FLIP 补位与退场幽灵，并在关闭抽屉时清理无残留", async () => {
      const fakeIdb = createFakeIdbEnvironment();
      const store = createSubtitleIdbStore({
        indexedDB: fakeIdb.factory,
        dbName: `biliscript-flip-drawer-${Math.random().toString(36).slice(2)}`
      });
      configureSubtitleCacheStoreForTests(store);

      document.body.innerHTML = `
        <div id="biliscript-reading-view">
          <div class="biliscript-reading-chat">
            <button id="trig" type="button"><span id="badge"></span></button>
            <section id="drawer" class="chat-note-draft-drawer" hidden>
              <button id="back" type="button"></button>
              <span id="count"></span>
              <button id="prev-btn" type="button"></button>
              <button id="edit-btn" type="button"></button>
              <div class="chat-note-draft-body">
                <div id="preview" class="chat-note-draft-preview markdown-body"></div>
                <textarea id="editor" class="chat-note-draft-editor" hidden></textarea>
              </div>
              <button id="clear" type="button"></button>
              <button id="copy" type="button"></button>
              <button id="export" type="button"></button>
            </section>
          </div>
        </div>
      `;

      const target: VideoNoteDraftTarget = {
        site: "bilibili",
        bvid: "BV1draftflip",
        cid: "1",
        url: "https://www.bilibili.com/video/BV1draftflip"
      };
      await saveVideoNoteDraft(target, "- 第一条笔记\n- 第二条笔记\n- 第三条笔记");

      const body = document.querySelector<HTMLElement>(".chat-note-draft-body")!;
      const preview = document.getElementById("preview")!;

      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.tagName === "LI" && preview.contains(this)) {
          const all = Array.from(preview.querySelectorAll<HTMLElement>("li"));
          const idx = all.indexOf(this);
          if (idx >= 0) return makeRect(8, idx * 32, 260, 32);
        }
        return makeRect(0, 0, 320, 400);
      });

      const drawer = createChatNoteDraftDrawer({
        els: {
          triggerBtn: document.getElementById("trig") as HTMLButtonElement,
          triggerBadge: document.getElementById("badge")!,
          drawer: document.getElementById("drawer")!,
          backBtn: document.getElementById("back") as HTMLButtonElement,
          countEl: document.getElementById("count")!,
          previewModeBtn: document.getElementById("prev-btn") as HTMLButtonElement,
          editModeBtn: document.getElementById("edit-btn") as HTMLButtonElement,
          previewEl: preview,
          editorEl: document.getElementById("editor") as HTMLTextAreaElement,
          clearBtn: document.getElementById("clear") as HTMLButtonElement,
          copyBtn: document.getElementById("copy") as HTMLButtonElement,
          exportBtn: document.getElementById("export") as HTMLButtonElement
        },
        getDraftTarget: () => target,
        getTimestampNavDeps: () => ({
          contextUrl: String(target.url),
          isContextValid: () => true,
          notice: vi.fn(),
          seek: vi.fn(),
          getSubtitlePreview: () => null,
          tooltipContainer: preview
        })
      });

      await drawer.open({ mode: "preview" });
      expect(preview.querySelectorAll("li")).toHaveLength(3);
      const afterOpenCount = records.length;

      await saveVideoNoteDraft(target, "- 第一条笔记\n- 第三条笔记");

      const updateRecords = records.slice(afterOpenCount);
      const ghosts = body.querySelectorAll('[data-biliscript-flip-ghost="1"]');
      expect(ghosts).toHaveLength(1);
      const remainingItems = preview.querySelectorAll("li");
      expect(remainingItems).toHaveLength(2);
      const thirdItemFlip = updateRecords.find((r) => r.element === remainingItems[1]);
      expect(thirdItemFlip?.keyframes).toEqual([
        { transform: "translate3d(0px, 32px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);

      await drawer.close({ restoreFocus: false });
      expect(body.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
      drawer.dispose();
    });

    it("独立文档（detached window）中 keyed FLIP 与退场幽灵跨文档安全且可同步清理", () => {
      const detachedDoc = document.implementation.createHTMLDocument("Detached List");
      const mockWin = {
        closed: false,
        matchMedia: vi.fn(() => ({ matches: false })),
        getComputedStyle: vi.fn(() => ({ position: "relative" }))
      };
      Object.defineProperty(detachedDoc, "defaultView", {
        configurable: true,
        value: mockWin
      });

      const wrapper = detachedDoc.createElement("div");
      const list = detachedDoc.createElement("div");
      const a = detachedDoc.createElement("div");
      const b = detachedDoc.createElement("div");
      a.textContent = "A";
      b.textContent = "B";
      list.append(a, b);
      wrapper.appendChild(list);
      detachedDoc.body.appendChild(wrapper);

      vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 300, 300));
      vi.spyOn(a, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 260, 40));
      vi.spyOn(b, "getBoundingClientRect").mockReturnValue(makeRect(0, 40, 260, 40));

      const snapshot = captureKeyedFlipSnapshot([
        ["a", a],
        ["b", b]
      ]);
      const exitAnim = animateFlipExit(a, {
        host: wrapper,
        scope: list,
        guardTarget: list,
        rect: snapshot.getRect("a")
      });
      expect(exitAnim).not.toBeNull();
      expect(wrapper.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);

      const bNext = detachedDoc.createElement("div");
      vi.spyOn(bNext, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 260, 40));
      list.innerHTML = "";
      list.appendChild(bNext);
      const played = snapshot.play([["b", bNext]], { spring: "crisp", axis: "y" });
      expect(played).toHaveLength(1);

      cancelFlipExitGhosts(list);
      expect(wrapper.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    });

    it("退场幽灵设置 inert、剥离链接 href 并将交互元素置为 tabindex=-1，防止隐藏幽灵获焦", () => {
      document.body.innerHTML = '<div id="host" style="position:relative"></div>';
      const host = document.getElementById("host")!;
      const item = document.createElement("div");
      item.setAttribute("tabindex", "0");
      item.innerHTML =
        '<a href="https://example.com" class="lnk">链接</a><button type="button">删除</button><span role="button">操作</span><div contenteditable="true">编辑</div>';
      host.appendChild(item);

      vi.spyOn(host, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 300, 300));
      vi.spyOn(item, "getBoundingClientRect").mockReturnValue(makeRect(0, 20, 260, 44));

      const anim = animateFlipExit(item, { host, scope: host, guardTarget: host });
      expect(anim).not.toBeNull();
      const ghost = host.querySelector<HTMLElement>('[data-biliscript-flip-ghost="1"]')!;
      expect(ghost).not.toBeNull();
      expect(ghost.hasAttribute("inert")).toBe(true);
      expect(ghost.getAttribute("tabindex")).toBe("-1");

      const ghostLink = ghost.querySelector("a")!;
      expect(ghostLink.hasAttribute("href")).toBe(false);
      expect(ghostLink.getAttribute("tabindex")).toBe("-1");

      const ghostBtn = ghost.querySelector("button")!;
      expect(ghostBtn.hasAttribute("disabled")).toBe(true);
      expect(ghostBtn.getAttribute("tabindex")).toBe("-1");

      const ghostSpan = ghost.querySelector("span")!;
      expect(ghostSpan.getAttribute("role")).toBeNull();
      expect(ghostSpan.getAttribute("tabindex")).toBe("-1");

      const ghostEditable = ghost.querySelector("div")!;
      expect(ghostEditable.hasAttribute("contenteditable")).toBe(false);
      expect(ghostEditable.getAttribute("tabindex")).toBe("-1");

      cancelFlipExitGhosts(host);
    });

    it("onActiveHostChange 宿主持久切换时自动清理三类列表在途退场幽灵与 FLIP 动画", async () => {
      const fakeIdb = createFakeIdbEnvironment();
      const store = createSubtitleIdbStore({
        indexedDB: fakeIdb.factory,
        dbName: `biliscript-flip-host-change-${Math.random().toString(36).slice(2)}`
      });
      configureSubtitleCacheStoreForTests(store);

      document.body.innerHTML = `
        <div id="biliscript-reading-view">
          <div class="biliscript-reading-subtitle-wrap">
            <div id="${ids.readingSubtitleList}" class="biliscript-reading-subtitle">
              <div class="biliscript-reading-item" data-index="0"><span class="biliscript-reading-text">第一句</span></div>
              <div class="biliscript-reading-item" data-index="1"><span class="biliscript-reading-text">第二句</span></div>
            </div>
          </div>
          <div class="biliscript-reading-chat">
            <section class="chat-history-popover">
              <div id="history-list" class="chat-history-list"></div>
              <button id="clear-btn" type="button"></button>
            </section>
            <button id="trig" type="button"><span id="badge"></span></button>
            <section id="drawer" class="chat-note-draft-drawer" hidden>
              <button id="back" type="button"></button>
              <span id="count"></span>
              <button id="prev-btn" type="button"></button>
              <button id="edit-btn" type="button"></button>
              <div class="chat-note-draft-body">
                <div id="preview" class="chat-note-draft-preview markdown-body"></div>
                <textarea id="editor" class="chat-note-draft-editor" hidden></textarea>
              </div>
              <button id="clear" type="button"></button>
              <button id="copy" type="button"></button>
              <button id="export" type="button"></button>
            </section>
          </div>
        </div>
      `;

      const subWrap = document.querySelector<HTMLElement>(".biliscript-reading-subtitle-wrap")!;
      const subList = document.getElementById(ids.readingSubtitleList)!;
      const subItem1 = subList.querySelector<HTMLElement>('[data-index="1"]')!;
      const popover = document.querySelector<HTMLElement>(".chat-history-popover")!;
      const historyList = document.getElementById("history-list")!;
      const draftBody = document.querySelector<HTMLElement>(".chat-note-draft-body")!;
      const preview = document.getElementById("preview")!;

      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function onRect(this: HTMLElement) {
        if (this.classList.contains("biliscript-reading-note-badge")) {
          return makeRect(180, 28, 44, 22);
        }
        if (this.classList.contains("biliscript-reading-item")) {
          const all = Array.from(subList.querySelectorAll<HTMLElement>(".biliscript-reading-item"));
          let top = 0;
          for (const el of all) {
            const h = el.querySelector(".biliscript-reading-note-badge") ? 64 : 40;
            if (el === this) return makeRect(0, top, 300, h);
            top += h;
          }
        }
        if (this.classList.contains("chat-history-item")) {
          const idx = Array.from(historyList.querySelectorAll(".chat-history-item")).indexOf(this);
          if (idx >= 0) return makeRect(0, idx * 56, 300, 56);
        }
        if (this.tagName === "LI" && preview.contains(this)) {
          const idx = Array.from(preview.querySelectorAll<HTMLElement>("li")).indexOf(this);
          if (idx >= 0) return makeRect(8, idx * 32, 260, 32);
        }
        return makeRect(0, 0, 320, 400);
      });

      clipState.setBvid("BV1host00001");
      await refreshSubtitleHighlightsFromStore();
      await addSubtitleItemHighlight({ text: "第一句", from: 1, source: "subtitle", subtitleIndex: 0 });
      const removeSubPromise = removeSubtitleItemHighlight(0);
      expect(subWrap.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);
      expect(hasActiveFlipAnimation(subItem1)).toBe(true);
      await removeSubPromise;

      setSavedConversations([
        {
          id: mustConversationId("hc1"),
          kind: "chat" as const,
          title: "会话 1",
          contextKey: "",
          contextTitle: "",
          contextUrl: "",
          isVideoContext: true,
          createdAt: 0,
          updatedAt: 0,
          contextRef: null,
          messages: []
        },
        {
          id: mustConversationId("hc2"),
          kind: "chat" as const,
          title: "会话 2",
          contextKey: "",
          contextTitle: "",
          contextUrl: "",
          isVideoContext: true,
          createdAt: 0,
          updatedAt: 0,
          contextRef: null,
          messages: []
        }
      ]);
      const lists = createReaderChatLists({
        historyList,
        historyClearBtn: document.getElementById("clear-btn") as HTMLButtonElement,
        applyById: vi.fn(),
        deleteById: vi.fn(async (id) => {
          setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
          return { id, undo: vi.fn(async () => {}) };
        }),
        isTurnActive: () => false,
        confirmDeleteCurrent: async () => true,
        startNewConversation: async () => true,
        hideHistoryPopover: vi.fn()
      });
      lists.renderHistoryList();
      historyList.querySelector<HTMLElement>('.chat-history-remove[data-id="hc1"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      const hc2Item = historyList.querySelector<HTMLElement>('.chat-history-item[data-id="hc2"]')!;
      expect(popover.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);
      expect(hasActiveFlipAnimation(hc2Item)).toBe(true);

      const target: VideoNoteDraftTarget = {
        site: "bilibili",
        bvid: "BV1host00001",
        cid: "1",
        url: "https://www.bilibili.com/video/BV1host00001"
      };
      await saveVideoNoteDraft(target, "- 条目 A\n- 条目 B");
      const drawer = createChatNoteDraftDrawer({
        els: {
          triggerBtn: document.getElementById("trig") as HTMLButtonElement,
          triggerBadge: document.getElementById("badge")!,
          drawer: document.getElementById("drawer")!,
          backBtn: document.getElementById("back") as HTMLButtonElement,
          countEl: document.getElementById("count")!,
          previewModeBtn: document.getElementById("prev-btn") as HTMLButtonElement,
          editModeBtn: document.getElementById("edit-btn") as HTMLButtonElement,
          previewEl: preview,
          editorEl: document.getElementById("editor") as HTMLTextAreaElement,
          clearBtn: document.getElementById("clear") as HTMLButtonElement,
          copyBtn: document.getElementById("copy") as HTMLButtonElement,
          exportBtn: document.getElementById("export") as HTMLButtonElement
        },
        getDraftTarget: () => target,
        getTimestampNavDeps: () => ({
          contextUrl: String(target.url),
          isContextValid: () => true,
          notice: vi.fn(),
          seek: vi.fn(),
          getSubtitlePreview: () => null,
          tooltipContainer: preview
        })
      });
      await drawer.open({ mode: "preview" });
      await saveVideoNoteDraft(target, "- 条目 B");
      const remainingDraftItem = preview.querySelector("li")!;
      expect(draftBody.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);
      expect(hasActiveFlipAnimation(remainingDraftItem)).toBe(true);

      const nextDoc = document.implementation.createHTMLDocument("New Host");
      const nextWin = { closed: false } as unknown as Window;
      setActiveReaderHost(nextDoc, nextWin);

      expect(subWrap.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
      expect(hasActiveFlipAnimation(subItem1)).toBe(false);
      expect(popover.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
      expect(hasActiveFlipAnimation(hc2Item)).toBe(false);
      expect(draftBody.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
      expect(hasActiveFlipAnimation(remainingDraftItem)).toBe(false);

      resetActiveReaderHost();
      lists.dispose();
      drawer.dispose();
    });
  });
});
