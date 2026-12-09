import type {
  Point,
  Rect,
  ResizeHandle,
  SizeLabelPosition,
  ToolbarPlacement,
  ToolbarPosition,
  ViewportSize
} from "./types.js";

export const MIN_SELECTION_SIZE = 8;
export const DEFAULT_TOOLBAR_GAP = 10;
export const DEFAULT_EDGE_PADDING = 8;

const DEFAULT_SIZE_LABEL_HEIGHT = 24;
const DEFAULT_SIZE_LABEL_GAP = 6;
const DEFAULT_SIZE_LABEL_WIDTH = 96;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (max < min) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function sanitizeViewport(viewport: ViewportSize): ViewportSize {
  return {
    width: Math.max(0, Number.isFinite(viewport.width) ? viewport.width : 0),
    height: Math.max(0, Number.isFinite(viewport.height) ? viewport.height : 0)
  };
}

export function normalizeDragRect(start: Point, end: Point, viewport: ViewportSize): Rect {
  const vp = sanitizeViewport(viewport);
  const x1 = clamp(start.x, 0, vp.width);
  const y1 = clamp(start.y, 0, vp.height);
  const x2 = clamp(end.x, 0, vp.width);
  const y2 = clamp(end.y, 0, vp.height);
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const right = Math.max(x1, x2);
  const bottom = Math.max(y1, y2);
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

export function isValidSelectionRect(rect: Rect, minSize: number = MIN_SELECTION_SIZE): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width >= minSize &&
    rect.height >= minSize
  );
}

export function moveSelectionRect(rect: Rect, dx: number, dy: number, viewport: ViewportSize): Rect {
  const vp = sanitizeViewport(viewport);
  const width = clamp(rect.width, 0, vp.width);
  const height = clamp(rect.height, 0, vp.height);
  const maxX = Math.max(0, vp.width - width);
  const maxY = Math.max(0, vp.height - height);
  return {
    x: clamp(rect.x + dx, 0, maxX),
    y: clamp(rect.y + dy, 0, maxY),
    width,
    height
  };
}

function enforceAxisMinimum(
  anchor: number,
  moving: number,
  maxBound: number,
  minSize: number
): { start: number; end: number } {
  const clampedAnchor = clamp(anchor, 0, maxBound);
  const clampedMoving = clamp(moving, 0, maxBound);
  const effectiveMin = Math.min(minSize, maxBound);
  const delta = clampedMoving - clampedAnchor;
  if (Math.abs(delta) >= effectiveMin) {
    return {
      start: Math.min(clampedAnchor, clampedMoving),
      end: Math.max(clampedAnchor, clampedMoving)
    };
  }
  const direction = delta < 0 ? -1 : 1;
  let adjusted = clampedAnchor + direction * effectiveMin;
  if (adjusted < 0) {
    adjusted = Math.min(maxBound, clampedAnchor + effectiveMin);
  } else if (adjusted > maxBound) {
    adjusted = Math.max(0, clampedAnchor - effectiveMin);
  }
  return {
    start: Math.min(clampedAnchor, adjusted),
    end: Math.max(clampedAnchor, adjusted)
  };
}

export function resizeSelectionRect(
  origin: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  minSize: number = MIN_SELECTION_SIZE
): Rect {
  const vp = sanitizeViewport(viewport);
  const left = clamp(origin.x, 0, vp.width);
  const top = clamp(origin.y, 0, vp.height);
  const right = clamp(origin.x + origin.width, 0, vp.width);
  const bottom = clamp(origin.y + origin.height, 0, vp.height);

  let horizontal: { start: number; end: number } = { start: left, end: right };
  let vertical: { start: number; end: number } = { start: top, end: bottom };

  switch (handle) {
    case "nw":
      horizontal = enforceAxisMinimum(right, left + dx, vp.width, minSize);
      vertical = enforceAxisMinimum(bottom, top + dy, vp.height, minSize);
      break;
    case "n":
      vertical = enforceAxisMinimum(bottom, top + dy, vp.height, minSize);
      break;
    case "ne":
      horizontal = enforceAxisMinimum(left, right + dx, vp.width, minSize);
      vertical = enforceAxisMinimum(bottom, top + dy, vp.height, minSize);
      break;
    case "e":
      horizontal = enforceAxisMinimum(left, right + dx, vp.width, minSize);
      break;
    case "se":
      horizontal = enforceAxisMinimum(left, right + dx, vp.width, minSize);
      vertical = enforceAxisMinimum(top, bottom + dy, vp.height, minSize);
      break;
    case "s":
      vertical = enforceAxisMinimum(top, bottom + dy, vp.height, minSize);
      break;
    case "sw":
      horizontal = enforceAxisMinimum(right, left + dx, vp.width, minSize);
      vertical = enforceAxisMinimum(top, bottom + dy, vp.height, minSize);
      break;
    case "w":
      horizontal = enforceAxisMinimum(right, left + dx, vp.width, minSize);
      break;
    default: {
      const exhaustive: never = handle;
      return exhaustive;
    }
  }

  return {
    x: horizontal.start,
    y: vertical.start,
    width: horizontal.end - horizontal.start,
    height: vertical.end - vertical.start
  };
}

export function computeSizeLabelPosition(
  rect: Rect,
  viewport: ViewportSize,
  labelSize: { width: number; height: number } = {
    width: DEFAULT_SIZE_LABEL_WIDTH,
    height: DEFAULT_SIZE_LABEL_HEIGHT
  },
  gap: number = DEFAULT_SIZE_LABEL_GAP,
  edgePadding: number = DEFAULT_EDGE_PADDING
): SizeLabelPosition {
  const vp = sanitizeViewport(viewport);
  const aboveY = rect.y - labelSize.height - gap;
  const inside = aboveY < edgePadding;
  const rawY = inside ? rect.y + gap : aboveY;
  const maxY = Math.max(edgePadding, vp.height - labelSize.height - edgePadding);
  const maxX = Math.max(edgePadding, vp.width - labelSize.width - edgePadding);
  const rawX = inside ? rect.x + gap : rect.x;
  return {
    x: clamp(rawX, edgePadding, maxX),
    y: clamp(rawY, edgePadding, maxY),
    inside
  };
}

export function computeToolbarPosition(
  rect: Rect,
  toolbarSize: { width: number; height: number },
  viewport: ViewportSize,
  gap: number = DEFAULT_TOOLBAR_GAP,
  edgePadding: number = DEFAULT_EDGE_PADDING
): ToolbarPosition {
  const vp = sanitizeViewport(viewport);
  const width = Math.max(0, toolbarSize.width);
  const height = Math.max(0, toolbarSize.height);

  const belowY = rect.y + rect.height + gap;
  const aboveY = rect.y - height - gap;
  let placement: ToolbarPlacement;
  let rawY: number;

  if (belowY + height + edgePadding <= vp.height) {
    placement = "below";
    rawY = belowY;
  } else if (aboveY >= edgePadding) {
    placement = "above";
    rawY = aboveY;
  } else {
    placement = "inside-bottom";
    rawY = rect.y + rect.height - height - gap;
  }

  const maxX = Math.max(edgePadding, vp.width - width - edgePadding);
  const maxY = Math.max(edgePadding, vp.height - height - edgePadding);
  const alignedRightX = rect.x + rect.width - width;

  return {
    x: clamp(alignedRightX, edgePadding, maxX),
    y: clamp(rawY, edgePadding, maxY),
    placement
  };
}

export function computeCropSourceRect(
  selection: Rect,
  viewport: ViewportSize,
  imageSize: { width: number; height: number }
): Rect {
  const vp = sanitizeViewport(viewport);
  const imgWidth = Math.max(1, Math.round(imageSize.width));
  const imgHeight = Math.max(1, Math.round(imageSize.height));

  if (vp.width <= 0 || vp.height <= 0) {
    return { x: 0, y: 0, width: imgWidth, height: imgHeight };
  }

  const scaleX = imgWidth / vp.width;
  const scaleY = imgHeight / vp.height;

  const rawLeft = Math.round(selection.x * scaleX);
  const rawTop = Math.round(selection.y * scaleY);
  const rawRight = Math.round((selection.x + selection.width) * scaleX);
  const rawBottom = Math.round((selection.y + selection.height) * scaleY);

  const left = clamp(rawLeft, 0, imgWidth - 1);
  const top = clamp(rawTop, 0, imgHeight - 1);
  const right = clamp(rawRight, left + 1, imgWidth);
  const bottom = clamp(rawBottom, top + 1, imgHeight);

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

export function formatSelectionDimensions(rect: Rect): string {
  return `${Math.max(1, Math.round(rect.width))} × ${Math.max(1, Math.round(rect.height))}`;
}

export function clampPointToViewport(point: Point, viewport: ViewportSize): Point {
  return {
    x: Math.min(Math.max(0, point.x), Math.max(1, viewport.width)),
    y: Math.min(Math.max(0, point.y), Math.max(1, viewport.height))
  };
}

export function isPointInsideRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}
