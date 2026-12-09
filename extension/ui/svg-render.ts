import { onActiveHostChange } from "../shared/active-host.js";
import { isElementNode, resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";
import { ensureGraphicCardToolbar } from "./graphic-card-shell.js";
import { renderUiIcon } from "./icon-registry.js";
import {
  SVG_BLOCK_ATTR,
  SVG_BLOCK_SELECTOR,
  SVG_SOURCE_SELECTOR
} from "./markdown-block-constants.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "./trigger-motion.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const SVG_STAGE_CLASS = "biliscript-md-svg-stage";
const SVG_GRAPHIC_CLASS = "biliscript-md-svg-graphic";
const SVG_FALLBACK_CLASS = "biliscript-md-svg-fallback";
const SVG_DIALOG_CLASS = "biliscript-md-svg-dialog";
const SVG_FALLBACK_MESSAGE = "SVG 渲染失败，已显示源码";
const SVG_DIALOG_CLOSE_ICON = renderUiIcon("close");

let activeSvgDialog: HTMLDialogElement | null = null;

onActiveHostChange(() => {
  if (!activeSvgDialog) {
    return;
  }
  const dialog = activeSvgDialog;
  activeSvgDialog = null;
  cancelTriggerExit(dialog);
  try {
    if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
  } catch {
  }
  try {
    dialog.remove();
  } catch {
  }
});

const MAX_SVG_ELEMENTS = 2000;
const MAX_SVG_DEPTH = 32;

const ALLOWED_SVG_TAGS = new Map<string, string>([
  ["svg", "svg"],
  ["g", "g"],
  ["defs", "defs"],
  ["symbol", "symbol"],
  ["use", "use"],
  ["title", "title"],
  ["desc", "desc"],
  ["style", "style"],
  ["path", "path"],
  ["rect", "rect"],
  ["circle", "circle"],
  ["ellipse", "ellipse"],
  ["line", "line"],
  ["polyline", "polyline"],
  ["polygon", "polygon"],
  ["text", "text"],
  ["tspan", "tspan"],
  ["textpath", "textPath"],
  ["lineargradient", "linearGradient"],
  ["radialgradient", "radialGradient"],
  ["stop", "stop"],
  ["pattern", "pattern"],
  ["clippath", "clipPath"],
  ["mask", "mask"],
  ["marker", "marker"],
  ["filter", "filter"],
  ["fegaussianblur", "feGaussianBlur"],
  ["fedropshadow", "feDropShadow"],
  ["feoffset", "feOffset"],
  ["feblend", "feBlend"],
  ["femerge", "feMerge"],
  ["femergenode", "feMergeNode"],
  ["fecolormatrix", "feColorMatrix"],
  ["feflood", "feFlood"],
  ["fecomposite", "feComposite"]
]);

const TEXT_ONLY_TAGS = new Set(["title", "desc"]);
const HREF_ALLOWED_TAGS = new Set(["use", "linearGradient", "radialGradient", "pattern", "textPath"]);

const ALLOWED_SVG_ATTRS = new Map<string, string>([
  ["id", "id"],
  ["class", "class"],
  ["role", "role"],
  ["aria-label", "aria-label"],
  ["aria-labelledby", "aria-labelledby"],
  ["aria-describedby", "aria-describedby"],
  ["aria-hidden", "aria-hidden"],
  ["lang", "lang"],
  ["style", "style"],
  ["viewbox", "viewBox"],
  ["preserveaspectratio", "preserveAspectRatio"],
  ["width", "width"],
  ["height", "height"],
  ["x", "x"],
  ["y", "y"],
  ["x1", "x1"],
  ["y1", "y1"],
  ["x2", "x2"],
  ["y2", "y2"],
  ["cx", "cx"],
  ["cy", "cy"],
  ["r", "r"],
  ["rx", "rx"],
  ["ry", "ry"],
  ["d", "d"],
  ["points", "points"],
  ["dx", "dx"],
  ["dy", "dy"],
  ["rotate", "rotate"],
  ["textlength", "textLength"],
  ["lengthadjust", "lengthAdjust"],
  ["startoffset", "startOffset"],
  ["method", "method"],
  ["spacing", "spacing"],
  ["pathlength", "pathLength"],
  ["gradientunits", "gradientUnits"],
  ["gradienttransform", "gradientTransform"],
  ["spreadmethod", "spreadMethod"],
  ["fx", "fx"],
  ["fy", "fy"],
  ["fr", "fr"],
  ["offset", "offset"],
  ["stop-color", "stop-color"],
  ["stop-opacity", "stop-opacity"],
  ["patternunits", "patternUnits"],
  ["patterncontentunits", "patternContentUnits"],
  ["patterntransform", "patternTransform"],
  ["clippathunits", "clipPathUnits"],
  ["maskunits", "maskUnits"],
  ["maskcontentunits", "maskContentUnits"],
  ["markerwidth", "markerWidth"],
  ["markerheight", "markerHeight"],
  ["markerunits", "markerUnits"],
  ["refx", "refX"],
  ["refy", "refY"],
  ["orient", "orient"],
  ["filterunits", "filterUnits"],
  ["primitiveunits", "primitiveUnits"],
  ["stddeviation", "stdDeviation"],
  ["in", "in"],
  ["in2", "in2"],
  ["result", "result"],
  ["mode", "mode"],
  ["values", "values"],
  ["type", "type"],
  ["flood-color", "flood-color"],
  ["flood-opacity", "flood-opacity"],
  ["operator", "operator"],
  ["k1", "k1"],
  ["k2", "k2"],
  ["k3", "k3"],
  ["k4", "k4"],
  ["edgemode", "edgeMode"],
  ["fill", "fill"],
  ["fill-opacity", "fill-opacity"],
  ["fill-rule", "fill-rule"],
  ["stroke", "stroke"],
  ["stroke-width", "stroke-width"],
  ["stroke-linecap", "stroke-linecap"],
  ["stroke-linejoin", "stroke-linejoin"],
  ["stroke-miterlimit", "stroke-miterlimit"],
  ["stroke-dasharray", "stroke-dasharray"],
  ["stroke-dashoffset", "stroke-dashoffset"],
  ["stroke-opacity", "stroke-opacity"],
  ["opacity", "opacity"],
  ["color", "color"],
  ["display", "display"],
  ["visibility", "visibility"],
  ["overflow", "overflow"],
  ["transform", "transform"],
  ["transform-origin", "transform-origin"],
  ["vector-effect", "vector-effect"],
  ["paint-order", "paint-order"],
  ["shape-rendering", "shape-rendering"],
  ["text-rendering", "text-rendering"],
  ["image-rendering", "image-rendering"],
  ["mix-blend-mode", "mix-blend-mode"],
  ["isolation", "isolation"],
  ["font-family", "font-family"],
  ["font-size", "font-size"],
  ["font-weight", "font-weight"],
  ["font-style", "font-style"],
  ["font-variant", "font-variant"],
  ["text-anchor", "text-anchor"],
  ["dominant-baseline", "dominant-baseline"],
  ["alignment-baseline", "alignment-baseline"],
  ["baseline-shift", "baseline-shift"],
  ["letter-spacing", "letter-spacing"],
  ["word-spacing", "word-spacing"],
  ["text-decoration", "text-decoration"],
  ["direction", "direction"],
  ["unicode-bidi", "unicode-bidi"],
  ["writing-mode", "writing-mode"],
  ["clip-path", "clip-path"],
  ["mask", "mask"],
  ["filter", "filter"],
  ["marker-start", "marker-start"],
  ["marker-mid", "marker-mid"],
  ["marker-end", "marker-end"],
  ["href", "href"]
]);

const ALLOWED_CSS_PROPERTIES = new Set([
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "color",
  "display",
  "visibility",
  "overflow",
  "transform",
  "transform-origin",
  "vector-effect",
  "paint-order",
  "shape-rendering",
  "text-rendering",
  "mix-blend-mode",
  "isolation",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "letter-spacing",
  "word-spacing",
  "text-decoration",
  "direction",
  "unicode-bidi",
  "writing-mode",
  "stop-color",
  "stop-opacity",
  "flood-color",
  "flood-opacity",
  "clip-path",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "x",
  "y",
  "width",
  "height",
  "max-width",
  "max-height"
]);

const URL_BEARING_ATTRS = new Set([
  "fill",
  "stroke",
  "clip-path",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
  "color",
  "stop-color",
  "flood-color"
]);

const INTERNAL_FRAGMENT_RE = /^#([A-Za-z_][A-Za-z0-9_.:-]*)$/;
const CUSTOM_PROP_NAME_RE = /^--[A-Za-z0-9_-]+$/;
const UNSAFE_CSS_VALUE_RE =
  /javascript\s*:|vbscript\s*:|expression\s*\(|-moz-binding|behavior\s*:|@import|(?:-webkit-)?image-set\s*\(|\b(?:image|cross-fade|src|element)\s*\(|(?:https?|data|blob|file|ftp|chrome-extension|moz-extension)\s*:|\/\//i;
const VIEWPORT_UNIT_RE = /\d(?:v[wh]|vmin|vmax|sv[wh]|lv[wh]|dv[wh])\b/i;

let svgIdSeq = 0;

function nextSvgRootId(): string {
  return `biliscript-svg-${++svgIdSeq}`;
}

function sanitizeIdToken(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

function mapSvgId(rawId: string, rootId: string, idMap: Map<string, string>): string {
  const mapped = idMap.get(rawId);
  if (mapped) {
    return mapped;
  }
  return `${rootId}-${sanitizeIdToken(rawId)}`;
}

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, "");
}

function sanitizeCssValue(
  rawValue: string,
  rootId: string,
  idMap: Map<string, string>
): string | null {
  const cleaned = stripControlChars(rawValue).trim();
  if (!cleaned || cleaned.includes("\\") || UNSAFE_CSS_VALUE_RE.test(cleaned)) {
    return null;
  }
  if (/url\s*\(/i.test(cleaned)) {
    let valid = true;
    const rewritten = cleaned.replace(/url\s*\(\s*([^)]*)\s*\)/gi, (_, innerRaw: string) => {
      const inner = innerRaw.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
      const match = INTERNAL_FRAGMENT_RE.exec(inner);
      if (!match || !match[1]) {
        valid = false;
        return "";
      }
      return `url(#${mapSvgId(match[1], rootId, idMap)})`;
    });
    if (!valid) {
      return null;
    }
    const strippedUrls = rewritten.replace(/url\s*\(#[^)]+\)/gi, "");
    if (/url\s*\(/i.test(strippedUrls)) {
      return null;
    }
    return rewritten;
  }
  return cleaned;
}

function splitSelectorList(selectorText: string): string[] {
  const result: string[] = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = "";
  for (let i = 0; i < selectorText.length; i += 1) {
    const ch = selectorText[i] ?? "";
    if (ch === "\\" && i + 1 < selectorText.length) {
      current += ch + (selectorText[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    }
    if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      if (current.trim()) {
        result.push(current.trim());
      }
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    result.push(current.trim());
  }
  return result;
}

function rewriteIdsInSelector(
  selector: string,
  rootId: string,
  idMap: Map<string, string>
): string {
  let out = "";
  let bracketDepth = 0;
  let quote = "";
  for (let i = 0; i < selector.length; ) {
    const ch = selector[i] ?? "";
    if (ch === "\\" && i + 1 < selector.length) {
      out += ch + (selector[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === quote) {
        quote = "";
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "#" && bracketDepth === 0) {
      let end = i + 1;
      while (end < selector.length && /[A-Za-z0-9_.:-]/.test(selector[end] ?? "")) {
        end += 1;
      }
      const rawId = selector.slice(i + 1, end);
      if (rawId) {
        out += `#${mapSvgId(rawId, rootId, idMap)}`;
        i = end;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function scopeSingleSelector(
  rawSelector: string,
  rootId: string,
  idMap: Map<string, string>
): string | null {
  const trimmed = rawSelector.trim();
  if (!trimmed) {
    return null;
  }
  const rewritten = rewriteIdsInSelector(trimmed, rootId, idMap);
  if (/^(?::root|:scope|svg)(?=$|[\s.#:[>+~])/i.test(rewritten)) {
    return rewritten.replace(/^(?::root|:scope|svg)/i, `#${rootId}`);
  }
  const rootPrefixRe = new RegExp(`^#${rootId}(?=$|[\\s.#:[>+~])`);
  if (rootPrefixRe.test(rewritten)) {
    return rewritten;
  }
  return `#${rootId} ${rewritten}`;
}

interface StyleRuleLike {
  type: number;
  selectorText?: string;
  style?: CSSStyleDeclaration;
  cssRules?: CSSRuleList;
  conditionText?: string;
  media?: MediaList;
}

function sanitizeStyleDeclaration(
  style: CSSStyleDeclaration,
  rootId: string,
  idMap: Map<string, string>
): string {
  const parts: string[] = [];
  for (let i = 0; i < style.length; i += 1) {
    const rawProp = style.item(i);
    if (!rawProp) {
      continue;
    }
    const prop = rawProp.toLowerCase();
    const isCustomProp = CUSTOM_PROP_NAME_RE.test(prop);
    if (!isCustomProp && !ALLOWED_CSS_PROPERTIES.has(prop)) {
      continue;
    }
    const rawValue = style.getPropertyValue(rawProp);
    const safeValue = sanitizeCssValue(rawValue, rootId, idMap);
    if (!safeValue) {
      continue;
    }
    if (
      (prop === "height" || prop === "max-height" || prop === "width" || prop === "max-width") &&
      VIEWPORT_UNIT_RE.test(safeValue)
    ) {
      continue;
    }
    const priority = style.getPropertyPriority(rawProp);
    parts.push(`${prop}:${safeValue}${priority ? ` !${priority}` : ""}`);
  }
  return parts.join(";");
}

function sanitizeCssRules(
  rules: CSSRuleList,
  rootId: string,
  idMap: Map<string, string>
): string {
  const out: string[] = [];
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i] as StyleRuleLike | undefined;
    if (!rule) {
      continue;
    }
    if (rule.type === 1 && typeof rule.selectorText === "string" && rule.style) {
      const scopedSelectors = splitSelectorList(rule.selectorText)
        .map((sel) => scopeSingleSelector(sel, rootId, idMap))
        .filter((sel): sel is string => Boolean(sel));
      if (scopedSelectors.length === 0) {
        continue;
      }
      const decls = sanitizeStyleDeclaration(rule.style, rootId, idMap);
      if (!decls) {
        continue;
      }
      out.push(`${scopedSelectors.join(",")}{${decls}}`);
      continue;
    }
    if (rule.type === 4 && rule.cssRules) {
      const mediaText = (rule.conditionText ?? rule.media?.mediaText ?? "").trim();
      if (!mediaText || UNSAFE_CSS_VALUE_RE.test(mediaText)) {
        continue;
      }
      const nested = sanitizeCssRules(rule.cssRules, rootId, idMap);
      if (nested) {
        out.push(`@media ${mediaText}{${nested}}`);
      }
      continue;
    }
    if (rule.type === 12 && rule.cssRules) {
      const condition = (rule.conditionText ?? "").trim();
      if (!condition || UNSAFE_CSS_VALUE_RE.test(condition)) {
        continue;
      }
      const nested = sanitizeCssRules(rule.cssRules, rootId, idMap);
      if (nested) {
        out.push(`@supports ${condition}{${nested}}`);
      }
    }
  }
  return out.join("");
}

function readCssRulesWithCleanup(
  cssText: string,
  targetDoc: Document,
  reader: (rules: CSSRuleList) => string
): string {
  const win = resolveNodeWindow(targetDoc) as Window & {
    CSSStyleSheet?: typeof CSSStyleSheet;
  };
  const SheetCtor = win?.CSSStyleSheet;
  if (typeof SheetCtor === "function") {
    try {
      const sheet = new SheetCtor();
      if (typeof sheet.replaceSync === "function") {
        sheet.replaceSync(cssText);
        return reader(sheet.cssRules);
      }
    } catch {
    }
  }
  const host = targetDoc.head ?? targetDoc.documentElement;
  if (!host) {
    return "";
  }
  const styleEl = targetDoc.createElement("style");
  styleEl.media = "not all";
  styleEl.textContent = cssText.replace(/@(?:import\b|\\)[^;{}]*(?:;|$)/gi, "");
  host.appendChild(styleEl);
  try {
    const sheet = styleEl.sheet;
    if (!sheet || !sheet.cssRules) {
      return "";
    }
    return reader(sheet.cssRules);
  } catch {
    return "";
  } finally {
    styleEl.remove();
  }
}

function sanitizeInlineStyleAttribute(
  rawStyle: string,
  rootId: string,
  idMap: Map<string, string>,
  targetDoc: Document
): string | null {
  const decls = readCssRulesWithCleanup(`svg{${rawStyle}}`, targetDoc, (rules) => {
    const first = rules[0] as StyleRuleLike | undefined;
    if (!first || first.type !== 1 || !first.style) {
      return "";
    }
    return sanitizeStyleDeclaration(first.style, rootId, idMap);
  });
  return decls || null;
}

function sanitizeStyleElementContent(
  rawCss: string,
  rootId: string,
  idMap: Map<string, string>,
  targetDoc: Document
): string {
  return readCssRulesWithCleanup(rawCss, targetDoc, (rules) =>
    sanitizeCssRules(rules, rootId, idMap)
  );
}

function collectIdMap(root: Element, rootId: string): Map<string, string> {
  const idMap = new Map<string, string>();
  const rootOldId = root.getAttribute("id")?.trim();
  if (rootOldId) {
    idMap.set(rootOldId, rootId);
  }
  const walk = (el: Element, depth: number): void => {
    if (depth > MAX_SVG_DEPTH) {
      return;
    }
    for (const child of Array.from(el.children)) {
      const canonical = ALLOWED_SVG_TAGS.get(child.localName.toLowerCase());
      if (!canonical) {
        continue;
      }
      const rawId = child.getAttribute("id")?.trim();
      if (rawId && !idMap.has(rawId)) {
        idMap.set(rawId, `${rootId}-${sanitizeIdToken(rawId)}`);
      }
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return idMap;
}

function parseNumericDimension(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(raw);
  if (!match || !match[1]) {
    return null;
  }
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function ensureXlinkNamespace(svgSource: string): string {
  if (!/\bxlink:[a-z]/i.test(svgSource) || /\bxmlns:xlink\s*=/i.test(svgSource)) {
    return svgSource;
  }
  return svgSource.replace(/(<)(svg\b)/i, '$1$2 xmlns:xlink="http://www.w3.org/1999/xlink"');
}

function parseSvgXml(source: string, targetDoc: Document): Element | null {
  const win = resolveNodeWindow(targetDoc) as Window & {
    DOMParser?: typeof DOMParser;
  };
  const ParserCtor =
    win?.DOMParser ?? (typeof DOMParser === "function" ? DOMParser : undefined);
  if (typeof ParserCtor !== "function") {
    return null;
  }
  const trimmed = ensureXlinkNamespace(source.replace(/^\uFEFF/, "").trim());
  if (!trimmed) {
    return null;
  }
  let parsed: Document;
  try {
    parsed = new ParserCtor().parseFromString(trimmed, "image/svg+xml");
  } catch {
    return null;
  }
  if (
    parsed.getElementsByTagName("parsererror").length > 0 ||
    parsed.getElementsByTagNameNS("*", "parsererror").length > 0
  ) {
    return null;
  }
  const root = parsed.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    return null;
  }
  return root;
}

export function sanitizeSvgMarkup(
  source: string,
  targetDoc: Document
): { element: SVGSVGElement; rootId: string } | null {
  const parsedRoot = parseSvgXml(source, targetDoc);
  if (!parsedRoot) {
    return null;
  }

  const rootId = nextSvgRootId();
  const idMap = collectIdMap(parsedRoot, rootId);
  let elementCount = 0;

  const cloneCleanElement = (src: Element, depth: number, isRoot: boolean): Element | null => {
    if (depth > MAX_SVG_DEPTH || elementCount >= MAX_SVG_ELEMENTS) {
      return null;
    }
    const canonicalTag = ALLOWED_SVG_TAGS.get(src.localName.toLowerCase());
    if (!canonicalTag) {
      return null;
    }
    if (!isRoot && canonicalTag === "svg") {
      return null;
    }
    elementCount += 1;
    const dest = targetDoc.createElementNS(SVG_NS, canonicalTag);

    let pendingXlinkHref: string | null = null;
    let hasExplicitHref = false;
    const ownRawId = src.getAttribute("id")?.trim() || "";

    for (const attr of Array.from(src.attributes)) {
      const lowerName = attr.name.toLowerCase();
      const localLower = attr.localName.toLowerCase();
      if (lowerName.startsWith("on") || localLower.startsWith("on")) {
        continue;
      }
      if (lowerName === "xmlns" || lowerName.startsWith("xmlns:")) {
        continue;
      }
      if (lowerName === "xlink:href") {
        pendingXlinkHref = attr.value;
        continue;
      }
      const canonicalAttr = ALLOWED_SVG_ATTRS.get(lowerName);
      if (!canonicalAttr) {
        continue;
      }
      const rawValue = attr.value;
      if (canonicalAttr === "id") {
        if (!isRoot) {
          const trimmedId = rawValue.trim();
          if (trimmedId) {
            dest.setAttribute("id", mapSvgId(trimmedId, rootId, idMap));
          }
        }
        continue;
      }
      if (canonicalAttr === "href") {
        if (!HREF_ALLOWED_TAGS.has(canonicalTag)) {
          continue;
        }
        const match = INTERNAL_FRAGMENT_RE.exec(rawValue.trim());
        if (!match || !match[1]) {
          continue;
        }
        if (canonicalTag === "use" && ownRawId && match[1] === ownRawId) {
          continue;
        }
        dest.setAttribute("href", `#${mapSvgId(match[1], rootId, idMap)}`);
        hasExplicitHref = true;
        continue;
      }
      if (canonicalAttr === "aria-labelledby" || canonicalAttr === "aria-describedby") {
        const mappedIds = rawValue
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((token) => idMap.get(token))
          .filter((token): token is string => Boolean(token));
        if (mappedIds.length > 0) {
          dest.setAttribute(canonicalAttr, mappedIds.join(" "));
        }
        continue;
      }
      if (canonicalAttr === "style") {
        const cleanStyle = sanitizeInlineStyleAttribute(rawValue, rootId, idMap, targetDoc);
        if (cleanStyle) {
          dest.setAttribute("style", cleanStyle);
        }
        continue;
      }
      if (isRoot && (canonicalAttr === "width" || canonicalAttr === "height")) {
        if (VIEWPORT_UNIT_RE.test(rawValue)) {
          continue;
        }
      }
      if (URL_BEARING_ATTRS.has(canonicalAttr)) {
        const safeVal = sanitizeCssValue(rawValue, rootId, idMap);
        if (safeVal) {
          dest.setAttribute(canonicalAttr, safeVal);
        }
        continue;
      }
      const cleanedVal = stripControlChars(rawValue);
      if (UNSAFE_CSS_VALUE_RE.test(cleanedVal)) {
        continue;
      }
      dest.setAttribute(canonicalAttr, cleanedVal);
    }

    if (!hasExplicitHref && pendingXlinkHref !== null && HREF_ALLOWED_TAGS.has(canonicalTag)) {
      const match = INTERNAL_FRAGMENT_RE.exec(pendingXlinkHref.trim());
      if (match && match[1] && !(canonicalTag === "use" && ownRawId && match[1] === ownRawId)) {
        dest.setAttribute("href", `#${mapSvgId(match[1], rootId, idMap)}`);
      }
    }

    if (canonicalTag === "style") {
      const safeCss = sanitizeStyleElementContent(src.textContent ?? "", rootId, idMap, targetDoc);
      if (!safeCss) {
        return null;
      }
      dest.textContent = safeCss;
      return dest;
    }

    if (TEXT_ONLY_TAGS.has(canonicalTag)) {
      dest.textContent = src.textContent ?? "";
      return dest;
    }

    for (const child of Array.from(src.childNodes)) {
      if (child.nodeType === 3) {
        if (child.nodeValue) {
          dest.appendChild(targetDoc.createTextNode(child.nodeValue));
        }
        continue;
      }
      if (child.nodeType === 1) {
        const cleanChild = cloneCleanElement(child as Element, depth + 1, false);
        if (cleanChild) {
          dest.appendChild(cleanChild);
        }
      }
    }

    return dest;
  };

  const cleanRoot = cloneCleanElement(parsedRoot, 0, true);
  if (!cleanRoot) {
    return null;
  }

  cleanRoot.setAttribute("id", rootId);
  const existingClass = cleanRoot.getAttribute("class")?.trim();
  cleanRoot.setAttribute(
    "class",
    existingClass ? `${existingClass} ${SVG_GRAPHIC_CLASS}` : SVG_GRAPHIC_CLASS
  );

  if (!cleanRoot.getAttribute("viewBox")) {
    const w = parseNumericDimension(cleanRoot.getAttribute("width"));
    const h = parseNumericDimension(cleanRoot.getAttribute("height"));
    if (w !== null && h !== null) {
      cleanRoot.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
  }

  return {
    element: cleanRoot as SVGSVGElement,
    rootId
  };
}

function parseViewBox(raw: string | null): { x: number; y: number; width: number; height: number } | null {
  if (!raw) {
    return null;
  }
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const x = parts[0];
  const y = parts[1];
  const width = parts[2];
  const height = parts[3];
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

function tightenSvgViewBox(svgElement: SVGSVGElement): void {
  if (typeof svgElement.getBBox !== "function") {
    return;
  }
  let bbox: DOMRect;
  try {
    bbox = svgElement.getBBox();
  } catch {
    return;
  }
  if (
    !bbox ||
    !Number.isFinite(bbox.x) ||
    !Number.isFinite(bbox.y) ||
    !Number.isFinite(bbox.width) ||
    !Number.isFinite(bbox.height) ||
    bbox.width <= 0 ||
    bbox.height <= 0
  ) {
    return;
  }
  const pad = Math.max(8, Math.min(16, Math.round(Math.max(bbox.width, bbox.height) * 0.025)));
  const currentVb = parseViewBox(svgElement.getAttribute("viewBox"));
  let x1: number;
  let y1: number;
  let nextW: number;
  let nextH: number;
  if (currentVb) {
    x1 = Math.max(currentVb.x, Math.floor(bbox.x - pad));
    y1 = Math.max(currentVb.y, Math.floor(bbox.y - pad));
    const x2 = Math.min(currentVb.x + currentVb.width, Math.ceil(bbox.x + bbox.width + pad));
    const y2 = Math.min(currentVb.y + currentVb.height, Math.ceil(bbox.y + bbox.height + pad));
    nextW = x2 - x1;
    nextH = y2 - y1;
    if (nextW <= 0 || nextH <= 0) {
      return;
    }
    const savedW = currentVb.width - nextW;
    const savedH = currentVb.height - nextH;
    if (savedW < 16 && savedH < 16 && nextW >= currentVb.width * 0.92 && nextH >= currentVb.height * 0.92) {
      return;
    }
  } else {
    x1 = Math.floor(bbox.x - pad);
    y1 = Math.floor(bbox.y - pad);
    nextW = Math.ceil(bbox.width + pad * 2);
    nextH = Math.ceil(bbox.height + pad * 2);
  }
  svgElement.setAttribute("viewBox", `${x1} ${y1} ${nextW} ${nextH}`);
  if (parseNumericDimension(svgElement.getAttribute("width")) !== null) {
    svgElement.setAttribute("width", String(nextW));
  }
  if (parseNumericDimension(svgElement.getAttribute("height")) !== null) {
    svgElement.setAttribute("height", String(nextH));
  }
}

function closeSvgDialog(
  dialog: HTMLDialogElement,
  trigger?: HTMLElement,
  restoreFocus = true
): void {
  if (dialog.hasAttribute("data-biliscript-closing")) {
    return;
  }
  const isCurrent = activeSvgDialog === dialog;
  if (isCurrent) {
    activeSvgDialog = null;
  }
  animateTriggerExit({
    target: dialog,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "bottom right",
    toScale: 0.94,
    durationMs: 140,
    onFinish: () => {
      if (typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove();
      if (isCurrent && activeSvgDialog === null && restoreFocus && trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
  });
}

function openSvgDialog(block: Element, trigger?: HTMLElement): void {
  const source = readSvgSource(block);
  if (!source.trim()) {
    return;
  }
  const doc = resolveNodeDocument(block);
  const sanitized = sanitizeSvgMarkup(source, doc);
  if (!sanitized) {
    return;
  }

  const inlineSvg = block.querySelector<SVGSVGElement>(`:scope > .${SVG_STAGE_CLASS} svg`);
  const inlineViewBox = inlineSvg?.getAttribute("viewBox");
  if (inlineViewBox && parseViewBox(inlineViewBox)) {
    sanitized.element.setAttribute("viewBox", inlineViewBox);
  }
  sanitized.element.removeAttribute("width");
  sanitized.element.removeAttribute("height");

  const previousDialog = activeSvgDialog;
  activeSvgDialog = null;
  if (previousDialog) {
    cancelTriggerExit(previousDialog);
    if (previousDialog.open && typeof previousDialog.close === "function") {
      previousDialog.close();
    }
    previousDialog.remove();
  }

  const dialog = doc.createElement("dialog");
  dialog.className = SVG_DIALOG_CLASS;
  dialog.setAttribute("closedby", "any");

  const titleId = `${sanitized.rootId}-dialog-title`;
  dialog.setAttribute("aria-labelledby", titleId);

  const header = doc.createElement("header");
  header.className = "biliscript-md-svg-dialog-header";
  const title = doc.createElement("h1");
  title.id = titleId;
  title.className = "biliscript-md-svg-dialog-title";
  title.textContent = "矢量图";

  const close = doc.createElement("button");
  close.type = "button";
  close.className = "biliscript-md-svg-dialog-close";
  close.setAttribute("aria-label", "关闭矢量图");
  close.setAttribute("title", "关闭");
  close.innerHTML = SVG_DIALOG_CLOSE_ICON;
  close.autofocus = true;
  close.addEventListener("click", () => closeSvgDialog(dialog, trigger, true));
  header.append(title, close);

  const body = doc.createElement("div");
  body.className = "biliscript-md-svg-dialog-body";
  const stage = doc.createElement("div");
  stage.className = `${SVG_STAGE_CLASS} biliscript-md-svg-dialog-stage`;
  stage.appendChild(sanitized.element);
  body.appendChild(stage);

  dialog.append(header, body);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeSvgDialog(dialog, trigger, true);
  });

  if (!Reflect.has(dialog, "closedBy")) {
    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e)) {
        pressedOutside = false;
        closeSvgDialog(dialog, trigger, true);
      }
    });
  }

  dialog.addEventListener("close", () => {
    const isCurrent = activeSvgDialog === dialog;
    if (isCurrent) {
      activeSvgDialog = null;
    }
    dialog.remove();
    if (isCurrent && trigger?.isConnected) {
      trigger.focus();
    }
  });

  activeSvgDialog = dialog;
  const host = block.closest("#biliscript-reading-view") || doc.body;
  host.querySelectorAll<HTMLElement>(`.${SVG_DIALOG_CLASS}[data-biliscript-closing="1"]`).forEach((el) => {
    cancelTriggerExit(el);
  });
  host.appendChild(dialog);
  dialog.showModal();
  animateTriggerEnter({
    target: dialog,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "bottom right",
    fromScale: 0.93,
    durationMs: 190
  });
}

function readSvgSource(block: Element): string {
  return block.querySelector(`${SVG_SOURCE_SELECTOR} code`)?.textContent ?? "";
}

function mountSvg(block: Element, svgElement: SVGSVGElement): void {
  const doc = resolveNodeDocument(block);
  const stage = doc.createElement("div");
  stage.className = SVG_STAGE_CLASS;
  stage.appendChild(svgElement);
  block.querySelector(`:scope > .${SVG_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${SVG_FALLBACK_CLASS}`)?.remove();
  block.appendChild(stage);
  tightenSvgViewBox(svgElement);
  block.setAttribute(SVG_BLOCK_ATTR, "done");
  ensureGraphicCardToolbar(block, {
    getSource: () => readSvgSource(block),
    expandLabel: "展开矢量图",
    onExpand: (trigger) => openSvgDialog(block, trigger)
  });
}

function markSvgError(block: Element): void {
  const doc = resolveNodeDocument(block);
  block.querySelector(`:scope > .${SVG_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${SVG_FALLBACK_CLASS}`)?.remove();
  const note = doc.createElement("div");
  note.className = SVG_FALLBACK_CLASS;
  note.textContent = SVG_FALLBACK_MESSAGE;
  block.appendChild(note);
  block.setAttribute(SVG_BLOCK_ATTR, "error");
  ensureGraphicCardToolbar(block, {
    getSource: () => readSvgSource(block)
  });
}

export function hydrateSvgPlaceholders(root: ParentNode): void {
  const blocks = Array.from(
    isElementNode(root) && root.matches(SVG_BLOCK_SELECTOR)
      ? [root, ...root.querySelectorAll(SVG_BLOCK_SELECTOR)]
      : root.querySelectorAll(SVG_BLOCK_SELECTOR)
  ).filter((block) => block.getAttribute(SVG_BLOCK_ATTR) === "pending");

  for (const block of blocks) {
    const source = readSvgSource(block);
    if (!source.trim()) {
      markSvgError(block);
      continue;
    }
    const sanitized = sanitizeSvgMarkup(source, resolveNodeDocument(block));
    if (!sanitized) {
      markSvgError(block);
      continue;
    }
    mountSvg(block, sanitized.element);
  }
}
