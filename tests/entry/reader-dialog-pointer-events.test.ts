import { describe, expect, it } from "vitest";
import { listStyleFiles, readStyleFile, stripCssComments, stylePath } from "./css-token-test-utils.js";

interface StyleBlock {
  readonly selector: string;
  readonly body: string;
}

function parseStyleBlocks(css: string): StyleBlock[] {
  const stripped = stripCssComments(css);
  const blocks: StyleBlock[] = [];
  const stack: Array<{ selector: string; start: number }> = [];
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
    if (parenDepth > 0) {
      continue;
    }
    if (ch === "{") {
      const selector = stripped.slice(cursor, i).trim().replace(/\s+/g, " ");
      stack.push({ selector, start: i + 1 });
      cursor = i + 1;
      continue;
    }
    if (ch === "}") {
      const current = stack.pop();
      if (current) {
        blocks.push({
          selector: current.selector,
          body: stripped.slice(current.start, i)
        });
      }
      cursor = i + 1;
    }
  }
  return blocks;
}

function splitSelectors(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(selectorList.slice(start, i).trim().replace(/\s+/g, " "));
      start = i + 1;
    }
  }
  const tail = selectorList.slice(start).trim().replace(/\s+/g, " ");
  if (tail) parts.push(tail);
  return parts;
}

function selectorSubject(selector: string): string {
  return selector.split(/[\s>+~]+/).filter(Boolean).pop() ?? "";
}

function extractDeclarations(body: string): Array<{ prop: string; value: string }> {
  const result: Array<{ prop: string; value: string }> = [];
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
      result.push({
        prop: raw.slice(0, colon).trim().toLowerCase(),
        value: raw.slice(colon + 1).trim().replace(/\s+/g, " ")
      });
    }
  }
  return result;
}

function auditReaderGateDialogHost(gateCss: string): string[] {
  const blocks = parseStyleBlocks(gateCss);
  const violations: string[] = [];

  const hostDisablesPointerEvents = blocks.some((block) =>
    splitSelectors(block.selector).some((sel) => sel === 'body[data-biliscript-reader-mode="1"] #biliscript-reading-view') &&
    extractDeclarations(block.body).some((decl) => decl.prop === "pointer-events" && decl.value.startsWith("none"))
  );
  if (!hostDisablesPointerEvents) {
    return violations;
  }

  const restoreDecls = blocks.flatMap((block) => {
    const matchesDialogHost = splitSelectors(block.selector).some(
      (sel) => sel === 'body[data-biliscript-reader-mode="1"] #biliscript-reading-view dialog[open]'
    );
    if (!matchesDialogHost) return [];
    return extractDeclarations(block.body).filter((decl) => decl.prop === "pointer-events");
  });

  if (!restoreDecls.some((decl) => decl.value === "auto")) {
    violations.push(
      'packages/reader/src/styles/reader-gate.css 必须为 body[data-biliscript-reader-mode="1"] #biliscript-reading-view dialog[open] 声明 pointer-events: auto（不带 !important），避免挂载其下的模态 dialog 继承 pointer-events: none 后锁死整页点击'
    );
  }
  if (restoreDecls.some((decl) => decl.value.includes("!important"))) {
    violations.push(
      'packages/reader/src/styles/reader-gate.css 的 dialog[open] pointer-events 规则禁止加 !important，以免覆盖 trigger-motion 退场时设置的内联 pointerEvents = "none"'
    );
  }
  return violations;
}

function auditDialogPointerEventsAcrossStyles(styles: Array<{ file: string; css: string }>): string[] {
  const violations: string[] = [];
  for (const { file, css } of styles) {
    for (const block of parseStyleBlocks(css)) {
      const decls = extractDeclarations(block.body).filter((decl) => decl.prop === "pointer-events");
      if (decls.length === 0) continue;
      for (const selector of splitSelectors(block.selector)) {
        const subject = selectorSubject(selector);
        if (!/^dialog(?=$|[.#[:])/.test(subject) || subject.includes("::")) {
          continue;
        }
        const isClosingOrInactive =
          subject.includes('data-biliscript-closing="1"') ||
          subject.includes("[hidden]") ||
          subject.includes(":not([open])");
        for (const decl of decls) {
          if (!isClosingOrInactive && decl.value.startsWith("none")) {
            violations.push(`${file}: ${selector} 禁止对打开态 dialog 声明 pointer-events: ${decl.value}`);
          }
          if (file !== "reader-gate.css" && decl.value.startsWith("auto")) {
            violations.push(
              `${file}: ${selector} 禁止零散重复声明 pointer-events: auto，由 packages/reader/src/styles/reader-gate.css 的宿主 dialog[open] 规则统一保障`
            );
          }
        }
      }
    }
  }
  return violations;
}

function auditTableDialogLayout(chatCss: string): string[] {
  const blocks = parseStyleBlocks(chatCss);
  const violations: string[] = [];

  const openDialogDecls = blocks.flatMap((block) =>
    splitSelectors(block.selector).includes("dialog.biliscript-md-table-dialog[open]")
      ? extractDeclarations(block.body)
      : []
  );
  if (!openDialogDecls.some((d) => d.prop === "align-items" && d.value === "center")) {
    violations.push("reader-chat.css: dialog.biliscript-md-table-dialog[open] 必须使用 align-items: center 居中展示");
  }
  if (!openDialogDecls.some((d) => d.prop === "justify-content" && d.value === "center")) {
    violations.push("reader-chat.css: dialog.biliscript-md-table-dialog[open] 必须使用 justify-content: center 居中展示");
  }

  const cardDecls = blocks.flatMap((block) =>
    splitSelectors(block.selector).includes(".biliscript-md-table-dialog-card")
      ? extractDeclarations(block.body)
      : []
  );
  if (cardDecls.some((d) => d.prop === "height" && d.value === "100%")) {
    violations.push("reader-chat.css: .biliscript-md-table-dialog-card 禁止强设 height: 100%，应随表格内容自适应高度并用 max-height: 100% 封顶");
  }
  if (!cardDecls.some((d) => d.prop === "max-height" && d.value === "100%")) {
    violations.push("reader-chat.css: .biliscript-md-table-dialog-card 必须声明 max-height: 100% 防止长表溢出视口");
  }

  const modalDecls = blocks.flatMap((block) =>
    splitSelectors(block.selector).includes("dialog.biliscript-md-table-dialog:modal")
      ? extractDeclarations(block.body)
      : []
  );
  if (!modalDecls.some((d) => d.prop === "overscroll-behavior" && d.value === "contain")) {
    violations.push("reader-chat.css: dialog.biliscript-md-table-dialog:modal 必须声明 overscroll-behavior: contain");
  }

  return violations;
}

describe("阅读器模态 dialog 宿主交互与表格弹窗布局守卫", () => {
  it("reader-gate.css 统一为 #biliscript-reading-view 下打开的 dialog 恢复 pointer-events: auto", () => {
    const gateCss = readStyleFile("packages/reader/src/styles/reader-gate.css");
    expect(auditReaderGateDialogHost(gateCss)).toEqual([]);

    const missingRestore = `
      body[data-biliscript-reader-mode="1"] #biliscript-reading-view {
        pointer-events: none;
      }
    `;
    expect(auditReaderGateDialogHost(missingRestore).length).toBeGreaterThan(0);

    const importantRestore = `
      body[data-biliscript-reader-mode="1"] #biliscript-reading-view {
        pointer-events: none;
      }
      body[data-biliscript-reader-mode="1"] #biliscript-reading-view dialog[open] {
        pointer-events: auto !important;
      }
    `;
    expect(auditReaderGateDialogHost(importantRestore).length).toBeGreaterThan(0);
  });

  it("全仓样式表不破坏打开态 dialog 交互，也不在 reader-gate.css 外零散复制 pointer-events: auto", () => {
    const styles = listStyleFiles().map((file) => ({
      file,
      css: readStyleFile(stylePath(file))
    }));
    expect(auditDialogPointerEventsAcrossStyles(styles)).toEqual([]);

    const brokenDialog = [
      { file: "reader-chat.css", css: "dialog.biliscript-md-table-dialog { pointer-events: none; }" },
      { file: "reader.css", css: "dialog.biliscript-md-svg-dialog { pointer-events: auto; }" }
    ];
    expect(auditDialogPointerEventsAcrossStyles(brokenDialog)).toHaveLength(2);
  });

  it("表格查看器弹窗居中且按内容自适应高度，不拉出大片下方空白", () => {
    const chatCss = readStyleFile("packages/reader/src/styles/reader-chat.css");
    expect(auditTableDialogLayout(chatCss)).toEqual([]);
  });
});
