import { state } from "@biliscript/reader/state/page-state";
import { resolveNodeDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import { BILISCRIPT_FONT_MONO, BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";

export type WidgetTheme = "light" | "dark";

export interface HostToWidgetInitMessage {
  type: "biliscript-widget:init";
  widgetId: string;
  html: string;
  theme: WidgetTheme;
  tokens: Record<string, string>;
}

export interface HostToWidgetThemeMessage {
  type: "biliscript-widget:theme";
  widgetId: string;
  theme: WidgetTheme;
  tokens: Record<string, string>;
}

export interface WidgetReadyMessage {
  type: "biliscript-widget:ready";
  widgetId: string;
}

export interface WidgetResizeMessage {
  type: "biliscript-widget:resize";
  widgetId: string;
  height: number;
}

export interface WidgetErrorMessage {
  type: "biliscript-widget:error";
  widgetId: string;
  message: string;
}

export interface WidgetSeekMessage {
  type: "biliscript-widget:seek";
  widgetId: string;
  seconds: number;
}

export interface WidgetEscapeMessage {
  type: "biliscript-widget:escape";
  widgetId: string;
}

export type WidgetToHostMessage =
  | WidgetReadyMessage
  | WidgetResizeMessage
  | WidgetErrorMessage
  | WidgetSeekMessage
  | WidgetEscapeMessage;

export interface WidgetThemeSnapshot {
  theme: WidgetTheme;
  tokens: Record<string, string>;
}

export const WIDGET_MIN_HEIGHT = 48;
export const WIDGET_MAX_HEIGHT = 450;
export const WIDGET_DEFAULT_HEIGHT = 160;
export const WIDGET_HANDSHAKE_TIMEOUT_MS = 1500;

type TokenSpec = readonly [
  token: string,
  lightHostVar: string,
  darkHostVar: string | null,
  lightFallback: string,
  darkFallback: string
];

const WIDGET_TOKEN_SPECS: readonly TokenSpec[] = [
  ["--background", "--biliscript-reader-surface", null, "#f3f5f7", "#0f1215"],
  ["--card", "--biliscript-reader-surface-2", null, "#ebedf0", "#181b1f"],
  ["--card-border", "--biliscript-reader-border", null, "#d7dae0", "#333840"],
  ["--border", "--biliscript-reader-border", null, "#d7dae0", "#333840"],
  ["--foreground", "--biliscript-reader-text", null, "#14171c", "#eaecef"],
  ["--muted-foreground", "--biliscript-reader-muted", null, "#4e5359", "#abb0b6"],
  ["--primary", "--biliscript-reader-accent", null, "#008cff", "#3d9bff"],
  ["--primary-foreground", "--biliscript-reader-on-fill", null, "#ffffff", "#0f1215"],
  ["--success", "--biliscript-reader-success", null, "#27833e", "#60bc71"],
  ["--warning", "--biliscript-primitive-color-amber-600", "--biliscript-primitive-color-amber-500", "#cc9626", "#f5a014"],
  ["--error", "--biliscript-reader-danger", null, "#be2a27", "#f16461"],
  ["--chart-1", "--biliscript-primitive-color-gemini-blue-light", "--biliscript-primitive-color-gemini-blue-dark", "#4285f4", "#669df6"],
  ["--chart-2", "--biliscript-primitive-color-green-500", "--biliscript-primitive-color-green-400", "#27833e", "#60bc71"],
  ["--chart-3", "--biliscript-primitive-color-amber-600", "--biliscript-primitive-color-gemini-amber-dark", "#cc9626", "#fdd663"],
  ["--chart-4", "--biliscript-primitive-color-gemini-purple-light", "--biliscript-primitive-color-gemini-purple-dark", "#9b72cb", "#b388ff"],
  ["--chart-5", "--biliscript-primitive-color-gemini-coral-light", "--biliscript-primitive-color-gemini-coral-dark", "#d96570", "#f28b82"],
  ["--chart-6", "--biliscript-primitive-color-rose-500", "--biliscript-primitive-color-red-400", "#e04a75", "#f16461"],
  ["--font-sans", "--biliscript-reader-font-sans", null, BILISCRIPT_FONT_SANS, BILISCRIPT_FONT_SANS],
  ["--font-mono", "--biliscript-reader-font-mono", null, BILISCRIPT_FONT_MONO, BILISCRIPT_FONT_MONO]
];

export const WIDGET_SEMANTIC_TOKEN_NAMES: readonly string[] = WIDGET_TOKEN_SPECS.map(([name]) => name);

export function clampWidgetHeight(height: unknown): number | null {
  if (typeof height !== "number" || !Number.isFinite(height)) {
    return null;
  }
  return Math.min(WIDGET_MAX_HEIGHT, Math.max(WIDGET_MIN_HEIGHT, Math.ceil(height)));
}

export function parseWidgetSeekSeconds(seconds: unknown): number | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return seconds === 0 ? 0 : seconds;
}

export function parseWidgetToHostMessage(data: unknown): WidgetToHostMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const candidate = data as Record<string, unknown>;
  const type = candidate.type;
  const widgetId = candidate.widgetId;
  if (typeof widgetId !== "string" || !widgetId) {
    return null;
  }
  if (type === "biliscript-widget:ready") {
    return { type, widgetId };
  }
  if (type === "biliscript-widget:resize") {
    if (typeof candidate.height !== "number" || !Number.isFinite(candidate.height)) {
      return null;
    }
    return { type, widgetId, height: candidate.height };
  }
  if (type === "biliscript-widget:error") {
    return {
      type,
      widgetId,
      message: typeof candidate.message === "string" ? candidate.message : "交互微件运行异常"
    };
  }
  if (type === "biliscript-widget:seek") {
    const seconds = parseWidgetSeekSeconds(candidate.seconds);
    if (seconds === null) {
      return null;
    }
    return { type, widgetId, seconds };
  }
  if (type === "biliscript-widget:escape") {
    return { type, widgetId };
  }
  return null;
}

export function resolveHostWidgetTheme(node: Element): WidgetTheme {
  const doc = resolveNodeDocument(node);
  const readingView = node.closest("#biliscript-reading-view") ?? doc.getElementById("biliscript-reading-view");
  const viewTheme = readingView?.getAttribute("data-theme");
  if (viewTheme === "dark" || viewTheme === "light") {
    return viewTheme;
  }
  const docTheme = doc.documentElement?.getAttribute("data-biliscript-reader-theme");
  if (docTheme === "dark" || docTheme === "light") {
    return docTheme;
  }
  return state.reader.readingTheme === "dark" ? "dark" : "light";
}

export function readHostWidgetThemeSnapshot(node: Element): WidgetThemeSnapshot {
  const theme = resolveHostWidgetTheme(node);
  const isDark = theme === "dark";
  const tokens: Record<string, string> = {};
  const doc = resolveNodeDocument(node);
  const win = resolveNodeWindow(node);
  const styleSource =
    node.closest("#biliscript-reading-view") ??
    doc.getElementById("biliscript-reading-view") ??
    node;

  let computed: CSSStyleDeclaration | null = null;
  if (typeof win?.getComputedStyle === "function") {
    try {
      computed = win.getComputedStyle(styleSource);
    } catch {
      computed = null;
    }
  }

  for (const [tokenName, lightVar, darkVar, lightFallback, darkFallback] of WIDGET_TOKEN_SPECS) {
    const hostVar = isDark && darkVar ? darkVar : lightVar;
    const value = computed?.getPropertyValue(hostVar).trim();
    tokens[tokenName] = value || (isDark ? darkFallback : lightFallback);
  }

  return { theme, tokens };
}
