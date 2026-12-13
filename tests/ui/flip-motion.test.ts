// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  animateFlip,
  cancelFlipAnimation,
  cancelFlipAnimations,
  captureFlipSnapshot,
  FLIP_MIN_DELTA_PX,
  hasActiveFlipAnimation
} from "../../packages/reader/src/ui/flip-motion.js";
import { getSpringLinearPreset, sampleSpringLinear } from "../../packages/reader/src/ui/spring-motion.js";

interface FakeAnimationRecord {
  readonly element: Element;
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  readonly anim: FakeAnimation;
}

interface FakeAnimation {
  cancel: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
  oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
  emitFinish(): void;
  emitCancel(): void;
}

function makeRect(left: number, top: number, width = 120, height = 40): DOMRect {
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
  } as DOMRect;
}

function createFakeAnimation(options?: { deferCancelEvent?: boolean; onCancel?: () => void }): FakeAnimation {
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
    const handler = type === "finish" ? anim.onfinish : anim.oncancel;
    if (typeof handler === "function") {
      handler({} as AnimationPlaybackEvent);
    }
  };

  const anim: FakeAnimation = {
    onfinish: null,
    oncancel: null,
    cancel: vi.fn(() => {
      options?.onCancel?.();
      if (!options?.deferCancelEvent) {
        fire("cancel");
      }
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

function attachFakeAnimate(
  el: Element,
  records: FakeAnimationRecord[],
  factoryOptions?: { deferCancelEvent?: boolean; onCancel?: () => void }
): ReturnType<typeof vi.fn> {
  const spy = vi.fn((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const anim = createFakeAnimation(factoryOptions);
    records.push({ element: el, keyframes, options, anim });
    return anim as unknown as Animation;
  });
  Object.defineProperty(el, "animate", {
    configurable: true,
    writable: true,
    value: spy
  });
  return spy;
}

function mockMatchMedia(overrides: Record<string, boolean> = {}, targetWin: Window = window): void {
  targetWin.matchMedia = vi.fn((query: string) => ({
    matches: Boolean(overrides[query]),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  })) as unknown as typeof window.matchMedia;
}

describe("跨文档安全 FLIP 布局位移动画原语（flip-motion）", () => {
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    mockMatchMedia();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.body.innerHTML = "";
  });

  afterEach(() => {
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.body.innerHTML = "";
  });

  describe("1. DOM 重排/插入/移除与微位移过滤", () => {
    it("留存兄弟元素收到临界阻尼 linear() 与对应时长的 WAAPI transform 动画，新增/移除元素不误播", () => {
      const list = document.createElement("ul");
      const itemA = document.createElement("li");
      const itemB = document.createElement("li");
      const itemC = document.createElement("li");
      list.append(itemA, itemB, itemC);
      document.body.appendChild(list);

      const positions = new WeakMap<Element, { left: number; top: number }>([
        [itemA, { left: 10, top: 0 }],
        [itemB, { left: 10, top: 50 }],
        [itemC, { left: 10, top: 100 }]
      ]);
      const records: FakeAnimationRecord[] = [];
      for (const el of [itemA, itemB, itemC]) {
        vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => {
          const pos = positions.get(el) ?? { left: 0, top: 0 };
          return makeRect(pos.left, pos.top);
        });
        attachFakeAnimate(el, records);
      }

      const itemNew = document.createElement("li");
      attachFakeAnimate(itemNew, records);

      const ret = animateFlip(list.children, () => {
        itemB.remove();
        list.prepend(itemNew);
        positions.set(itemA, { left: 10, top: 50 });
        positions.set(itemC, { left: 10, top: 150 });
        return "reordered";
      });

      const crisp = getSpringLinearPreset("crisp");
      expect(ret).toBe("reordered");
      expect(records).toHaveLength(2);
      expect(records[0]?.element).toBe(itemA);
      expect(records[0]?.keyframes).toEqual([
        { transform: "translate3d(0px, -50px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(records[0]?.options).toEqual({
        duration: crisp.durationMs,
        easing: crisp.easing,
        fill: "none"
      });
      expect(records[1]?.element).toBe(itemC);
      expect(records[1]?.keyframes).toEqual([
        { transform: "translate3d(0px, -50px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(itemA.style.cssText).toBe("");
      expect(itemC.style.cssText).toBe("");
      expect(hasActiveFlipAnimation(itemA)).toBe(true);
      expect(hasActiveFlipAnimation(itemB)).toBe(false);
      expect(hasActiveFlipAnimation(itemNew)).toBe(false);

      records[0]?.anim.emitFinish();
      expect(hasActiveFlipAnimation(itemA)).toBe(false);
    });

    it("位移为 0 或小于 FLIP_MIN_DELTA_PX 时跳过动画，达到阈值时正常播放", () => {
      const zeroEl = document.createElement("div");
      const tinyEl = document.createElement("div");
      const edgeEl = document.createElement("div");
      document.body.append(zeroEl, tinyEl, edgeEl);

      let zeroTop = 20;
      let tinyTop = 60;
      let edgeTop = 100;
      vi.spyOn(zeroEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, zeroTop));
      vi.spyOn(tinyEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, tinyTop));
      vi.spyOn(edgeEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, edgeTop));

      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(zeroEl, records);
      attachFakeAnimate(tinyEl, records);
      attachFakeAnimate(edgeEl, records);

      const snapshot = captureFlipSnapshot([zeroEl, tinyEl, edgeEl]);
      zeroTop = 20;
      tinyTop = 60 + FLIP_MIN_DELTA_PX - 0.1;
      edgeTop = 100 + FLIP_MIN_DELTA_PX;
      const started = snapshot.play();

      expect(started).toHaveLength(1);
      expect(records).toHaveLength(1);
      expect(records[0]?.element).toBe(edgeEl);
      expect(records[0]?.keyframes[0]).toEqual({ transform: "translate3d(0px, -0.5px, 0)" });
    });

    it("支持 spring 预设/自定义弹簧参数、durationMs 覆写与单轴 axis 过滤", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);

      let pos = { left: 10, top: 20 };
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(pos.left, pos.top));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records);

      animateFlip(
        [el],
        () => {
          pos = { left: 50, top: 100 };
        },
        { spring: "gentle", axis: "y" }
      );

      const gentle = getSpringLinearPreset("gentle");
      expect(records[0]?.keyframes).toEqual([
        { transform: "translate3d(0px, -80px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(records[0]?.options).toEqual({
        duration: gentle.durationMs,
        easing: gentle.easing,
        fill: "none"
      });

      const customSpring = { stiffness: 700, damping: 50, mass: 1 };
      const customSample = sampleSpringLinear(customSpring);
      animateFlip(
        [el],
        () => {
          pos = { left: 20, top: 140 };
        },
        { spring: customSpring, durationMs: 260, axis: "x" }
      );

      expect(records[1]?.keyframes).toEqual([
        { transform: "translate3d(30px, 0px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);
      expect(records[1]?.options).toEqual({
        duration: 260,
        easing: customSample.easing,
        fill: "none"
      });
    });

    it("元素缺少 animate 方法时静默跳过且不遗留内联样式", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);
      Object.defineProperty(el, "animate", {
        configurable: true,
        writable: true,
        value: undefined
      });

      let top = 0;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(0, top));

      const snapshot = captureFlipSnapshot([el]);
      top = 120;
      const started = snapshot.play();

      expect(started).toEqual([]);
      expect(el.style.cssText).toBe("");
      expect(hasActiveFlipAnimation(el)).toBe(false);
    });
  });

  describe("2. 连续快速打断与防旧回调误清", () => {
    it("在途动画未结束时再次变更布局：先采集当前视觉位置、取消旧动画后再测新目标，且旧回调不误删新句柄", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);

      let layoutTop = 0;
      let activeOffsetY = 0;

      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() =>
        makeRect(0, layoutTop + activeOffsetY)
      );

      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records, {
        deferCancelEvent: true,
        onCancel: () => {
          activeOffsetY = 0;
        }
      });

      const snap1 = captureFlipSnapshot([el]);
      layoutTop = 100;
      snap1.play();

      expect(records).toHaveLength(1);
      expect(records[0]?.keyframes[0]).toEqual({ transform: "translate3d(0px, -100px, 0)" });

      activeOffsetY = -40;
      const snap2 = captureFlipSnapshot([el]);
      layoutTop = 180;
      snap2.play();

      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(2);
      expect(records[1]?.keyframes).toEqual([
        { transform: "translate3d(0px, -120px, 0)" },
        { transform: "translate3d(0px, 0px, 0)" }
      ]);

      records[0]?.anim.emitCancel();
      records[0]?.anim.emitFinish();
      expect(hasActiveFlipAnimation(el)).toBe(true);

      cancelFlipAnimation(el);
      expect(records[1]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(hasActiveFlipAnimation(el)).toBe(false);
    });

    it("同一快照重复调用 play() 幂等不重复创建动画", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);

      let top = 0;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(0, top));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records);

      const snapshot = captureFlipSnapshot([el]);
      top = 80;
      expect(snapshot.play()).toHaveLength(1);
      top = 160;
      expect(snapshot.play()).toEqual([]);
      expect(records).toHaveLength(1);
    });
  });

  describe("3. 规范边界自动让位（减少动态与面板调宽态）", () => {
    it("prefers-reduced-motion: reduce 下取消已有在途动画、跳过新播放且零内联样式残留", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);

      let top = 0;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(0, top));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records);

      animateFlip([el], () => {
        top = 80;
      });
      expect(records).toHaveLength(1);
      expect(hasActiveFlipAnimation(el)).toBe(true);

      mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      animateFlip([el], () => {
        top = 160;
      });

      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(1);
      expect(hasActiveFlipAnimation(el)).toBe(false);
      expect(el.style.cssText).toBe("");
    });

    it("data-biliscript-panel-resizing=1 调宽态下自动取消在途动画并跳过播放", () => {
      const el = document.createElement("div");
      document.body.appendChild(el);

      let top = 0;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(0, top));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records);

      animateFlip([el], () => {
        top = 60;
      });
      expect(records).toHaveLength(1);

      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      animateFlip([el], () => {
        top = 140;
      });

      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(1);
      expect(hasActiveFlipAnimation(el)).toBe(false);
      expect(el.style.cssText).toBe("");
    });

    it("在 capture 与 play 之间进入 data-biliscript-script-resizing=1 时取消在途动画并跳过播放", () => {
      const root = document.createElement("div");
      root.id = "biliscript-reading-view";
      const el = document.createElement("div");
      root.appendChild(el);
      document.body.appendChild(root);

      let top = 0;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => makeRect(0, top));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(el, records);

      animateFlip([el], () => {
        top = 60;
      });
      expect(records).toHaveLength(1);

      const snapshot = captureFlipSnapshot([el]);
      root.setAttribute("data-biliscript-script-resizing", "1");
      top = 120;
      const started = snapshot.play();

      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(started).toEqual([]);
      expect(records).toHaveLength(1);
      expect(hasActiveFlipAnimation(el)).toBe(false);
      expect(el.style.cssText).toBe("");
    });
  });

  describe("4. 跨文档安全、断连保护与显式清理", () => {
    it("独立 HTMLDocument 下快照/播放/文档隔离状态与卸载清理正常", () => {
      const detachedDoc = document.implementation.createHTMLDocument("detached-realm");
      const childEl = detachedDoc.createElement("div");
      detachedDoc.body.appendChild(childEl);

      const mainEl = document.createElement("div");
      document.body.appendChild(mainEl);

      let childTop = 0;
      let mainTop = 0;
      vi.spyOn(childEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, childTop));
      vi.spyOn(mainEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, mainTop));

      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(childEl, records);
      attachFakeAnimate(mainEl, records);

      animateFlip([childEl], () => {
        childTop = 90;
      });
      expect(records).toHaveLength(1);
      expect(records[0]?.element).toBe(childEl);
      expect(hasActiveFlipAnimation(childEl)).toBe(true);

      cancelFlipAnimations(detachedDoc.body.children);
      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(hasActiveFlipAnimation(childEl)).toBe(false);

      detachedDoc.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      animateFlip([childEl, mainEl], () => {
        childTop = 180;
        mainTop = 75;
      });

      expect(records).toHaveLength(2);
      expect(records[1]?.element).toBe(mainEl);
      expect(hasActiveFlipAnimation(childEl)).toBe(false);
      expect(hasActiveFlipAnimation(mainEl)).toBe(true);
    });

    it("节点在 capture 与 play 之间跨文档搬移或断开连接时不报错且清理在途动画", () => {
      const detachedDoc = document.implementation.createHTMLDocument("detached-move");
      const movingEl = detachedDoc.createElement("div");
      const removingEl = detachedDoc.createElement("div");
      detachedDoc.body.append(movingEl, removingEl);

      let movingTop = 0;
      let removingTop = 40;
      vi.spyOn(movingEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, movingTop));
      vi.spyOn(removingEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, removingTop));

      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(movingEl, records);
      attachFakeAnimate(removingEl, records);

      animateFlip([movingEl, removingEl], () => {
        movingTop = 60;
        removingTop = 100;
      });
      expect(records).toHaveLength(2);

      const snapshot = captureFlipSnapshot([movingEl, removingEl]);
      document.adoptNode(movingEl);
      document.body.appendChild(movingEl);
      removingEl.remove();
      movingTop = 200;
      removingTop = 240;

      const started = snapshot.play();
      expect(started).toEqual([]);
      expect(records).toHaveLength(2);
      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(records[1]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(hasActiveFlipAnimation(movingEl)).toBe(false);
      expect(hasActiveFlipAnimation(removingEl)).toBe(false);
    });

    it("所属窗口已关闭或显式调用 snapshot.cancel() 时安全取消且不报错", () => {
      const closedDoc = document.implementation.createHTMLDocument("closed-doc");
      Object.defineProperty(closedDoc, "defaultView", {
        configurable: true,
        value: { closed: true }
      });
      const closedEl = closedDoc.createElement("div");
      closedDoc.body.appendChild(closedEl);
      vi.spyOn(closedEl, "getBoundingClientRect").mockReturnValue(makeRect(0, 100));
      const records: FakeAnimationRecord[] = [];
      attachFakeAnimate(closedEl, records);

      const closedSnap = captureFlipSnapshot([closedEl]);
      expect(closedSnap.size).toBe(0);
      expect(closedSnap.play()).toEqual([]);
      expect(records).toHaveLength(0);

      const liveEl = document.createElement("div");
      document.body.appendChild(liveEl);
      let liveTop = 0;
      vi.spyOn(liveEl, "getBoundingClientRect").mockImplementation(() => makeRect(0, liveTop));
      attachFakeAnimate(liveEl, records);

      const liveSnap = captureFlipSnapshot([liveEl]);
      liveTop = 90;
      liveSnap.play();
      expect(hasActiveFlipAnimation(liveEl)).toBe(true);

      liveSnap.cancel();
      expect(records[0]?.anim.cancel).toHaveBeenCalledTimes(1);
      expect(hasActiveFlipAnimation(liveEl)).toBe(false);
    });
  });
});
