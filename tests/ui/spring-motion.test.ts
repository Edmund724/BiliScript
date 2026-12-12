// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canUseTransientBlur,
  createSpringDriver,
  getSpringLinearPreset,
  isForcedColors,
  isPanelResizing,
  prefersReducedMotion,
  prefersReducedTransparency,
  resolveMotionPalette,
  sampleSpringLinear,
  SPRING_LINEAR_PRESETS,
  SPRING_PRESETS,
  springFromResponse,
  stepSpringAnalytical
} from "../../apps/extension/src/ui/spring-motion.js";

function mockMatchMedia(overrides: Record<string, boolean> = {}): void {
  window.matchMedia = vi.fn((query: string) => ({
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

function createFakeRaf(targetWin: Window = window) {
  let now = 1000;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  const rafSpy = vi.spyOn(targetWin, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(targetWin, "cancelAnimationFrame").mockImplementation((id: number) => {
    callbacks.delete(id);
  });
  const perfSpy = vi.spyOn(targetWin.performance, "now").mockImplementation(() => now);

  const step = (dtMs = 16) => {
    now += dtMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
  };

  const drain = (maxFrames = 120, dtMs = 16): number => {
    let executed = 0;
    while (callbacks.size > 0 && executed < maxFrames) {
      step(dtMs);
      executed += 1;
    }
    return executed;
  };

  return {
    step,
    drain,
    pendingCount: () => callbacks.size,
    restore: () => {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
      perfSpy.mockRestore();
    }
  };
}

describe("双轨物理弹簧引擎与运动降级辅助（spring-motion）", () => {
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    mockMatchMedia();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    document.documentElement.removeAttribute("data-palette");
    document.body.innerHTML = "";
  });

  afterEach(() => {
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    document.documentElement.removeAttribute("data-palette");
    document.body.innerHTML = "";
  });

  describe("1. 解析弹簧步进与合成器 linear() 离散采样", () => {
    it("临界阻尼预设 crisp/gentle 严格单调无过冲，bouncy 存在克制微过冲并最终收敛", () => {
      const crispSample = SPRING_LINEAR_PRESETS.crisp;
      const gentleSample = SPRING_LINEAR_PRESETS.gentle;
      const bouncySample = SPRING_LINEAR_PRESETS.bouncy;

      expect(crispSample.points[0]).toBe(0);
      expect(crispSample.points[crispSample.points.length - 1]).toBe(1);
      expect(crispSample.points.every((p) => p <= 1)).toBe(true);
      for (let i = 1; i < crispSample.points.length; i += 1) {
        expect(crispSample.points[i]).toBeGreaterThanOrEqual(crispSample.points[i - 1]!);
      }

      expect(gentleSample.points.every((p) => p <= 1)).toBe(true);
      expect(gentleSample.durationMs).toBeGreaterThan(crispSample.durationMs);

      const bouncyPeak = Math.max(...bouncySample.points);
      expect(bouncyPeak).toBeGreaterThan(1.01);
      expect(bouncyPeak).toBeLessThan(1.1);
      expect(bouncySample.points[bouncySample.points.length - 1]).toBe(1);
    });

    it("tokens-primitive.css 中的 linear() 弹簧令牌与引擎采样值严格对齐", () => {
      const primitiveCss = readFileSync(
        join(process.cwd(), "apps/extension/src/entry/styles/tokens-primitive.css"),
        "utf8"
      );

      for (const preset of ["crisp", "gentle", "bouncy"] as const) {
        const sample = getSpringLinearPreset(preset);
        expect(primitiveCss).toContain(
          `--biliscript-primitive-ease-spring-${preset}: ${sample.easing};`
        );
        expect(primitiveCss).toContain(
          `--biliscript-primitive-duration-spring-${preset}: ${sample.durationMs}ms;`
        );
      }
    });

    it("支持过阻尼配置、springFromResponse 构造与 dt <= 0 边界保护", () => {
      const unchanged = stepSpringAnalytical(-100, 20, "crisp", 0);
      expect(unchanged).toEqual({ displacement: -100, velocity: 20 });

      const overdamped = stepSpringAnalytical(-100, 0, { stiffness: 200, damping: 40, mass: 1 }, 0.1);
      expect(overdamped.displacement).toBeGreaterThan(-100);
      expect(overdamped.displacement).toBeLessThan(0);
      expect(overdamped.velocity).toBeGreaterThan(0);

      const fromResp = springFromResponse(0.25, 0.85, 1);
      const customSample = sampleSpringLinear(fromResp, { samples: 12 });
      expect(customSample.easing.startsWith("linear(0,")).toBe(true);
      expect(customSample.easing.endsWith(", 1)")).toBe(true);
      expect(customSample.points).toHaveLength(13);
    });
  });

  describe("2. 实时可打断 rAF 弹簧驱动器（createSpringDriver）", () => {
    it("运行中修改目标值时继承当前速度实现平滑折返并在收敛后自动停帧", () => {
      const raf = createFakeRaf();
      const updates: Array<{ value: number; velocity: number }> = [];
      const onComplete = vi.fn();

      const driver = createSpringDriver({
        initial: 0,
        spring: SPRING_PRESETS.crisp,
        positionEpsilon: 0.4,
        velocityEpsilon: 5,
        onUpdate: (value, velocity) => {
          updates.push({ value, velocity });
        },
        onComplete
      });

      try {
        driver.setTarget(200);
        expect(driver.isRunning()).toBe(true);

        raf.step(16);
        raf.step(16);
        const midVelocity = driver.getVelocity();
        const midValue = driver.getValue();
        expect(midVelocity).toBeGreaterThan(100);
        expect(midValue).toBeGreaterThan(20);

        driver.setTarget(0);
        expect(driver.getVelocity()).toBe(midVelocity);

        raf.step(16);
        const afterReverseValue = driver.getValue();
        expect(afterReverseValue).toBeGreaterThan(midValue);
        expect(driver.getVelocity()).toBeLessThan(midVelocity);

        const remainingFrames = raf.drain(120, 16);
        expect(remainingFrames).toBeGreaterThan(2);
        expect(remainingFrames).toBeLessThan(60);
        expect(driver.isRunning()).toBe(false);
        expect(raf.pendingCount()).toBe(0);
        expect(driver.getValue()).toBe(0);
        expect(driver.getVelocity()).toBe(0);
        expect(onComplete).toHaveBeenCalledWith(0);
        expect(updates.length).toBeGreaterThan(4);
      } finally {
        driver.destroy();
        raf.restore();
      }
    });

    it("prefers-reduced-motion 开启时直接瞬时到位且不残留动画循环", () => {
      mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      const raf = createFakeRaf();
      const onUpdate = vi.fn();
      const onComplete = vi.fn();

      const driver = createSpringDriver({
        initial: 10,
        onUpdate,
        onComplete
      });

      try {
        driver.setTarget(180);
        expect(driver.isRunning()).toBe(false);
        expect(raf.pendingCount()).toBe(0);
        expect(driver.getValue()).toBe(180);
        expect(onUpdate).toHaveBeenCalledWith(180, 0);
        expect(onComplete).toHaveBeenCalledWith(180);
      } finally {
        driver.destroy();
        raf.restore();
      }
    });

    it("支持显式跨文档窗口调度与 destroy 完整清理", () => {
      const fakeCallbacks = new Map<number, FrameRequestCallback>();
      let fakeNow = 500;
      let nextId = 1;
      const cancelSpy = vi.fn((id: number) => {
        fakeCallbacks.delete(id);
      });
      const childWin = {
        closed: false,
        performance: { now: () => fakeNow },
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          const id = nextId++;
          fakeCallbacks.set(id, cb);
          return id;
        }),
        cancelAnimationFrame: cancelSpy,
        matchMedia: vi.fn(() => ({ matches: false }))
      } as unknown as Window;

      const onUpdate = vi.fn();
      const driver = createSpringDriver({
        initial: 0,
        window: childWin,
        onUpdate
      });

      driver.setTarget(100);
      expect(childWin.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
      expect(childWin.requestAnimationFrame).toHaveBeenCalledTimes(1);
      expect(driver.isRunning()).toBe(true);

      fakeNow += 16;
      const firstCb = Array.from(fakeCallbacks.values())[0];
      fakeCallbacks.clear();
      firstCb?.(fakeNow);
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(driver.isRunning()).toBe(true);

      driver.destroy();
      expect(driver.isRunning()).toBe(false);
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      driver.setTarget(200);
      expect(driver.isRunning()).toBe(false);
    });

    it("仅传显式 window 时遵循目标子窗口的 prefers-reduced-motion", () => {
      const childWin = {
        closed: false,
        performance: { now: () => 0 },
        requestAnimationFrame: vi.fn(() => 1),
        cancelAnimationFrame: vi.fn(),
        matchMedia: vi.fn((query: string) => ({
          matches: query === "(prefers-reduced-motion: reduce)"
        }))
      } as unknown as Window;

      const onUpdate = vi.fn();
      const onComplete = vi.fn();
      const driver = createSpringDriver({
        initial: 0,
        window: childWin,
        onUpdate,
        onComplete
      });

      driver.setTarget(80);
      expect(childWin.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
      expect(childWin.requestAnimationFrame).not.toHaveBeenCalled();
      expect(driver.getValue()).toBe(80);
      expect(driver.isRunning()).toBe(false);
      expect(onUpdate).toHaveBeenCalledWith(80, 0);
      expect(onComplete).toHaveBeenCalledWith(80);
      driver.destroy();
    });

    it("运行中子窗口关闭或元素迁移后取消旧 rAF 并在新窗口继续调度", () => {
      const detachedDoc = document.implementation.createHTMLDocument("detached-spring");
      const childCallbacks = new Map<number, FrameRequestCallback>();
      let childNow = 100;
      let childNextId = 1;
      const childCancel = vi.fn((id: number) => {
        childCallbacks.delete(id);
      });
      const childWin = {
        document: detachedDoc,
        closed: false,
        performance: { now: () => childNow },
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          const id = childNextId++;
          childCallbacks.set(id, cb);
          return id;
        }),
        cancelAnimationFrame: childCancel,
        matchMedia: vi.fn(() => ({ matches: false }))
      } as unknown as Window & { closed: boolean };
      Object.defineProperty(detachedDoc, "defaultView", {
        value: childWin,
        configurable: true
      });

      const el = detachedDoc.createElement("div");
      detachedDoc.body.appendChild(el);
      const raf = createFakeRaf(window);
      const onUpdate = vi.fn();
      const onComplete = vi.fn();
      const driver = createSpringDriver({
        initial: 0,
        element: el,
        onUpdate,
        onComplete
      });

      try {
        driver.setTarget(100);
        expect(childWin.requestAnimationFrame).toHaveBeenCalledTimes(1);
        expect(driver.isRunning()).toBe(true);

        childWin.closed = true;
        expect(driver.isRunning()).toBe(false);

        document.body.appendChild(el);
        driver.setTarget(20);
        expect(childCancel).toHaveBeenCalledTimes(1);
        expect(driver.isRunning()).toBe(true);
        expect(raf.pendingCount()).toBe(1);

        raf.drain(120, 16);
        expect(driver.getValue()).toBe(20);
        expect(driver.isRunning()).toBe(false);
        expect(onComplete).toHaveBeenCalledWith(20);
      } finally {
        driver.destroy();
        raf.restore();
      }
    });
  });

  describe("3. 公共运动降级与状态辅助函数", () => {
    it("准确识别 editorial 色板、系统/扩展降低透明度、减少动态、高对比度与面板调宽态", () => {
      document.body.innerHTML = `
        <div id="biliscript-reading-view" data-palette="flyme">
          <div class="inner-target"></div>
        </div>
      `;
      const root = document.getElementById("biliscript-reading-view")!;
      const inner = root.querySelector<HTMLElement>(".inner-target")!;

      expect(resolveMotionPalette(inner)).toBe("flyme");
      expect(prefersReducedMotion(inner)).toBe(false);
      expect(prefersReducedTransparency(inner)).toBe(false);
      expect(isForcedColors(inner)).toBe(false);
      expect(isPanelResizing(inner)).toBe(false);
      expect(canUseTransientBlur(inner)).toBe(true);

      root.setAttribute("data-palette", "editorial");
      expect(resolveMotionPalette(inner)).toBe("editorial");
      expect(canUseTransientBlur(inner)).toBe(true);

      root.setAttribute("data-palette", "flyme");
      expect(canUseTransientBlur(inner)).toBe(true);

      root.setAttribute("data-biliscript-reduce-transparency", "1");
      expect(prefersReducedTransparency(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(true);

      root.removeAttribute("data-biliscript-reduce-transparency");
      mockMatchMedia({ "(prefers-reduced-transparency: reduce)": true });
      expect(prefersReducedTransparency(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(true);

      mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      expect(prefersReducedMotion(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(false);

      mockMatchMedia({ "(forced-colors: active)": true });
      expect(isForcedColors(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(false);

      mockMatchMedia();
      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      expect(isPanelResizing(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(false);

      document.documentElement.removeAttribute("data-biliscript-panel-resizing");
      root.setAttribute("data-biliscript-script-resizing", "1");
      expect(isPanelResizing(inner)).toBe(true);
      expect(canUseTransientBlur(inner)).toBe(false);

      root.removeAttribute("data-biliscript-script-resizing");
      expect(canUseTransientBlur(inner)).toBe(true);
    });
  });
});
