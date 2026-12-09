// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createScreenshotAnnotationExtension } from "../../extension/screenshot/annotations.js";
import { openScreenshotOverlay } from "../../extension/screenshot/overlay.js";
import { createScreenshotTextSubTool } from "../../extension/screenshot/text-tool.js";

interface RecordedCanvasCall {
  op: string;
  args: unknown[];
  strokeStyle?: string;
  fillStyle?: string;
  font?: string;
  textBaseline?: string;
  shadowColor?: string;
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

function createMockCanvasContext(): MockCanvasContextBundle {
  const calls: RecordedCanvasCall[] = [];
  let strokeStyle = "";
  let fillStyle = "";
  let font = "";
  let textBaseline = "alphabetic";
  let shadowColor = "";

  const record = (op: string, ...args: unknown[]): void => {
    calls.push({ op, args, strokeStyle, fillStyle, font, textBaseline, shadowColor });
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
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    get shadowColor() {
      return shadowColor;
    },
    set shadowColor(v: string) {
      shadowColor = v;
    },
    textAlign: "start",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    imageSmoothingEnabled: true,
    save: () => record("save"),
    restore: () => record("restore"),
    clearRect: (x: number, y: number, w: number, h: number) => record("clearRect", x, y, w, h),
    drawImage: (...args: unknown[]) => record("drawImage", ...args),
    strokeRect: (x: number, y: number, w: number, h: number) => record("strokeRect", x, y, w, h),
    fillRect: (x: number, y: number, w: number, h: number) => record("fillRect", x, y, w, h),
    fillText: (text: string, x: number, y: number) => record("fillText", text, x, y),
    measureText: (text: string) => ({ width: text.length * 14 }),
    beginPath: () => record("beginPath"),
    closePath: () => record("closePath"),
    moveTo: (x: number, y: number) => record("moveTo", x, y),
    lineTo: (x: number, y: number) => record("lineTo", x, y),
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
      record("quadraticCurveTo", cx, cy, x, y),
    ellipse: (...args: unknown[]) => record("ellipse", ...args),
    stroke: () => record("stroke"),
    fill: () => record("fill"),
    getImageData: (_sx: number, _sy: number, sw: number, sh: number) => ({
      width: sw,
      height: sh,
      data: new Uint8ClampedArray(sw * sh * 4)
    })
  };

  return {
    calls,
    ctx: mock as unknown as CanvasRenderingContext2D
  };
}

function setupViewport(width = 1280, height = 720, dpr = 1): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
}

function installCanvasMocks(): {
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
      bundle = createMockCanvasContext();
      canvasMap.set(this, bundle);
      allContexts.push(bundle);
    }
    return bundle.ctx;
  });

  const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
    cb(new Blob(["annotated-text-png"], { type: "image/png" }));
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

function dragSelection(overlay: HTMLElement, x1: number, y1: number, x2: number, y2: number): void {
  overlay.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: x1, clientY: y1, bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent("pointermove", { clientX: x2, clientY: y2, bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent("pointerup", { clientX: x2, clientY: y2, bubbles: true, cancelable: true }));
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
    new MouseEvent("pointerdown", { button: 0, clientX: first.x, clientY: first.y, bubbles: true, cancelable: true })
  );
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    if (pt) {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: pt.x, clientY: pt.y, bubbles: true, cancelable: true })
      );
    }
  }
  const last = points[points.length - 1] ?? first;
  window.dispatchEvent(new MouseEvent("pointerup", { clientX: last.x, clientY: last.y, bubbles: true, cancelable: true }));
}

function pointerClickAt(target: HTMLElement, x: number, y: number): MouseEvent {
  const down = new MouseEvent("pointerdown", {
    button: 0,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true
  });
  target.dispatchEvent(down);
  window.dispatchEvent(
    new MouseEvent("pointerup", {
      button: 0,
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true
    })
  );
  return down;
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

describe("createScreenshotTextSubTool", () => {
  it("renders T button between mosaic and color picker and toggles mutually exclusively with draw tools", async () => {
    setupViewport();
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const toolsSlot = overlay.querySelector<HTMLElement>('[data-screenshot-slot="tools"]')!;
      const extraSlot = toolsSlot.querySelector<HTMLElement>('[data-screenshot-slot="extra-tools"]')!;
      const mosaicBtn = toolsSlot.querySelector<HTMLButtonElement>('[data-tool="mosaic"]')!;
      const textBtn = extraSlot.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const rectBtn = toolsSlot.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;
      const colorWrap = toolsSlot.querySelector<HTMLElement>(".biliscript-screenshot-color-wrap")!;
      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;

      expect(extraSlot.hidden).toBe(false);
      expect(textBtn).not.toBeNull();
      expect(textBtn.getAttribute("aria-pressed")).toBe("false");

      const children = [...toolsSlot.children];
      expect(children.indexOf(mosaicBtn)).toBeLessThan(children.indexOf(extraSlot));
      expect(children.indexOf(extraSlot)).toBeLessThan(children.indexOf(colorWrap));

      textBtn.click();
      expect(textBtn.getAttribute("aria-pressed")).toBe("true");
      expect(overlay.dataset.annotationTool).toBe("text");

      rectBtn.click();
      expect(textBtn.getAttribute("aria-pressed")).toBe("false");
      expect(rectBtn.getAttribute("aria-pressed")).toBe("true");
      expect(overlay.dataset.annotationTool).toBe("rect");

      textBtn.click();
      expect(textBtn.getAttribute("aria-pressed")).toBe("true");
      expect(rectBtn.getAttribute("aria-pressed")).toBe("false");

      textBtn.click();
      expect(textBtn.getAttribute("aria-pressed")).toBe("false");
      expect(overlay.dataset.annotationActive).toBeUndefined();

      dragOnElement(selectionBox, [
        { x: 180, y: 180 },
        { x: 210, y: 200 }
      ]);
      expect(selectionBox.style.left).toBe("130px");
      expect(selectionBox.style.top).toBe("120px");

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      expect(await pending).toEqual({ kind: "cancel", reason: "user" });
    } finally {
      mocks.restore();
    }
  });

  it("opens auto-resizing inline textarea on selection click, keeps Enter as newline, and stays anchored during handle resize", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "dark",
        palette: "editorial",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const nwHandle = overlay.querySelector<HTMLElement>('[data-handle="nw"]')!;

      textBtn.click();
      pointerClickAt(selectionBox, 200, 180);

      const editor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      expect(editor).not.toBeNull();
      expect(document.activeElement).toBe(editor);
      expect(editor.dataset.color).toBe("red");

      const initialLeft = editor.style.left;
      const initialTop = editor.style.top;
      const initialWidth = Number.parseFloat(editor.style.width);
      const initialHeight = Number.parseFloat(editor.style.height);

      const enterEvent = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(enterEvent);
      expect(enterEvent.defaultPrevented).toBe(false);
      expect(document.querySelector(".biliscript-screenshot-overlay")).not.toBeNull();

      editor.value = "中文测试 Hello\n第二行内容";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      expect(Number.parseFloat(editor.style.width)).toBeGreaterThan(initialWidth);
      expect(Number.parseFloat(editor.style.height)).toBeGreaterThan(initialHeight);

      const handleMouseDown = new MouseEvent("mousedown", {
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true
      });
      nwHandle.dispatchEvent(handleMouseDown);
      expect(handleMouseDown.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(editor);
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(editor);

      dragOnElement(nwHandle, [
        { x: 100, y: 100 },
        { x: 140, y: 130 }
      ]);
      expect(selectionBox.style.left).toBe("140px");
      expect(selectionBox.style.top).toBe("130px");
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(editor);
      expect(editor.style.left).toBe(initialLeft);
      expect(editor.style.top).toBe(initialTop);

      const outsideMouseDown = new MouseEvent("mousedown", {
        button: 0,
        clientX: 20,
        clientY: 20,
        bubbles: true,
        cancelable: true
      });
      overlay.dispatchEvent(outsideMouseDown);
      expect(outsideMouseDown.defaultPrevented).toBe(false);
      pointerClickAt(overlay, 20, 20);
      editor.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();
      expect(selectionBox.style.left).toBe("140px");
      expect(selectionBox.style.top).toBe("130px");

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      await pending;
    } finally {
      mocks.restore();
    }
  });

  it("updates active textarea color in real time across all 4 colors without accidental blur-commit or mutating committed items", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 560, 420);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const colorTrigger = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-color-trigger")!;
      const yellowOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="yellow"]')!;
      const greenOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="green"]')!;
      const blueOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="blue"]')!;
      const redOption = overlay.querySelector<HTMLButtonElement>('.biliscript-screenshot-color-option[data-color="red"]')!;

      textBtn.click();
      pointerClickAt(selectionBox, 150, 150);
      const firstEditor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      firstEditor.value = "RedLabel";
      firstEditor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })
      );
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();

      pointerClickAt(selectionBox, 220, 220);
      const secondEditor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      secondEditor.value = "LiveColor";

      const triggerDown = new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true });
      colorTrigger.dispatchEvent(triggerDown);
      expect(triggerDown.defaultPrevented).toBe(true);
      secondEditor.dispatchEvent(new FocusEvent("blur", { relatedTarget: colorTrigger }));
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(secondEditor);

      colorTrigger.click();
      yellowOption.click();
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(secondEditor);
      expect(secondEditor.dataset.color).toBe("yellow");
      expect(secondEditor.style.color).toBe("");
      expect(document.activeElement).toBe(secondEditor);

      colorTrigger.click();
      greenOption.click();
      expect(secondEditor.dataset.color).toBe("green");
      expect(secondEditor.style.color).toBe("");

      colorTrigger.click();
      blueOption.click();
      expect(secondEditor.dataset.color).toBe("blue");
      expect(secondEditor.style.color).toBe("");

      colorTrigger.click();
      redOption.click();
      expect(secondEditor.dataset.color).toBe("red");
      expect(secondEditor.style.color).toBe("");

      colorTrigger.click();
      blueOption.click();
      expect(secondEditor.dataset.color).toBe("blue");
      expect(secondEditor.style.color).toBe("");
      expect(document.activeElement).toBe(secondEditor);

      const overlayCss = readFileSync(
        resolve(process.cwd(), "extension/entry/styles/screenshot-overlay.css"),
        "utf8"
      );
      for (const colorId of ["red", "yellow", "green", "blue"] as const) {
        expect(overlayCss).toContain(`.biliscript-screenshot-text-editor[data-color="${colorId}"]`);
        expect(overlayCss).toContain(`var(--biliscript-primitive-color-annotate-${colorId})`);
      }

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();
      await pending;

      const exportBundle = mocks.allContexts[mocks.allContexts.length - 1]!;
      const textCalls = exportBundle.calls.filter((c) => c.op === "fillText");
      expect(textCalls).toHaveLength(2);
      expect(textCalls[0]?.args[0]).toBe("RedLabel");
      expect(textCalls[0]?.fillStyle).toBe("#ef4444");
      expect(textCalls[1]?.args[0]).toBe("LiveColor");
      expect(textCalls[1]?.fillStyle).toBe("#3b82f6");
    } finally {
      mocks.restore();
    }
  });

  it("commits on outside click or Ctrl/Cmd+Enter, discards blank input, keeps committed text anchored on resize, and exports at high DPI", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(2560, 1440),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const previewCanvas = overlay.querySelector<HTMLCanvasElement>(".biliscript-screenshot-annotation-canvas")!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;
      const nwHandle = overlay.querySelector<HTMLElement>('[data-handle="nw"]')!;

      textBtn.click();

      pointerClickAt(selectionBox, 160, 160);
      const blankEditor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      blankEditor.value = "   \n  ";
      blankEditor.dispatchEvent(new FocusEvent("blur"));
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();
      expect(undoBtn.disabled).toBe(true);

      pointerClickAt(selectionBox, 180, 170);
      const firstEditor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      firstEditor.value = "Line1\nLine2";

      pointerClickAt(selectionBox, 280, 250);
      expect(undoBtn.disabled).toBe(false);

      const secondEditor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      expect(secondEditor).not.toBe(firstEditor);
      secondEditor.value = "SecondNote";

      pointerClickAt(overlay, 20, 20);
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();
      expect(selectionBox.style.left).toBe("100px");
      expect(selectionBox.style.top).toBe("100px");

      const previewBundle = mocks.canvasMap.get(previewCanvas)!;
      const beforeResize = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillText");
      expect(beforeResize.map((c) => c.args[0])).toEqual(["Line1", "Line2", "SecondNote"]);
      expect(beforeResize[0]?.args[1]).toBe(80);

      dragOnElement(nwHandle, [
        { x: 100, y: 100 },
        { x: 130, y: 120 }
      ]);
      const afterResize = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillText");
      expect(afterResize[0]?.args[1]).toBe(50);

      undoBtn.click();
      const afterUndo = lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillText");
      expect(afterUndo.map((c) => c.args[0])).toEqual(["Line1", "Line2"]);

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();
      const result = await pending;
      expect(result.kind).toBe("confirm");

      const exportBundle = mocks.allContexts[mocks.allContexts.length - 1]!;
      const exportTexts = exportBundle.calls.filter((c) => c.op === "fillText");
      expect(exportTexts).toHaveLength(2);
      expect(exportTexts[0]?.args[0]).toBe("Line1");
      expect(exportTexts[0]?.args[1]).toBe(100);
      expect(exportTexts[0]?.font).toContain("36px");
      expect(exportTexts[1]?.args[0]).toBe("Line2");
      expect(exportTexts[1]?.args[1]).toBe(100);
      expect(Number(exportTexts[1]?.args[2])).toBeGreaterThan(Number(exportTexts[0]?.args[2]));
    } finally {
      mocks.restore();
    }
  });

  it("cancels only active text input on first Esc, exits overlay on second Esc, and respects IME composition", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;

      textBtn.click();
      pointerClickAt(selectionBox, 180, 180);
      const editor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      editor.value = "DraftText";

      const imeEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(imeEsc);
      expect(imeEsc.defaultPrevented).toBe(false);
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(editor);

      const imeCtrlEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(imeCtrlEnter);
      expect(imeCtrlEnter.defaultPrevented).toBe(false);
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBe(editor);

      const firstEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true
      });
      editor.dispatchEvent(firstEsc);
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();
      expect(undoBtn.disabled).toBe(true);
      expect(document.querySelector(".biliscript-screenshot-overlay")).not.toBeNull();

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(await pending).toEqual({ kind: "cancel", reason: "user" });
    } finally {
      mocks.restore();
    }
  });

  it("isolates typing and Ctrl/Cmd+Z inside textarea from canvas undo and page player shortcuts, then restores canvas undo after commit", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    const pageKeyDownSpy = vi.fn();
    const pageKeyUpSpy = vi.fn();
    const pageKeyPressSpy = vi.fn();
    window.addEventListener("keydown", pageKeyDownSpy);
    window.addEventListener("keyup", pageKeyUpSpy);
    window.addEventListener("keypress", pageKeyPressSpy);
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(1280, 720),
        theme: "light",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const rectBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="rect"]')!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const undoBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-undo-btn")!;
      const previewCanvas = overlay.querySelector<HTMLCanvasElement>(".biliscript-screenshot-annotation-canvas")!;

      rectBtn.click();
      dragOnElement(selectionBox, [
        { x: 130, y: 130 },
        { x: 210, y: 200 }
      ]);
      expect(undoBtn.disabled).toBe(false);

      textBtn.click();
      pointerClickAt(selectionBox, 240, 220);
      const editor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      editor.value = "PlayerSafe";

      const spaceDown = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      const fUp = new KeyboardEvent("keyup", { key: "f", bubbles: true, cancelable: true });
      const mPress = new KeyboardEvent("keypress", { key: "m", bubbles: true, cancelable: true });
      const editorUndo = new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true
      });
      const editorSelectAll = new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true
      });

      editor.dispatchEvent(spaceDown);
      editor.dispatchEvent(fUp);
      editor.dispatchEvent(mPress);
      editor.dispatchEvent(editorUndo);
      editor.dispatchEvent(editorSelectAll);

      expect(spaceDown.defaultPrevented).toBe(false);
      expect(fUp.defaultPrevented).toBe(false);
      expect(mPress.defaultPrevented).toBe(false);
      expect(editorUndo.defaultPrevented).toBe(false);
      expect(editorSelectAll.defaultPrevented).toBe(false);
      expect(pageKeyDownSpy).not.toHaveBeenCalled();
      expect(pageKeyUpSpy).not.toHaveBeenCalled();
      expect(pageKeyPressSpy).not.toHaveBeenCalled();

      const previewBundle = mocks.canvasMap.get(previewCanvas)!;
      expect(lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "strokeRect")).toHaveLength(1);

      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true })
      );
      expect(overlay.querySelector(".biliscript-screenshot-text-editor")).toBeNull();
      expect(lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillText")).toHaveLength(1);

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })
      );
      expect(lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "fillText")).toHaveLength(0);
      expect(lastCallsAfterClear(previewBundle.calls).filter((c) => c.op === "strokeRect")).toHaveLength(1);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await pending;
    } finally {
      window.removeEventListener("keydown", pageKeyDownSpy);
      window.removeEventListener("keyup", pageKeyUpSpy);
      window.removeEventListener("keypress", pageKeyPressSpy);
      mocks.restore();
    }
  });

  it("auto-commits pending non-empty text via onBeforeConfirm when clicking confirm button directly", async () => {
    setupViewport(1280, 720, 1);
    const mocks = installCanvasMocks();
    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(2560, 1440),
        theme: "dark",
        palette: "flyme",
        extension: createScreenshotAnnotationExtension({
          subTools: [createScreenshotTextSubTool()]
        })
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      dragSelection(overlay, 100, 100, 500, 400);

      const selectionBox = overlay.querySelector<HTMLElement>(".biliscript-screenshot-selection")!;
      const textBtn = overlay.querySelector<HTMLButtonElement>('[data-tool="text"]')!;
      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;

      textBtn.click();
      pointerClickAt(selectionBox, 190, 180);
      const editor = overlay.querySelector<HTMLTextAreaElement>(".biliscript-screenshot-text-editor")!;
      editor.value = "AutoCommit\n中文导出";

      confirmBtn.click();
      const result = await pending;
      expect(result.kind).toBe("confirm");

      const exportBundle = mocks.allContexts[mocks.allContexts.length - 1]!;
      const exportTexts = exportBundle.calls.filter((c) => c.op === "fillText");
      expect(exportTexts).toHaveLength(2);
      expect(exportTexts[0]?.args[0]).toBe("AutoCommit");
      expect(exportTexts[1]?.args[0]).toBe("中文导出");
      expect(exportTexts[0]?.args[1]).toBe(180);
      expect(exportTexts[0]?.fillStyle).toBe("#ef4444");
      expect(exportTexts[0]?.shadowColor).toBe("rgba(0, 0, 0, 0.72)");
    } finally {
      mocks.restore();
    }
  });
});
