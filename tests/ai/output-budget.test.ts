import { beforeEach, describe, expect, it } from "vitest";
import {
  budgetScopeKey,
  canRaiseBudget,
  clampToLearnedMaxTokens,
  classifyBudgetError,
  DEFAULT_MAX_TOKENS,
  isContextLengthOverflow,
  isOutputBudgetTooLarge,
  makeOverflowError,
  noteLearnedMaxTokens,
  resetLearnedBudgetsForTests,
  resolveEmptyTextRetryBudget
} from "../../apps/extension/src/ai/output-budget.js";
import { estimateOutputTokens } from "../../apps/extension/src/ai/analysis-prompts.js";

const SCOPE = { baseUrl: "https://api.example.com/v1", model: "test-model" };

beforeEach(() => {
  resetLearnedBudgetsForTests();
});

describe("estimateOutputTokens 的封顶与兜底同源", () => {
  it("按正文估算的输出预算不再被砍到 8192（5 万字段 25k、超长素材封顶在兜底值）", () => {
    expect(estimateOutputTokens(50000, { ratio: 0.5, floor: 2048 })).toBe(25512);
    expect(estimateOutputTokens(200000, { ratio: 0.5, floor: 2048 })).toBe(DEFAULT_MAX_TOKENS);
    expect(estimateOutputTokens(0, { ratio: 0.5, floor: 2048 })).toBe(2048);
  });

  it("显式 ceiling 仍可覆盖（knob 没被写死）", () => {
    expect(estimateOutputTokens(200000, { ratio: 0.5, floor: 2048, ceiling: 8192 })).toBe(8192);
  });
});

describe("classifyBudgetError 互斥分类与工厂", () => {
  it("输出上限过大文案 → output-budget-too-large（且互斥排除 context-overflow）", () => {
    const messages = [
      "max_tokens: 32768 > 8192, which is the maximum allowed number of output tokens for claude-3-haiku-20240307",
      "Invalid max_tokens value: the valid range of max_tokens is [1, 8192]",
      "max_tokens is too large",
      "max_completion_tokens 超过上限",
      "max_output_tokens exceeds the model limit",
      "请求的 max_tokens 超出模型上限",
      "最大输出 token 不能大于 4096",
      new Error("MAX_TOKENS > 8192")
    ];
    for (const message of messages) {
      expect(classifyBudgetError(message), String(message)).toBe("output-budget-too-large");
      expect(isOutputBudgetTooLarge(message), String(message)).toBe(true);
      expect(isContextLengthOverflow(message), String(message)).toBe(false);
    }
  });

  it("上下文/输入侧与既有溢出文案 → context-overflow（且互斥排除 output-budget-too-large）", () => {
    const messages = [
      "This model's maximum context length is 16385 tokens, but your messages resulted in 20000 tokens",
      "context_length_exceeded",
      "prompt is too long",
      "input is too large",
      "请求的上下文长度超出限制",
      "max_tokens limit reached",
      "max tokens exceeded",
      "token limit exceeded",
      'incomplete_details: {"reason":"max_output_tokens"}',
      "model context window is full and exceeded",
      new Error("Maximum Context Length Exceeded")
    ];
    for (const message of messages) {
      expect(classifyBudgetError(message), String(message)).toBe("context-overflow");
      expect(isContextLengthOverflow(message), String(message)).toBe(true);
      expect(isOutputBudgetTooLarge(message), String(message)).toBe(false);
    }
  });

  it("与预算无关的错误 / 空值 / 非字符串 → none", () => {
    const messages = [
      "401 Unauthorized",
      "model not found",
      "connection reset by peer",
      "rate limit exceeded",
      "",
      "  ",
      undefined,
      null,
      12345,
      new Error("network down")
    ];
    for (const message of messages) {
      expect(classifyBudgetError(message), String(message)).toBe("none");
      expect(isOutputBudgetTooLarge(message), String(message)).toBe(false);
      expect(isContextLengthOverflow(message), String(message)).toBe(false);
    }
  });

  it("makeOverflowError 生成带 overflow 标记的错误", () => {
    const error = makeOverflowError("字幕过长，已切换为分段整理模式");
    expect(error).toBeInstanceOf(Error);
    expect(error.overflow).toBe(true);
    expect(error.message).toBe("字幕过长，已切换为分段整理模式");
    expect(makeOverflowError().message).toBe("上下文超出模型限制");
  });
});

describe("会话内学习上限（budgetScopeKey / clamp / note / canRaiseBudget）", () => {
  it("按 baseUrl（去尾斜杠）+ model 组装作用域键，缺字段归一为空串", () => {
    expect(budgetScopeKey(SCOPE)).toBe(budgetScopeKey({ baseUrl: "https://api.example.com/v1/", model: "test-model" }));
    expect(budgetScopeKey(SCOPE)).not.toBe(budgetScopeKey({ baseUrl: "https://api.example.com/v1", model: "other" }));
    expect(budgetScopeKey(SCOPE)).not.toBe(budgetScopeKey({ baseUrl: "https://api.other.com/v1", model: "test-model" }));
    expect(budgetScopeKey({})).toBe(budgetScopeKey({ baseUrl: "", model: "" }));
  });

  it("未学习透传、学习后只夹低不抬高、null 保持 null，且跨端点/模型隔离", () => {
    expect(clampToLearnedMaxTokens(32768, SCOPE)).toBe(32768);
    expect(clampToLearnedMaxTokens(null, SCOPE)).toBeNull();

    noteLearnedMaxTokens(SCOPE, 8192);
    expect(clampToLearnedMaxTokens(32768, SCOPE)).toBe(8192);
    expect(clampToLearnedMaxTokens(4096, SCOPE)).toBe(4096);
    expect(clampToLearnedMaxTokens(null, SCOPE)).toBeNull();
    expect(clampToLearnedMaxTokens(32768, { baseUrl: SCOPE.baseUrl, model: "other" })).toBe(32768);
    expect(clampToLearnedMaxTokens(32768, { baseUrl: "https://api.other.com/v1", model: SCOPE.model })).toBe(32768);

    noteLearnedMaxTokens(SCOPE, 65536);
    expect(clampToLearnedMaxTokens(32768, SCOPE)).toBe(32768);
  });

  it("canRaiseBudget 在学到的上限已压住 from 时返回 false，否则判断抬高是否有效", () => {
    expect(canRaiseBudget(SCOPE, 32768, 65536)).toBe(true);
    noteLearnedMaxTokens(SCOPE, 32768);
    expect(canRaiseBudget(SCOPE, 8192, 65536)).toBe(true);
    noteLearnedMaxTokens(SCOPE, 8192);
    expect(canRaiseBudget(SCOPE, 25512, 51024)).toBe(false);
    expect(canRaiseBudget(SCOPE, 8192, 65536)).toBe(false);
  });
});

describe("resolveEmptyTextRetryBudget 重试预算决策", () => {
  it("chat 链（无 baseBudget）：仅空正文且 finishReason 为 length 时返回双倍兜底预算", () => {
    expect(resolveEmptyTextRetryBudget({ finishReason: "length", hasBody: false })).toBe(DEFAULT_MAX_TOKENS * 2);
    expect(resolveEmptyTextRetryBudget({ finishReason: "stop", hasBody: false })).toBeNull();
    expect(resolveEmptyTextRetryBudget({ finishReason: null, hasBody: false })).toBeNull();
    expect(resolveEmptyTextRetryBudget({ finishReason: "length", hasBody: true })).toBeNull();
  });

  it("overview 链（有 baseBudget 与 scope）：空正文或截断时加倍并封顶，受学习上限约束", () => {
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: 2048, hasBody: false })
    ).toBe(4096);
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: 2048, hasBody: true, truncated: true })
    ).toBe(4096);
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: Math.floor(DEFAULT_MAX_TOKENS * 1.5), hasBody: false })
    ).toBe(DEFAULT_MAX_TOKENS * 2);
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: DEFAULT_MAX_TOKENS * 4, hasBody: false })
    ).toBeNull();
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: 2048, hasBody: true, truncated: false })
    ).toBeNull();

    noteLearnedMaxTokens(SCOPE, 8192);
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: 25512, hasBody: true, truncated: true })
    ).toBeNull();
    expect(
      resolveEmptyTextRetryBudget({ scope: SCOPE, baseBudget: 4096, hasBody: false })
    ).toBe(8192);
  });
});
