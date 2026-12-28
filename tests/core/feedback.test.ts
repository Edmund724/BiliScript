import { describe, expect, it } from "vitest";
import {
  feedbackMailto, formatFeedbackRecord, prepareFeedbackEvent, sanitizeFeedbackRecord
} from "@biliscript/core/shared/feedback";

const catalog = {
  example: { name: "公开平台", baseUrl: "https://official.example", models: ["alpha"] }
};
const fault = {
  feature: "chat", outcome: "recovered", code: 429, retries: 2,
  provider: { presetId: "example", baseUrl: catalog.example.baseUrl, model: "alpha" }
} as const;

describe("反馈中可分享的信息", () => {
  it("同一预设换地址后只标自定义，额外字段、原始错误与模型别名不进入记录", () => {
    const input = {
      ...fault, code: "HTTP 429 private", message: "private",
      provider: { ...fault.provider, baseUrl: "https://official.example.other/private" }
    };
    expect(prepareFeedbackEvent(input, catalog)).toEqual({
      at: expect.any(Number), feature: "chat", outcome: "recovered", code: "unknown", retries: 2, provider: "自定义"
    });
    const dynamic = { ...fault, provider: { ...fault.provider, model: "private" } };
    expect(prepareFeedbackEvent(dynamic, catalog)).toMatchObject({ provider: "公开平台", model: "自定义" });
  });

  it("同名平台的转写和翻译模型都能通过导出复检，跨平台模型仍隐藏", () => {
    const presets = {
      ...catalog,
      translate: { ...catalog.example, models: ["beta"] },
      other: { name: "其他平台", baseUrl: "", models: ["gamma"] }
    };
    const item = { ...fault, at: 1, provider: "公开平台", model: "beta" };
    expect(sanitizeFeedbackRecord(item, presets)?.model).toBe("beta");
    expect(sanitizeFeedbackRecord({ ...item, model: "gamma" }, presets)?.model).toBe("自定义");
    expect(prepareFeedbackEvent({ ...fault, provider: { presetId: "other", baseUrl: "/" } }, presets)?.provider).toBe("自定义");
  });

  it("拒绝异常模块与原型键，导出时重新过滤不在目录内的旧数据", () => {
    const raw = { ...fault, at: 1000, stage: "private", provider: "公开平台", model: "private", detail: "private" };
    expect(sanitizeFeedbackRecord({ ...raw, feature: "constructor" }, catalog)).toBeNull();
    expect(sanitizeFeedbackRecord({ ...raw, outcome: "private" }, catalog)).toBeNull();
    expect(sanitizeFeedbackRecord(raw, catalog)).toEqual({
      at: 1000, feature: "chat", outcome: "recovered", code: "429", retries: 2, provider: "公开平台", model: "自定义"
    });
  });

  it("已恢复记录在草稿中显示次数，取消勾选后仅保留主题和地址", () => {
    const record = prepareFeedbackEvent(fault, catalog)!;
    const summary = "BiliScript\n" + formatFeedbackRecord(record);
    const draft = new URL(feedbackMailto(summary));
    expect(draft.pathname).toBe("biliscript@163.com");
    expect(draft.searchParams.get("body")).toContain("对话 · 已恢复 · HTTP 429 · 重试 2 次 · 公开平台 · alpha");
    expect([...new URL(feedbackMailto("")).searchParams.keys()]).toEqual(["subject"]);
  });
});
