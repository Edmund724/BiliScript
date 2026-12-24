import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

const ROOT = process.cwd();

const stylePaths = new Map<string, string>();
function collectStyleFiles(baseDir: string, currentDir = baseDir): void {
  for (const entry of readdirSync(join(ROOT, currentDir), { withFileTypes: true })) {
    const relFromRoot = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectStyleFiles(baseDir, relFromRoot);
      continue;
    }
    if (!entry.name.endsWith(".css")) continue;
    const key = relFromRoot.slice(baseDir.length + 1).replace(/\\/g, "/");
    if (stylePaths.has(key)) throw new Error("Duplicate style: " + key);
    stylePaths.set(key, relFromRoot);
  }
}
for (const dir of ["apps/extension/src/entry/styles", "packages/reader/src/styles"]) {
  collectStyleFiles(dir);
}

export function listStyleFiles(): string[] {
  return [...stylePaths.keys()].sort();
}

export function stylePath(name: string): string {
  const path = stylePaths.get(name);
  if (!path) throw new Error("Missing style: " + name);
  return path;
}

export function readStyleFile(relPath: string): string {
  return readFileSync(join(ROOT, relPath), "utf8");
}

const spacingTokens = new Map(
  [...readStyleFile("packages/reader/src/styles/tokens/spacing.css").matchAll(/(--[\w-]+):\s*([^;]+);/g)]
    .map((match) => [`var(${match[1]})`, match[2]])
);

export function resolveSpacing(value: string): number {
  const seen = new Set<string>();
  while (value.startsWith("var(")) {
    const next = spacingTokens.get(value);
    if (!next || seen.has(value)) throw new Error(`间距变量缺失或循环引用 ${value}`);
    seen.add(value);
    value = next;
  }
  expect(value).toMatch(/^\d+px$/);
  return Number.parseFloat(value);
}

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

export function stripCssCommentsKeepLines(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => {
    return match.replace(/[^\r\n]/g, " ");
  });
}

export function normalizeCss(css: string): string {
  return stripCssComments(css)
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")");
}

export function parseCssValue(raw: string) {
  const missingFallbacks: string[] = [];
  const items: string[] = [];
  const starts: number[] = [];
  let value = "";
  for (const part of raw.split(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?<![\w-])var\(|[(),])/i)) {
    if (part === "," && !starts.length) {
      items.push(value.trim());
      value = "";
      continue;
    }
    if (part.endsWith("(")) starts.push(value.length);
    value += part;
    if (part !== ")") continue;

    const start = starts.pop();
    if (start === undefined) throw new Error("CSS 值缺少左括号 " + raw);
    const call = value.slice(start);
    const variable = /^var\(\s*(--[\w-]+)\s*(?:,([\s\S]*))?\)$/i.exec(call);
    if (variable) {
      if (!variable[2]?.trim()) missingFallbacks.push(variable[1]);
      value = value.slice(0, start) + "var(" + variable[1] + ")";
    }
  }
  if (starts.length) throw new Error("CSS 值缺少右括号 " + raw);
  items.push(value.trim());
  return { value: items.join(", "), items, missingFallbacks };
}

export function extractBlock(css: string, tailSelector: string, headStartsWith?: string): string {
  const text = stripCssComments(css);
  const rules = text.match(/[^{}]+\{[^}]*\}/g) || [];
  const hit = rules.find((rule) => {
    const head = rule.split("{")[0].trim();
    return head.endsWith(tailSelector) && (!headStartsWith || head.startsWith(headStartsWith));
  });
  expect(hit, `应存在以 ${tailSelector} 结尾的规则块`).not.toBeUndefined();
  return hit!.split("{")[1];
}

export function extractDeclarations(css: string, property: string): { selector: string; value: string }[] {
  const text = stripCssComments(css);
  const rules = text.match(/[^{}]+\{[^}]*\}/g) || [];
  const results: { selector: string; value: string }[] = [];
  const regex = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;{}]+)`, "g");

  for (const rule of rules) {
    const [head, body] = rule.split("{");
    const selector = head.trim();
    let m: RegExpExecArray | null;
    while ((m = regex.exec(body)) !== null) {
      results.push({ selector, value: m[1].trim() });
    }
  }
  return results;
}
