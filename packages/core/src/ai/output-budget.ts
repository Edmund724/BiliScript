import { createLruCache } from "../shared/lru-cache.js";
export const CHAR_PER_TOKEN = 1.0;

export const DEFAULT_MAX_TOKENS = 32768;

export const CONSERVATIVE_MAX_TOKENS = 8192;

const EMPTY_TEXT_RETRY_MAX_TOKENS = DEFAULT_MAX_TOKENS * 2;

export interface BudgetScope {
  baseUrl?: unknown;
  model?: unknown;
}

export interface OverflowError extends Error {
  overflow: true;
}

export type BudgetErrorKind = "output-budget-too-large" | "context-overflow" | "none";

export interface EmptyTextRetryInput {
  scope?: BudgetScope | null;
  baseBudget?: number;
  finishReason?: string | null;
  hasBody: boolean;
  truncated?: boolean;
}

export type EmptyBodyRecoveryStep =
  | { action: "raise-budget"; nextMaxTokens: number }
  | { action: "downgrade-thinking"; nextThinkingLevel: "off" }
  | { action: "give-up" };

export interface EmptyBodyRecoveryInput extends EmptyTextRetryInput {
  canDowngradeThinking: boolean;
  alreadyRaisedBudget?: boolean;
  alreadyDowngradedThinking?: boolean;
}

const BUDGET_PARAM_RE =
  /(max_tokens|max_completion_tokens|max_output_tokens|maximum output tokens|最大输出|输出 ?tokens?)/;

const OVER_LIMIT_RE =
  /(too large|too big|greater than|larger than|valid range|out of range|invalid|exceed|>\s*\d|不能大于|不能超过|超出|超过)/;

const INPUT_SIDE_RE =
  /(context|prompt|input|messages?\b|上下文|输入|提示词)/;

const CONTEXT_OVERFLOW_DIRECT_PATTERNS: readonly string[] = [
  "context_length",
  "context length",
  "maximum context length",
  "max context length",
  "context window",
  "too many tokens",
  "too long",
  "too large",
  "max_tokens",
  "max tokens",
  "max_output_tokens",
  "token limit",
  "最大上下文",
  "上下文长度",
  "上下文超出",
  "超出上下文",
  "超出长度",
  "超过上下文",
  "令牌超限",
  "token超限",
  "超出上限"
];

const CONTEXT_OVERFLOW_SUBJECT_RE = /(context|tokens?|length|上下文|长度|令牌|窗口)/;

const CONTEXT_OVERFLOW_RE = /(exceed|limit|maximum|too many|too long|overflow|超出|超过|超限|上限|最大)/;

const learned = createLruCache<string, number>(256);

function normalizeErrorText(detail: unknown): string {
  return String(detail ?? "").toLowerCase();
}

function normalizeBaseUrl(value: unknown): string {
  return String(value ?? "").trim().replace(/\/+$/, "");
}

export function budgetScopeKey(scope: BudgetScope | null | undefined): string {
  return `${normalizeBaseUrl(scope?.baseUrl)}|${String(scope?.model ?? "")}`;
}

export function noteLearnedMaxTokens(scope: BudgetScope | null | undefined, value: number): void {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return;
  }
  learned.set(budgetScopeKey(scope), Math.floor(numeric));
}

export function clampToLearnedMaxTokens(
  requested: number | null,
  scope: BudgetScope | null | undefined
): number | null {
  if (requested == null) {
    return null;
  }
  const cap = learned.get(budgetScopeKey(scope));
  return cap == null ? requested : Math.min(requested, cap);
}

export function canRaiseBudget(
  scope: BudgetScope | null | undefined,
  from: number,
  to: number
): boolean {
  const cap = learned.get(budgetScopeKey(scope)) ?? Infinity;
  return Math.min(to, cap) > Math.min(from, cap);
}

export function resetLearnedBudgetsForTests(): void {
  learned.clear();
}

export function resolveEmptyTextRetryBudget({
  scope,
  baseBudget,
  finishReason,
  hasBody,
  truncated = false
}: EmptyTextRetryInput): number | null {
  const emptyRetryable = !hasBody && (finishReason === undefined ? true : finishReason === "length");
  if (!emptyRetryable && !truncated) {
    return null;
  }
  const nextBudget =
    baseBudget === undefined
      ? EMPTY_TEXT_RETRY_MAX_TOKENS
      : Math.min(baseBudget * 2, EMPTY_TEXT_RETRY_MAX_TOKENS);
  if (scope !== undefined && baseBudget !== undefined && !canRaiseBudget(scope, baseBudget, nextBudget)) {
    return null;
  }
  return nextBudget;
}

export function resolveEmptyBodyRecoveryStep({
  scope,
  baseBudget,
  finishReason,
  hasBody,
  truncated = false,
  canDowngradeThinking,
  alreadyRaisedBudget = false,
  alreadyDowngradedThinking = false
}: EmptyBodyRecoveryInput): EmptyBodyRecoveryStep {
  if (!alreadyRaisedBudget) {
    const nextMaxTokens = resolveEmptyTextRetryBudget({
      ...(scope !== undefined ? { scope } : {}),
      ...(baseBudget !== undefined ? { baseBudget } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
      hasBody,
      truncated
    });
    if (nextMaxTokens !== null) {
      return { action: "raise-budget", nextMaxTokens };
    }
  }
  const emptyRetryable = !hasBody && (finishReason === undefined ? true : finishReason === "length");
  if (emptyRetryable && canDowngradeThinking && !alreadyDowngradedThinking) {
    return { action: "downgrade-thinking", nextThinkingLevel: "off" };
  }
  return { action: "give-up" };
}

export function makeOverflowError(message = "上下文超出模型限制"): OverflowError {
  return Object.assign(new Error(message), { overflow: true as const });
}

export function isOverflowError(error: unknown): error is { readonly overflow: true } {
  return typeof error === "object" && error !== null && "overflow" in error && error.overflow === true;
}

function matchesOutputBudgetTooLarge(text: string): boolean {
  if (!text) return false;
  if (INPUT_SIDE_RE.test(text)) return false;
  return BUDGET_PARAM_RE.test(text) && OVER_LIMIT_RE.test(text);
}

function matchesContextOverflow(text: string): boolean {
  if (!text) return false;
  for (const pattern of CONTEXT_OVERFLOW_DIRECT_PATTERNS) {
    if (text.includes(pattern)) return true;
  }
  return CONTEXT_OVERFLOW_SUBJECT_RE.test(text) && CONTEXT_OVERFLOW_RE.test(text);
}

export function classifyBudgetError(detailOrError: unknown): BudgetErrorKind {
  const text = normalizeErrorText(detailOrError);
  if (!text) return "none";
  if (matchesOutputBudgetTooLarge(text)) return "output-budget-too-large";
  if (matchesContextOverflow(text)) return "context-overflow";
  return "none";
}

export function isOutputBudgetTooLarge(detail: unknown): boolean {
  return classifyBudgetError(detail) === "output-budget-too-large";
}

export function isContextLengthOverflow(detailOrError: unknown): boolean {
  return classifyBudgetError(detailOrError) === "context-overflow";
}
