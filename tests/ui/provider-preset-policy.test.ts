import { describe, expect, it } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  BUILTIN_OFFLINE_ASR_MODEL_ID,
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import {
  packProviderCredentialDraft,
  resolveProviderPermissionOrigins,
  resolveProviderPresetPolicy
} from "../../apps/extension/src/ui/provider-preset-policy.js";

function findAsrPreset(id: string) {
  return ASR_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

describe("provider-preset-policy：预设策略、凭据打包与权限源单源收口", () => {
  it("resolveProviderPresetPolicy 准确区分 ASR 特化预设与常规平台", () => {
    const deepseek = resolveProviderPresetPolicy("asr", findAsrPreset(DEEPSEEK_ASR_PRESET_ID));
    expect(deepseek.credentialMode).toBe("ai-reference");
    expect(deepseek.fixedBaseUrl).toBe(DEEPSEEK_ASR_BASE_URL);
    expect(deepseek.modelMode).toBe("hidden");
    expect(deepseek.isBuiltinOffline).toBe(false);
    expect(deepseek.showPresetNote).toBe(true);
    expect(deepseek.normalizeModel("whisper-1")).toBe("");

    const tencent = resolveProviderPresetPolicy("asr", findAsrPreset(TENCENT_ASR_PRESET_ID));
    expect(tencent.credentialMode).toBe("tencent-secret-pair");
    expect(tencent.fixedBaseUrl).toBeNull();
    expect(tencent.modelMode).toBe("tencent-engine");
    expect(tencent.showPresetNote).toBe(false);
    expect(tencent.normalizeModel(" 16k_zh ")).toBe("16k_zh");
    expect(tencent.normalizeModel("8k_zh")).toBe("auto");

    const offline = resolveProviderPresetPolicy("asr", findAsrPreset(BUILTIN_OFFLINE_ASR_PRESET_ID));
    expect(offline.credentialMode).toBe("none");
    expect(offline.fixedBaseUrl).toBe("");
    expect(offline.modelMode).toBe("readonly-offline");
    expect(offline.isBuiltinOffline).toBe(true);
    expect(offline.showPresetNote).toBe(true);
    expect(offline.normalizeModel("")).toBe(BUILTIN_OFFLINE_ASR_MODEL_ID);

    const bailian = resolveProviderPresetPolicy("asr", findAsrPreset(BAILIAN_ASR_PRESET_ID));
    expect(bailian.credentialMode).toBe("api-key");
    expect(bailian.fixedBaseUrl).toBeNull();
    expect(bailian.modelMode).toBe("editable");
    expect(bailian.normalizeModel(" paraformer-v2 ", { trim: true })).toBe("paraformer-v2");
    expect(bailian.normalizeModel(" paraformer-v2 ")).toBe(" paraformer-v2 ");

    const magpie = resolveProviderPresetPolicy("asr", findAsrPreset("magpie"));
    expect(magpie.credentialMode).toBe("ai-reference");
    expect(magpie.fixedBaseUrl).toBe("http://127.0.0.1:3425/v1");
    expect(magpie.modelMode).toBe("editable");
    expect(magpie.showPresetNote).toBe(true);
  });

  it("resolveProviderPresetPolicy 准确区分 Live 预设特性与 AI 关联凭据", () => {
    const moss = resolveProviderPresetPolicy("live", { id: "moss-live", type: "moss-live" });
    expect(moss.credentialMode).toBe("api-key");
    expect(moss.fixedBaseUrl).toBeNull();
    expect(moss.liveFeatures).toBe("moss-voice");

    const gemini = resolveProviderPresetPolicy("live", { id: "gemini-live", type: "gemini-live" });
    expect(gemini.credentialMode).toBe("ai-reference");
    expect(gemini.fixedBaseUrl).toBeNull();
    expect(gemini.liveFeatures).toBe("gemini-native-search");

    const ai = resolveProviderPresetPolicy("ai", { id: "openai" });
    expect(ai.credentialMode).toBe("api-key");
    expect(ai.liveFeatures).toBe("none");
  });

  it("packProviderCredentialDraft 统一处理单 Key、引用凭据、无 Key 与腾讯云双凭证/AppID 差异打包", () => {
    const standardPolicy = resolveProviderPresetPolicy("ai", { id: "openai" });
    expect(packProviderCredentialDraft(standardPolicy, { apiKey: "  sk-test  " })).toBe("sk-test");

    const refPolicy = resolveProviderPresetPolicy("asr", findAsrPreset(DEEPSEEK_ASR_PRESET_ID));
    expect(packProviderCredentialDraft(refPolicy, { apiKey: "sk-ignored" })).toBe("");

    const offlinePolicy = resolveProviderPresetPolicy("asr", findAsrPreset(BUILTIN_OFFLINE_ASR_PRESET_ID));
    expect(packProviderCredentialDraft(offlinePolicy, { apiKey: "sk-ignored" })).toBe("");

    const tencentPolicy = resolveProviderPresetPolicy("asr", findAsrPreset(TENCENT_ASR_PRESET_ID));
    expect(packProviderCredentialDraft(tencentPolicy, { secretId: "", secretKey: "", appId: "1250" }, "1250")).toBe("");
    expect(
      packProviderCredentialDraft(
        tencentPolicy,
        { secretId: " AKID ", secretKey: " SK ", appId: "" },
        ""
      )
    ).toBe(JSON.stringify({ secretId: "AKID", secretKey: "SK" }));
    expect(
      packProviderCredentialDraft(
        tencentPolicy,
        { secretId: "AKID", secretKey: "SK", appId: " 1250000009 " },
        ""
      )
    ).toBe(JSON.stringify({ secretId: "AKID", secretKey: "SK", appId: "1250000009" }));
    expect(
      packProviderCredentialDraft(
        tencentPolicy,
        { secretId: "", secretKey: "", appId: "" },
        "1250000009"
      )
    ).toBe(JSON.stringify({ secretId: "", secretKey: "", appId: "" }));
  });

  it("resolveProviderPermissionOrigins 保持各族与腾讯云极速版域的既有语义", () => {
    expect(resolveProviderPermissionOrigins("ai", { baseUrl: "https://api.openai.com/v1" })).toEqual([
      "https://api.openai.com/v1"
    ]);
    expect(resolveProviderPermissionOrigins("search", { baseUrl: "https://api.tavily.com" })).toEqual([
      "https://api.tavily.com"
    ]);
    expect(
      resolveProviderPermissionOrigins("live", {
        baseUrl: "https://api.mosi.cn",
        model: "moss-live-1.0",
        type: "moss-live"
      })
    ).toEqual(["https://api.mosi.cn", "wss://api.mosi.cn/v1/realtime?model=moss-live-1.0"]);

    expect(
      resolveProviderPermissionOrigins("asr", {
        baseUrl: TENCENT_ASR_BASE_URL,
        presetId: TENCENT_ASR_PRESET_ID,
        type: "tencent-asr"
      })
    ).toEqual([
      TENCENT_ASR_BASE_URL,
      "https://asr.cloud.tencent.com/*",
      "wss://asr.cloud.tencent.com/*"
    ]);

    expect(
      resolveProviderPermissionOrigins("asr", {
        baseUrl: TENCENT_ASR_BASE_URL,
        presetId: TENCENT_ASR_PRESET_ID,
        type: "tencent-asr",
        includeTencentFlash: false
      })
    ).toEqual([TENCENT_ASR_BASE_URL]);

    expect(
      resolveProviderPermissionOrigins("asr", {
        baseUrl: "",
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline"
      })
    ).toEqual([]);
  });
});
