import { describe, expect, it } from "vitest";
import {
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS,
  GROQ_ASR_BASE_URL,
  GROQ_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_PRESET_ID,
  normalizeAsrLanguage
} from "../../extension/core/presets.js";
import {
  normalizeAsrProvider,
  normalizeAsrProviderFields,
  resolveAsrConcurrency
} from "../../extension/asr/asr-provider-normalize.js";
import { resolveAsrPermissionOrigins } from "../../extension/asr/asr-origins.js";
import {
  decodeTencentCredentials,
  encodeTencentCredentials,
  hasValidTencentCredentials,
  mergeTencentCredentials
} from "../../extension/asr/tencent-credentials.js";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  getSiliconFlowBillingPhase,
  isSiliconFlowXingChenBillingTarget,
  shouldBlockSiliconFlowAutoFallback
} from "../../extension/asr/siliconflow-billing-guard.js";
import { DEFAULT_SETTINGS } from "../../extension/core/defaults.js";

describe("normalizeAsrProvider", () => {
  it("完整 provider 原样保留关键字段并补 enabled 默认 true", () => {
    const out = normalizeAsrProvider({
      id: "p1",
      presetId: "siliconflow-sensevoice",
      name: "我的 SiliconFlow",
      type: "openai-transcriptions",
      baseUrl: "https://api.siliconflow.cn/v1/",
      model: "FunAudioLLM/SenseVoiceSmall",
      supportsTimestamps: false
    });
    expect(out).toEqual({
      id: "p1",
      presetId: "siliconflow-sensevoice",
      name: "我的 SiliconFlow",
      type: "openai-transcriptions",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "FunAudioLLM/SenseVoiceSmall",
      supportsTimestamps: false,
      enabled: true
    });
  });

  it("language 归 normalizeAsrLanguage 管：normalizeAsrProvider 不保留该字段", () => {
    const out = normalizeAsrProvider({
      id: "p1", type: "openai-transcriptions", baseUrl: "x", model: "y", language: "en"
    });
    expect((out as unknown as Record<string, unknown>)?.language).toBeUndefined();
  });

  it("normalizeAsrLanguage：zh/en 保留，其余回落 auto", () => {
    expect(normalizeAsrLanguage("zh")).toBe("zh");
    expect(normalizeAsrLanguage("en")).toBe("en");
    expect(normalizeAsrLanguage("EN")).toBe("en");
    expect(normalizeAsrLanguage("auto")).toBe("auto");
    expect(normalizeAsrLanguage("")).toBe("auto");
    expect(normalizeAsrLanguage(undefined)).toBe("auto");
    expect(normalizeAsrLanguage("ja")).toBe("auto");
  });

  it("baseUrl 尾部斜杠被剥离", () => {
    const out = normalizeAsrProvider({
      id: "p1",
      type: "openai-transcriptions",
      baseUrl: "http://localhost:8000/v1///",
      model: "whisper-1"
    });
    expect(out!.baseUrl).toBe("http://localhost:8000/v1");
  });

  it("非法 type 返回 null（不静默接受任意 type）", () => {
    expect(
      normalizeAsrProvider({ id: "p1", type: "random-protocol", baseUrl: "x", model: "y" })
    ).toBeNull();
    expect(
      normalizeAsrProvider({ id: "p1", type: "", baseUrl: "x", model: "y" })
    ).toBeNull();
    expect(
      normalizeAsrProvider({ id: "p1", type: "openai_chat", baseUrl: "x", model: "y" })
    ).toBeNull();
  });

  it("normalizeAsrProviderFields：不要求 id，独立归一化基础字段", () => {
    expect(
      normalizeAsrProviderFields({
        type: "openai-transcriptions",
        baseUrl: "http://127.0.0.1:8080/v1/",
        model: " whisper-1 "
      })
    ).toEqual({
      presetId: "custom",
      name: "自定义",
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "whisper-1",
      supportsTimestamps: true,
      enabled: true
    });
    expect(normalizeAsrProviderFields({ type: "invalid" })).toBeNull();
    expect(normalizeAsrProviderFields(null)).toBeNull();
  });

  it("缺失 id 返回 null", () => {
    expect(normalizeAsrProvider({ type: "openai-transcriptions", baseUrl: "x", model: "y" })).toBeNull();
    expect(normalizeAsrProvider({ id: "  ", type: "openai-transcriptions" })).toBeNull();
    expect(normalizeAsrProvider(null)).toBeNull();
    expect(normalizeAsrProvider("string")).toBeNull();
  });

  it("supportsTimestamps 缺失时默认 true（自定义预设自动探测语义）", () => {
    const out = normalizeAsrProvider({
      id: "p1",
      type: "openai-transcriptions",
      baseUrl: "x",
      model: "y"
    });
    expect(out!.supportsTimestamps).toBe(true);
  });

  it("enabled 显式 false 被保留，非 false 值回落 true", () => {
    const enabled = normalizeAsrProvider({
      id: "p1", type: "openai-transcriptions", baseUrl: "x", model: "y", enabled: false
    });
    expect(enabled!.enabled).toBe(false);

    const enabledTruthy = normalizeAsrProvider({
      id: "p2", type: "openai-transcriptions", baseUrl: "x", model: "y", enabled: "yes"
    });
    expect(enabledTruthy!.enabled).toBe(true);
  });
});

describe("DEFAULT_SETTINGS ASR 默认项", () => {
  it("asrProviders 不再是设置默认项（provider 列表归 provider-store）", () => {
    expect(DEFAULT_SETTINGS).not.toHaveProperty("asrProviders");
    expect(DEFAULT_SETTINGS.asrSiliconFlowPreBillingDismissed).toBe(false);
    expect(DEFAULT_SETTINGS.asrSiliconFlowPaidConfirmed).toBe(false);
  });
});

describe("Wave 0 多平台共享契约（并发、权限域、腾讯云凭证、硅基计费护栏）", () => {
  it("resolveAsrConcurrency 按平台与 host 分档限流", () => {
    expect(
      resolveAsrConcurrency({
        type: "dashscope-paraformer",
        presetId: BAILIAN_ASR_PRESET_ID,
        baseUrl: BAILIAN_ASR_BASE_URL
      })
    ).toBe(3);
    expect(
      resolveAsrConcurrency({
        type: "openai-transcriptions",
        presetId: GROQ_ASR_PRESET_ID,
        baseUrl: GROQ_ASR_BASE_URL
      })
    ).toBe(2);
    expect(
      resolveAsrConcurrency({
        type: "openai-transcriptions",
        presetId: "custom",
        baseUrl: "https://api.groq.com/openai/v1"
      })
    ).toBe(2);
    expect(
      resolveAsrConcurrency({
        type: "tencent-asr",
        presetId: TENCENT_ASR_PRESET_ID,
        baseUrl: TENCENT_ASR_BASE_URL
      })
    ).toBe(2);
    expect(
      resolveAsrConcurrency({
        type: "openai-transcriptions",
        presetId: SILICONFLOW_ASR_PRESET_ID,
        baseUrl: "https://api.siliconflow.cn/v1"
      })
    ).toBe(10);
  });

  it("resolveAsrPermissionOrigins 为百炼附加临时 OSS 域，其他平台仅返回 baseUrl", () => {
    expect(
      resolveAsrPermissionOrigins({
        baseUrl: BAILIAN_ASR_BASE_URL,
        presetId: BAILIAN_ASR_PRESET_ID
      })
    ).toEqual([BAILIAN_ASR_BASE_URL, ...BAILIAN_EXTRA_PERMISSION_ORIGINS]);
    expect(resolveAsrPermissionOrigins({ baseUrl: "https://dashscope.aliyuncs.com/api/v1" })).toEqual([
      "https://dashscope.aliyuncs.com/api/v1",
      ...BAILIAN_EXTRA_PERMISSION_ORIGINS
    ]);
    expect(resolveAsrPermissionOrigins({ baseUrl: GROQ_ASR_BASE_URL, presetId: GROQ_ASR_PRESET_ID })).toEqual([
      GROQ_ASR_BASE_URL
    ]);
  });

  it("tencent-credentials 编解码与局部更新合并往返一致", () => {
    const encoded = encodeTencentCredentials({ secretId: " AKID1 ", secretKey: " SK1 " });
    expect(decodeTencentCredentials(encoded)).toEqual({ secretId: "AKID1", secretKey: "SK1" });
    expect(hasValidTencentCredentials(encoded)).toBe(true);
    expect(hasValidTencentCredentials(encodeTencentCredentials({ secretId: "AKID1", secretKey: "" }))).toBe(false);
    expect(mergeTencentCredentials({ secretId: "AKID2", secretKey: "" }, encoded)).toBe(
      JSON.stringify({ secretId: "AKID2", secretKey: "SK1" })
    );
    expect(mergeTencentCredentials(JSON.stringify({ secretId: "", secretKey: "SK2" }), encoded)).toBe(
      JSON.stringify({ secretId: "AKID1", secretKey: "SK2" })
    );
  });

  it("siliconflow-billing-guard 仅命中 4 个星辰模型且豁免 SenseVoiceSmall", () => {
    const xingchen = {
      presetId: SILICONFLOW_ASR_PRESET_ID,
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "XingChenAGI/XingChenASR-V3.2"
    };
    const senseVoice = {
      presetId: SILICONFLOW_ASR_PRESET_ID,
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "FunAudioLLM/SenseVoiceSmall"
    };
    expect(isSiliconFlowXingChenBillingTarget(xingchen)).toBe(true);
    expect(isSiliconFlowXingChenBillingTarget(senseVoice)).toBe(false);
    expect(getSiliconFlowBillingPhase(SILICONFLOW_BILLING_CUTOFF_MS - 1)).toBe("pre-billing");
    expect(getSiliconFlowBillingPhase(SILICONFLOW_BILLING_CUTOFF_MS)).toBe("post-billing");
    expect(shouldBlockSiliconFlowAutoFallback(xingchen, {}, SILICONFLOW_BILLING_CUTOFF_MS - 1)).toBe(false);
    expect(shouldBlockSiliconFlowAutoFallback(xingchen, {}, SILICONFLOW_BILLING_CUTOFF_MS)).toBe(true);
    expect(
      shouldBlockSiliconFlowAutoFallback(
        xingchen,
        { asrSiliconFlowPaidConfirmed: true },
        SILICONFLOW_BILLING_CUTOFF_MS
      )
    ).toBe(false);
    expect(shouldBlockSiliconFlowAutoFallback(senseVoice, {}, SILICONFLOW_BILLING_CUTOFF_MS)).toBe(false);
  });
});
