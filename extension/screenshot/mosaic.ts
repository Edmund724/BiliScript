import {
  DEFAULT_MOSAIC_BLOCK_SIZE,
  type AnnotationRenderTransform,
  type MosaicAnnotation,
  type MosaicCell
} from "./annotation-types.js";
import type { Point, ViewportSize } from "./types.js";

export interface MosaicColorSampler {
  readonly blockSize: number;
  readonly cols: number;
  readonly rows: number;
  getCellColor: (col: number, row: number) => string;
}

function clampIndex(value: number, max: number): number {
  if (value < 0) {
    return 0;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function fallbackMosaicColor(col: number, row: number): string {
  return (col + row) % 2 === 0 ? "rgb(148, 152, 160)" : "rgb(122, 126, 134)";
}

export function createMosaicColorSampler(
  sourceImage: HTMLImageElement,
  viewport: ViewportSize,
  doc: Document,
  blockSize: number = DEFAULT_MOSAIC_BLOCK_SIZE
): MosaicColorSampler {
  const safeBlock = Math.max(4, Math.round(blockSize));
  const safeWidth = Math.max(1, viewport.width);
  const safeHeight = Math.max(1, viewport.height);
  const cols = Math.max(1, Math.ceil(safeWidth / safeBlock));
  const rows = Math.max(1, Math.ceil(safeHeight / safeBlock));

  let pixelData: Uint8ClampedArray | null = null;
  let initialized = false;
  const colorCache = new Map<number, string>();

  function ensureSampled(): void {
    if (initialized) {
      return;
    }
    initialized = true;
    try {
      const sampleCanvas = doc.createElement("canvas");
      sampleCanvas.width = cols;
      sampleCanvas.height = rows;
      const ctx = sampleCanvas.getContext("2d");
      if (!ctx) {
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(sourceImage, 0, 0, cols, rows);
      const imageData = ctx.getImageData(0, 0, cols, rows);
      if (imageData && imageData.data && imageData.data.length >= cols * rows * 4) {
        pixelData = imageData.data;
      }
    } catch {
      pixelData = null;
    }
  }

  function getCellColor(col: number, row: number): string {
    const safeCol = clampIndex(Math.floor(col), cols - 1);
    const safeRow = clampIndex(Math.floor(row), rows - 1);
    const cacheKey = safeRow * cols + safeCol;
    const cached = colorCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    ensureSampled();
    let color: string;
    if (pixelData) {
      const offset = cacheKey * 4;
      const r = pixelData[offset] ?? 128;
      const g = pixelData[offset + 1] ?? 128;
      const b = pixelData[offset + 2] ?? 128;
      color = `rgb(${r}, ${g}, ${b})`;
    } else {
      color = fallbackMosaicColor(safeCol, safeRow);
    }
    colorCache.set(cacheKey, color);
    return color;
  }

  return {
    blockSize: safeBlock,
    cols,
    rows,
    getCellColor
  };
}

function addCircleCells(
  center: Point,
  brushRadius: number,
  blockSize: number,
  maxCols: number,
  maxRows: number,
  visited: Set<string>,
  output: MosaicCell[]
): void {
  const minCol = clampIndex(Math.floor((center.x - brushRadius) / blockSize), maxCols - 1);
  const maxCol = clampIndex(Math.floor((center.x + brushRadius) / blockSize), maxCols - 1);
  const minRow = clampIndex(Math.floor((center.y - brushRadius) / blockSize), maxRows - 1);
  const maxRow = clampIndex(Math.floor((center.y + brushRadius) / blockSize), maxRows - 1);
  const radiusSq = brushRadius * brushRadius;

  for (let row = minRow; row <= maxRow; row += 1) {
    const cellTop = row * blockSize;
    const cellBottom = cellTop + blockSize;
    const nearestY = Math.max(cellTop, Math.min(center.y, cellBottom));
    const dy = center.y - nearestY;
    for (let col = minCol; col <= maxCol; col += 1) {
      const cellLeft = col * blockSize;
      const cellRight = cellLeft + blockSize;
      const nearestX = Math.max(cellLeft, Math.min(center.x, cellRight));
      const dx = center.x - nearestX;
      if (dx * dx + dy * dy > radiusSq) {
        continue;
      }
      const key = `${col},${row}`;
      if (!visited.has(key)) {
        visited.add(key);
        output.push({ col, row });
      }
    }
  }
}

export function collectMosaicCellsAlongSegment(
  from: Point,
  to: Point,
  brushRadius: number,
  blockSize: number,
  viewport: ViewportSize,
  visited: Set<string>,
  output: MosaicCell[]
): void {
  const safeBlock = Math.max(4, Math.round(blockSize));
  const maxCols = Math.max(1, Math.ceil(Math.max(1, viewport.width) / safeBlock));
  const maxRows = Math.max(1, Math.ceil(Math.max(1, viewport.height) / safeBlock));
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const step = Math.max(2, safeBlock / 2);
  const steps = Math.max(1, Math.ceil(distance / step));

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    addCircleCells(
      { x: from.x + dx * t, y: from.y + dy * t },
      brushRadius,
      safeBlock,
      maxCols,
      maxRows,
      visited,
      output
    );
  }
}

export function renderMosaicAnnotation(
  ctx: CanvasRenderingContext2D,
  item: MosaicAnnotation,
  transform: AnnotationRenderTransform,
  sampler: MosaicColorSampler
): void {
  const blockSize = item.blockSize;
  for (const cell of item.cells) {
    const baseX = cell.col * blockSize;
    const baseY = cell.row * blockSize;
    const x1 = Math.floor((baseX - transform.originX) * transform.scaleX);
    const y1 = Math.floor((baseY - transform.originY) * transform.scaleY);
    const x2 = Math.ceil((baseX + blockSize - transform.originX) * transform.scaleX);
    const y2 = Math.ceil((baseY + blockSize - transform.originY) * transform.scaleY);
    ctx.fillStyle = sampler.getCellColor(cell.col, cell.row);
    ctx.fillRect(x1, y1, Math.max(1, x2 - x1), Math.max(1, y2 - y1));
  }
}
