export type WidgetVisibilityState = "visible" | "paused";

export interface WidgetVisibilityDetail {
  visibility: WidgetVisibilityState;
  paused: boolean;
}

export interface WidgetCanvasMetrics {
  width: number;
  height: number;
  dpr: number;
}

export type WidgetCanvasDraw = (
  ctx: CanvasRenderingContext2D,
  metrics: WidgetCanvasMetrics
) => void;

export interface WidgetSandboxApi {
  readonly state: Record<string, string | number | boolean>;
  readonly visibility: WidgetVisibilityState;
  readonly paused: boolean;
  setState(values: Record<string, string | number | boolean>): boolean;
  onTimeChange(callback: (seconds: number) => void): () => void;
  onVisibilityChange(callback: (detail: WidgetVisibilityDetail) => void): () => void;
  observeCanvas(canvas: HTMLCanvasElement, draw: WidgetCanvasDraw): () => void;
}

export const WIDGET_SANDBOX_BASE_CSS: string;
export const WIDGET_SANDBOX_BOOTSTRAP_JS: string;
