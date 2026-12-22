import { describe, expect, it } from "vitest";
import { PRESETS } from "@biliscript/core/settings/presets";
import { anthropicAdapter } from "@biliscript/core/ai/adapters/anthropic";

const ANTHROPIC_PRESET_IDS = [
  "modelscope",
  "sensenova",
  "amd",
  "deepseek",
  "opencodego",
  "moonshot",
  "zhipu",
  "qwen",
  "stepfun",
  "mimo",
  "minimax",
  "openrouter",
  "ollama"
];

const anthropicEndpointOf = (presetId: string): string => {
  const preset = PRESETS.find((p) => p.id === presetId)!;
  return anthropicAdapter.endpoint(preset.protocolBaseUrls?.anthropic ?? preset.baseUrl);
};

describe("PRESETS 的 Anthropic 端点组装", () => {
  it("登记 protocolBaseUrls.anthropic 的预设与审计表一致", () => {
    const registered = PRESETS.filter((p) => p.protocolBaseUrls?.anthropic).map((p) => p.id);
    expect(registered).toEqual(ANTHROPIC_PRESET_IDS);
  });

  it("有套餐端点的预设默认使用套餐端点（不填按量 API 地址）", () => {
    const preset = (id: string) => PRESETS.find((p) => p.id === id)!;
    expect(preset("zhipu").baseUrl).toBe("https://open.bigmodel.cn/api/coding/paas/v4");
    expect(preset("qwen").baseUrl).toBe("https://coding.dashscope.aliyuncs.com/v1");
    expect(preset("qwen").protocolBaseUrls?.anthropic).toBe("https://coding.dashscope.aliyuncs.com/apps/anthropic");
    expect(preset("mimo").baseUrl).toBe("https://token-plan-cn.xiaomimimo.com/v1");
    expect(preset("mimo").protocolBaseUrls?.anthropic).toBe("https://token-plan-cn.xiaomimimo.com/anthropic");
  });

  it("各预设组装结果都只有一个 /v1/", () => {
    for (const id of ANTHROPIC_PRESET_IDS) {
      expect(anthropicEndpointOf(id).match(/\/v1\//g) ?? [], id).toHaveLength(1);
    }
  });

  it("openai baseUrl 带 /v1 的平台另登记去尾的 anthropic 端点", () => {
    expect(anthropicEndpointOf("moonshot")).toBe("https://api.kimi.com/coding/v1/messages");
    expect(anthropicEndpointOf("opencodego")).toBe("https://opencode.ai/zen/go/v1/messages");
    expect(anthropicEndpointOf("stepfun")).toBe("https://api.stepfun.com/step_plan/v1/messages");
    expect(anthropicEndpointOf("openrouter")).toBe("https://openrouter.ai/api/v1/messages");
    expect(anthropicEndpointOf("modelscope")).toBe("https://api-inference.modelscope.cn/v1/messages");
    expect(anthropicEndpointOf("amd")).toBe("https://developer.amd.com.cn/radeon/api/v1/messages");
    expect(anthropicEndpointOf("sensenova")).toBe("https://token.sensenova.cn/v1/messages");
    expect(anthropicEndpointOf("ollama")).toBe("http://localhost:8080/v1/messages");
  });
});
