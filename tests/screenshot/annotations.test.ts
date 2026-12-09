// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createScreenshotAnnotationExtension } from "../../extension/screenshot/annotations.js";
import type { ScreenshotAnnotationSubTool } from "../../extension/screenshot/annotation-types.js";
import { openScreenshotOverlay } from "../../extension/screenshot/overlay.js";

interface RecordedCanvasCall {
  op: string;
  args: unknown[];
  strokeStyle?: string;
  fillStyle?: string;
  lineWidth?: number;
}

interface MockCanvasContextBundle {
  calls: RecordedCanvasCall[];
  ctx: CanvasRenderingContext2D;
}

function createFakeImage(width = 2560, height = 1440): HTMLImageElement {
  const img = document.createElement("img");
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
  return img;
}

function createMockCanvasContext(
  imageDataPixel?: (col: number, row: number) => [number, number, number, number]
): MockCanvasContextBundle {
  const calls: RecordedCanvasCall[] = [];
  let strokeStyle = "";
  let fillStyle = "";
  let lineWidth = 1;

  const record = (op: string, ...args: unknown[]): void => {
    calls.push({ op, args, strokeStyle, fillStyle, lineWidth });
  };

  const mock = {
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    lineCap: "butt",
    lineJoin: "miter",
    imageSmoothingEnabled: true,
    save: () => record("save"),
    restore: () => record("restore"),
    clearRect: (x: number, y: number, w: number, h: number) => record("clearRect", x, y, w, h),
    drawImage: (...args: unknown[]) => record("drawImage", ...args),
    strokeRect: (x: number, y: number, w: number, h: number) => record("strokeRect", x, y, w, h),
    fillRect: (x: number, y: number, w: number, h: number) => record("fillRect", x, y, w, h),
    beginPath: () => record("beginPath"),
    closePath: () => record("closePath"),
    moveTo: (x: number, y: number) => record("moveTo", x, y),
    lineTo: (x: number, y: number) => record("lineTo", x, y),
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
      record("quadraticCurveTo", cx, cy, x, y),
    ellipse: (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number
    ) => record("ellipse", cx, cy, rx, ry, rot, start, end),
    stroke: () => record("stroke"),
    fill: () => record("fill"),
    getImageData: (_sx: number, _sy: number, sw: number, sh: number) => {
      const data = new Uint8ClampedArray(sw * sh * 4);
      for (let row = 0; row < sh; row += 1) {
        for (let col = 0; col < sw; col += 1) {
          const offset = (row * sw + col) * 4;
          const [r, g, b, a] = imageDataPixel
            ? imageDataPixel(col, row)
            : [(col * 7) % 256, (row * 11) % 256, 200, 255];
          data[offset] = r;
          data[offset + 1] = g;
          data[offset + 2] = b;
          data[offset + 3] = a;
        }
      }
      return { width: sw, height: sh, data };
    }
  };

  return {
    calls,
    ctx: mock as unknown as CanvasRenderingContext2D
  };
}

function dragSelection(overlay: HTMLElement, x1: number, y1: number, x2: number, y2: number): void {
  overlay.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: x1, clientY: y1, bubbles: true }));
  window.dispatchEvent(new MouseEvent("pointermove", { clientX: x2, clientY: y2, bubbles: true }));
  window.dispatchEvent(new MouseEvent("pointerup", { clientX: x2, clientY: y2, bubbles: true }));
}

function dragOnElement(
  target: HTMLElement,
  points: ReadonlyArray<{ x: number; y: number }>
): void {
  const first = points[0];
  if (!first) {
    return;
  }
  target.dispatchEvent(
    new MouseEvent("pointerdown", { button: 0, clientX: first.x, clientY: first.y, bubbles: true })
  );
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    if (pt) {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: pt.x, clientY: pt.y, bubbles: true })
      );
    }
  }
  const last = points[points.length - 1] ?? first;
  window.dispatchEvent(new MouseEvent("pointerup", { clientX: last.x, clientY: last.y, bubbles: true }));
}

function setupViewport(width = 1280, height = 720, dpr = 1): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
}

function installCanvasMocks(
  imageDataPixel?: (col: number, row: number) => [number, number, number, number]
): {
  canvasMap: WeakMap<HTMLCanvasElement, MockCanvasContextBundle>;
  allContexts: MockCanvasContextBundle[];
  restore: () => void;
} {
  const canvasMap = new WeakMap<HTMLCanvasElement, MockCanvasContextBundle>();
  const allContexts: MockCanvasContextBundle[] = [];

  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    let bundle = canvasMap.get(this);
    if (!bundle) {
      bundle = createMockCanvasContext(imageDataPixel);
      canvasMap.set(this, bundle);
      allContexts.push(bundle);
    }
    return bundle.ctx;
  });

  const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
    cb(new Blob(["annotated-png"], { type: "image/png" }));
  });

  return {
    canvasMap,
    allContexts,
    restore: () => {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  };
}

function lastCallsAfterClear(calls: readonly RecordedCanvasCall[]): RecordedCanvasCall[] {
  let lastClearIndex = -1;
  for (let i = 0; i < calls.length; i += 1) {
    if (calls[i]?.op === "clearRect") {
      lastClearIndex = i;
    }
  }
  return calls.slice(lastClearIndex + 1);
}

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.style.overflow = "";
  document.body.style.overflow = "";
});

describe("createScreenshotAnnotationExtension", () => {
  it("renders annotation tools in exact order with extra-tools slot, default red color, and disabled undo", async () => {
    setupViewport();
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const toolsSlot = overlay.querySelector<HTMLElement>('[data-screenshot-slot="tools"]')!;
      const toolBtns = [...toolsSlot.querySelectorAll<HTMLButtonElement>(".biliscript-screenshot-tool-btn")];
      expect(toolBtns.map((b) => b.dataset.tool)).toEqual(["rect", "ellipse", "arrow", "pen", "mosaic"]);

      const extraSlot = toolsSlot.querySelector<HTMLElement>('[data-screenshot-slot="extra-tools"]')!;
      expect(extraSlot.hidden).toBe(true);

      const mosaicBtn = toolsSlot.querySelector<HTMLButtonElement>('[data-tool="mosaic"]')!;
      const colorWrap = toolsSlot.querySelector<HTMLElement>(".biliscript-screenshot-color-wrap")!;
      const undoBtn = toolsSlot.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;

      const children = [...toolsSlot.children];
      expect(children.indexOf(mosaicBtn)).toBeLessThan(children.indexOf(extraSlot));
      expect(children.indexOf(extraSlot)).toBeLessThan(children.indexOf(colorWrap));
      expect(children.indexOf(colorWrap)).toBeLessThan(children.indexOf(undoBtn));

      const colorDot = colorWrap.querySelector<HTMLElement>(".biliscript-screenshot-color-dot")!;
      expect(colorDot.dataset.color).toBe("red");
      expect(undoBtn.disabled).toBe(true);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      expect(await pending).toEqual({ kind: "cancel", reason: "user" });
    } finally {
      mocks.restore();
    }
  });

  it("toggles tool activation, blocks selection drag and double-click confirm while active, and restores them on deselect", async () => {
    setupViewport();
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const rectBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;

      rectBtn.click();
      expect(rectBtn.getAttribute("aria-pressed")).toBe("true");
      expect(overlay.dataset.annotationActive).toBe("1");

      dragOnElement(selectionBox, [
        { x: 150, y: 150 },
        { x: 220, y: 210 }
      ]);
      expect(selectionBox.style.left).toBe("100px");
      expect(selectionBox.style.top).toBe("100px");

      selectionBox.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      expect(document.querySelector(".biliscript-screenshot-overlay")).not.toBeNull();

      rectBtn.click();
      expect(rectBtn.getAttribute("aria-pressed")).toBe("false");
      expect(overlay.dataset.annotationActive).toBeUndefined();

      dragOnElement(selectionBox, [
        { x: 150, y: 150 },
        { x: 180, y: 170 }
      ]);
      expect(selectionBox.style.left).toBe("130px");
      expect(selectionBox.style.top).toBe("120px");

      selectionBox.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      const result = await pending;
      expect(result.kind).toBe("confirm");
    } finally {
      mocks.restore();
    }
  });

  it("keeps annotations anchored to base-image coordinates across handle resize and exports at high DPI", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(2560, 1440),
        theme: "dark",
        palette: "editorial",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const previewCanvas = overlay.querySelector<HTMLCanvasElement>(".biliscript-screenshot-annotation-canvas")!;
      const rectBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;
      const nwHandle = overlay.querySelector<HTMLElement>('[data-handle="nw"]')!;

      rectBtn.click();
      dragOnElement(selectionBox, [
        { x: 120, y: 140 },
        { x: 200, y: 210 }
      ]);

      const previewBundle = mocks.canvasMap.get(previewCanvas)!;
      const beforeResize = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "strokeRect");
      expect(beforeResize).toHaveLength(1);
      expect(beforeResize[0]?.args).toEqual([20, 40, 80, 70]);

      dragOnElement(nwHandle, [
        { x: 100, y: 100 },
        { x: 120, y: 130 }
      ]);
      expect(selectionBox.style.left).toBe("120px");
      expect(selectionBox.style.top).toBe("130px");

      const afterResize = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "strokeRect");
      expect(afterResize).toHaveLength(1);
      expect(afterResize[0]?.args).toEqual([0, 10, 80, 70]);
      expect(afterResize[0]?.strokeStyle).toBe("#ef4444");

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();
      const result = await pending;
      expect(result.kind).toBe("confirm");

      const exportBundle = mocks.allContexts[mocks.allContexts.length - 1]!;
      const exportRects = exportBundle.calls.filter((c) => c.op === "strokeRect");
      expect(exportRects).toHaveLength(1);
      expect(exportRects[0]?.args).toEqual([0, 20, 160, 140]);
      expect(exportRects[0]?.lineWidth).toBe(6);
      expect(exportRects[0]?.strokeStyle).toBe("#ef4444");
    } finally {
      mocks.restore();
    }
  });

  it("supports ellipse, arrow, pen, ignores micro clicks, and applies color changes only to subsequent items", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;
      const ellipseBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="ellipse"]')!;
      const arrowBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="arrow"]')!;
      const penBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="pen"]')!;
      const colorTrigger = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-color-trigger")!;
      const blueOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="blue"]')!;
      const greenOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="green"]')!;

      ellipseBtn.click();
      dragOnElement(selectionBox, [
        { x: 150, y: 150 },
        { x: 151, y: 151 }
      ]);
      expect(undoBtn.disabled).toBe(true);

      dragOnElement(selectionBox, [
        { x: 150, y: 150 },
        { x: 250, y: 210 }
      ]);
      expect(undoBtn.disabled).toBe(false);

      colorTrigger.click();
      blueOption.click();
      expect(overlay.querySelector<HTMLElement>(".biliscript-screenshot-color-dot")?.dataset.color).toBe("blue");

      arrowBtn.click();
      dragOnElement(selectionBox, [
        { x: 200, y: 200 },
        { x: 201, y: 201 }
      ]);
      dragOnElement(selectionBox, [
        { x: 200, y: 200 },
        { x: 320, y: 260 }
      ]);

      colorTrigger.click();
      greenOption.click();

      penBtn.click();
      dragOnElement(selectionBox, [{ x: 240, y: 240 }]);
      dragOnElement(selectionBox, [
        { x: 240, y: 240 },
        { x: 260, y: 250 },
        { x: 290, y: 270 }
      ]);

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();
      await pending;

      const exportBundle = mocks.allContexts[mocks.allContexts.length - 1]!;
      const ellipses = exportBundle.calls.filter((c) => c.op === "ellipse");
      const arrowFills = exportBundle.calls.filter((c) => c.op === "fill");
      const penCurves = exportBundle.calls.filter((c) => c.op === "quadraticCurveTo");

      expect(ellipses).toHaveLength(1);
      expect(ellipses[0]?.strokeStyle).toBe("#ef4444");
      expect(arrowFills).toHaveLength(1);
      expect(arrowFills[0]?.fillStyle).toBe("#3b82f6");
      expect(penCurves).toHaveLength(1);
      expect(penCurves[0]?.strokeStyle).toBe("#22c55e");
    } finally {
      mocks.restore();
    }
  });

  it("samples mosaic blocks from base image pixels regardless of active color and undoes an entire stroke in one step", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks((col, row) => [10 + col, 20 + row, 180, 255]);
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const colorTrigger = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-color-trigger")!;
      const yellowOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="yellow"]')!;
      const mosaicBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="mosaic"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;
      const previewCanvas = overlay.querySelector<HTMLCanvasElement>(".biliscript-screenshot-annotation-canvas")!;

      colorTrigger.click();
      yellowOption.click();
      mosaicBtn.click();

      dragOnElement(selectionBox, [
        { x: 140, y: 140 },
        { x: 180, y: 150 }
      ]);

      const previewBundle = mocks.canvasMap.get(previewCanvas)!;
      const filledBlocks = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillRect");
      expect(filledBlocks.length).toBeGreaterThan(2);
      expect(filledBlocks.every((c) => c.fillStyle?.startsWith("rgb("))).toBe(true);
      expect(filledBlocks.some((c) => c.fillStyle === "#eab308")).toBe(false);

      undoBtn.click();
      expect(undoBtn.disabled).toBe(true);
      const afterUndo = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillRect");
      expect(afterUndo).toHaveLength(0);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      await pending;
    } finally {
      mocks.restore();
    }
  });

  it("supports single-step undo via Ctrl/Cmd+Z without affecting selection, ignores Ctrl+Shift+Z, and flips color popover above near bottom", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension()
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const rectBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;
      const seHandle = overlay.querySelector<HTMLElement>('[data-handle="se"]')!;
      const colorTrigger = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-color-trigger")!;
      const colorPopover = overlay.querySelector<HTMLElement>(".biliscript-screenshot-color-popover")!;

      vi.spyOn(colorTrigger, "getBoundingClientRect").mockReturnValue({
        top: 680,
        bottom: 714,
        left: 1180,
        right: 1222,
        width: 42,
        height: 34,
        x: 1180,
        y: 680,
        toJSON: () => ({})
      });

      colorTrigger.click();
      expect(colorPopover.hidden).toBe(false);
      expect(colorPopover.dataset.placement).toBe("above");

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      expect(colorPopover.hidden).toBe(true);
      expect(document.querySelector(".biliscript-screenshot-overlay")).not.toBeNull();

      rectBtn.click();
      dragOnElement(selectionBox, [
        { x: 130, y: 130 },
        { x: 200, y: 190 }
      ]);
      dragOnElement(selectionBox, [
        { x: 220, y: 200 },
        { x: 300, y: 260 }
      ]);
      dragOnElement(seHandle, [
        { x: 400, y: 350 },
        { x: 460, y: 390 }
      ]);
      expect(selectionBox.style.width).toBe("360px");

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true, cancelable: true, bubbles: true })
      );
      expect(undoBtn.disabled).toBe(false);

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true, bubbles: true })
      );
      expect(undoBtn.disabled).toBe(false);
      expect(selectionBox.style.width).toBe("360px");

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", metaKey: true, cancelable: true, bubbles: true })
      );
      expect(undoBtn.disabled).toBe(true);
      expect(selectionBox.style.width).toBe("360px");

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      await pending;
    } finally {
      mocks.restore();
    }
  });

  it("mounts sub-tools into extra-tools slot and shares active tool, color, undo stack, and export pipeline", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    const observedColors: string[] = [];
    const observedTools: Array<string | null> = [];
    const customRenderSpy = vi.fn();

    let commitCustom: (() => void) | null = null;
    const fakeTextTool: ScreenshotAnnotationSubTool = {
      id: "text",
      mount: (host) => {
        const btn = host.doc.createElement("button");
        btn.type = "button";
        btn.dataset.tool = "text";
        btn.addEventListener("click", () => {
          host.setActiveToolId(host.getActiveToolId() === "text" ? null : "text");
        });
        host.extraToolsSlot.appendChild(btn);
        commitCustom = () => {
          host.pushAnnotation({
            kind: "custom",
            render: customRenderSpy
          });
        };
      },
      onActiveToolChange: (id) => observedTools.push(id),
      onColorChange: (color) => observedColors.push(color)
    };

    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({ subTools: [fakeTextTool] })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 400, 350);

      const extraSlot = overlay.querySelector<HTMLElement>('[data-screenshot-slot="extra-tools"]')!;
      const textBtn = extraSlot.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const rectBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;
      const colorTrigger = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-color-trigger")!;
      const blueOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="blue"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;

      expect(extraSlot.hidden).toBe(false);
      textBtn.click();
      expect(overlay.dataset.annotationTool).toBe("text");

      rectBtn.click();
      expect(observedTools).toEqual(["text", "rect"]);

      colorTrigger.click();
      blueOption.click();
      expect(observedColors).toEqual(["blue"]);

      commitCustom!();
      expect(undoBtn.disabled).toBe(false);

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();
      await pending;

      expect(customRenderSpy).toHaveBeenCalled();
    } finally {
      mocks.restore();
    }
  });
});
