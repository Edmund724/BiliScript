import { beforeEach, describe, expect, it } from "vitest";
import {
  estimateTokensFromChars,
  learnedCharsPerToken,
  noteUsageSample,
  resetUsageStatsForTests
} from "../../apps/extension/src/ai/usage-stats.js";
import { CHAR_PER_TOKEN } from "../../apps/extension/src/ai/budgeter.js";

const SCOPE = { baseUrl: "https://api.example.com/v1", model: "test-model" };
const OTHER_MODEL = { baseUrl: SCOPE.baseUrl, model: "other-model" };
const OTHER_HOST = { baseUrl: "https://api.other.com/v1", model: SCOPE.model };

function noteRatio(ratio: number): void {
  noteUsageSample(SCOPE, { payloadChars: ratio * 100, inputTokens: 100 });
}

beforeEach(() => {
  resetUsageStatsForTests();
});

describe("learnedCharsPerToken：比例学习", () => {
  it("无样本 → undefined（首样本之前不猜）", () => {
    expect(learnedCharsPerToken(SCOPE)).toBeUndefined();
    expect(learnedCharsPerToken(undefined)).toBeUndefined();
  });

  it("首样本即可用：payloadChars / inputTokens 直接成为学到的比", () => {
    noteRatio(1.5);
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(1.5);
  });

  it("inputTokens 非有限或 ≤0 → 样本丢弃（0 / 负数 / NaN / Infinity / 缺失）", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
      resetUsageStatsForTests();
      noteUsageSample(SCOPE, { payloadChars: 1000, ...(bad !== undefined ? { inputTokens: bad } : {}) });
      expect(learnedCharsPerToken(SCOPE), `inputTokens=${String(bad)} 应被丢弃`).toBeUndefined();
    }
  });

  it("payloadChars 非有限 → 比值非有限，样本丢弃", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
      resetUsageStatsForTests();
      noteUsageSample(SCOPE, { ...(bad !== undefined ? { payloadChars: bad } : {}), inputTokens: 100 });
      expect(learnedCharsPerToken(SCOPE), `payloadChars=${String(bad)} 应被丢弃`).toBeUndefined();
    }
  });

  it("比值越界丢弃，端点 [0.2, 20] 含在内", () => {
    noteRatio(0.19);
    expect(learnedCharsPerToken(SCOPE)).toBeUndefined();

    resetUsageStatsForTests();
    noteRatio(20.01);
    expect(learnedCharsPerToken(SCOPE)).toBeUndefined();

    resetUsageStatsForTests();
    noteRatio(0.2);
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(0.2);

    resetUsageStatsForTests();
    noteRatio(20);
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(20);
  });

  it("中位数抗单点异常：单个 20 倍的离群样本不把学到的比拉走", () => {
    noteRatio(1);
    noteRatio(2);
    noteRatio(3);
    noteRatio(20);
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(2.5);
  });

  it("样本超 8 个只取最近 8 个（更早的逐出）", () => {
    for (let i = 0; i < 8; i += 1) {
      noteRatio(1);
    }
    for (let i = 0; i < 8; i += 1) {
      noteRatio(10);
    }
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(10);

    resetUsageStatsForTests();
    for (let i = 0; i < 7; i += 1) {
      noteRatio(1);
    }
    noteRatio(10);
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(1);
  });

  it("per-scope 隔离：换模型 / 换端点各自成桶，缺字段归一后仍隔离", () => {
    noteRatio(2);
    expect(learnedCharsPerToken(OTHER_MODEL)).toBeUndefined();
    expect(learnedCharsPerToken(OTHER_HOST)).toBeUndefined();

    noteUsageSample(OTHER_MODEL, { payloadChars: 300, inputTokens: 100 });
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(2);
    expect(learnedCharsPerToken(OTHER_MODEL)).toBeCloseTo(3);

    noteUsageSample({ baseUrl: `${SCOPE.baseUrl}/`, model: SCOPE.model }, { payloadChars: 400, inputTokens: 100 });
    expect(learnedCharsPerToken(SCOPE)).toBeCloseTo(3);
  });
});

describe("estimateTokensFromChars：护栏数字的唯一换算函数", () => {
  it("无样本回落 CHAR_PER_TOKEN", () => {
    expect(estimateTokensFromChars(SCOPE, 1000)).toBe(Math.round(1000 / CHAR_PER_TOKEN));
  });

  it("有样本用实测比（四舍五入）", () => {
    noteRatio(2.5);
    expect(estimateTokensFromChars(SCOPE, 1000)).toBe(400);

    resetUsageStatsForTests();
    noteRatio(3);
    expect(estimateTokensFromChars(SCOPE, 1000)).toBe(333);
    expect(estimateTokensFromChars(SCOPE, 1001)).toBe(334);
  });

  it("作用域隔离：别的 scope 仍回落 CHAR_PER_TOKEN", () => {
    noteRatio(2.5);
    expect(estimateTokensFromChars(OTHER_MODEL, 1000)).toBe(Math.round(1000 / CHAR_PER_TOKEN));
  });

  it("字符数缺失 / 非有限 / 非正 → 0（注入方 fake plan 不带 totalChars 时护栏数字仍是 0，与改动前一致）", () => {
    expect(estimateTokensFromChars(SCOPE, undefined)).toBe(0);
    expect(estimateTokensFromChars(SCOPE, Number.NaN)).toBe(0);
    expect(estimateTokensFromChars(SCOPE, -5)).toBe(0);
    expect(estimateTokensFromChars(undefined, 1000)).toBe(Math.round(1000 / CHAR_PER_TOKEN));
  });
});
