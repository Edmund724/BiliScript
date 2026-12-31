import { describe, expect, it } from "vitest";
import {
  shouldSkipNoSubtitleInBatch,
  validateBatchSummaryConfig
} from "@biliscript/core/ai/batch-summary";

describe("批量总结配置", () => {
  it("空提示词沿用全局提示词，未知策略跳过已有总结", () => {
    expect(validateBatchSummaryConfig({ prompt: "   ", existingSummaryPolicy: "unknown" }, "全局默认总结词")).toEqual({
      prompt: "全局默认总结词",
      existingSummaryPolicy: "skip",
      skipNoSubtitle: false
    });
  });

  it("保留本次提示词和覆盖、跳过无字幕选项", () => {
    expect(validateBatchSummaryConfig({
      prompt: " 当次临时提示词 ", existingSummaryPolicy: "overwrite", skipNoSubtitle: true
    })).toEqual({
      prompt: "当次临时提示词",
      existingSummaryPolicy: "overwrite",
      skipNoSubtitle: true
    });
    expect(validateBatchSummaryConfig({ existingSummaryPolicy: "regenerate" }).existingSummaryPolicy).toBe("regenerate");
  });

  it("shouldSkipNoSubtitleInBatch 与三档 ASR 策略联动：勾选跳过或 manual 策略跳过，always/on-demand 未勾选时放行转写", () => {
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: true, asrAutoFallback: "always" })).toEqual({
      skip: true,
      reason: "no-subtitle-skipped"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: true, asrAutoFallback: "on-demand" })).toEqual({
      skip: true,
      reason: "no-subtitle-skipped"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "manual" })).toEqual({
      skip: true,
      reason: "asr-manual-only"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "on-demand" })).toEqual({
      skip: false
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "always" })).toEqual({
      skip: false
    });
  });
});
