import type { Point } from "./types.js";

export const ANNOTATION_COLORS = ["red", "yellow", "green", "blue"] as const;

export type AnnotationColorId = (typeof ANNOTATION_COLORS)[number];

export const DEFAULT_ANNOTATION_COLOR: AnnotationColorId = "red";

export interface AnnotationColorSpec {
  readonly id: AnnotationColorId;
  readonly label: string;
  readonly stroke: string;
}

const ANNOTATION_STROKE_BY_COLOR: Readonly<Record<AnnotationColorId, string>> = {
  red: "#ef4444",
  yellow: "#eab308",
  green: "#22c55e",
  blue: "#3b82f6"
};

export const ANNOTATION_COLOR_SPECS: readonly AnnotationColorSpec[] = [
  {
    id: "red",
    label: "红色",
    stroke: ANNOTATION_STROKE_BY_COLOR.red
  },
  {
    id: "yellow",
    label: "黄色",
    stroke: ANNOTATION_STROKE_BY_COLOR.yellow
  },
  {
    id: "green",
    label: "绿色",
    stroke: ANNOTATION_STROKE_BY_COLOR.green
  },
  {
    id: "blue",
    label: "蓝色",
    stroke: ANNOTATION_STROKE_BY_COLOR.blue
  }
] as const;

export const ANNOTATION_DRAW_TOOLS = ["rect", "ellipse", "arrow", "pen", "mosaic"] as const;

export type AnnotationDrawToolId = (typeof ANNOTATION_DRAW_TOOLS)[number];

export const TEXT_TOOL_ID = "text";

export type AnnotationToolId = AnnotationDrawToolId | typeof TEXT_TOOL_ID;

export const DEFAULT_ANNOTATION_STROKE_WIDTH = 3;
export const DEFAULT_MOSAIC_BLOCK_SIZE = 12;
export const DEFAULT_MOSAIC_BRUSH_RADIUS = 12;
export const TEXT_FONT_SIZE = 18;
export const TEXT_LINE_HEIGHT_RATIO = 1.4;
export const TEXT_FONT_WEIGHT = 600;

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

export interface TextAnnotation {
  kind: "text";
  color: AnnotationColorId;
  position: Point;
  text: string;
}

export type AnnotationItem =
  | RectAnnotation
  | EllipseAnnotation
  | ArrowAnnotation
  | PenAnnotation
  | MosaicAnnotation
  | TextAnnotation;

export function resolveAnnotationStrokeColor(color: AnnotationColorId): string {
  return ANNOTATION_STROKE_BY_COLOR[color];
}
