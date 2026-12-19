import { hydrateMathPlaceholders } from "@biliscript/reader/ui/math-render";
import { hydrateMermaidPlaceholders } from "@biliscript/reader/ui/mermaid-render";
import { sanitizeSvgMarkup } from "@biliscript/reader/ui/svg-render";
import {
  MATH_BLOCK_ATTR,
  MERMAID_BLOCK_ATTR,
  MERMAID_SOURCE_CLASS
} from "@biliscript/reader/ui/markdown-block-constants";

type RichMediaKind = "math" | "mermaid" | "svg";

interface RichMediaThemePayload {
  isDark: boolean;
  isEditorial: boolean;
  canvas: string;
  card: string;
  textPrimary: string;
  textSecondary: string;
  border: string;
  accent: string;
  bodySize: number;
  bodyLineHeight: number;
  captionSize: number;
}

interface RenderBlockPayload {
  kind: RichMediaKind;
  source: string;
  maxWidthPx: number;
  theme: RichMediaThemePayload;
}

interface RichMediaHostBridge {
  onReady?: () => void;
  onBlockRendered(requestId: string, width: number, height: number, errorMessage: string): void;
}

declare global {
  interface Window {
    BiliScriptRichMediaHost?: RichMediaHostBridge;
    __biliscriptRenderBlock?: (requestId: string, payloadJson: string) => void;
    __biliscriptRichMediaReady?: boolean;
  }
}

const DEFAULT_MAX_WIDTH_CSS = 360;
const MIN_WIDTH_CSS = 120;

function resolveDpr(): number {
  const raw = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 1;
}

function applyTheme(theme: RichMediaThemePayload, maxWidthCss: number): void {
  const root = document.documentElement;
  root.dataset.theme = theme.isDark ? "dark" : "light";
  root.dataset.palette = theme.isEditorial ? "editorial" : "flyme";
  root.style.setProperty("--rm-canvas", theme.canvas || "#f3f5f7");
  root.style.setProperty("--rm-card", theme.card || "#ffffff");
  root.style.setProperty("--rm-text-primary", theme.textPrimary || "#14171c");
  root.style.setProperty("--rm-text-secondary", theme.textSecondary || "#4e5359");
  root.style.setProperty("--rm-border", theme.border || "#14171c1c");
  root.style.setProperty("--rm-accent", theme.accent || "#006cd8");
  root.style.setProperty("--rm-body-size", `${theme.bodySize}px`);
  root.style.setProperty("--rm-line-height", String(theme.bodyLineHeight / theme.bodySize));
  root.style.setProperty("--rm-caption-size", `${theme.captionSize}px`);
  root.style.setProperty("--rm-max-width", `${maxWidthCss}px`);
  document.body.style.background = theme.card || "#ffffff";
  document.body.style.color = theme.textPrimary || "#14171c";
}

function parseViewBoxWidth(viewBox: string | null): number | null {
  if (!viewBox) {
    return null;
  }
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  const width = parts[2];
  if (parts.length !== 4 || width === undefined || !Number.isFinite(width) || width <= 0) {
    return null;
  }
  return width;
}

function parseNumericAttr(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value);
  if (!match || !match[1]) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function fitSvgToWidth(svg: SVGSVGElement, availableCssWidth: number): void {
  const explicitW = parseNumericAttr(svg.getAttribute("width"));
  const vbW = parseViewBoxWidth(svg.getAttribute("viewBox"));
  const intrinsicW = explicitW ?? vbW;
  if (intrinsicW !== null && intrinsicW > availableCssWidth) {
    svg.style.width = `${availableCssWidth}px`;
    svg.style.height = "auto";
    return;
  }
  if (explicitW === null && vbW !== null) {
    const targetW = vbW < 180 ? vbW : Math.min(vbW, availableCssWidth);
    svg.style.width = `${targetW}px`;
    svg.style.height = "auto";
  }
}

async function waitForLayoutAndFonts(stage: HTMLElement): Promise<void> {
  void stage.offsetHeight;
  const fontsReady = document.fonts?.ready;
  if (fontsReady) {
    await Promise.race([
      fontsReady.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 150);
      })
    ]);
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, 48);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          clearTimeout(timer);
          finish();
        });
      });
    }
  });
}

function renderMathBlock(stage: HTMLElement, source: string): string | null {
  const trimmed = source.trim();
  if (!trimmed) {
    return "Empty math expression";
  }
  const block = document.createElement("div");
  block.className = "biliscript-md-math biliscript-md-math-block";
  block.setAttribute(MATH_BLOCK_ATTR, "block");
  block.setAttribute("data-tex", trimmed);
  stage.appendChild(block);
  hydrateMathPlaceholders(stage);
  if (block.getAttribute("data-biliscript-math-status") !== "done") {
    return "Math rendering failed";
  }
  const errorNode = block.querySelector(".katex-error");
  if (errorNode) {
    return errorNode.getAttribute("title") || errorNode.textContent || "Invalid math expression";
  }
  if (!block.querySelector("math")) {
    return "MathML output missing";
  }
  return null;
}

async function renderMermaidBlock(
  stage: HTMLElement,
  source: string,
  theme: RichMediaThemePayload,
  availableCssWidth: number
): Promise<string | null> {
  const trimmed = source.trim();
  if (!trimmed) {
    return "Empty Mermaid diagram";
  }
  const block = document.createElement("div");
  block.className = "biliscript-md-mermaid";
  block.setAttribute(MERMAID_BLOCK_ATTR, "pending");
  const pre = document.createElement("pre");
  pre.className = MERMAID_SOURCE_CLASS;
  const code = document.createElement("code");
  code.textContent = trimmed;
  pre.appendChild(code);
  block.appendChild(pre);
  stage.appendChild(block);

  await hydrateMermaidPlaceholders(stage, {
    theme: theme.isDark ? "dark" : "light",
    force: true
  });

  const status = block.getAttribute(MERMAID_BLOCK_ATTR);
  if (status !== "done") {
    const fallback = block.querySelector(".biliscript-md-mermaid-fallback")?.textContent?.trim();
    return fallback || `Mermaid rendering failed (${status ?? "unknown"})`;
  }
  const svg = block.querySelector<SVGSVGElement>(".biliscript-md-mermaid-svg svg");
  if (!svg) {
    return "Mermaid SVG output missing";
  }
  svg.style.background = "transparent";
  fitSvgToWidth(svg, availableCssWidth);
  return null;
}

function renderSvgBlock(
  stage: HTMLElement,
  source: string,
  availableCssWidth: number
): string | null {
  const trimmed = source.trim();
  if (!trimmed) {
    return "Empty SVG markup";
  }
  const sanitized = sanitizeSvgMarkup(trimmed, document);
  if (!sanitized) {
    return "Invalid or disallowed SVG markup";
  }
  const wrapper = document.createElement("div");
  wrapper.className = "biliscript-md-svg-stage";
  fitSvgToWidth(sanitized.element, availableCssWidth);
  wrapper.appendChild(sanitized.element);
  stage.appendChild(wrapper);
  return null;
}

function notifyHost(requestId: string, width: number, height: number, errorMessage: string): void {
  const bridge = window.BiliScriptRichMediaHost;
  if (bridge && typeof bridge.onBlockRendered === "function") {
    bridge.onBlockRendered(requestId, width, height, errorMessage);
  }
}

async function renderBlock(requestId: string, payloadJson: string): Promise<void> {
  const stage = document.getElementById("stage");
  if (!stage) {
    notifyHost(requestId, 0, 0, "Missing #stage element");
    return;
  }

  let payload: RenderBlockPayload;
  try {
    payload = JSON.parse(payloadJson) as RenderBlockPayload;
  } catch (error) {
    notifyHost(requestId, 0, 0, error instanceof Error ? error.message : "Invalid render payload");
    return;
  }

  const dpr = resolveDpr();
  const maxWidthPx =
    typeof payload.maxWidthPx === "number" && Number.isFinite(payload.maxWidthPx) && payload.maxWidthPx > 0
      ? payload.maxWidthPx
      : DEFAULT_MAX_WIDTH_CSS * dpr;
  const maxWidthCss = Math.max(MIN_WIDTH_CSS, Math.floor(maxWidthPx / dpr));

  applyTheme(payload.theme, maxWidthCss);
  stage.replaceChildren();
  const stageStyle = getComputedStyle(stage);
  const stagePadding = Number.parseFloat(stageStyle.paddingLeft) + Number.parseFloat(stageStyle.paddingRight);
  const availableCssWidth = Math.max(64, maxWidthCss - stagePadding);

  let errorMessage: string | null = null;
  try {
    if (payload.kind === "math") {
      errorMessage = renderMathBlock(stage, payload.source);
    } else if (payload.kind === "mermaid") {
      errorMessage = await renderMermaidBlock(stage, payload.source, payload.theme, availableCssWidth);
    } else if (payload.kind === "svg") {
      errorMessage = renderSvgBlock(stage, payload.source, availableCssWidth);
    } else {
      errorMessage = `Unsupported rich-media kind: ${String(payload.kind)}`;
    }
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
  }

  if (errorMessage) {
    stage.replaceChildren();
    notifyHost(requestId, 0, 0, errorMessage);
    return;
  }

  await waitForLayoutAndFonts(stage);

  const rect = stage.getBoundingClientRect();
  const measuredCssWidth = Math.max(1, Math.min(maxWidthCss, Math.max(rect.width, stage.scrollWidth)));
  const measuredCssHeight = Math.max(1, Math.max(rect.height, stage.scrollHeight));
  const outWidth = Math.ceil(measuredCssWidth * dpr);
  const outHeight = Math.ceil(measuredCssHeight * dpr);
  notifyHost(requestId, outWidth, outHeight, "");
}

window.__biliscriptRenderBlock = (requestId: string, payloadJson: string) => {
  void renderBlock(requestId, payloadJson);
};
window.__biliscriptRichMediaReady = true;
window.BiliScriptRichMediaHost?.onReady?.();
