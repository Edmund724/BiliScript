import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readStyleFile, stripCssComments } from "../entry/css-token-test-utils.js";

const READER_STYLES_DIR = "packages/reader/src/styles";

interface RuleEntry {
  readonly file: string;
  readonly scopes: readonly string[];
  readonly selector: string;
  readonly body: string;
}

interface TouchActionDecl {
  readonly file: string;
  readonly scopes: readonly string[];
  readonly selector: string;
  readonly value: string;
  readonly specificity: readonly [number, number, number];
}

function listReaderStyleFiles(dir = READER_STYLES_DIR): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      result.push(...listReaderStyleFiles(rel));
    } else if (entry.name.endsWith(".css")) {
      result.push(rel);
    }
  }
  return result.sort();
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === delimiter && depth === 0) {
      parts.push(input.slice(start, i).trim().replace(/\s+/g, " "));
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim().replace(/\s+/g, " ");
  if (tail) parts.push(tail);
  return parts;
}

function parseRules(file: string, css: string): RuleEntry[] {
  const stripped = stripCssComments(css);
  const rules: RuleEntry[] = [];
  const stack: Array<{ prelude: string; start: number; isScope: boolean; isAtRule: boolean }> = [];
  let cursor = 0;
  let parenDepth = 0;

  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (parenDepth > 0) continue;
    if (ch === ";" && stack.length > 0 && !stack[stack.length - 1].isAtRule) {
      continue;
    }
    if (ch === "{") {
      const prelude = stripped.slice(cursor, i).trim().replace(/\s+/g, " ");
      const lastSemi = prelude.lastIndexOf(";");
      const cleanPrelude = lastSemi >= 0 ? prelude.slice(lastSemi + 1).trim() : prelude;
      stack.push({
        prelude: cleanPrelude,
        start: i + 1,
        isScope: cleanPrelude.startsWith("@scope"),
        isAtRule: cleanPrelude.startsWith("@")
      });
      cursor = i + 1;
      continue;
    }
    if (ch === "}") {
      const current = stack.pop();
      if (current && !current.isAtRule) {
        const scopes = stack.filter((frame) => frame.isScope).map((frame) => frame.prelude);
        rules.push({
          file,
          scopes,
          selector: current.prelude,
          body: stripped.slice(current.start, i)
        });
      }
      cursor = i + 1;
    }
  }
  return rules;
}

function extractTouchAction(body: string): string[] {
  const values: string[] = [];
  let braceDepth = 0;
  let start = 0;
  for (let i = 0; i <= body.length; i += 1) {
    const ch = body[i];
    if (ch === "{") {
      braceDepth += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      start = i + 1;
      continue;
    }
    if (braceDepth === 0 && (ch === ";" || i === body.length)) {
      const raw = body.slice(start, i).trim();
      start = i + 1;
      const colon = raw.indexOf(":");
      if (colon <= 0) continue;
      if (raw.slice(0, colon).trim().toLowerCase() === "touch-action") {
        values.push(raw.slice(colon + 1).trim().replace(/\s+/g, " "));
      }
    }
  }
  return values;
}

function compareSpec(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function calcSpecificity(selector: string): readonly [number, number, number] {
  let ids = 0;
  let classes = 0;
  let types = 0;
  let i = 0;

  while (i < selector.length) {
    const ch = selector[i];
    if (ch === "#") {
      ids += 1;
      i += 1;
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1;
      continue;
    }
    if (ch === ".") {
      classes += 1;
      i += 1;
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1;
      continue;
    }
    if (ch === "[") {
      classes += 1;
      const end = selector.indexOf("]", i);
      i = end === -1 ? selector.length : end + 1;
      continue;
    }
    if (ch === ":") {
      if (selector[i + 1] === ":") {
        types += 1;
        i += 2;
        while (i < selector.length && /[\w-]/.test(selector[i])) i += 1;
        continue;
      }
      i += 1;
      const nameStart = i;
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1;
      const name = selector.slice(nameStart, i).toLowerCase();
      if (selector[i] === "(") {
        let depth = 1;
        const argStart = i + 1;
        i += 1;
        while (i < selector.length && depth > 0) {
          if (selector[i] === "(") depth += 1;
          else if (selector[i] === ")") depth -= 1;
          i += 1;
        }
        const arg = selector.slice(argStart, i - 1);
        if (name === "where") continue;
        if (name === "is" || name === "not" || name === "has") {
          let best: readonly [number, number, number] = [0, 0, 0];
          for (const branch of splitTopLevel(arg, ",")) {
            const spec = calcSpecificity(branch);
            if (compareSpec(spec, best) > 0) best = spec;
          }
          ids += best[0];
          classes += best[1];
          types += best[2];
          continue;
        }
      }
      if (name !== "scope") {
        classes += 1;
      }
      continue;
    }
    if (ch === "*" || ch === " " || ch === ">" || ch === "+" || ch === "~") {
      i += 1;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      types += 1;
      while (i < selector.length && /[\w-]/.test(selector[i])) i += 1;
      continue;
    }
    i += 1;
  }

  return [ids, classes, types];
}

function collectTouchActionDecls(): TouchActionDecl[] {
  const decls: TouchActionDecl[] = [];
  for (const file of listReaderStyleFiles()) {
    const css = readStyleFile(file);
    for (const rule of parseRules(file, css)) {
      for (const value of extractTouchAction(rule.body)) {
        for (const selector of splitTopLevel(rule.selector, ",")) {
          decls.push({
            file,
            scopes: rule.scopes,
            selector,
            value,
            specificity: calcSpecificity(selector)
          });
        }
      }
    }
  }
  return decls;
}

describe("阅读器通用按钮 touch-action 级联契约", () => {
  const decls = collectTouchActionDecls();

  it("reader.css 在 @scope (#biliscript-reading-view) 内以零优先级 :where(button) 声明 manipulation", () => {
    const hit = decls.find(
      (d) =>
        d.file === "packages/reader/src/styles/reader.css" &&
        d.scopes.includes("@scope (#biliscript-reading-view)") &&
        d.selector === ":where(button)" &&
        d.value === "manipulation"
    );
    expect(hit, "reader.css 应存在 @scope (#biliscript-reading-view) :where(button) { touch-action: manipulation; }").toBeTruthy();
    expect(hit!.specificity).toEqual([0, 0, 0]);
  });

  it("components/buttons.css 以零优先级 :where(...) 覆盖通用按钮与独立页面按钮", () => {
    const hits = decls.filter(
      (d) =>
        d.file === "packages/reader/src/styles/components/buttons.css" &&
        d.value === "manipulation"
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.specificity[0] === 0 && h.specificity[1] === 0 && h.specificity[2] === 0)).toBe(true);
    const joined = hits.map((h) => h.selector).join(" ");
    expect(joined).toContain(".bs-btn");
    expect(joined).toContain(".biliscript-subpage-nav-btn");
    expect(joined).toContain(".onboarding-icon-btn");
    expect(joined).toContain(".confirm-dialog-confirm");
    expect(joined).toContain(".confirm-dialog-cancel");
  });

  it("不向宿主页面泄漏无作用域的通用 button touch-action 规则，且 manipulation 不带 !important", () => {
    const leaked = decls.filter(
      (d) => d.scopes.length === 0 && /(^|\s)(:where\()?\s*button\b/i.test(d.selector)
    );
    expect(leaked).toEqual([]);

    const importantManipulation = decls.filter(
      (d) => d.value.startsWith("manipulation") && d.value.includes("!important")
    );
    expect(importantManipulation).toEqual([]);
  });

  it("既有 touch-action: none 与 touch-action: pan-y 规则完整且优先级高于通用 :where(button)", () => {
    const requiredNone = [
      { file: "packages/reader/src/styles/reader-settings-rows.css", token: ".provider-row-drag-handle" },
      { file: "packages/reader/src/styles/reader-gate.css", token: ".biliscript-reading-resize-handle" },
      { file: "packages/reader/src/styles/reader.css", token: ".biliscript-ocr-frame" },
      { file: "packages/reader/src/styles/reader-chat.css", token: ".chat-thinking-track" }
    ];
    for (const item of requiredNone) {
      const hit = decls.find((d) => d.file === item.file && d.selector.includes(item.token) && d.value === "none");
      expect(hit, `${item.file} 缺少 ${item.token} 的 touch-action: none`).toBeTruthy();
      expect(compareSpec(hit!.specificity, [0, 0, 0])).toBeGreaterThan(0);
    }

    const requiredPanY = [
      { file: "packages/reader/src/styles/toggle-switch.css", token: ".biliscript-toggle-track" },
      { file: "packages/reader/src/styles/reader-settings-shell.css", token: ".biliscript-settings-segmented" },
      { file: "packages/reader/src/styles/reader-gate.css", token: ".biliscript-reading-tabs" },
      { file: "packages/reader/src/styles/reader-gate.css", token: ".agent-bridge-install-tabs" },
      { file: "packages/reader/src/styles/reader.css", token: ".biliscript-nw-plot" },
      { file: "packages/reader/src/styles/reader-chat.css", token: ".biliscript-md-table-mode-group" }
    ];
    for (const item of requiredPanY) {
      const hit = decls.find((d) => d.file === item.file && d.selector.includes(item.token) && d.value === "pan-y");
      expect(hit, `${item.file} 缺少 ${item.token} 的 touch-action: pan-y`).toBeTruthy();
      expect(compareSpec(hit!.specificity, [0, 0, 0])).toBeGreaterThan(0);
    }
  });
});
