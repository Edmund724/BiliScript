import type { Point, Rect, ViewportSize } from "./types.js";

export const ANNOTATION_COLORS = ["red", "yellow", "green", "blue"] as const;

export type AnnotationColorId = (typeof ANNOTATION_COLORS)[number];

export const DEFAULT_ANNOTATION_COLOR: AnnotationColorId = "red";

export interface AnnotationColorSpec {
  readonly id: AnnotationColorId;
  readonly label: string;
  readonly stroke: string;
  readonly cssVar: string;
}

export const ANNOTATION_COLOR_SPECS: readonly AnnotationColorSpec[] = [
  {
    id: "red",
    label: "红色",
    stroke: "#ef4444",
    cssVar: "--biliscript-primitive-color-annotate-red"
  },
  {
    id: "yellow",
    label: "黄色",
    stroke: "#eab308",
    cssVar: "--biliscript-primitive-color-annotate-yellow"
  },
  {
    id: "green",
    label: "绿色",
    stroke: "#22c55e",
    cssVar: "--biliscript-primitive-color-annotate-green"
  },
  {
    id: "blue",
    label: "蓝色",
    stroke: "#3b82f6",
    cssVar: "--biliscript-primitive-color-annotate-blue"
  }
] as const;

export const ANNOTATION_DRAW_TOOLS = ["rect", "ellipse", "arrow", "pen", "mosaic"] as const;

export type AnnotationDrawToolId = (typeof ANNOTATION_DRAW_TOOLS)[number];

export const DEFAULT_ANNOTATION_STROKE_WIDTH = 3;
export const DEFAULT_MOSAIC_BLOCK_SIZE = 12;
export const DEFAULT_MOSAIC_BRUSH_RADIUS = 12;

export interface AnnotationRenderTransform {
  originX: number;
  originY: number;
  scaleX: number;
  scaleY: number;
}

export interface RectAnnotation {
  kind: "rect";
  color: AnnotationColorId;
  start: Point;
  end: Point;
  strokeWidth: number;
}

export interface EllipseAnnotation {
  kind: "ellipse";
  color: AnnotationColorId;
  start: Point;
  end: Point;
  strokeWidth: number;
}

export interface ArrowAnnotation {
  kind: "arrow";
  color: AnnotationColorId;
  start: Point;
  end: Point;
  strokeWidth: number;
}

export interface PenAnnotation {
  kind: "pen";
  color: AnnotationColorId;
  points: readonly Point[];
  strokeWidth: number;
}

export interface MosaicCell {
  col: number;
  row: number;
}

export interface MosaicAnnotation {
  kind: "mosaic";
  blockSize: number;
  cells: readonly MosaicCell[];
}

export interface CustomAnnotation {
  kind: "custom";
  render: (ctx: CanvasRenderingContext2D, transform: AnnotationRenderTransform) => void;
}

export type AnnotationItem =
  | RectAnnotation
  | EllipseAnnotation
  | ArrowAnnotation
  | PenAnnotation
  | MosaicAnnotation
  | CustomAnnotation;

export interface ScreenshotAnnotationSubToolHost {
  doc: Document;
  win: Window;
  overlayRoot: HTMLElement;
  annotationStage: HTMLElement;
  extraToolsSlot: HTMLElement;
  getSelection: () => Rect | null;
  getViewport: () => ViewportSize;
  getActiveToolId: () => string | null;
  setActiveToolId: (toolId: string | null) => void;
  getColor: () => AnnotationColorId;
  getStrokeColor: (color?: AnnotationColorId) => string;
  pushAnnotation: (item: AnnotationItem) => void;
  requestRedraw: () => void;
  requestLayoutSync: () => void;
}

export interface ScreenshotAnnotationSubTool {
  readonly id: string;
  mount: (host: ScreenshotAnnotationSubToolHost) => void;
  onActiveToolChange?: (activeToolId: string | null) => void;
  onColorChange?: (color: AnnotationColorId) => void;
  onSelectionChange?: (selection: Rect | null) => void;
  handleKeyDown?: (event: KeyboardEvent) => boolean;
  onBeforeConfirm?: () => void;
  dispose?: () => void;
}

export interface ScreenshotAnnotationExtensionOptions {
  subTools?: readonly ScreenshotAnnotationSubTool[];
}

export function isAnnotationColorId(value: unknown): value is AnnotationColorId {
  return value === "red" || value === "yellow" || value === "green" || value === "blue";
}

export function isAnnotationDrawToolId(value: unknown): value is AnnotationDrawToolId {
  return (
    value === "rect" ||
    value === "ellipse" ||
    value === "arrow" ||
    value === "pen" ||
    value === "mosaic"
  );
}

export function resolveAnnotationStrokeColor(color: AnnotationColorId): string {
  switch (color) {
    case "red":
      return "#ef4444";
    case "yellow":
      return "#eab308";
    case "green":
      return "#22c55e";
    case "blue":
      return "#3b82f6";
    default: {
      const exhaustive: never = color;
      return exhaustive;
    }
  }
}
