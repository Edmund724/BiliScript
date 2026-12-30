import {
  CONTACT_SHEET_DEFAULT_ASPECT_RATIO,
  CONTACT_SHEET_DEFAULT_GAP_PX,
  CONTACT_SHEET_DEFAULT_WIDTH,
  CONTACT_SHEET_PATCH_SIZE,
  alignToPatch,
  formatContactSheetBadge,
  planContactSheetLayout,
  type ContactSheetLayout,
  type ContactSheetLayoutKind,
  type ContactSheetMode
} from "@biliscript/core/shared/contact-sheet";
import {
  filterDistinctFrames,
  type FrameDedupeOptions,
  type FrameVisualFingerprint
} from "@biliscript/core/shared/frame-dedupe";

export type ContactSheetOutputMime = "image/jpeg" | "image/webp";
export type ContactSheetFitMode = "contain" | "cover";

export type ContactSheetImageSource =
  | CanvasImageSource
  | Uint8Array
  | Blob;

export interface ContactSheetFrameInput {
  readonly source: ContactSheetImageSource;
  readonly timestampSec: number;
  readonly currentTime?: number;
  readonly fingerprint?: FrameVisualFingerprint;
  readonly rank?: number;
  readonly danmakuCount?: number;
}

export interface DecodedSheetImage {
  readonly drawable: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly release?: () => void;
}

export interface RenderContactSheetOptions {
  readonly mode: ContactSheetMode;
  readonly targetWidth?: number;
  readonly gapPx?: number;
  readonly aspectRatio?: number;
  readonly patchSize?: number;
  readonly fitMode?: ContactSheetFitMode;
  readonly maxBytes?: number;
  readonly preferredMime?: ContactSheetOutputMime;
  readonly qualitySteps?: readonly number[];
  readonly filterDarkFrames?: boolean;
  readonly dedupeOptions?: FrameDedupeOptions;
  readonly useHours?: boolean;
  readonly createCanvas?: () => HTMLCanvasElement;
  readonly decodeFrame?: (frame: ContactSheetFrameInput) => Promise<DecodedSheetImage>;
}

export interface RenderedContactSheet {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mime: ContactSheetOutputMime;
  readonly width: number;
  readonly height: number;
  readonly mode: ContactSheetMode;
  readonly layoutKind: ContactSheetLayoutKind;
  readonly timestamps: readonly number[];
  readonly cellCount: number;
  readonly droppedDarkCount: number;
  readonly droppedDuplicateCount: number;
  readonly usedDedupeFallback: boolean;
  readonly layout: ContactSheetLayout;
  readonly quality: number;
}

export const CONTACT_SHEET_DEFAULT_MAX_BYTES = 600 * 1024;
export const CONTACT_SHEET_DEFAULT_QUALITY_STEPS = [0.84, 0.74, 0.64, 0.54, 0.44] as const;
const SHEET_BACKGROUND_COLOR = "#111318";
const BADGE_BG_COLOR = "rgba(12, 14, 18, 0.84)";
const BADGE_BORDER_DEFAULT = "rgba(255, 255, 255, 0.30)";
const BADGE_BORDER_PRIMARY = "rgba(251, 191, 36, 0.92)";
const BADGE_TEXT_COLOR = "#FFFFFF";
const MIN_DOWNSCALED_WIDTH = 320;

function isByteSource(source: ContactSheetImageSource): source is Uint8Array {
  return source instanceof Uint8Array;
}

function isBlobSource(source: ContactSheetImageSource): source is Blob {
  return typeof Blob !== "undefined" && source instanceof Blob;
}

function readNumericProp(source: object, key: string): number {
  const descriptor = Reflect.get(source, key);
  return typeof descriptor === "number" && Number.isFinite(descriptor) && descriptor > 0
    ? descriptor
    : 0;
}

function readDrawableSize(drawable: CanvasImageSource): { width: number; height: number } {
  if (typeof drawable !== "object" || drawable === null) {
    return { width: 16, height: 9 };
  }
  const width =
    readNumericProp(drawable, "videoWidth") ||
    readNumericProp(drawable, "naturalWidth") ||
    readNumericProp(drawable, "width");
  const height =
    readNumericProp(drawable, "videoHeight") ||
    readNumericProp(drawable, "naturalHeight") ||
    readNumericProp(drawable, "height");
  return {
    width: width > 0 ? width : 16,
    height: height > 0 ? height : 9
  };
}

function toBlob(source: Uint8Array | Blob): Blob {
  if (isBlobSource(source)) {
    return source;
  }
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return new Blob([copy], { type: "image/jpeg" });
}

async function defaultDecodeFrame(frame: ContactSheetFrameInput): Promise<DecodedSheetImage> {
  const { source } = frame;
  if (!isByteSource(source) && !isBlobSource(source)) {
    const size = readDrawableSize(source);
    return { drawable: source, width: size.width, height: size.height };
  }

  const blob = toBlob(source);
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return {
      drawable: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => {
        try {
          bitmap.close();
        } catch {
        }
      }
    };
  }

  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("当前运行环境不支持解码拼图帧图像");
  }
  const objectUrl = URL.createObjectURL(blob);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("拼图帧图像解码失败"));
      img.src = objectUrl;
    });
    return {
      drawable: img,
      width: img.naturalWidth || img.width || 16,
      height: img.naturalHeight || img.height || 9,
      release: () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
        }
      }
    };
  } catch (error) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
    }
    throw error;
  }
}

function selectFramesForSheet(
  frames: readonly ContactSheetFrameInput[],
  options: RenderContactSheetOptions
): {
  selected: ContactSheetFrameInput[];
  droppedDarkCount: number;
  droppedDuplicateCount: number;
  usedDedupeFallback: boolean;
} {
  if (frames.length <= 1) {
    return {
      selected: frames.slice(),
      droppedDarkCount: 0,
      droppedDuplicateCount: 0,
      usedDedupeFallback: false
    };
  }

  const shouldFilter = options.mode === "slides" || options.filterDarkFrames === true;
  if (!shouldFilter) {
    return {
      selected: frames.slice(),
      droppedDarkCount: 0,
      droppedDuplicateCount: 0,
      usedDedupeFallback: false
    };
  }

  const withFp: Array<{
    input: ContactSheetFrameInput;
    timestampSec: number;
    dhash: string;
    meanLuma: number;
    lumaStdDev: number;
  }> = [];
  const withoutFp: ContactSheetFrameInput[] = [];

  for (const input of frames) {
    if (!input.fingerprint) {
      withoutFp.push(input);
      continue;
    }
    withFp.push({
      input,
      timestampSec: input.timestampSec,
      dhash: input.fingerprint.dhash,
      meanLuma: input.fingerprint.meanLuma,
      lumaStdDev: input.fingerprint.lumaStdDev
    });
  }

  if (withFp.length === 0) {
    return {
      selected: frames.slice(),
      droppedDarkCount: 0,
      droppedDuplicateCount: 0,
      usedDedupeFallback: false
    };
  }

  const dedupeOptions: FrameDedupeOptions =
    options.mode === "slides"
      ? {
          ...options.dedupeOptions,
          keepFallbackWhenEmpty: options.dedupeOptions?.keepFallbackWhenEmpty ?? withoutFp.length === 0
        }
      : {
          ...options.dedupeOptions,
          maxHammingDistance: -1,
          keepFallbackWhenEmpty: options.dedupeOptions?.keepFallbackWhenEmpty ?? withoutFp.length === 0
        };

  const result = filterDistinctFrames(withFp, dedupeOptions);
  const merged = [
    ...result.kept.map((entry) => entry.input),
    ...withoutFp
  ];
  merged.sort((a, b) => a.timestampSec - b.timestampSec);
  return {
    selected: merged,
    droppedDarkCount: result.darkDroppedCount,
    droppedDuplicateCount: result.duplicateDroppedCount,
    usedDedupeFallback: result.usedFallback
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function drawFittedImage(
  ctx: CanvasRenderingContext2D,
  drawable: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  fitMode: ContactSheetFitMode
): void {
  const safeSrcW = Math.max(1, srcWidth);
  const safeSrcH = Math.max(1, srcHeight);
  const srcRatio = safeSrcW / safeSrcH;
  const dstRatio = dw / Math.max(1, dh);

  if (fitMode === "contain") {
    let drawW = dw;
    let drawH = dh;
    if (srcRatio > dstRatio) {
      drawH = dw / srcRatio;
    } else {
      drawW = dh * srcRatio;
    }
    const offsetX = dx + (dw - drawW) / 2;
    const offsetY = dy + (dh - drawH) / 2;
    ctx.drawImage(drawable, offsetX, offsetY, drawW, drawH);
    return;
  }

  let sx = 0;
  let sy = 0;
  let sw = safeSrcW;
  let sh = safeSrcH;
  if (srcRatio > dstRatio) {
    sw = safeSrcH * dstRatio;
    sx = (safeSrcW - sw) / 2;
  } else {
    sh = safeSrcW / dstRatio;
    sy = (safeSrcH - sh) / 2;
  }
  ctx.drawImage(drawable, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawBadgeCapsule(
  ctx: CanvasRenderingContext2D,
  text: string,
  cellX: number,
  cellY: number,
  cellWidth: number,
  cellHeight: number,
  isPrimary: boolean
): void {
  if (!text) {
    return;
  }
  const fontSize = Math.max(11, Math.min(18, Math.round(cellHeight * 0.085)));
  const padX = Math.max(6, Math.round(fontSize * 0.55));
  const padY = Math.max(3, Math.round(fontSize * 0.25));
  const margin = Math.max(4, Math.round(Math.min(cellWidth, cellHeight) * 0.035));

  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const measured =
    typeof ctx.measureText === "function"
      ? ctx.measureText(text).width
      : text.length * fontSize * 0.62;
  const maxBadgeW = Math.max(24, cellWidth - margin * 2);
  const badgeW = Math.min(maxBadgeW, Math.ceil(measured + padX * 2));
  const badgeH = Math.ceil(fontSize + padY * 2);
  const badgeX = cellX + margin;
  const badgeY = cellY + margin;

  drawRoundedRectPath(ctx, badgeX, badgeY, badgeW, badgeH, badgeH / 2);
  ctx.fillStyle = BADGE_BG_COLOR;
  ctx.fill();
  ctx.lineWidth = isPrimary ? 1.5 : 1;
  ctx.strokeStyle = isPrimary ? BADGE_BORDER_PRIMARY : BADGE_BORDER_DEFAULT;
  ctx.stroke();

  ctx.fillStyle = BADGE_TEXT_COLOR;
  ctx.fillText(text, badgeX + padX, badgeY + badgeH / 2 + 0.5, Math.max(10, badgeW - padX * 2));
}

async function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: ContactSheetOutputMime,
  quality: number
): Promise<Uint8Array<ArrayBuffer>> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, mime, quality);
  });
  if (!blob) {
    throw new Error("拼图画布编码失败");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!bytes.byteLength) {
    throw new Error("拼图画布编码结果为空");
  }
  return bytes;
}

function paintLayout(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  layout: ContactSheetLayout,
  selected: readonly ContactSheetFrameInput[],
  decoded: readonly DecodedSheetImage[],
  options: RenderContactSheetOptions
): void {
  const fitMode: ContactSheetFitMode =
    options.fitMode ?? (options.mode === "slides" ? "contain" : "cover");

  canvas.width = layout.canvasWidth;
  canvas.height = layout.canvasHeight;
  ctx.fillStyle = SHEET_BACKGROUND_COLOR;
  ctx.fillRect(0, 0, layout.canvasWidth, layout.canvasHeight);

  for (const cell of layout.cells) {
    const frame = selected[cell.index];
    const image = decoded[cell.index];
    if (!frame || !image) {
      continue;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(cell.x, cell.y, cell.width, cell.height);
    ctx.clip();
    ctx.fillStyle = "#000000";
    ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    drawFittedImage(
      ctx,
      image.drawable,
      image.width,
      image.height,
      cell.x,
      cell.y,
      cell.width,
      cell.height,
      fitMode
    );
    ctx.restore();

    const badgeText = formatContactSheetBadge({
      timestampSec: frame.currentTime ?? frame.timestampSec,
      mode: options.mode,
      ...(options.mode === "peaks" ? { rank: frame.rank ?? cell.rank } : {}),
      ...(frame.danmakuCount !== undefined ? { danmakuCount: frame.danmakuCount } : {}),
      ...(options.useHours === true ? { useHours: true } : {})
    });
    drawBadgeCapsule(
      ctx,
      badgeText,
      cell.x,
      cell.y,
      cell.width,
      cell.height,
      cell.role === "primary"
    );
  }
}

export async function renderContactSheet(
  frames: readonly ContactSheetFrameInput[],
  options: RenderContactSheetOptions
): Promise<RenderedContactSheet> {
  if (frames.length === 0) {
    throw new Error("拼图候选帧不能为空");
  }
  const createCanvas = options.createCanvas ?? (() => document.createElement("canvas"));
  const decodeFrame = options.decodeFrame ?? defaultDecodeFrame;
  const preferredMime: ContactSheetOutputMime = options.preferredMime ?? "image/jpeg";
  const maxBytes = options.maxBytes ?? CONTACT_SHEET_DEFAULT_MAX_BYTES;
  const qualitySteps =
    options.qualitySteps && options.qualitySteps.length > 0
      ? options.qualitySteps
      : CONTACT_SHEET_DEFAULT_QUALITY_STEPS;
  const patchSize = options.patchSize ?? CONTACT_SHEET_PATCH_SIZE;
  const gapPx = options.gapPx ?? CONTACT_SHEET_DEFAULT_GAP_PX;
  const aspectRatio = options.aspectRatio ?? CONTACT_SHEET_DEFAULT_ASPECT_RATIO;

  const { selected, droppedDarkCount, droppedDuplicateCount, usedDedupeFallback } =
    selectFramesForSheet(frames, options);
  if (selected.length === 0) {
    throw new Error("过滤暗帧与重复帧后没有可用画面");
  }

  const decoded: DecodedSheetImage[] = [];
  const canvas = createCanvas();
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建拼图画布上下文");
  }

  try {
    for (const frame of selected) {
      decoded.push(await decodeFrame(frame));
    }

    let targetWidth = alignToPatch(options.targetWidth ?? CONTACT_SHEET_DEFAULT_WIDTH, patchSize);
    let layout = planContactSheetLayout({
      mode: options.mode,
      frameCount: selected.length,
      targetWidth,
      gapPx,
      aspectRatio,
      patchSize
    });
    paintLayout(canvas, ctx, layout, selected, decoded, options);

    let bestBytes = await encodeCanvas(canvas, preferredMime, qualitySteps[0] ?? 0.84);
    let bestQuality = qualitySteps[0] ?? 0.84;

    if (bestBytes.byteLength > maxBytes) {
      for (let i = 1; i < qualitySteps.length; i += 1) {
        const quality = qualitySteps[i] ?? 0.5;
        const candidate = await encodeCanvas(canvas, preferredMime, quality);
        if (candidate.byteLength < bestBytes.byteLength) {
          bestBytes = candidate;
          bestQuality = quality;
        }
        if (candidate.byteLength <= maxBytes) {
          break;
        }
      }
    }

    if (bestBytes.byteLength > maxBytes && targetWidth > MIN_DOWNSCALED_WIDTH) {
      const reducedWidth = Math.max(
        MIN_DOWNSCALED_WIDTH,
        alignToPatch(Math.floor(targetWidth * 0.75), patchSize)
      );
      if (reducedWidth < targetWidth) {
        targetWidth = reducedWidth;
        layout = planContactSheetLayout({
          mode: options.mode,
          frameCount: selected.length,
          targetWidth,
          gapPx,
          aspectRatio,
          patchSize
        });
        paintLayout(canvas, ctx, layout, selected, decoded, options);
        const fallbackQuality = qualitySteps[qualitySteps.length - 1] ?? 0.54;
        const candidate = await encodeCanvas(canvas, preferredMime, fallbackQuality);
        if (candidate.byteLength < bestBytes.byteLength) {
          bestBytes = candidate;
          bestQuality = fallbackQuality;
        }
      }
    }

    return {
      bytes: bestBytes,
      mime: preferredMime,
      width: layout.canvasWidth,
      height: layout.canvasHeight,
      mode: options.mode,
      layoutKind: layout.layoutKind,
      timestamps: selected.map((item) => item.currentTime ?? item.timestampSec),
      cellCount: selected.length,
      droppedDarkCount,
      droppedDuplicateCount,
      usedDedupeFallback,
      layout,
      quality: bestQuality
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    for (const item of decoded) {
      item.release?.();
    }
  }
}
