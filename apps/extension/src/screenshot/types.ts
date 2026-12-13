export interface ViewportSize {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const RESIZE_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

export type ResizeHandle = (typeof RESIZE_HANDLES)[number];

export type ToolbarPlacement = "below" | "above" | "inside-bottom";

export interface ToolbarPosition {
  x: number;
  y: number;
  placement: ToolbarPlacement;
}

export interface SizeLabelPosition {
  x: number;
  y: number;
  inside: boolean;
}

export type ScreenshotTheme = "light" | "dark";
export type ScreenshotPalette = "flyme" | "editorial";

export interface ScreenshotOverlayHandle {
  cancel: (reason?: "user" | "resize" | "error") => void;
}

export interface ScreenshotOverlayOptions {
  doc: Document;
  win: Window;
  image: HTMLImageElement;
  theme: ScreenshotTheme;
  palette: ScreenshotPalette;
  onMount?: (handle: ScreenshotOverlayHandle) => void;
}

export type ScreenshotOverlayResult =
  | { kind: "confirm"; blob: Blob; rect: Rect; width?: number; height?: number }
  | { kind: "cancel"; reason: "user" | "resize" | "error" };

export function isResizeHandle(value: unknown): value is ResizeHandle {
  return (
    value === "nw" ||
    value === "n" ||
    value === "ne" ||
    value === "e" ||
    value === "se" ||
    value === "s" ||
    value === "sw" ||
    value === "w"
  );
}
