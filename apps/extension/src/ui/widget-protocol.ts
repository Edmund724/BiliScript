import { state } from "@biliscript/reader/state/page-state";
import { isRecord } from "@biliscript/core/shared/record";
import { resolveNodeDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import { BILISCRIPT_FONT_MONO, BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";

export type WidgetTheme = "light" | "dark";

export interface WidgetThemeSnapshot {
  theme: WidgetTheme;
  palette?: "flyme" | "editorial";
  tokens: Record<string, string>;
}

export interface HostToWidgetInitMessage extends WidgetThemeSnapshot {
  type: "biliscript-widget:init";
  widgetId: string;
  html: string;
  state: WidgetParameters;
  expanded?: boolean;
}

export interface HostToWidgetModeMessage {
  type: "biliscript-widget:mode";
  widgetId: string;
  expanded: boolean;
}

export interface HostToWidgetVisibilityMessage {
  type: "biliscript-widget:visibility";
  widgetId: string;
  paused: boolean;
}

export type WidgetParameters = Record<string, string | number | boolean>;

export interface HostToWidgetTimeMessage {
  type: "biliscript-widget:time";
  widgetId: string;
  seconds: number;
}

export interface HostToWidgetThemeMessage extends WidgetThemeSnapshot {
  type: "biliscript-widget:theme";
  widgetId: string;
}

export interface WidgetReadyMessage {
  type: "biliscript-widget:ready";
  widgetId: string;
}

export interface WidgetResizeMessage {
  type: "biliscript-widget:resize";
  widgetId: string;
  height: number;
  overflowX: boolean;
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

export type WidgetPortMessage =
  | { type: "biliscript-widget:state"; widgetId: string; state: WidgetParameters }
  | { type: "biliscript-widget:watch"; widgetId: string; enabled: boolean };

export type WidgetToHostMessage =
  | WidgetReadyMessage
  | WidgetResizeMessage
  | WidgetErrorMessage
  | WidgetSeekMessage
  | WidgetEscapeMessage;

export const WIDGET_MIN_HEIGHT = 48;
export const WIDGET_INLINE_MAX_HEIGHT = 480;
export const WIDGET_MAX_HEIGHT = 1200;
export const WIDGET_DEFAULT_HEIGHT = 160;
export const WIDGET_HANDSHAKE_TIMEOUT_MS = 1500;

type TokenSpec = readonly [
  token: string,
  lightHostVar: string,
  darkHostVar: string | null,
  lightFallback: string,
  darkFallback: string,
  editorialLight?: string,
  editorialDark?: string
];

const WIDGET_TOKEN_SPECS: readonly TokenSpec[] = [
  ["--background", "--biliscript-reader-surface", null, "oklch(0.985 0.002 255)", "oklch(0.180 0.008 255)", "oklch(0.982 0.005 95)", "oklch(0.268 0.004 107)"],
  ["--card", "--biliscript-reader-surface-2", null, "oklch(0.946 0.005 255)", "oklch(0.222 0.009 255)", "oklch(0.948 0.011 95)", "oklch(0.308 0.004 107)"],
  ["--card-border", "--biliscript-reader-border", null, "oklch(0.205 0.010 255 / 0.11)", "oklch(0.942 0.005 255 / 0.12)", "oklch(0.191 0.002 107 / 0.09)", "oklch(0.948 0.011 95 / 0.11)"],
  ["--border", "--biliscript-reader-border", null, "oklch(0.205 0.010 255 / 0.11)", "oklch(0.942 0.005 255 / 0.12)", "oklch(0.191 0.002 107 / 0.09)", "oklch(0.948 0.011 95 / 0.11)"],
  ["--foreground", "--biliscript-reader-text", null, "oklch(0.205 0.010 255)", "oklch(0.942 0.005 255)", "oklch(0.191 0.002 107)", "oklch(0.948 0.011 95)"],
  ["--muted-foreground", "--biliscript-reader-muted", null, "oklch(0.440 0.012 255)", "oklch(0.755 0.010 255)", "oklch(0.405 0.007 95)", "oklch(0.807 0.014 97)"],
  ["--primary", "--biliscript-reader-accent", null, "oklch(0.544 0.186 256)", "oklch(0.6824 0.1717 252.91)", "oklch(0.564 0.140 38)", "oklch(0.718 0.121 39)"],
  ["--primary-foreground", "--biliscript-reader-on-fill", null, "oklch(1 0 0)", "oklch(0.180 0.008 255)", "oklch(1 0 0)", "oklch(0.268 0.004 107)"],
  ["--success", "--biliscript-reader-success", null, "oklch(0.495 0.130 148)", "oklch(0.720 0.140 148)", "oklch(0.495 0.055 150)", "oklch(0.720 0.051 150)"],
  ["--warning", "--biliscript-reader-warning", null, "oklch(0.528 0.110 68)", "oklch(0.765 0.155 72)"],
  ["--error", "--biliscript-reader-danger", null, "oklch(0.525 0.185 27)", "oklch(0.680 0.175 24)", "oklch(0.525 0.185 27)", "oklch(0.700 0.170 22)"],
  ["--chart-1", "--biliscript-primitive-color-gemini-blue-light", "--biliscript-primitive-color-gemini-blue-dark", "oklch(0.625 0.175 258)", "oklch(0.700 0.155 258)"],
  ["--chart-2", "--biliscript-primitive-color-green-500", "--biliscript-primitive-color-green-400", "oklch(0.495 0.130 148)", "oklch(0.720 0.140 148)"],
  ["--chart-3", "--biliscript-primitive-color-amber-600", "--biliscript-primitive-color-gemini-amber-dark", "oklch(0.528 0.110 68)", "oklch(0.885 0.130 92)"],
  ["--chart-4", "--biliscript-primitive-color-gemini-purple-light", "--biliscript-primitive-color-gemini-purple-dark", "oklch(0.610 0.145 302)", "oklch(0.705 0.180 296)"],
  ["--chart-5", "--biliscript-primitive-color-gemini-coral-light", "--biliscript-primitive-color-gemini-coral-dark", "oklch(0.625 0.145 14)", "oklch(0.725 0.130 22)"],
  ["--chart-6", "--biliscript-primitive-color-rose-500", "--biliscript-primitive-color-red-400", "oklch(0.605 0.185 8)", "oklch(0.680 0.175 24)"],
  ["--font-sans", "--biliscript-reader-font-sans", null, BILISCRIPT_FONT_SANS, BILISCRIPT_FONT_SANS],
  ["--font-mono", "--biliscript-reader-font-mono", null, BILISCRIPT_FONT_MONO, BILISCRIPT_FONT_MONO]
];

export const WIDGET_SEMANTIC_TOKEN_NAMES: readonly string[] = WIDGET_TOKEN_SPECS.map(([name]) => name);

export function clampWidgetHeight(height: unknown, expanded = true): number | null {
  if (typeof height !== "number" || !Number.isFinite(height)) {
    return null;
  }
  const maxHeight = expanded ? WIDGET_MAX_HEIGHT : WIDGET_INLINE_MAX_HEIGHT;
  return Math.min(maxHeight, Math.max(WIDGET_MIN_HEIGHT, Math.ceil(height)));
}

export function clampInlineWidgetHeight(height: unknown): number | null {
  return clampWidgetHeight(height, false);
}

export function parseWidgetSeekSeconds(seconds: unknown): number | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return seconds === 0 ? 0 : seconds;
}

function parseWidgetParameters(value: unknown): WidgetParameters | null {
  if (!isRecord(value)) return null;
  if (Object.prototype.toString.call(value) !== "[object Object]") return null;
  const entries = Object.entries(value);
  if (entries.length > 32) return null;
  const state: WidgetParameters = {};
  for (const [key, item] of entries) {
    if (!key.trim() || key.length > 48 || key === "__proto__" || key === "prototype" || key === "constructor") return null;
    const valid = typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item)) ||
      (typeof item === "string" && item.length <= 256);
    if (!valid) return null;
    state[key] = item;
  }
  return new TextEncoder().encode(JSON.stringify(state)).byteLength <= 4096 ? state : null;
}

export function parseWidgetPortMessage(data: unknown, widgetId: string): WidgetPortMessage | null {
  if (!isRecord(data) || data.widgetId !== widgetId) return null;
  const { type, state, enabled } = data;
  if (type === "biliscript-widget:watch" && typeof enabled === "boolean") return { type, widgetId, enabled };
  if (type !== "biliscript-widget:state") return null;
  const snapshot = parseWidgetParameters(state);
  return snapshot ? { type, widgetId, state: snapshot } : null;
}

export function parseWidgetToHostMessage(candidate: unknown): WidgetToHostMessage | null {
  if (!isRecord(candidate)) return null;
  const { type, widgetId } = candidate;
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
    return { type, widgetId, height: candidate.height, overflowX: candidate.overflowX === true };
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

  const hostPalette = styleSource.getAttribute("data-palette") ??
    doc.documentElement?.getAttribute("data-biliscript-reader-palette") ??
    state.reader.readingPalette;
  const palette = hostPalette === "editorial" ? "editorial" : "flyme";
  let computed: CSSStyleDeclaration | null = null;
  if (typeof win?.getComputedStyle === "function") {
    try {
      computed = win.getComputedStyle(styleSource);
    } catch {
      computed = null;
    }
  }

  for (const [tokenName, lightVar, darkVar, lightFallback, darkFallback, editorialLight, editorialDark] of WIDGET_TOKEN_SPECS) {
    const hostVar = isDark && darkVar ? darkVar : lightVar;
    const value = computed?.getPropertyValue(hostVar).trim();
    const editorial = palette === "editorial" && (isDark ? editorialDark : editorialLight);
    tokens[tokenName] = value || editorial || (isDark ? darkFallback : lightFallback);
  }

  return { theme, palette, tokens };
}
