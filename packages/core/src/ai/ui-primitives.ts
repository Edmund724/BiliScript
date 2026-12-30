import { parsePlayerTimestamp } from "../shared/video-player-control.js";

export const UI_EXPR_FALLBACK = "--";
export const MAX_UI_RAW_BYTES = 64 * 1024;
export const MAX_UI_DEPTH = 6;
export const MAX_UI_NODES = 80;
export const MAX_UI_STATE_VARS = 32;
export const MAX_UI_TITLE_LEN = 80;
export const MAX_UI_SUBTITLE_LEN = 160;
export const MAX_UI_TEXT_LEN = 240;
export const MAX_UI_EXPR_LEN = 240;
export const MAX_UI_EXPR_AST_NODES = 64;
export const MAX_UI_EXPR_DEPTH = 16;
export const MAX_UI_OPTIONS = 24;
export const MAX_UI_TABLE_COLS = 8;
export const MAX_UI_TABLE_ROWS = 30;
export const MAX_UI_QUOTE_STRING_LEN = 120;

export type UiTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type UiGap = "sm" | "md" | "lg";
export type UiNumberFormat = "number" | "percent" | "currency" | "compact";
export type UiAlign = "start" | "center" | "end" | "stretch";
export type UiJustify = "start" | "between" | "end";
export type UiEmphasis = "normal" | "muted" | "strong";

export type UiStateDecl =
  | { type: "number"; value: number; min?: number; max?: number; step?: number }
  | { type: "boolean"; value: boolean }
  | { type: "string"; value: string; options?: string[] }
  | { type: "checklist"; value: string[]; options?: string[] };

export type UiStateValue = number | boolean | string | string[];
export type UiStateValues = Record<string, UiStateValue>;
export type UiQuoteSnapshot = Record<string, number | boolean | string>;

export interface UiTableCell {
  text?: string;
  expr?: string;
  tone?: UiTone;
}

export interface UiSelectOption {
  value: string;
  label: string;
}

export interface UiChecklistItem {
  id: string;
  label: string;
  detail?: string;
}

export interface UiStackNode {
  type: "stack";
  gap?: UiGap;
  children: UiNode[];
}

export interface UiRowNode {
  type: "row";
  gap?: UiGap;
  align?: UiAlign;
  justify?: UiJustify;
  wrap?: boolean;
  children: UiNode[];
}

export interface UiGridNode {
  type: "grid";
  columns?: 2 | 3 | 4;
  gap?: UiGap;
  children: UiNode[];
}

export interface UiSectionNode {
  type: "section";
  title?: string;
  subtitle?: string;
  children: UiNode[];
}

export interface UiTextNode {
  type: "text";
  content: string;
  expr?: string;
  tone?: UiTone;
  emphasis?: UiEmphasis;
}

export interface UiMetricNode {
  type: "metric";
  label: string;
  value?: string | number;
  expr?: string;
  unit?: string;
  format?: UiNumberFormat;
  decimals?: number;
  delta?: string;
  deltaExpr?: string;
  tone?: UiTone;
}

export interface UiTableNode {
  type: "table";
  columns: string[];
  rows: UiTableCell[][];
}

export interface UiBadgeNode {
  type: "badge";
  label: string;
  expr?: string;
  tone?: UiTone;
}

export interface UiProgressNode {
  type: "progress";
  label?: string;
  value?: number;
  expr?: string;
  max?: number;
  maxExpr?: string;
  unit?: string;
  showPercent?: boolean;
  tone?: UiTone;
}

export interface UiTimestampNode {
  type: "timestamp";
  seconds: number;
  label?: string;
}

export interface UiSliderNode {
  type: "slider";
  id: string;
  bind: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export interface UiToggleNode {
  type: "toggle";
  id: string;
  bind: string;
  label: string;
  description?: string;
}

export interface UiSelectNode {
  type: "select";
  id: string;
  bind: string;
  label: string;
  options: UiSelectOption[];
}

export interface UiChecklistNode {
  type: "checklist";
  id: string;
  bind: string;
  label?: string;
  items: UiChecklistItem[];
}

export type UiNode =
  | UiStackNode
  | UiRowNode
  | UiGridNode
  | UiSectionNode
  | UiTextNode
  | UiMetricNode
  | UiTableNode
  | UiBadgeNode
  | UiProgressNode
  | UiTimestampNode
  | UiSliderNode
  | UiToggleNode
  | UiSelectNode
  | UiChecklistNode;

export interface NativeUiData {
  title?: string;
  subtitle?: string;
  state: Record<string, UiStateDecl>;
  body: UiNode[];
}

export type UiEvalValue = number | boolean | string | string[];

export type UiEvalResult =
  | { ok: true; value: UiEvalValue; display: string }
  | { ok: false; display: typeof UI_EXPR_FALLBACK };

const IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const RESERVED_IDENTIFIERS = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "NaN",
  "Infinity",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty"
]);

type AllowedUiFunction = "min" | "max" | "round" | "clamp" | "sum" | "avg" | "abs";

const ALLOWED_FUNCTIONS: Readonly<Record<string, AllowedUiFunction>> = Object.freeze({
  min: "min",
  max: "max",
  round: "round",
  clamp: "clamp",
  sum: "sum",
  avg: "avg",
  abs: "abs"
});

const VALID_TONES: Readonly<Record<string, UiTone>> = Object.freeze({
  neutral: "neutral",
  accent: "accent",
  primary: "accent",
  info: "accent",
  success: "success",
  positive: "success",
  warning: "warning",
  warn: "warning",
  danger: "danger",
  error: "danger",
  negative: "danger"
});

const VALID_GAPS: Readonly<Record<string, UiGap>> = Object.freeze({
  sm: "sm",
  md: "md",
  lg: "lg"
});

const VALID_ALIGNS: Readonly<Record<string, UiAlign>> = Object.freeze({
  start: "start",
  center: "center",
  end: "end",
  stretch: "stretch"
});

const VALID_JUSTIFIES: Readonly<Record<string, UiJustify>> = Object.freeze({
  start: "start",
  between: "between",
  end: "end"
});

const VALID_EMPHASES: Readonly<Record<string, UiEmphasis>> = Object.freeze({
  normal: "normal",
  muted: "muted",
  strong: "strong"
});

const VALID_FORMATS: Readonly<Record<string, UiNumberFormat>> = Object.freeze({
  number: "number",
  percent: "percent",
  currency: "currency",
  compact: "compact"
});

type Token =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: string }
  | { kind: "punct"; value: "(" | ")" | "," };

type BinaryOp =
  | "||"
  | "&&"
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "+"
  | "-"
  | "*"
  | "/"
  | "%";

type ExprAst =
  | { kind: "literal"; value: number | boolean | string }
  | { kind: "var"; name: string }
  | { kind: "unary"; op: "!" | "-" | "+"; arg: ExprAst }
  | { kind: "binary"; op: BinaryOp; left: ExprAst; right: ExprAst }
  | { kind: "ternary"; cond: ExprAst; thenBranch: ExprAst; elseBranch: ExprAst }
  | { kind: "call"; name: AllowedUiFunction; args: ExprAst[] };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidIdentifier(name: string): boolean {
  return IDENT_PATTERN.test(name) && !RESERVED_IDENTIFIERS.has(name);
}

function cleanSingleLine(value: unknown, maxChars: number): string {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  return String(value).replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function cleanMultiline(value: unknown, maxChars: number): string {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  return String(value).replace(/\r\n?/g, "\n").trim().slice(0, maxChars);
}

function cleanExpr(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_UI_EXPR_LEN) {
    return "";
  }
  return trimmed;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseTone(value: unknown): UiTone | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_TONES, key) ? VALID_TONES[key] : undefined;
}

function parseGap(value: unknown): UiGap | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_GAPS, key) ? VALID_GAPS[key] : undefined;
}

function parseAlign(value: unknown): UiAlign | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_ALIGNS, key) ? VALID_ALIGNS[key] : undefined;
}

function parseJustify(value: unknown): UiJustify | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_JUSTIFIES, key) ? VALID_JUSTIFIES[key] : undefined;
}

function parseEmphasis(value: unknown): UiEmphasis | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_EMPHASES, key) ? VALID_EMPHASES[key] : undefined;
}

function parseNumberFormat(value: unknown): UiNumberFormat | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(VALID_FORMATS, key) ? VALID_FORMATS[key] : undefined;
}

function clampNumeric(value: number, min?: number, max?: number): number {
  let out = value;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

function normalizePrecision(value: number): number {
  if (Object.is(value, -0)) return 0;
  const rounded = Number(value.toPrecision(12));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function tokenizeExpression(source: string): Token[] | null {
  if (source.length === 0 || source.length > MAX_UI_EXPR_LEN) {
    return null;
  }
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < source.length && source.charAt(i + 1) >= "0" && source.charAt(i + 1) <= "9")) {
      let end = i;
      let sawDot = false;
      while (end < source.length) {
        const c = source.charAt(end);
        if (c >= "0" && c <= "9") {
          end += 1;
        } else if (c === "." && !sawDot) {
          sawDot = true;
          end += 1;
        } else {
          break;
        }
      }
      const nextCh = source.charAt(end);
      if (nextCh === "." || (nextCh >= "A" && nextCh <= "Z") || (nextCh >= "a" && nextCh <= "z") || nextCh === "_") {
        return null;
      }
      const num = Number(source.slice(i, end));
      if (!Number.isFinite(num)) return null;
      tokens.push({ kind: "number", value: num });
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let out = "";
      i += 1;
      let closed = false;
      while (i < source.length) {
        const c = source.charAt(i);
        if (c === "\\") {
          if (i + 1 >= source.length) return null;
          const esc = source.charAt(i + 1);
          if (esc === "n") out += "\n";
          else if (esc === "t") out += "\t";
          else if (esc === "\\" || esc === "'" || esc === '"') out += esc;
          else return null;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        out += c;
        if (out.length > MAX_UI_TEXT_LEN) return null;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: "string", value: out });
      continue;
    }
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      let end = i + 1;
      while (end < source.length) {
        const c = source.charAt(end);
        if ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "_") {
          end += 1;
        } else {
          break;
        }
      }
      const ident = source.slice(i, end);
      if (ident.length > 32) return null;
      tokens.push({ kind: "ident", value: ident });
      i = end;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === "||" || two === "&&" || two === "==" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%" || ch === "<" || ch === ">" || ch === "!" || ch === "?" || ch === ":") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === ",") {
      tokens.push({ kind: "punct", value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function parseExpressionAst(source: string): ExprAst | null {
  const tokens = tokenizeExpression(source);
  if (!tokens || tokens.length === 0) {
    return null;
  }
  let pos = 0;
  let nodeCount = 0;

  function allocateNode<T extends ExprAst>(node: T): T | null {
    nodeCount += 1;
    if (nodeCount > MAX_UI_EXPR_AST_NODES) {
      return null;
    }
    return node;
  }

  function peek(): Token | undefined {
    return tokens ? tokens[pos] : undefined;
  }

  function matchOp(op: string): boolean {
    const tok = peek();
    if (tok && tok.kind === "op" && tok.value === op) {
      pos += 1;
      return true;
    }
    return false;
  }

  function matchPunct(p: "(" | ")" | ","): boolean {
    const tok = peek();
    if (tok && tok.kind === "punct" && tok.value === p) {
      pos += 1;
      return true;
    }
    return false;
  }

  function parseTernary(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    const cond = parseOr(depth);
    if (!cond) return null;
    if (!matchOp("?")) return cond;
    const thenBranch = parseTernary(depth + 1);
    if (!thenBranch || !matchOp(":")) return null;
    const elseBranch = parseTernary(depth + 1);
    if (!elseBranch) return null;
    return allocateNode({ kind: "ternary", cond, thenBranch, elseBranch });
  }

  function parseOr(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseAnd(depth);
    if (!left) return null;
    while (matchOp("||")) {
      const right = parseAnd(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op: "||", left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseAnd(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseEquality(depth);
    if (!left) return null;
    while (matchOp("&&")) {
      const right = parseEquality(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op: "&&", left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseEquality(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseRelational(depth);
    if (!left) return null;
    while (true) {
      let op: "==" | "!=" | null = null;
      if (matchOp("==")) op = "==";
      else if (matchOp("!=")) op = "!=";
      if (!op) break;
      const right = parseRelational(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op, left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseRelational(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseAdditive(depth);
    if (!left) return null;
    while (true) {
      let op: "<" | "<=" | ">" | ">=" | null = null;
      if (matchOp("<")) op = "<";
      else if (matchOp("<=")) op = "<=";
      else if (matchOp(">")) op = ">";
      else if (matchOp(">=")) op = ">=";
      if (!op) break;
      const right = parseAdditive(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op, left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseAdditive(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseMultiplicative(depth);
    if (!left) return null;
    while (true) {
      let op: "+" | "-" | null = null;
      if (matchOp("+")) op = "+";
      else if (matchOp("-")) op = "-";
      if (!op) break;
      const right = parseMultiplicative(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op, left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseMultiplicative(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    let left = parseUnary(depth);
    if (!left) return null;
    while (true) {
      let op: "*" | "/" | "%" | null = null;
      if (matchOp("*")) op = "*";
      else if (matchOp("/")) op = "/";
      else if (matchOp("%")) op = "%";
      if (!op) break;
      const right = parseUnary(depth);
      if (!right) return null;
      left = allocateNode({ kind: "binary", op, left, right });
      if (!left) return null;
    }
    return left;
  }

  function parseUnary(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    if (matchOp("!")) {
      const arg = parseUnary(depth + 1);
      return arg ? allocateNode({ kind: "unary", op: "!", arg }) : null;
    }
    if (matchOp("-")) {
      const arg = parseUnary(depth + 1);
      return arg ? allocateNode({ kind: "unary", op: "-", arg }) : null;
    }
    if (matchOp("+")) {
      const arg = parseUnary(depth + 1);
      return arg ? allocateNode({ kind: "unary", op: "+", arg }) : null;
    }
    return parsePrimary(depth);
  }

  function parsePrimary(depth: number): ExprAst | null {
    if (depth > MAX_UI_EXPR_DEPTH) return null;
    const tok = peek();
    if (!tok) return null;
    if (tok.kind === "number") {
      pos += 1;
      return allocateNode({ kind: "literal", value: tok.value });
    }
    if (tok.kind === "string") {
      pos += 1;
      return allocateNode({ kind: "literal", value: tok.value });
    }
    if (tok.kind === "ident") {
      pos += 1;
      if (tok.value === "true") return allocateNode({ kind: "literal", value: true });
      if (tok.value === "false") return allocateNode({ kind: "literal", value: false });
      if (matchPunct("(")) {
        const fnName = Object.hasOwn(ALLOWED_FUNCTIONS, tok.value)
          ? ALLOWED_FUNCTIONS[tok.value]
          : undefined;
        if (!fnName) return null;
        const args: ExprAst[] = [];
        if (!matchPunct(")")) {
          while (true) {
            if (args.length >= 32) return null;
            const arg = parseTernary(depth + 1);
            if (!arg) return null;
            args.push(arg);
            if (matchPunct(")")) break;
            if (!matchPunct(",")) return null;
          }
        }
        return allocateNode({ kind: "call", name: fnName, args });
      }
      if (!isValidIdentifier(tok.value)) return null;
      return allocateNode({ kind: "var", name: tok.value });
    }
    if (matchPunct("(")) {
      const inner = parseTernary(depth + 1);
      if (!inner || !matchPunct(")")) return null;
      return inner;
    }
    return null;
  }

  const ast = parseTernary(0);
  if (!ast || pos !== tokens.length) {
    return null;
  }
  return ast;
}

function evalToNumber(value: UiEvalValue): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  return null;
}

function evalToBoolean(value: UiEvalValue): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") return value.length > 0;
  return value.length > 0;
}

function evalToString(value: UiEvalValue): string {
  if (typeof value === "string") return value.slice(0, MAX_UI_TEXT_LEN);
  if (typeof value === "number") return String(normalizePrecision(value));
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value.length);
}

function evalAstNode(node: ExprAst, env: UiStateValues, depth: number): UiEvalValue | null {
  if (depth > MAX_UI_EXPR_DEPTH) return null;
  if (node.kind === "literal") {
    return node.value;
  }
  if (node.kind === "var") {
    if (!Object.hasOwn(env, node.name)) return null;
    const val = env[node.name];
    if (val === undefined) return null;
    if (typeof val === "number" && !Number.isFinite(val)) return null;
    return val;
  }
  if (node.kind === "unary") {
    const inner = evalAstNode(node.arg, env, depth + 1);
    if (inner === null) return null;
    if (node.op === "!") return !evalToBoolean(inner);
    const num = evalToNumber(inner);
    if (num === null) return null;
    const res = node.op === "-" ? -num : num;
    return Number.isFinite(res) ? normalizePrecision(res) : null;
  }
  if (node.kind === "ternary") {
    const cond = evalAstNode(node.cond, env, depth + 1);
    if (cond === null) return null;
    return evalToBoolean(cond)
      ? evalAstNode(node.thenBranch, env, depth + 1)
      : evalAstNode(node.elseBranch, env, depth + 1);
  }
  if (node.kind === "binary") {
    if (node.op === "||") {
      const left = evalAstNode(node.left, env, depth + 1);
      if (left === null) return null;
      return evalToBoolean(left) ? left : evalAstNode(node.right, env, depth + 1);
    }
    if (node.op === "&&") {
      const left = evalAstNode(node.left, env, depth + 1);
      if (left === null) return null;
      return evalToBoolean(left) ? evalAstNode(node.right, env, depth + 1) : left;
    }
    const left = evalAstNode(node.left, env, depth + 1);
    const right = evalAstNode(node.right, env, depth + 1);
    if (left === null || right === null) return null;

    if (node.op === "==" || node.op === "!=") {
      let equal = false;
      if (typeof left === "string" && typeof right === "string") {
        equal = left === right;
      } else if (typeof left === "boolean" && typeof right === "boolean") {
        equal = left === right;
      } else {
        const ln = evalToNumber(left);
        const rn = evalToNumber(right);
        equal = ln !== null && rn !== null && ln === rn;
      }
      return node.op === "==" ? equal : !equal;
    }
    if (node.op === "+") {
      if (typeof left === "string" || typeof right === "string") {
        return (evalToString(left) + evalToString(right)).slice(0, MAX_UI_TEXT_LEN);
      }
      const ln = evalToNumber(left);
      const rn = evalToNumber(right);
      if (ln === null || rn === null) return null;
      const sum = ln + rn;
      return Number.isFinite(sum) ? normalizePrecision(sum) : null;
    }
    const ln = evalToNumber(left);
    const rn = evalToNumber(right);
    if (ln === null || rn === null) return null;
    if (node.op === "<") return ln < rn;
    if (node.op === "<=") return ln <= rn;
    if (node.op === ">") return ln > rn;
    if (node.op === ">=") return ln >= rn;
    let out: number;
    if (node.op === "-") out = ln - rn;
    else if (node.op === "*") out = ln * rn;
    else if (node.op === "/") {
      if (rn === 0) return null;
      out = ln / rn;
    } else {
      if (rn === 0) return null;
      out = ln % rn;
    }
    return Number.isFinite(out) ? normalizePrecision(out) : null;
  }
  const evaluatedArgs: number[] = [];
  for (const arg of node.args) {
    const val = evalAstNode(arg, env, depth + 1);
    if (val === null) return null;
    const num = evalToNumber(val);
    if (num === null) return null;
    evaluatedArgs.push(num);
  }
  if (node.name === "abs") {
    if (evaluatedArgs.length !== 1) return null;
    const value = evaluatedArgs[0];
    return value !== undefined ? normalizePrecision(Math.abs(value)) : null;
  }
  if (node.name === "round") {
    if (evaluatedArgs.length < 1 || evaluatedArgs.length > 2) return null;
    const value = evaluatedArgs[0];
    if (value === undefined) return null;
    if (evaluatedArgs.length === 1) {
      return normalizePrecision(Math.round(value));
    }
    const digits = evaluatedArgs[1];
    if (digits === undefined || !Number.isInteger(digits) || digits < 0 || digits > 6) {
      return null;
    }
    const factor = 10 ** digits;
    const res = Math.round(value * factor) / factor;
    return Number.isFinite(res) ? normalizePrecision(res) : null;
  }
  if (node.name === "clamp") {
    if (evaluatedArgs.length !== 3) return null;
    const x = evaluatedArgs[0];
    const lo = evaluatedArgs[1];
    const hi = evaluatedArgs[2];
    if (x === undefined || lo === undefined || hi === undefined || lo > hi) return null;
    return normalizePrecision(Math.min(hi, Math.max(lo, x)));
  }
  if (evaluatedArgs.length === 0) return null;
  if (node.name === "min") {
    return normalizePrecision(Math.min(...evaluatedArgs));
  }
  if (node.name === "max") {
    return normalizePrecision(Math.max(...evaluatedArgs));
  }
  let total = 0;
  for (const n of evaluatedArgs) {
    total += n;
  }
  if (!Number.isFinite(total)) return null;
  if (node.name === "sum") {
    return normalizePrecision(total);
  }
  const average = total / evaluatedArgs.length;
  return Number.isFinite(average) ? normalizePrecision(average) : null;
}

export function evaluateUiExpression(expr: string, env: UiStateValues): UiEvalResult {
  if (typeof expr !== "string") {
    return { ok: false, display: UI_EXPR_FALLBACK };
  }
  const trimmed = expr.trim();
  if (!trimmed || trimmed.length > MAX_UI_EXPR_LEN) {
    return { ok: false, display: UI_EXPR_FALLBACK };
  }
  const ast = parseExpressionAst(trimmed);
  if (!ast) {
    return { ok: false, display: UI_EXPR_FALLBACK };
  }
  const value = evalAstNode(ast, env, 0);
  if (value === null) {
    return { ok: false, display: UI_EXPR_FALLBACK };
  }
  return { ok: true, value, display: evalToString(value) };
}

export function formatUiNumber(
  value: number,
  options?: { format?: UiNumberFormat | undefined; decimals?: number | undefined; unit?: string | undefined }
): string {
  if (!Number.isFinite(value)) {
    return UI_EXPR_FALLBACK;
  }
  const normalized = normalizePrecision(value);
  const decimals = options?.decimals;
  const hasDecimals = typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 6;
  const format = options?.format;
  const unit = options?.unit ?? "";

  if (format === "percent") {
    const body = hasDecimals ? normalized.toFixed(decimals) : String(normalized);
    return unit ? `${body}${unit}` : `${body}%`;
  }
  if (format === "compact") {
    const absVal = Math.abs(normalized);
    if (absVal >= 1e8) {
      const scaled = normalizePrecision(normalized / 1e8);
      const body = hasDecimals ? scaled.toFixed(decimals) : scaled.toFixed(1).replace(/\.0$/, "");
      return `${body}亿${unit}`;
    }
    if (absVal >= 1e4) {
      const scaled = normalizePrecision(normalized / 1e4);
      const body = hasDecimals ? scaled.toFixed(decimals) : scaled.toFixed(1).replace(/\.0$/, "");
      return `${body}万${unit}`;
    }
  }
  const body = hasDecimals
    ? normalized.toFixed(decimals)
    : format === "currency"
      ? normalized.toLocaleString("en-US", { maximumFractionDigits: 2 })
      : String(normalized);
  if (!unit) return body;
  if (format === "currency" && (unit === "¥" || unit === "$" || unit === "€" || unit === "£")) {
    return `${unit}${body}`;
  }
  return `${body} ${unit}`;
}

export function interpolateUiTemplate(template: string, env: UiStateValues): string {
  if (!template.includes("{{")) {
    return template;
  }
  return template.replace(/\{\{([^{}]{1,240})\}\}/g, (_match, rawExpr: string) => {
    const res = evaluateUiExpression(rawExpr, env);
    return res.ok ? res.display : UI_EXPR_FALLBACK;
  });
}

function normalizeStateDecl(raw: unknown): UiStateDecl | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? { type: "number", value: normalizePrecision(raw) } : null;
  }
  if (typeof raw === "boolean") {
    return { type: "boolean", value: raw };
  }
  if (typeof raw === "string") {
    return { type: "string", value: cleanSingleLine(raw, MAX_UI_QUOTE_STRING_LEN) };
  }
  if (Array.isArray(raw)) {
    const list: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const cleaned = cleanSingleLine(item, 48);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        list.push(cleaned);
        if (list.length >= MAX_UI_OPTIONS) break;
      }
    }
    return { type: "checklist", value: list };
  }
  if (!isPlainRecord(raw)) {
    return null;
  }
  const rawType = cleanSingleLine(raw.type, 16).toLowerCase();
  const initial = raw.value ?? raw.default;
  if (rawType === "number" || (!rawType && typeof initial === "number")) {
    const num = toFiniteNumber(initial);
    if (num === null) return null;
    const min = toFiniteNumber(raw.min);
    const max = toFiniteNumber(raw.max);
    const step = toFiniteNumber(raw.step);
    const validMin = min !== null && (max === null || min < max) ? min : undefined;
    const validMax = max !== null && (min === null || min < max) ? max : undefined;
    const validStep = step !== null && step > 0 ? step : undefined;
    return {
      type: "number",
      value: normalizePrecision(clampNumeric(num, validMin, validMax)),
      ...(validMin !== undefined ? { min: validMin } : {}),
      ...(validMax !== undefined ? { max: validMax } : {}),
      ...(validStep !== undefined ? { step: validStep } : {})
    };
  }
  if (rawType === "boolean" || (!rawType && typeof initial === "boolean")) {
    return { type: "boolean", value: Boolean(initial) };
  }
  if (rawType === "checklist" || (!rawType && Array.isArray(initial))) {
    const rawOptions = Array.isArray(raw.options) ? raw.options : undefined;
    const options: string[] = [];
    const optionSet = new Set<string>();
    if (rawOptions) {
      for (const opt of rawOptions) {
        const cleaned = cleanSingleLine(opt, 48);
        if (cleaned && !optionSet.has(cleaned)) {
          optionSet.add(cleaned);
          options.push(cleaned);
          if (options.length >= MAX_UI_OPTIONS) break;
        }
      }
    }
    const rawChecked = Array.isArray(initial) ? initial : [];
    const checked: string[] = [];
    const checkedSet = new Set<string>();
    for (const item of rawChecked) {
      const cleaned = cleanSingleLine(item, 48);
      if (!cleaned || checkedSet.has(cleaned)) continue;
      if (options.length > 0 && !optionSet.has(cleaned)) continue;
      checkedSet.add(cleaned);
      checked.push(cleaned);
      if (checked.length >= MAX_UI_OPTIONS) break;
    }
    return {
      type: "checklist",
      value: checked,
      ...(options.length > 0 ? { options } : {})
    };
  }
  if (rawType === "string" || rawType === "enum" || rawType === "select" || typeof initial === "string") {
    const rawOptions = Array.isArray(raw.options) ? raw.options : undefined;
    const options: string[] = [];
    const seen = new Set<string>();
    if (rawOptions) {
      for (const opt of rawOptions) {
        const cleaned = cleanSingleLine(opt, MAX_UI_QUOTE_STRING_LEN);
        if (cleaned && !seen.has(cleaned)) {
          seen.add(cleaned);
          options.push(cleaned);
          if (options.length >= MAX_UI_OPTIONS) break;
        }
      }
    }
    let val = cleanSingleLine(initial, MAX_UI_QUOTE_STRING_LEN);
    if (options.length > 0 && !seen.has(val)) {
      val = options[0] ?? "";
    }
    return {
      type: "string",
      value: val,
      ...(options.length > 0 ? { options } : {})
    };
  }
  return null;
}

function normalizeSelectOptions(raw: unknown): UiSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const options: UiSelectOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (options.length >= MAX_UI_OPTIONS) break;
    let value = "";
    let label = "";
    if (typeof item === "string" || typeof item === "number") {
      value = cleanSingleLine(item, MAX_UI_QUOTE_STRING_LEN);
      label = cleanSingleLine(item, MAX_UI_TITLE_LEN);
    } else if (isPlainRecord(item)) {
      value = cleanSingleLine(item.value ?? item.id ?? item.label, MAX_UI_QUOTE_STRING_LEN);
      label = cleanSingleLine(item.label ?? item.text ?? item.value ?? item.id, MAX_UI_TITLE_LEN);
    }
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    options.push({ value, label });
  }
  return options;
}

function normalizeChecklistItems(raw: unknown): { items: UiChecklistItem[]; initialChecked: string[] } {
  if (!Array.isArray(raw)) return { items: [], initialChecked: [] };
  const items: UiChecklistItem[] = [];
  const initialChecked: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && items.length < MAX_UI_OPTIONS; i += 1) {
    const entry = raw[i];
    let id = "";
    let label = "";
    let detail = "";
    let checked = false;
    if (typeof entry === "string" || typeof entry === "number") {
      label = cleanSingleLine(entry, MAX_UI_TEXT_LEN);
      id = `item-${items.length + 1}`;
    } else if (isPlainRecord(entry)) {
      label = cleanSingleLine(entry.label ?? entry.text ?? entry.title ?? entry.name, MAX_UI_TEXT_LEN);
      id = cleanSingleLine(entry.id ?? entry.value, 48) || `item-${items.length + 1}`;
      detail = cleanSingleLine(entry.detail ?? entry.description ?? entry.note, MAX_UI_TEXT_LEN);
      checked = entry.checked === true || entry.done === true;
    }
    if (!label || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, label, ...(detail ? { detail } : {}) });
    if (checked) initialChecked.push(id);
  }
  return { items, initialChecked };
}

function normalizeTableCell(raw: unknown): UiTableCell {
  if (typeof raw === "string" || typeof raw === "number") {
    return { text: cleanSingleLine(raw, MAX_UI_TEXT_LEN) };
  }
  if (typeof raw === "boolean") {
    return { text: raw ? "是" : "否" };
  }
  if (isPlainRecord(raw)) {
    const expr = cleanExpr(raw.expr ?? raw.valueExpr);
    const text = cleanSingleLine(raw.text ?? raw.value ?? raw.label, MAX_UI_TEXT_LEN);
    const tone = parseTone(raw.tone);
    return {
      ...(text ? { text } : {}),
      ...(expr ? { expr } : {}),
      ...(tone ? { tone } : {})
    };
  }
  return { text: "" };
}

interface NormalizeContext {
  state: Record<string, UiStateDecl>;
  nodeCount: number;
  controlCount: number;
}

function canAddStateVar(state: Record<string, UiStateDecl>, key: string): boolean {
  return Object.hasOwn(state, key) || Object.keys(state).length < MAX_UI_STATE_VARS;
}

function normalizeUiNode(raw: unknown, depth: number, ctx: NormalizeContext): UiNode | null {
  if (depth > MAX_UI_DEPTH || ctx.nodeCount >= MAX_UI_NODES || !isPlainRecord(raw)) {
    return null;
  }
  const type = cleanSingleLine(raw.type, 24).toLowerCase();
  if (!type) return null;

  if (type === "stack" || type === "row" || type === "grid" || type === "section") {
    const rawChildren = Array.isArray(raw.children)
      ? raw.children
      : Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(raw.body)
          ? raw.body
          : null;
    if (!rawChildren || depth >= MAX_UI_DEPTH) return null;
    ctx.nodeCount += 1;
    const children: UiNode[] = [];
    for (const childRaw of rawChildren) {
      if (ctx.nodeCount >= MAX_UI_NODES) break;
      const child = normalizeUiNode(childRaw, depth + 1, ctx);
      if (child) children.push(child);
    }
    if (children.length === 0) return null;

    if (type === "stack") {
      const gap = parseGap(raw.gap);
      return { type: "stack", ...(gap ? { gap } : {}), children };
    }
    if (type === "row") {
      const gap = parseGap(raw.gap);
      const align = parseAlign(raw.align);
      const justify = parseJustify(raw.justify);
      const wrap = typeof raw.wrap === "boolean" ? raw.wrap : undefined;
      return {
        type: "row",
        ...(gap ? { gap } : {}),
        ...(align ? { align } : {}),
        ...(justify ? { justify } : {}),
        ...(wrap !== undefined ? { wrap } : {}),
        children
      };
    }
    if (type === "grid") {
      const rawCols = toFiniteNumber(raw.columns ?? raw.cols);
      const columns: 2 | 3 | 4 | undefined =
        rawCols === 2 || rawCols === 3 || rawCols === 4 ? rawCols : undefined;
      const gap = parseGap(raw.gap);
      return {
        type: "grid",
        ...(columns ? { columns } : {}),
        ...(gap ? { gap } : {}),
        children
      };
    }
    const title = cleanSingleLine(raw.title ?? raw.label, MAX_UI_TITLE_LEN);
    const subtitle = cleanSingleLine(raw.subtitle ?? raw.description, MAX_UI_SUBTITLE_LEN);
    return {
      type: "section",
      ...(title ? { title } : {}),
      ...(subtitle ? { subtitle } : {}),
      children
    };
  }

  ctx.nodeCount += 1;

  if (type === "text") {
    const expr = cleanExpr(raw.expr ?? raw.valueExpr);
    const content = cleanMultiline(raw.content ?? raw.text ?? raw.value, MAX_UI_TEXT_LEN);
    if (!content && !expr) return null;
    const tone = parseTone(raw.tone);
    const emphasis = parseEmphasis(raw.emphasis ?? raw.variant);
    return {
      type: "text",
      content,
      ...(expr ? { expr } : {}),
      ...(tone ? { tone } : {}),
      ...(emphasis ? { emphasis } : {})
    };
  }

  if (type === "metric") {
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    const expr = cleanExpr(raw.expr ?? raw.valueExpr);
    const rawValue = raw.value;
    const value: string | number | undefined =
      typeof rawValue === "number" && Number.isFinite(rawValue)
        ? normalizePrecision(rawValue)
        : typeof rawValue === "string"
          ? cleanSingleLine(rawValue, MAX_UI_TITLE_LEN)
          : undefined;
    if (!label || (value === undefined && !expr)) return null;
    const unit = cleanSingleLine(raw.unit, 24);
    const format = parseNumberFormat(raw.format);
    const rawDecimals = toFiniteNumber(raw.decimals);
    const decimals =
      rawDecimals !== null && Number.isInteger(rawDecimals) && rawDecimals >= 0 && rawDecimals <= 6
        ? rawDecimals
        : undefined;
    const delta = cleanSingleLine(raw.delta, 60);
    const deltaExpr = cleanExpr(raw.deltaExpr);
    const tone = parseTone(raw.tone);
    return {
      type: "metric",
      label,
      ...(value !== undefined ? { value } : {}),
      ...(expr ? { expr } : {}),
      ...(unit ? { unit } : {}),
      ...(format ? { format } : {}),
      ...(decimals !== undefined ? { decimals } : {}),
      ...(delta ? { delta } : {}),
      ...(deltaExpr ? { deltaExpr } : {}),
      ...(tone ? { tone } : {})
    };
  }

  if (type === "table") {
    if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
    const columns = raw.columns
      .map((col) => cleanSingleLine(col, 60))
      .filter(Boolean)
      .slice(0, MAX_UI_TABLE_COLS);
    if (columns.length === 0) return null;
    const rows: UiTableCell[][] = [];
    for (const rowRaw of raw.rows) {
      if (rows.length >= MAX_UI_TABLE_ROWS) break;
      if (!Array.isArray(rowRaw) || rowRaw.length === 0) continue;
      const cells: UiTableCell[] = [];
      for (let c = 0; c < columns.length; c += 1) {
        cells.push(normalizeTableCell(rowRaw[c]));
      }
      rows.push(cells);
    }
    if (rows.length === 0) return null;
    return { type: "table", columns, rows };
  }

  if (type === "badge") {
    const expr = cleanExpr(raw.expr ?? raw.valueExpr);
    const label = cleanSingleLine(raw.label ?? raw.text ?? raw.value, 60);
    if (!label && !expr) return null;
    const tone = parseTone(raw.tone);
    return {
      type: "badge",
      label,
      ...(expr ? { expr } : {}),
      ...(tone ? { tone } : {})
    };
  }

  if (type === "progress") {
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    const expr = cleanExpr(raw.expr ?? raw.valueExpr);
    const value = toFiniteNumber(raw.value);
    if (value === null && !expr) return null;
    const maxExpr = cleanExpr(raw.maxExpr);
    const rawMax = toFiniteNumber(raw.max);
    const max = rawMax !== null && rawMax > 0 ? rawMax : undefined;
    const unit = cleanSingleLine(raw.unit, 24);
    const showPercent = typeof raw.showPercent === "boolean" ? raw.showPercent : undefined;
    const tone = parseTone(raw.tone);
    return {
      type: "progress",
      ...(label ? { label } : {}),
      ...(value !== null ? { value: normalizePrecision(value) } : {}),
      ...(expr ? { expr } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(maxExpr ? { maxExpr } : {}),
      ...(unit ? { unit } : {}),
      ...(showPercent !== undefined ? { showPercent } : {}),
      ...(tone ? { tone } : {})
    };
  }

  if (type === "timestamp") {
    const seconds = parsePlayerTimestamp(raw.seconds ?? raw.time ?? raw.timestamp ?? raw.at);
    if (seconds === null) return null;
    const label = cleanSingleLine(raw.label ?? raw.text ?? raw.title, MAX_UI_TITLE_LEN);
    return {
      type: "timestamp",
      seconds,
      ...(label ? { label } : {})
    };
  }

  if (type === "slider") {
    const bind = cleanSingleLine(raw.bind ?? raw.state ?? raw.id, 32);
    if (!isValidIdentifier(bind) || !canAddStateVar(ctx.state, bind)) return null;
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    if (!label) return null;
    const existing = ctx.state[bind];
    const min = toFiniteNumber(raw.min) ?? (existing?.type === "number" ? existing.min : undefined) ?? 0;
    const max = toFiniteNumber(raw.max) ?? (existing?.type === "number" ? existing.max : undefined) ?? 100;
    if (!(max > min)) return null;
    const rawStep = toFiniteNumber(raw.step) ?? (existing?.type === "number" ? existing.step : undefined);
    const step = rawStep !== null && rawStep !== undefined && rawStep > 0 ? rawStep : 1;
    const initial =
      existing?.type === "number"
        ? existing.value
        : toFiniteNumber(raw.value ?? raw.default) ?? min;
    ctx.state[bind] = {
      type: "number",
      value: normalizePrecision(clampNumeric(initial, min, max)),
      min,
      max,
      step
    };
    ctx.controlCount += 1;
    const id = cleanSingleLine(raw.id, 48) || bind || `slider-${ctx.controlCount}`;
    const unit = cleanSingleLine(raw.unit, 24);
    return {
      type: "slider",
      id,
      bind,
      label,
      min,
      max,
      step,
      ...(unit ? { unit } : {})
    };
  }

  if (type === "toggle") {
    const bind = cleanSingleLine(raw.bind ?? raw.state ?? raw.id, 32);
    if (!isValidIdentifier(bind) || !canAddStateVar(ctx.state, bind)) return null;
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    if (!label) return null;
    const existing = ctx.state[bind];
    const initial =
      existing?.type === "boolean"
        ? existing.value
        : Boolean(raw.value ?? raw.default ?? false);
    ctx.state[bind] = { type: "boolean", value: initial };
    ctx.controlCount += 1;
    const id = cleanSingleLine(raw.id, 48) || bind || `toggle-${ctx.controlCount}`;
    const description = cleanSingleLine(raw.description ?? raw.detail, MAX_UI_SUBTITLE_LEN);
    return {
      type: "toggle",
      id,
      bind,
      label,
      ...(description ? { description } : {})
    };
  }

  if (type === "select") {
    const bind = cleanSingleLine(raw.bind ?? raw.state ?? raw.id, 32);
    if (!isValidIdentifier(bind) || !canAddStateVar(ctx.state, bind)) return null;
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    const options = normalizeSelectOptions(raw.options ?? raw.choices);
    if (!label || options.length === 0) return null;
    const optionValues = options.map((opt) => opt.value);
    const existing = ctx.state[bind];
    const candidate =
      existing?.type === "string"
        ? existing.value
        : cleanSingleLine(raw.value ?? raw.default, MAX_UI_QUOTE_STRING_LEN);
    const value = optionValues.includes(candidate) ? candidate : optionValues[0] ?? "";
    ctx.state[bind] = { type: "string", value, options: optionValues };
    ctx.controlCount += 1;
    const id = cleanSingleLine(raw.id, 48) || bind || `select-${ctx.controlCount}`;
    return {
      type: "select",
      id,
      bind,
      label,
      options
    };
  }

  if (type === "checklist") {
    const bind = cleanSingleLine(raw.bind ?? raw.state ?? raw.id, 32);
    if (!isValidIdentifier(bind) || !canAddStateVar(ctx.state, bind)) return null;
    const { items, initialChecked } = normalizeChecklistItems(raw.items ?? raw.options);
    if (items.length === 0) return null;
    const itemIds = items.map((item) => item.id);
    const itemIdSet = new Set(itemIds);
    const existing = ctx.state[bind];
    const sourceChecked = existing?.type === "checklist" ? existing.value : initialChecked;
    const checked = sourceChecked.filter((id) => itemIdSet.has(id));
    ctx.state[bind] = { type: "checklist", value: checked, options: itemIds };
    ctx.controlCount += 1;
    const id = cleanSingleLine(raw.id, 48) || bind || `checklist-${ctx.controlCount}`;
    const label = cleanSingleLine(raw.label ?? raw.title, MAX_UI_TITLE_LEN);
    return {
      type: "checklist",
      id,
      bind,
      ...(label ? { label } : {}),
      items
    };
  }

  return null;
}

export function normalizeUiData(value: unknown): NativeUiData | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const state: Record<string, UiStateDecl> = {};
  if (isPlainRecord(value.state)) {
    for (const [key, rawDecl] of Object.entries(value.state)) {
      if (Object.keys(state).length >= MAX_UI_STATE_VARS) break;
      if (!isValidIdentifier(key)) continue;
      const decl = normalizeStateDecl(rawDecl);
      if (decl) state[key] = decl;
    }
  }

  const rawBody = Array.isArray(value.body)
    ? value.body
    : Array.isArray(value.nodes)
      ? value.nodes
      : Array.isArray(value.children)
        ? value.children
        : isPlainRecord(value.root)
          ? [value.root]
          : null;
  if (!rawBody || rawBody.length === 0) {
    return null;
  }

  const ctx: NormalizeContext = { state, nodeCount: 0, controlCount: 0 };
  const body: UiNode[] = [];
  for (const item of rawBody) {
    if (ctx.nodeCount >= MAX_UI_NODES) break;
    const node = normalizeUiNode(item, 0, ctx);
    if (node) body.push(node);
  }
  if (body.length === 0) {
    return null;
  }

  const title = cleanSingleLine(value.title ?? value.name, MAX_UI_TITLE_LEN);
  const subtitle = cleanSingleLine(value.subtitle ?? value.description, MAX_UI_SUBTITLE_LEN);
  return {
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    state,
    body
  };
}

export function createInitialUiState(data: NativeUiData): UiStateValues {
  const out: UiStateValues = {};
  for (const [key, decl] of Object.entries(data.state)) {
    out[key] = decl.type === "checklist" ? [...decl.value] : decl.value;
  }
  return out;
}

export function coerceUiStateValue(decl: UiStateDecl, raw: unknown): UiStateValue {
  if (decl.type === "number") {
    const num = toFiniteNumber(raw);
    if (num === null) return decl.value;
    return normalizePrecision(clampNumeric(num, decl.min, decl.max));
  }
  if (decl.type === "boolean") {
    return typeof raw === "boolean" ? raw : decl.value;
  }
  if (decl.type === "string") {
    if (typeof raw !== "string") return decl.value;
    const cleaned = cleanSingleLine(raw, MAX_UI_QUOTE_STRING_LEN);
    if (decl.options && decl.options.length > 0 && !decl.options.includes(cleaned)) {
      return decl.value;
    }
    return cleaned;
  }
  if (!Array.isArray(raw)) return [...decl.value];
  const allowed = decl.options ? new Set(decl.options) : null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const cleaned = cleanSingleLine(item, 48);
    if (!cleaned || seen.has(cleaned)) continue;
    if (allowed && !allowed.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_UI_OPTIONS) break;
  }
  return out;
}

export function isUiStateEqual(a: UiStateValues, b: UiStateValues, keys: readonly string[]): boolean {
  for (const key of keys) {
    const av = a[key];
    const bv = b[key];
    if (Array.isArray(av) && Array.isArray(bv)) {
      if (av.length !== bv.length) return false;
      for (let i = 0; i < av.length; i += 1) {
        if (av[i] !== bv[i]) return false;
      }
      continue;
    }
    if (av !== bv) return false;
  }
  return true;
}

export function serializeUiStateSnapshot(data: NativeUiData, values: UiStateValues): UiQuoteSnapshot {
  const snapshot: UiQuoteSnapshot = {};
  let count = 0;
  for (const [key, decl] of Object.entries(data.state)) {
    if (count >= MAX_UI_STATE_VARS) break;
    const coerced = coerceUiStateValue(decl, Object.hasOwn(values, key) ? values[key] : decl.value);
    if (Array.isArray(coerced)) {
      snapshot[key] = coerced.join(", ").slice(0, MAX_UI_QUOTE_STRING_LEN);
    } else if (typeof coerced === "string") {
      snapshot[key] = coerced.slice(0, MAX_UI_QUOTE_STRING_LEN);
    } else {
      snapshot[key] = coerced;
    }
    count += 1;
  }
  return snapshot;
}
