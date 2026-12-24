import fs from "node:fs";
import path from "node:path";

export const WIDGET_SANDBOX_TOKENS_PLACEHOLDER = "__BILISCRIPT_SANDBOX_TOKENS__";

export const SANDBOX_TOKEN_SOURCE_PATHS = Object.freeze({
  spacing: "packages/reader/src/styles/tokens/spacing.css",
  primitive: "packages/reader/src/styles/tokens-primitive.css",
  gate: "packages/reader/src/styles/reader-gate.css",
});

const FONT_SIZE_VARS = [
  "--biliscript-primitive-font-size-12",
  "--biliscript-primitive-font-size-14",
  "--biliscript-primitive-font-size-16",
  "--biliscript-primitive-font-size-18",
  "--biliscript-primitive-font-size-20",
];

const GAP_ALIAS_VARS = [
  ["--detail", "--bs-gap-detail"],
  ["--related", "--bs-gap-related"],
  ["--item", "--bs-gap-item"],
];

const RADIUS_SEMANTIC_VARS = [
  "--biliscript-radius-xs",
  "--biliscript-radius-sm",
  "--biliscript-radius-md",
  "--biliscript-radius-lg",
  "--biliscript-radius-pill",
  "--biliscript-radius-circle",
  "--biliscript-corner-shape",
];

const RADIUS_FALLBACK_VARS = [
  "--biliscript-radius-xs",
  "--biliscript-radius-sm",
  "--biliscript-radius-md",
  "--biliscript-radius-lg",
];

const SANDBOX_TO_READER_VAR = [
  ["--background", "--biliscript-reader-surface"],
  ["--card", "--biliscript-reader-surface-2"],
  ["--border", "--biliscript-reader-border"],
  ["--foreground", "--biliscript-reader-text"],
  ["--muted-foreground", "--biliscript-reader-muted"],
  ["--primary", "--biliscript-reader-accent"],
  ["--primary-foreground", "--biliscript-reader-on-fill"],
  ["--success", "--biliscript-reader-success"],
  ["--warning", "--biliscript-reader-warning"],
  ["--error", "--biliscript-reader-danger"],
  ["--font-sans", "--biliscript-reader-font-sans"],
  ["--font-mono", "--biliscript-reader-font-mono"],
];

const CHART_LIGHT_VARS = [
  ["--chart-1", "--biliscript-primitive-color-gemini-blue-light"],
  ["--chart-2", "--biliscript-primitive-color-green-500"],
  ["--chart-3", "--biliscript-primitive-color-amber-600"],
  ["--chart-4", "--biliscript-primitive-color-gemini-purple-light"],
  ["--chart-5", "--biliscript-primitive-color-gemini-coral-light"],
  ["--chart-6", "--biliscript-primitive-color-rose-500"],
];

const CHART_DARK_VARS = [
  ["--chart-1", "--biliscript-primitive-color-gemini-blue-dark"],
  ["--chart-2", "--biliscript-primitive-color-green-400"],
  ["--chart-3", "--biliscript-primitive-color-gemini-amber-dark"],
  ["--chart-4", "--biliscript-primitive-color-gemini-purple-dark"],
  ["--chart-5", "--biliscript-primitive-color-gemini-coral-dark"],
  ["--chart-6", "--biliscript-primitive-color-red-400"],
];

export function stripCssComments(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "'" || ch === "\"") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < css.length) {
        out += css[i];
        if (css[i] === "\\" && i + 1 < css.length) {
          out += css[i + 1];
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i += 2;
      while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractTopLevelBlocks(css) {
  const blocks = [];
  let i = 0;
  let start = 0;
  let depth = 0;
  let openIdx = -1;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "'" || ch === "\"") {
      const quote = ch;
      i += 1;
      while (i < css.length) {
        if (css[i] === "\\" && i + 1 < css.length) {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === ";" && depth === 0) {
      start = i + 1;
    } else if (ch === "{") {
      if (depth === 0) {
        openIdx = i;
      }
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && openIdx !== -1) {
        const prelude = css.slice(start, openIdx).trim();
        const body = css.slice(openIdx + 1, i);
        blocks.push({ prelude, body });
        openIdx = -1;
        start = i + 1;
      }
    }
    i += 1;
  }
  return blocks;
}

function parseCustomProps(blockBody) {
  const map = new Map();
  const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+)/g;
  for (const match of blockBody.matchAll(re)) {
    const name = match[1];
    const value = match[2].trim().replace(/\s+/g, " ");
    if (value) {
      map.set(name, value);
    }
  }
  return map;
}

function extractSelectorListProps(blocks, targetSelector, requiredProp) {
  const props = new Map();
  for (const block of blocks) {
    if (block.prelude.startsWith("@")) {
      continue;
    }
    const selectors = block.prelude.split(",").map((s) => s.trim());
    if (!selectors.includes(targetSelector)) {
      continue;
    }
    for (const [name, value] of parseCustomProps(block.body)) {
      props.set(name, value);
    }
  }
  if (props.size && (!requiredProp || props.has(requiredProp))) {
    return props;
  }
  throw new Error(
    `build-widget-sandbox-tokens: missing block for selector "${targetSelector}"` +
      (requiredProp ? ` containing "${requiredProp}"` : "")
  );
}

function extractCornerFallbackProps(blocks) {
  for (const block of blocks) {
    if (!/^@supports\s+not\s*\(\s*corner-shape\s*:\s*superellipse\(1\.25\)\s*\)/.test(block.prelude)) {
      continue;
    }
    const innerBlocks = extractTopLevelBlocks(block.body);
    return extractSelectorListProps(innerBlocks, "#biliscript-reading-view", "--biliscript-radius-xs");
  }
  throw new Error("build-widget-sandbox-tokens: missing @supports not (corner-shape: superellipse(1.25)) block");
}

function findVarEnd(input, start, label) {
  let depth = 1;
  let quote = "";
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\\") {
      i++;
    } else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (!depth) return i + 1;
    }
  }
  throw new Error("build-widget-sandbox-tokens: unclosed var() in " + label);
}

function resolveFromScope(expr, scopeMap, label) {
  const seen = new Set();
  function resolve(input) {
    const refs = /\bvar\(\s*(--[\w-]+)\s*([,)])/g;
    let result = "";
    let start = 0;
    let match;
    while ((match = refs.exec(input))) {
      const [, ref, delimiter] = match;
      const fallbackStart = refs.lastIndex;
      if (delimiter === ",") {
        refs.lastIndex = findVarEnd(input, fallbackStart, label);
      }
      result += input.slice(start, match.index);
      start = refs.lastIndex;
      if (seen.has(ref)) {
        throw new Error("build-widget-sandbox-tokens: circular token reference " + ref + " in " + label);
      }
      const next = scopeMap.get(ref);
      if (next === undefined) {
        if (delimiter !== ",") {
          throw new Error("build-widget-sandbox-tokens: unresolved token reference " + ref + " in " + label);
        }
        result += resolve(input.slice(fallbackStart, start - 1).trim());
        continue;
      }
      seen.add(ref);
      result += resolve(next);
      seen.delete(ref);
    }
    return result + input.slice(start);
  }
  return resolve(expr);
}

function requireResolved(scopeMap, name, label) {
  const raw = scopeMap.get(name);
  if (raw === undefined) {
    throw new Error(`build-widget-sandbox-tokens: missing "${name}" in ${label}`);
  }
  return resolveFromScope(raw, scopeMap, label);
}

function serializeDecls(entries) {
  return entries.map(([k, v]) => `${k}:${v}`).join(";");
}

function collectQuadrantDiff(baseResolved, targetScope, label) {
  const entries = [];
  for (const [sandboxName, readerVar] of SANDBOX_TO_READER_VAR) {
    const resolved = requireResolved(targetScope, readerVar, label);
    if (resolved !== baseResolved.get(sandboxName)) {
      entries.push([sandboxName, resolved]);
    }
  }
  return entries;
}

export function buildWidgetSandboxTokensCssFromSources({ spacingCss, primitiveCss, gateCss }) {
  const spacingBlocks = extractTopLevelBlocks(stripCssComments(spacingCss));
  const primitiveBlocks = extractTopLevelBlocks(stripCssComments(primitiveCss));
  const gateBlocks = extractTopLevelBlocks(stripCssComments(gateCss));

  const spacingProps = extractSelectorListProps(spacingBlocks, ":root", "--biliscript-primitive-space-4");
  const primitiveProps = extractSelectorListProps(primitiveBlocks, ":root", "--biliscript-primitive-color-blue-500");
  const baseDefs = new Map([...spacingProps, ...primitiveProps]);

  const flymeLightProps = extractSelectorListProps(gateBlocks, "#biliscript-reading-view", "--biliscript-reader-surface");
  const flymeDarkProps = extractSelectorListProps(gateBlocks, '#biliscript-reading-view[data-theme="dark"]', "--biliscript-reader-surface");
  const editorialLightProps = extractSelectorListProps(gateBlocks, '#biliscript-reading-view[data-palette="editorial"]', "--biliscript-reader-surface");
  const editorialDarkProps = extractSelectorListProps(gateBlocks, '#biliscript-reading-view[data-theme="dark"][data-palette="editorial"]', "--biliscript-reader-surface");
  const cornerFallbackProps = extractCornerFallbackProps(gateBlocks);

  const flymeLightScope = new Map([...baseDefs, ...flymeLightProps]);
  const flymeDarkScope = new Map([...flymeLightScope, ...flymeDarkProps]);
  const editorialLightScope = new Map([...flymeLightScope, ...editorialLightProps]);
  const editorialDarkScope = new Map([...flymeDarkScope, ...editorialLightProps, ...editorialDarkProps]);
  const cornerFallbackScope = new Map([...flymeLightScope, ...cornerFallbackProps]);

  const lightResolved = new Map();
  for (const [sandboxName, readerVar] of SANDBOX_TO_READER_VAR) {
    lightResolved.set(sandboxName, requireResolved(flymeLightScope, readerVar, "reader-gate.css (flyme light)"));
  }

  const rootEntries = [
    ["color-scheme", "light"],
    ...FONT_SIZE_VARS.map((name) => [name, requireResolved(baseDefs, name, "tokens-primitive.css")]),
    ...GAP_ALIAS_VARS.map(([alias, target]) => [alias, requireResolved(baseDefs, target, "tokens/spacing.css")]),
    ...RADIUS_SEMANTIC_VARS.map((name) => [name, requireResolved(flymeLightScope, name, "reader-gate.css (flyme light)")]),
    ["--card-border", "var(--border)"],
    ...SANDBOX_TO_READER_VAR.map(([sandboxName]) => [sandboxName, lightResolved.get(sandboxName)]),
    ...CHART_LIGHT_VARS.map(([alias, target]) => [alias, requireResolved(baseDefs, target, "tokens-primitive.css")]),
  ];

  const darkEntries = [
    ["color-scheme", "dark"],
    ...collectQuadrantDiff(lightResolved, flymeDarkScope, "reader-gate.css (flyme dark)"),
    ...CHART_DARK_VARS.map(([alias, target]) => [alias, requireResolved(baseDefs, target, "tokens-primitive.css")]),
  ];

  const editorialLightEntries = collectQuadrantDiff(
    lightResolved, editorialLightScope, "reader-gate.css (editorial light)"
  );

  const beforeEditorialDark = new Map([...lightResolved, ...darkEntries, ...editorialLightEntries]);
  const editorialDarkEntries = collectQuadrantDiff(
    beforeEditorialDark, editorialDarkScope, "reader-gate.css (editorial dark)"
  );

  const cornerFallbackEntries = RADIUS_FALLBACK_VARS.map((name) => [
    name,
    requireResolved(cornerFallbackScope, name, "reader-gate.css (@supports not corner-shape)"),
  ]);

  return (
    `:root{${serializeDecls(rootEntries)}}` +
    `:root.dark,:root[data-theme='dark']{${serializeDecls(darkEntries)}}` +
    `:root[data-palette='editorial']{${serializeDecls(editorialLightEntries)}}` +
    `:root.dark[data-palette='editorial'],:root[data-theme='dark'][data-palette='editorial']{${serializeDecls(editorialDarkEntries)}}` +
    `@supports not (corner-shape: superellipse(1.25)){:root{${serializeDecls(cornerFallbackEntries)}}}`
  );
}

export function buildWidgetSandboxTokensCss(repoRoot) {
  const spacingCss = fs.readFileSync(path.join(repoRoot, SANDBOX_TOKEN_SOURCE_PATHS.spacing), "utf8");
  const primitiveCss = fs.readFileSync(path.join(repoRoot, SANDBOX_TOKEN_SOURCE_PATHS.primitive), "utf8");
  const gateCss = fs.readFileSync(path.join(repoRoot, SANDBOX_TOKEN_SOURCE_PATHS.gate), "utf8");
  return buildWidgetSandboxTokensCssFromSources({ spacingCss, primitiveCss, gateCss });
}

export function injectWidgetSandboxTokens(templateHtml, repoRoot) {
  const firstIdx = templateHtml.indexOf(WIDGET_SANDBOX_TOKENS_PLACEHOLDER);
  if (firstIdx === -1) {
    throw new Error(
      `build-widget-sandbox-tokens: template missing placeholder "${WIDGET_SANDBOX_TOKENS_PLACEHOLDER}"`
    );
  }
  if (templateHtml.indexOf(WIDGET_SANDBOX_TOKENS_PLACEHOLDER, firstIdx + 1) !== -1) {
    throw new Error(
      `build-widget-sandbox-tokens: template contains duplicate placeholder "${WIDGET_SANDBOX_TOKENS_PLACEHOLDER}"`
    );
  }
  const tokensCss = buildWidgetSandboxTokensCss(repoRoot);
  if (/https?:\/\//i.test(tokensCss)) {
    throw new Error("build-widget-sandbox-tokens: generated token CSS must not contain external URLs");
  }
  const output = templateHtml.replace(WIDGET_SANDBOX_TOKENS_PLACEHOLDER, () => tokensCss);
  if (output.includes(WIDGET_SANDBOX_TOKENS_PLACEHOLDER)) {
    throw new Error("build-widget-sandbox-tokens: placeholder remained after injection");
  }
  return output;
}

export function resolveTokenValueFromCss(cssText, tokenName, scopeSelector = ":root") {
  const blocks = extractTopLevelBlocks(stripCssComments(cssText));
  const merged = extractSelectorListProps(blocks, ":root");
  if (scopeSelector !== ":root") {
    const modifiers = scopeSelector.match(/\[[^\]]+\]|\.dark/g) ?? [];
    if (modifiers.length > 1) {
      const parents = new Set(modifiers.map((modifier) => ":root" + modifier));
      for (const { prelude, body } of blocks) {
        if (!prelude.split(",").some((selector) => parents.has(selector.trim()))) continue;
        for (const [key, value] of parseCustomProps(body)) merged.set(key, value);
      }
    }
    for (const [key, value] of extractSelectorListProps(blocks, scopeSelector)) merged.set(key, value);
  }
  const raw = merged.get(tokenName);
  return raw === undefined ? undefined : resolveFromScope(raw, merged, scopeSelector);
}
