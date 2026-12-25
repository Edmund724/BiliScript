import { drawDiagram, errorFromDiagnostics, type DiagramPlugin } from "@mermaid-js/core";
import { CORE_DEFAULTS, type ResolvedConfig } from "@mermaid-js/core/config";
import { layered, layoutTitles, pxProfile } from "@mermaid-js/core/layout";
import { checkSource, DEFAULT_LIMITS } from "@mermaid-js/core/limits";
import { version } from "@mermaid-js/core/package.json";
import { diagramStart, firstPartyDetects, preprocess } from "@mermaid-js/core/preprocess";
import { assertInert } from "@mermaid-js/core/svg";
import { inlineSpans, tableMeasurer } from "@mermaid-js/core/text/runtime";
import { createTheme, loadTheme } from "@mermaid-js/core/theme";
import flowchart from "@mermaid-js/diagram-flowchart";
import sequence from "@mermaid-js/diagram-sequence";
import { isElementNode, resolveNodeDocument } from "../shared/cross-doc.js";
import { BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";
import { logWarnAlways } from "@biliscript/core/shared/logging";
import { MERMAID_BLOCK_ATTR, MERMAID_BLOCK_SELECTOR, MERMAID_SOURCE_SELECTOR } from "./markdown-block-constants.js";

export interface HydrateMermaidOptions {
  theme?: string;
  force?: boolean;
}

interface RenderedDiagram {
  svg: string;
  id: string;
}

const MERMAID_THEME_ATTR = "data-biliscript-mermaid-theme";
const MERMAID_UNSUPPORTED_MESSAGE = "不支持的图表类型，已显示源码";

const diagrams: readonly DiagramPlugin[] = [flowchart, sequence];
const securityLevel = "stricter";
const limits = { ...DEFAULT_LIMITS, maxEdges: 500 };
const SVG_CACHE_LIMIT = 40;
const svgCache = new Map<string, RenderedDiagram>();
const pendingRenders = new Map<string, Promise<RenderedDiagram | null>>();
let idSeq = 0;

async function draw(source: string, theme: string): Promise<RenderedDiagram | null> {
  checkSource(source, limits);
  const preprocessed = preprocess(source);
  const detects = firstPartyDetects(source, diagramStart(source, preprocessed), preprocessed);
  const plugin = diagrams.find((item) => detects(item.detector));
  if (!plugin) return null;

  const themeName = theme === "dark" ? "dark" : "default";
  const config: ResolvedConfig = {
    ...CORE_DEFAULTS,
    maxEdges: limits.maxEdges,
    securityLevel,
    theme: themeName,
    fontFamily: BILISCRIPT_FONT_SANS,
    ...(plugin.configDefaults && { [plugin.id]: { ...plugin.configDefaults, theme: themeName } })
  };
  const parsed = plugin.parse(source, { config, preprocessed, limits });
  const error = errorFromDiagnostics(source, [...preprocessed.diagnostics, ...parsed.diagnostics]);
  if (error) throw error;

  let id = `biliscript-mermaid-${++idSeq}`;
  while (source.includes(id)) id = `biliscript-mermaid-${++idSeq}`;
  const spec = await loadTheme(themeName);
  const diagramTheme = createTheme(spec, {
    themeVariables: { fontFamily: BILISCRIPT_FONT_SANS },
    ...(plugin.theme && { diagram: plugin.theme }),
    idPrefix: () => id
  });
  const warn = () => {};
  const { svg } = drawDiagram(plugin, parsed.model, {
    config,
    theme: diagramTheme,
    securityLevel,
    limits,
    units: pxProfile,
    measurer: tableMeasurer,
    inline: inlineSpans([], warn),
    layout: (graph) => layoutTitles(layered, graph, { config, warn }),
    idPrefix: id,
    rootId: id,
    version,
    warn
  });
  assertInert(svg, { securityLevel });
  return { svg, id };
}

function renderDiagram(source: string, theme: string): Promise<RenderedDiagram | null> {
  const cacheKey = `${theme}\u0000${source}`;
  const cached = svgCache.get(cacheKey);
  if (cached) {
    svgCache.delete(cacheKey);
    svgCache.set(cacheKey, cached);
    return Promise.resolve(cached);
  }
  const pending = pendingRenders.get(cacheKey);
  if (pending) return pending;
  const task = draw(source, theme).then((diagram) => {
    if (!diagram) return null;
    if (svgCache.size >= SVG_CACHE_LIMIT) {
      const oldest = svgCache.keys().next().value;
      if (oldest !== undefined) svgCache.delete(oldest);
    }
    svgCache.set(cacheKey, diagram);
    return diagram;
  }).finally(() => pendingRenders.delete(cacheKey));
  pendingRenders.set(cacheKey, task);
  return task;
}

function mountDiagram(block: Element, diagram: RenderedDiagram, theme: string): void {
  const freshId = `biliscript-mermaid-${++idSeq}`;
  const holder = resolveNodeDocument(block).createElement("div");
  holder.className = "biliscript-md-mermaid-svg";
  const template = holder.ownerDocument.createElement("template");
  template.innerHTML = diagram.svg.replaceAll(diagram.id, freshId);
  for (const link of template.content.querySelectorAll("a, image")) {
    link.removeAttribute("href");
  }
  holder.append(template.content);
  block.querySelector(".biliscript-md-mermaid-svg")?.remove();
  block.querySelector(".biliscript-md-mermaid-fallback")?.remove();
  block.appendChild(holder);
  block.setAttribute(MERMAID_BLOCK_ATTR, "done");
  block.setAttribute(MERMAID_THEME_ATTR, theme);
}

function setFallback(block: Element, message: string): void {
  block.querySelector(".biliscript-md-mermaid-svg")?.remove();
  block.querySelector(".biliscript-md-mermaid-fallback")?.remove();
  const note = resolveNodeDocument(block).createElement("div");
  note.className = "biliscript-md-mermaid-fallback";
  note.textContent = message;
  block.appendChild(note);
}

function markError(block: Element, theme: string): void {
  block.setAttribute(MERMAID_BLOCK_ATTR, "error");
  block.setAttribute(MERMAID_THEME_ATTR, theme);
  setFallback(block, "图表渲染失败，已显示源码");
}

function markUnsupported(block: Element, theme: string): void {
  block.setAttribute(MERMAID_BLOCK_ATTR, "unsupported");
  block.setAttribute(MERMAID_THEME_ATTR, theme);
  setFallback(block, MERMAID_UNSUPPORTED_MESSAGE);
}

function readSource(block: Element): string {
  return block.querySelector(MERMAID_SOURCE_SELECTOR + " code")?.textContent ?? "";
}

export async function hydrateMermaidPlaceholders(
  root: ParentNode,
  options: HydrateMermaidOptions = {}
): Promise<void> {
  const { theme = "light", force = false } = options;
  const blocks = Array.from(
    isElementNode(root) && root.matches(MERMAID_BLOCK_SELECTOR)
      ? [root, ...root.querySelectorAll(MERMAID_BLOCK_SELECTOR)]
      : root.querySelectorAll(MERMAID_BLOCK_SELECTOR)
  ).filter((block) => {
    if (block.getAttribute(MERMAID_BLOCK_ATTR) === "pending") {
      return true;
    }
    return force && block.getAttribute(MERMAID_THEME_ATTR) !== theme;
  });
  for (const block of blocks) {
    const source = readSource(block);
    if (!source.trim()) {
      continue;
    }
    try {
      const diagram = await renderDiagram(source, theme);
      if (diagram) mountDiagram(block, diagram, theme);
      else markUnsupported(block, theme);
    } catch (error) {
      markError(block, theme);
      logWarnAlways("[BILISCRIPT] mermaid 图表渲染失败：", error);
    }
  }
}
