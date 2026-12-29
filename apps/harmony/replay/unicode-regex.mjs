import { API } from "typescript/async";
import { SyntaxKind } from "typescript/ast";
import { skipTrivia } from "typescript/ast/scanner";

const ranges = new Map();

function characterRanges(property) {
  if (ranges.has(property)) return ranges.get(property);
  const match = new RegExp(property, "u");
  const escape = point => "\\u{" + point.toString(16) + "}";
  let result = "", start;
  for (let point = 0; point <= 0x110000; point++) {
    if (point < 0x110000 && match.test(String.fromCodePoint(point))) {
      start ??= point;
    } else if (start !== undefined) {
      result += escape(start);
      if (point - 1 !== start) result += "-" + escape(point - 1);
      start = undefined;
    }
  }
  ranges.set(property, result);
  return result;
}

function expand(pattern) {
  let inClass = false;
  return pattern.replace(/\\[pP]\{[\w=]+\}|\\.|\[|\]/g, token => {
    if (token === "[") inClass = true;
    if (token === "]") inClass = false;
    if (token.length <= 2) return token;
    const body = characterRanges(token);
    return inClass ? body : "[" + body + "]";
  });
}

export async function prepareJsvmRegex(source) {
  await using api = new API();
  await using file = await api.createSourceFile("replay.js", source);
  const edits = [];

  function rewrite(node) {
    if (!/\\[pP]\{/.test(node.text)) return;
    const text = expand(node.text);
    if (text === node.text) return;
    const start = skipTrivia(source, node.pos);
    if (node.kind === SyntaxKind.RegularExpressionLiteral) {
      edits.push({ start, end: node.end, text });
    } else if (node.kind === SyntaxKind.StringLiteral) {
      edits.push({ start, end: node.end, text: JSON.stringify(text) });
    } else {
      const beforeExpression = node.kind === SyntaxKind.TemplateHead || node.kind === SyntaxKind.TemplateMiddle;
      const body = JSON.stringify(text).slice(1, -1).replace(/`|\$\{/g, "\\$&");
      edits.push({ start: start + 1, end: node.end - (beforeExpression ? 2 : 1), text: body });
    }
  }

  function visit(node) {
    if (node.kind === SyntaxKind.RegularExpressionLiteral) {
      if (/\/[a-z]*u[a-z]*$/.test(node.text)) rewrite(node);
    } else if ((node.kind === SyntaxKind.NewExpression || node.kind === SyntaxKind.CallExpression) &&
        node.expression.text === "RegExp" && node.arguments?.[1]?.text?.includes("u")) {
      const pattern = node.arguments[0];
      if (pattern.kind === SyntaxKind.TemplateExpression) {
        rewrite(pattern.head);
        for (const span of pattern.templateSpans) rewrite(span.literal);
      } else if (pattern.kind === SyntaxKind.StringLiteral || pattern.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
        rewrite(pattern);
      }
    }
    node.forEachChild(visit);
  }

  visit(file.sourceFile);
  const parts = [];
  let cursor = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    parts.push(source.slice(cursor, start), text);
    cursor = end;
  }
  return parts.join("") + source.slice(cursor);
}
