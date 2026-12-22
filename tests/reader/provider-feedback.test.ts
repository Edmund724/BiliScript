import { describe, expect, it } from "vitest";
import { describeProviderFailure, providerHttpCode } from "../../packages/reader/src/ui/provider-feedback.js";

describe("describeProviderFailure", () => {
  it("模型无可用上游的原始 HTTP 400 → 提示更换模型或重新拉取列表", () => {
    const error =
      "HTTP 400: [openai] 【openai】 Model id : deepseek-ai/DeepSeek-V4.1-Flash , has no provider supported";
    expect(providerHttpCode(error)).toBe("400");
    const text = describeProviderFailure(error, "test");
    expect(text).toContain("deepseek-ai/DeepSeek-V4.1-Flash");
    expect(text).toContain("暂无可用上游");
    expect(text).toContain("更换模型");
    expect(text).not.toContain("暂时无法连接平台");
  });

  it("completion 已生成的模型不可用详情 → 原样展示", () => {
    const error =
      "模型 Qwen/Qwen3-235B-A22B-Instruct-2507 在 ModelScope（魔搭）已下线或暂无可用上游，请在「设置 → AI 模型平台」重新拉取模型列表并更换模型。";
    expect(describeProviderFailure(error, "test")).toBe(error);
  });

  it("其他 HTTP 错误 → 展示平台返回的实际错误详情", () => {
    expect(describeProviderFailure("HTTP 400: [openai] invalid model parameter", "test")).toBe(
      "平台返回错误（HTTP 400）：[openai] invalid model parameter"
    );
    expect(describeProviderFailure("HTTP 502: upstream timeout", "list")).toBe(
      "平台返回错误（HTTP 502）：upstream timeout"
    );
    expect(describeProviderFailure("HTTP 400", "test")).toBe(
      "平台返回错误（HTTP 400），请稍后重试或检查平台配置"
    );
  });

  it("既有状态码语义与非 HTTP 网络失败不变", () => {
    expect(describeProviderFailure("HTTP 401: unauthorized", "test")).toBe(
      "平台未授权，请检查 API Key 和访问权限"
    );
    expect(describeProviderFailure("HTTP 429: quota exceeded", "test")).toBe(
      "请求过于频繁或额度不足，请稍后重试或检查额度"
    );
    expect(describeProviderFailure("HTTP 404: model not found", "test")).toBe(
      "找不到模型，请检查模型名称和接口地址"
    );
    expect(describeProviderFailure("网络错误：Failed to fetch", "test")).toBe(
      "暂时无法连接平台，请检查网络和接口地址后重试"
    );
  });
});
