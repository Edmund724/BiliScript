import { BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";
import {
  TEXT_FONT_SIZE,
  TEXT_FONT_WEIGHT,
  TEXT_LINE_HEIGHT_RATIO,
  resolveAnnotationStrokeColor,
  type AnnotationItem,
  type AnnotationRenderTransform,
  type ArrowAnnotation,
  type EllipseAnnotation,
  type PenAnnotation,
  type RectAnnotation,
  type TextAnnotation
} from "./annotation-types.js";
import { renderMosaicAnnotation, type MosaicColorSampler } from "./mosaic.js";
import type { Point } from "./types.js";

export const MIN_SHAPE_EXTENT = 2;
export const MIN_ARROW_LENGTH = 4;
export const MIN_PEN_SAMPLE_DISTANCE = 2;

function toCanvasX(x: number, transform: AnnotationRenderTransform): number {
  return (x - transform.originX) * transform.scaleX;
}

function toCanvasY(y: number, transform: AnnotationRenderTransform): number {
  return (y - transform.originY) * transform.scaleY;
}

function resolveScaledStrokeWidth(strokeWidth: number, transform: AnnotationRenderTransform): number {
  const scale = (transform.scaleX + transform.scaleY) / 2;
  return Math.max(1, strokeWidth * scale);
}

export function isMeaningfulRectDrag(start: Point, end: Point): boolean {
  return Math.abs(end.x - start.x) >= MIN_SHAPE_EXTENT && Math.abs(end.y - start.y) >= MIN_SHAPE_EXTENT;
}

export function isMeaningfulEllipseDrag(start: Point, end: Point): boolean {
  return Math.abs(end.x - start.x) >= MIN_SHAPE_EXTENT && Math.abs(end.y - start.y) >= MIN_SHAPE_EXTENT;
}

export function isMeaningfulArrowDrag(start: Point, end: Point): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) >= MIN_ARROW_LENGTH;
}

export function shouldAppendPenPoint(points: readonly Point[], next: Point): boolean {
  const last = points[points.length - 1];
  if (!last) {
    return true;
  }
  return Math.hypot(next.x - last.x, next.y - last.y) >= MIN_PEN_SAMPLE_DISTANCE;
}

export function isMeaningfulAnnotation(item: AnnotationItem): boolean {
  switch (item.kind) {
    case "rect":
      return isMeaningfulRectDrag(item.start, item.end);
    case "ellipse":
      return isMeaningfulEllipseDrag(item.start, item.end);
    case "arrow":
      return isMeaningfulArrowDrag(item.start, item.end);
    case "pen":
      return item.points.length >= 2;
    case "mosaic":
      return item.cells.length > 0;
    case "text":
      return item.text.trim().length > 0;
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

function renderRectAnnotation(
  ctx: CanvasRenderingContext2D,
  item: RectAnnotation,
  transform: AnnotationRenderTransform
): void {
  const left = Math.min(item.start.x, item.end.x);
  const top = Math.min(item.start.y, item.end.y);
  const width = Math.abs(item.end.x - item.start.x);
  const height = Math.abs(item.end.y - item.start.y);
  ctx.strokeStyle = resolveAnnotationStrokeColor(item.color);
  ctx.lineWidth = resolveScaledStrokeWidth(item.strokeWidth, transform);
  ctx.lineJoin = "miter";
  ctx.strokeRect(
    toCanvasX(left, transform),
    toCanvasY(top, transform),
    width * transform.scaleX,
    height * transform.scaleY
  );
}

function renderEllipseAnnotation(
  ctx: CanvasRenderingContext2D,
  item: EllipseAnnotation,
  transform: AnnotationRenderTransform
): void {
  const cx = toCanvasX((item.start.x + item.end.x) / 2, transform);
  const cy = toCanvasY((item.start.y + item.end.y) / 2, transform);
  const rx = Math.max(0.5, (Math.abs(item.end.x - item.start.x) / 2) * transform.scaleX);
  const ry = Math.max(0.5, (Math.abs(item.end.y - item.start.y) / 2) * transform.scaleY);
  ctx.strokeStyle = resolveAnnotationStrokeColor(item.color);
  ctx.lineWidth = resolveScaledStrokeWidth(item.strokeWidth, transform);
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
}

function renderArrowAnnotation(
  ctx: CanvasRenderingContext2D,
  item: ArrowAnnotation,
  transform: AnnotationRenderTransform
): void {
  const x1 = toCanvasX(item.start.x, transform);
  const y1 = toCanvasY(item.start.y, transform);
  const x2 = toCanvasX(item.end.x, transform);
  const y2 = toCanvasY(item.end.y, transform);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 1) {
    return;
  }
  const color = resolveAnnotationStrokeColor(item.color);
  const lineWidth = resolveScaledStrokeWidth(item.strokeWidth, transform);
  const scale = (transform.scaleX + transform.scaleY) / 2;
  const angle = Math.atan2(dy, dx);
  const headLength = Math.min(length * 0.6, Math.max(12 * scale, lineWidth * 4.5));
  const headHalfWidth = headLength * 0.48;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const shaftEndX = x2 - cos * headLength * 0.72;
  const shaftEndY = y2 - sin * headLength * 0.72;
  const baseCenterX = x2 - cos * headLength;
  const baseCenterY = y2 - sin * headLength;
  const leftX = baseCenterX - sin * headHalfWidth;
  const leftY = baseCenterY + cos * headHalfWidth;
  const rightX = baseCenterX + sin * headHalfWidth;
  const rightY = baseCenterY - cos * headHalfWidth;

  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(leftX, leftY);
  ctx.lineTo(rightX, rightY);
  ctx.closePath();
  ctx.fill();
}

function renderPenAnnotation(
  ctx: CanvasRenderingContext2D,
  item: PenAnnotation,
  transform: AnnotationRenderTransform
): void {
  const first = item.points[0];
  if (!first || item.points.length < 2) {
    return;
  }
  ctx.strokeStyle = resolveAnnotationStrokeColor(item.color);
  ctx.lineWidth = resolveScaledStrokeWidth(item.strokeWidth, transform);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(toCanvasX(first.x, transform), toCanvasY(first.y, transform));

  if (item.points.length === 2) {
    const second = item.points[1];
    if (second) {
      ctx.lineTo(toCanvasX(second.x, transform), toCanvasY(second.y, transform));
    }
    ctx.stroke();
    return;
  }

  for (let i = 1; i < item.points.length - 1; i += 1) {
    const current = item.points[i];
    const next = item.points[i + 1];
    if (!current || !next) {
      continue;
    }
    const midX = (current.x + next.x) / 2;
    const midY = (current.y + next.y) / 2;
    ctx.quadraticCurveTo(
      toCanvasX(current.x, transform),
      toCanvasY(current.y, transform),
      toCanvasX(midX, transform),
      toCanvasY(midY, transform)
    );
  }
  const last = item.points[item.points.length - 1];
  if (last) {
    ctx.lineTo(toCanvasX(last.x, transform), toCanvasY(last.y, transform));
  }
  ctx.stroke();
}

function renderTextAnnotation(
  ctx: CanvasRenderingContext2D,
  item: TextAnnotation,
  transform: AnnotationRenderTransform
): void {
  const lines = item.text.split("\n");
  const scale = (transform.scaleX + transform.scaleY) / 2;
  const scaledFontSize = Math.max(1, TEXT_FONT_SIZE * scale);
  const scaledLineHeight = Math.max(1, TEXT_FONT_SIZE * TEXT_LINE_HEIGHT_RATIO * scale);
  const halfLeading = (scaledLineHeight - scaledFontSize) / 2;
  const baseX = toCanvasX(item.position.x, transform);
  const baseY = toCanvasY(item.position.y, transform);

  ctx.font = `${TEXT_FONT_WEIGHT} ${scaledFontSize}px ${BILISCRIPT_FONT_SANS}`;
  ctx.fillStyle = resolveAnnotationStrokeColor(item.color);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = Math.max(1, 2 * scale);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(0.5, 1 * scale);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line) {
      ctx.fillText(line, baseX, baseY + i * scaledLineHeight + halfLeading);
    }
  }
}

export function renderAnnotationItem(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  transform: AnnotationRenderTransform,
  mosaicSampler: MosaicColorSampler
): void {
  ctx.save();
  try {
    switch (item.kind) {
      case "rect":
        renderRectAnnotation(ctx, item, transform);
        break;
      case "ellipse":
        renderEllipseAnnotation(ctx, item, transform);
        break;
      case "arrow":
        renderArrowAnnotation(ctx, item, transform);
        break;
      case "pen":
        renderPenAnnotation(ctx, item, transform);
        break;
      case "mosaic":
        renderMosaicAnnotation(ctx, item, transform, mosaicSampler);
        break;
      case "text":
        renderTextAnnotation(ctx, item, transform);
        break;
      default: {
        const exhaustive: never = item;
        return exhaustive;
      }
    }
  } finally {
    ctx.restore();
  }
}

export function renderAnnotationList(
  ctx: CanvasRenderingContext2D,
  items: readonly AnnotationItem[],
  transform: AnnotationRenderTransform,
  mosaicSampler: MosaicColorSampler,
  draft?: AnnotationItem | null
): void {
  for (const item of items) {
    renderAnnotationItem(ctx, item, transform, mosaicSampler);
  }
  if (draft) {
    renderAnnotationItem(ctx, draft, transform, mosaicSampler);
  }
}
