// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMAGE_STREAMING_REJECT_MESSAGE } from "../../extension/chat/chat-input-images.js";
import { isReaderShellIntact } from "../../extension/reader/shell-intact.js";
import { ids } from "../../extension/shared/dom-ids.js";
import {
  SCREENSHOT_HIDDEN_ATTR,
  SCREENSHOT_MAX_IMAGES_REJECT_MESSAGE,
  createScreenshotCaptureSession
} from "../../extension/screenshot/capture-session.js";
import { openScreenshotOverlay } from "../../extension/screenshot/overlay.js";

function createReadingShell(doc: Document): HTMLElement {
  doc.documentElement.setAttribute("data-biliscript-reader-mode", "1");
  doc.body.setAttribute("data-biliscript-reader-mode", "1");
  const shell = doc.createElement("div");
  shell.id = ids.readingView;
  shell.className = "open";
  doc.body.appendChild(shell);
  return shell;
}

function createFakeVideo(initialPaused: boolean): {
  video: HTMLVideoElement;
  pauseSpy: ReturnType<typeof vi.fn>;
  playSpy: ReturnType<typeof vi.fn>;
} {
  let paused = initialPaused;
  const video = document.createElement("video");
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => paused
  });
  const pauseSpy = vi.fn(() => {
    paused = true;
  });
  const playSpy = vi.fn(() => {
    paused = false;
    return Promise.resolve();
  });
  Object.defineProperty(video, "pause", { configurable: true, value: pauseSpy });
  Object.defineProperty(video, "play", { configurable: true, value: playSpy });
  return { video, pauseSpy, playSpy };
}

function createFakeImage(width = 1280, height = 720): HTMLImageElement {
  const img = document.createElement("img");
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
  return img;
}

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  document.documentElement.style.overflow = "";
  document.body.style.overflow = "";
});

describe("createScreenshotCaptureSession", () => {
  it("blocks entry when chat is streaming or already at 4 images", async () => {
    const onNotice = vi.fn();
    const captureVisibleTab = vi.fn();

    const streamingSession = createScreenshotCaptureSession({
      isStreaming: () => true,
      getImageCount: () => 0,
      onCaptured: vi.fn(),
      onNotice,
      focusInput: vi.fn(),
      getTheme: () => "light",
      getPalette: () => "flyme",
      captureVisibleTab
    });
    await streamingSession.start();
    expect(onNotice).toHaveBeenCalledWith(IMAGE_STREAMING_REJECT_MESSAGE, 4000);
    expect(captureVisibleTab).not.toHaveBeenCalled();

    onNotice.mockClear();
    const fullSession = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 4,
      onCaptured: vi.fn(),
      onNotice,
      focusInput: vi.fn(),
      getTheme: () => "light",
      getPalette: () => "flyme",
      captureVisibleTab
    });
    await fullSession.start();
    expect(onNotice).toHaveBeenCalledWith(SCREENSHOT_MAX_IMAGES_REJECT_MESSAGE, 4000);
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it("hides in-page reading view via attribute without breaking shell-intact, pauses playing video, and restores both on exit", async () => {
    const shell = createReadingShell(document);
    const { video, pauseSpy, playSpy } = createFakeVideo(false);
    const onCaptured = vi.fn();
    const focusInput = vi.fn();
    const waitTwoFrames = vi.fn().mockResolvedValue(undefined);
    let hiddenDuringCapture = false;
    let shellIntactDuringCapture = false;

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured,
      onNotice: vi.fn(),
      focusInput,
      getTheme: () => "dark",
      getPalette: () => "editorial",
      isDetached: () => false,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => video,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      waitTwoFrames,
      captureVisibleTab: vi.fn(async ({ activateTab }) => {
        expect(activateTab).toBe(false);
        hiddenDuringCapture = shell.getAttribute(SCREENSHOT_HIDDEN_ATTR) === "1";
        shellIntactDuringCapture = isReaderShellIntact() && shell.classList.contains("open") && !shell.hidden;
        return { ok: true as const, dataUrl: "data:image/png;base64,AAAA" };
      }),
      loadImage: vi.fn().mockResolvedValue(createFakeImage()),
      openOverlay: vi.fn(async (opts) => {
        expect(opts.theme).toBe("dark");
        expect(opts.palette).toBe("editorial");
        return {
          kind: "confirm" as const,
          blob: new Blob(["png"], { type: "image/png" }),
          rect: { x: 10, y: 10, width: 100, height: 80 }
        };
      }),
      now: () => 1700000000000
    });

    await session.start();

    expect(hiddenDuringCapture).toBe(true);
    expect(shellIntactDuringCapture).toBe(true);
    expect(waitTwoFrames).toHaveBeenCalledTimes(1);
    expect(shell.hasAttribute(SCREENSHOT_HIDDEN_ATTR)).toBe(false);
    expect(shell.classList.contains("open")).toBe(true);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(focusInput).toHaveBeenCalledTimes(1);
    expect(onCaptured).toHaveBeenCalledTimes(1);
    const capturedFile = onCaptured.mock.calls[0]?.[0];
    expect(capturedFile).toBeInstanceOf(File);
    expect(capturedFile.name).toBe("screenshot-1700000000000.png");
    expect(capturedFile.type).toBe("image/png");
  });

  it("does not resume a video that was already paused before screenshot", async () => {
    const { video, pauseSpy, playSpy } = createFakeVideo(true);

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured: vi.fn(),
      onNotice: vi.fn(),
      focusInput: vi.fn(),
      getTheme: () => "light",
      getPalette: () => "flyme",
      isDetached: () => false,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => video,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      waitTwoFrames: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab: vi.fn().mockResolvedValue({ ok: true, dataUrl: "data:image/png;base64,AAAA" }),
      loadImage: vi.fn().mockResolvedValue(createFakeImage()),
      openOverlay: vi.fn().mockResolvedValue({ kind: "cancel", reason: "user" })
    });

    await session.start();

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("requests activateTab and focuses detached host window in detached mode", async () => {
    const focusDetachedWindow = vi.fn().mockReturnValue(true);
    const focusInput = vi.fn();
    const captureVisibleTab = vi.fn().mockResolvedValue({
      ok: true,
      dataUrl: "data:image/png;base64,AAAA"
    });

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured: vi.fn(),
      onNotice: vi.fn(),
      focusInput,
      getTheme: () => "light",
      getPalette: () => "flyme",
      isDetached: () => true,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => null,
      focusDetachedWindow,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab,
      loadImage: vi.fn().mockResolvedValue(createFakeImage()),
      openOverlay: vi.fn().mockResolvedValue({ kind: "cancel", reason: "user" })
    });

    await session.start();

    expect(captureVisibleTab).toHaveBeenCalledWith({ activateTab: true });
    expect(focusDetachedWindow).toHaveBeenCalledTimes(1);
    expect(focusInput).toHaveBeenCalledTimes(1);
  });

  it("restores panel and playback when capture fails and reports error notice", async () => {
    const shell = createReadingShell(document);
    const { video, playSpy } = createFakeVideo(false);
    const onNotice = vi.fn();

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured: vi.fn(),
      onNotice,
      focusInput: vi.fn(),
      getTheme: () => "light",
      getPalette: () => "flyme",
      isDetached: () => false,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => video,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      waitTwoFrames: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab: vi.fn().mockResolvedValue({ ok: false, error: "当前页面受限，无法截取画面" })
    });

    await session.start();

    expect(onNotice).toHaveBeenCalledWith("当前页面受限，无法截取画面", 4000);
    expect(shell.hasAttribute(SCREENSHOT_HIDDEN_ATTR)).toBe(false);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(session.isActive()).toBe(false);
  });

  it("prevents re-entrant screenshot starts while active", async () => {
    let releaseOverlay: (() => void) | null = null;
    const captureVisibleTab = vi.fn().mockResolvedValue({
      ok: true,
      dataUrl: "data:image/png;base64,AAAA"
    });

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured: vi.fn(),
      onNotice: vi.fn(),
      focusInput: vi.fn(),
      getTheme: () => "light",
      getPalette: () => "flyme",
      isDetached: () => false,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => null,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      waitTwoFrames: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab,
      loadImage: vi.fn().mockResolvedValue(createFakeImage()),
      openOverlay: () =>
        new Promise((resolve) => {
          releaseOverlay = () => resolve({ kind: "cancel", reason: "user" });
        })
    });

    const first = session.start();
    await vi.waitFor(() => expect(releaseOverlay).not.toBeNull());
    await session.start();
    expect(captureVisibleTab).toHaveBeenCalledTimes(1);

    releaseOverlay!();
    await first;
    expect(session.isActive()).toBe(false);
  });

  it("cancels cleanly while captureVisibleTab is pending without opening an orphan overlay and restores panel and video", async () => {
    const shell = createReadingShell(document);
    const { video, pauseSpy, playSpy } = createFakeVideo(false);
    let releaseCapture: ((resp: { ok: true; dataUrl: string }) => void) | null = null;
    const loadImage = vi.fn().mockResolvedValue(createFakeImage());
    const openOverlay = vi.fn().mockResolvedValue({ kind: "cancel", reason: "user" });
    const onCaptured = vi.fn();
    const onNotice = vi.fn();
    const focusInput = vi.fn();

    const session = createScreenshotCaptureSession({
      isStreaming: () => false,
      getImageCount: () => 0,
      onCaptured,
      onNotice,
      focusInput,
      getTheme: () => "light",
      getPalette: () => "flyme",
      isDetached: () => false,
      getOpenerDocument: () => document,
      getOpenerWindow: () => window,
      getVideo: () => video,
      ensureStyles: vi.fn().mockResolvedValue(undefined),
      waitTwoFrames: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab: () =>
        new Promise((resolve) => {
          releaseCapture = resolve;
        }),
      loadImage,
      openOverlay
    });

    const pending = session.start();
    await vi.waitFor(() => expect(releaseCapture).not.toBeNull());
    expect(shell.getAttribute(SCREENSHOT_HIDDEN_ATTR)).toBe("1");
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    session.cancel();
    releaseCapture!({ ok: true, dataUrl: "data:image/png;base64,LATE" });
    await pending;

    expect(loadImage).not.toHaveBeenCalled();
    expect(openOverlay).not.toHaveBeenCalled();
    expect(onCaptured).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    expect(focusInput).not.toHaveBeenCalled();
    expect(shell.hasAttribute(SCREENSHOT_HIDDEN_ATTR)).toBe(false);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(session.isActive()).toBe(false);
  });
});

describe("openScreenshotOverlay", () => {
  it("cancels safely on window resize, intercepts page shortcuts, and cleans up DOM", async () => {
    const pageKeyListener = vi.fn();
    window.addEventListener("keydown", pageKeyListener);

    const pending = openScreenshotOverlay({
      doc: document,
      win: window,
      image: createFakeImage(1280, 720),
      theme: "dark",
      palette: "editorial"
    });

    const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay");
    expect(overlay).not.toBeNull();
    expect(overlay?.dataset.theme).toBe("dark");
    expect(overlay?.dataset.palette).toBe("editorial");

    const spaceEvent = new KeyboardEvent("keydown", { key: " ", cancelable: true, bubbles: true });
    window.dispatchEvent(spaceEvent);
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(pageKeyListener).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("resize"));
    const result = await pending;
    expect(result).toEqual({ kind: "cancel", reason: "resize" });
    expect(document.querySelector(".biliscript-screenshot-overlay")).toBeNull();

    window.removeEventListener("keydown", pageKeyListener);
  });

  it("cancels on Escape and ignores tiny accidental clicks under 8px", async () => {
    const pending = openScreenshotOverlay({
      doc: document,
      win: window,
      image: createFakeImage(1280, 720),
      theme: "light",
      palette: "flyme"
    });

    const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
    overlay.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 104, clientY: 104, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointerup", { clientX: 104, clientY: 104, bubbles: true }));

    const toolbar = overlay.querySelector<HTMLElement>(".biliscript-screenshot-toolbar");
    expect(toolbar?.hidden).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    expect(await pending).toEqual({ kind: "cancel", reason: "user" });
  });

  it("drags selection, resizes via handle, invokes extension slot and composite hook, and exports cropped PNG", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
    const drawImageSpy = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          drawImage: drawImageSpy
        }) as unknown as CanvasRenderingContext2D
    );
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["cropped-png"], { type: "image/png" }));
    });

    const compositeSpy = vi.fn();
    const disposeSpy = vi.fn();
    const selectionChanges: Array<unknown> = [];

    try {
      const pending = openScreenshotOverlay({
        doc: document,
        win: window,
        image: createFakeImage(2560, 1440),
        theme: "light",
        palette: "flyme",
        extension: {
          mount: ({ toolsSlot, doc }) => {
            const btn = doc.createElement("button");
            btn.textContent = "tool";
            toolsSlot.appendChild(btn);
          },
          onSelectionChange: (rect) => {
            selectionChanges.push(rect);
          },
          compositeToCanvas: compositeSpy,
          dispose: disposeSpy
        }
      });

      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      overlay.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 300, clientY: 250, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 300, clientY: 250, bubbles: true }));

      const badge = overlay.querySelector<HTMLElement>(".biliscript-screenshot-size-badge")!;
      expect(badge.hidden).toBe(false);
      expect(badge.textContent).toBe("200 × 150");

      const toolbar = overlay.querySelector<HTMLElement>(".biliscript-screenshot-toolbar")!;
      const toolsSlot = overlay.querySelector<HTMLElement>('[data-screenshot-slot="tools"]')!;
      expect(toolbar.hidden).toBe(false);
      expect(toolsSlot.hidden).toBe(false);

      const seHandle = overlay.querySelector<HTMLElement>('[data-handle="se"]')!;
      seHandle.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 300, clientY: 250, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 350, clientY: 300, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 350, clientY: 300, bubbles: true }));

      expect(badge.textContent).toBe("250 × 200");

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();

      const result = await pending;
      expect(result.kind).toBe("confirm");
      if (result.kind === "confirm") {
        expect(result.rect).toEqual({ x: 100, y: 100, width: 250, height: 200 });
        expect(result.blob.type).toBe("image/png");
      }
      expect(compositeSpy).toHaveBeenCalledTimes(1);
      expect(compositeSpy.mock.calls[0]?.[0].cropRect).toEqual({
        x: 200,
        y: 200,
        width: 500,
        height: 400
      });
      expect(selectionChanges.length).toBeGreaterThan(0);
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });
});
