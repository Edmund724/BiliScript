import {
  computeFrameFingerprintFromRgba,
  type FrameVisualFingerprint
} from "@biliscript/core/shared/frame-dedupe";

export const FRAME_PROBE_WIDTH = 36;
export const FRAME_PROBE_HEIGHT = 32;

export function readCanvasFrameFingerprint(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  options: {
    hasCustomCanvas?: boolean;
    createProbeCanvas?: () => HTMLCanvasElement | null;
  } = {}
): FrameVisualFingerprint | undefined {
  const width = canvas.width;
  const height = canvas.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }

  const probeCanvas = options.createProbeCanvas
    ? options.createProbeCanvas()
    : !options.hasCustomCanvas && typeof document !== "undefined"
      ? document.createElement("canvas")
      : null;

  if (probeCanvas && probeCanvas !== canvas) {
    try {
      probeCanvas.width = FRAME_PROBE_WIDTH;
      probeCanvas.height = FRAME_PROBE_HEIGHT;
      const probeCtx = probeCanvas.getContext("2d");
      if (
        probeCtx &&
        typeof probeCtx.drawImage === "function" &&
        typeof probeCtx.getImageData === "function"
      ) {
        probeCtx.drawImage(canvas, 0, 0, FRAME_PROBE_WIDTH, FRAME_PROBE_HEIGHT);
        const imageData = probeCtx.getImageData(0, 0, FRAME_PROBE_WIDTH, FRAME_PROBE_HEIGHT);
        if (imageData?.data && imageData.width > 0 && imageData.height > 0) {
          return computeFrameFingerprintFromRgba(imageData.data, imageData.width, imageData.height);
        }
      }
    } catch {
    } finally {
      probeCanvas.width = 0;
      probeCanvas.height = 0;
    }
  }

  if (typeof context.getImageData !== "function") {
    return undefined;
  }
  try {
    const imageData = context.getImageData(0, 0, width, height);
    if (!imageData?.data || imageData.width <= 0 || imageData.height <= 0) {
      return undefined;
    }
    return computeFrameFingerprintFromRgba(imageData.data, imageData.width, imageData.height);
  } catch {
    return undefined;
  }
}

export function drawSourceFrameFingerprint(
  source: CanvasImageSource,
  createCanvas: () => HTMLCanvasElement
): FrameVisualFingerprint | undefined {
  const probeCanvas = createCanvas();
  try {
    probeCanvas.width = FRAME_PROBE_WIDTH;
    probeCanvas.height = FRAME_PROBE_HEIGHT;
    const probeCtx = probeCanvas.getContext("2d");
    if (
      !probeCtx ||
      typeof probeCtx.drawImage !== "function" ||
      typeof probeCtx.getImageData !== "function"
    ) {
      return undefined;
    }
    probeCtx.drawImage(source, 0, 0, FRAME_PROBE_WIDTH, FRAME_PROBE_HEIGHT);
    const imageData = probeCtx.getImageData(0, 0, FRAME_PROBE_WIDTH, FRAME_PROBE_HEIGHT);
    if (!imageData?.data || imageData.width <= 0 || imageData.height <= 0) {
      return undefined;
    }
    return computeFrameFingerprintFromRgba(imageData.data, imageData.width, imageData.height);
  } catch {
    return undefined;
  } finally {
    probeCanvas.width = 0;
    probeCanvas.height = 0;
  }
}
