import { expect, it } from "vitest";
import { buildModelChoices, resolveModelChoice } from "@biliscript/core/shared/selected-provider";
import {
  normalize, publicRows, resolveDefaultModel, resolveGenerationModel
} from "../../packages/mobile-core/src/core-worker/providers";

it("缺密钥的平台只参与设置，翻译专用平台不进入默认模型与聊天候选", () => {
  const base = { name: "自定义", baseUrl: "https://service.test/v1", models: ["org/model"] };
  const ai = [
    normalize("ai", { ...base, id: "missing" }, []),
    normalize("ai", { ...base, id: "siliconflow-translate", baseUrl: "https://api.siliconflow.cn/v1" }, []),
    normalize("ai", { ...base, id: "ready", apiKey: "fixture" }, [])
  ];
  const rows = publicRows("ai", { ai, asr: [], search: [] });
  expect(rows).toMatchObject([
    { defaultAvailable: true, chatAvailable: false },
    { defaultAvailable: false, chatAvailable: false, translationAvailable: true },
    { defaultAvailable: true, chatAvailable: true, modelLabels: { "org/model": "model" } }
  ]);
  expect(buildModelChoices(rows, "settings").map(group => group.providerId)).toEqual(["missing", "ready"]);
  expect(buildModelChoices(rows, "chat").map(group => group.providerId)).toEqual(["ready"]);
});

it("模型目录优先于过期的单模型字段，两端选中值与概览请求一致", () => {
  const ai = [normalize("ai", {
    id: "service", name: "自定义", baseUrl: "https://service.test/v1", apiKey: "fixture",
    model: "old", models: [" org/a ", "org/a", "org/b"]
  }, [])];
  const settings = resolveDefaultModel(ai, { defaultModel: "service", defaultAiModel: "old" });
  const selected = resolveModelChoice(buildModelChoices(ai, "settings"), { providerId: "service", model: "old" });
  const request = resolveGenerationModel(ai, settings, { kind: "overview", requestId: "overview", clipKey: "clip" });
  expect(selected?.model).toBe("org/a");
  expect(settings.defaultAiModel).toBe(selected?.model);
  expect(request.model).toBe(selected?.model);
});
