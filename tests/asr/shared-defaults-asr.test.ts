import { describe, expect, it } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS,
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  DEEPSEEK_ASR_PRESET_ID,
  GROQ_ASR_BASE_URL,
  GROQ_ASR_PRESET_ID,
  OPENROUTER_ASR_BASE_URL,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_FLASH_BASE_URL,
  TENCENT_ASR_PRESET_ID,
  TENCENT_EXTRA_PERMISSION_ORIGINS,
  normalizeAsrLanguage
} from "../../apps/extension/src/core/presets.js";
import { SILICONFLOW_TRANSLATE_MODEL_OPTIONS } from "../../apps/extension/src/ai/subtitle-translate-config.js";
import { PROVIDER_FAMILY_ROWS } from "../../apps/extension/src/ui/provider-family.js";
import {
  normalizeAsrProvider,
  normalizeAsrProviderFields,
  resolveAsrConcurrency
} from "../../apps/extension/src/asr/asr-provider-normalize.js";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import { resolveAsrSetupState } from "../../apps/extension/src/asr/asr-setup.js";
import {
  areTencentCredentialsEqual,
  decodeTencentCredentials,
  encodeTencentCredentials,
  encodeTencentCredentialsDraft,
  hasValidTencentCredentials,
  mergeTencentCredentials
} from "../../apps/extension/src/asr/tencent-credentials.js";
import {
  SILICONFLOW_BILLING_CUTOFF_MS,
  getSiliconFlowBillingPhase,
  isSiliconFlowXingChenBillingTarget,
  shouldBlockSiliconFlowAutoFallback
} from "../../apps/extension/src/asr/siliconflow-billing-guard.js";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";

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
  it("asrProviders 不再是设置默认项（provider 列表归 provider-store），asrAutoFallback 默认关闭", () => {
    expect(DEFAULT_SETTINGS).not.toHaveProperty("asrProviders");
    expect(DEFAULT_SETTINGS.asrAutoFallback).toBe(false);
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
        presetId: OPENROUTER_ASR_PRESET_ID,
        baseUrl: OPENROUTER_ASR_BASE_URL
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

  it("resolveAsrPermissionOrigins 为百炼附加临时 OSS 域、为腾讯云附加极速版域，其他平台仅返回 baseUrl", () => {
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
    expect(
      resolveAsrPermissionOrigins({
        baseUrl: TENCENT_ASR_BASE_URL,
        presetId: TENCENT_ASR_PRESET_ID,
        type: "tencent-asr"
      })
    ).toEqual([TENCENT_ASR_BASE_URL, ...TENCENT_EXTRA_PERMISSION_ORIGINS]);
    expect(
      resolveAsrPermissionOrigins({
        baseUrl: TENCENT_ASR_BASE_URL,
        presetId: TENCENT_ASR_PRESET_ID,
        type: "tencent-asr",
        includeTencentFlash: true
      })
    ).toEqual([TENCENT_ASR_BASE_URL, ...TENCENT_EXTRA_PERMISSION_ORIGINS]);
    expect(
      resolveAsrPermissionOrigins({
        baseUrl: TENCENT_ASR_BASE_URL,
        presetId: TENCENT_ASR_PRESET_ID,
        type: "tencent-asr",
        includeTencentFlash: false
      })
    ).toEqual([TENCENT_ASR_BASE_URL]);
    expect(resolveAsrPermissionOrigins({ baseUrl: TENCENT_ASR_BASE_URL })).toEqual([
      TENCENT_ASR_BASE_URL,
      ...TENCENT_EXTRA_PERMISSION_ORIGINS
    ]);
    expect(resolveAsrPermissionOrigins({ baseUrl: TENCENT_ASR_FLASH_BASE_URL })).toEqual([
      TENCENT_ASR_FLASH_BASE_URL,
      ...TENCENT_EXTRA_PERMISSION_ORIGINS
    ]);
    expect(
      resolveAsrPermissionOrigins({
        baseUrl: TENCENT_ASR_FLASH_BASE_URL,
        includeTencentFlash: false
      })
    ).toEqual([TENCENT_ASR_FLASH_BASE_URL, ...TENCENT_EXTRA_PERMISSION_ORIGINS]);
    expect(resolveAsrPermissionOrigins({ baseUrl: GROQ_ASR_BASE_URL, presetId: GROQ_ASR_PRESET_ID })).toEqual([
      GROQ_ASR_BASE_URL
    ]);
  });

  it("tencent-credentials 编解码、可选 appId 归一化、局部更新与显式清空往返一致", () => {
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

    const encodedWithAppId = encodeTencentCredentials({
      secretId: " AKID1 ",
      secretKey: " SK1 ",
      appId: " 1250000001 "
    });
    expect(encodedWithAppId).toBe(
      JSON.stringify({ secretId: "AKID1", secretKey: "SK1", appId: "1250000001" })
    );
    expect(decodeTencentCredentials(encodedWithAppId)).toEqual({
      secretId: "AKID1",
      secretKey: "SK1",
      appId: "1250000001"
    });
    expect(
      encodeTencentCredentials({ secretId: "AKID1", secretKey: "SK1", appId: "   " })
    ).toBe(JSON.stringify({ secretId: "AKID1", secretKey: "SK1" }));
    expect(
      decodeTencentCredentials(
        mergeTencentCredentials({ secretId: "AKID2", secretKey: "" }, encodedWithAppId)
      )
    ).toEqual({ secretId: "AKID2", secretKey: "SK1", appId: "1250000001" });
    expect(
      decodeTencentCredentials(
        mergeTencentCredentials({ appId: " 1300000002 " }, encodedWithAppId)
      )
    ).toEqual({ secretId: "AKID1", secretKey: "SK1", appId: "1300000002" });
    expect(
      mergeTencentCredentials({ appId: "" }, encodedWithAppId)
    ).toBe(JSON.stringify({ secretId: "AKID1", secretKey: "SK1" }));
    expect(
      mergeTencentCredentials(
        encodeTencentCredentialsDraft({ secretId: "", secretKey: "", appId: "" }),
        encodedWithAppId
      )
    ).toBe(JSON.stringify({ secretId: "AKID1", secretKey: "SK1" }));
    expect(areTencentCredentialsEqual(encoded, encodedWithAppId)).toBe(false);
    expect(
      areTencentCredentialsEqual(
        encodedWithAppId,
        JSON.stringify({ secretId: " AKID1", secretKey: "SK1 ", appId: " 1250000001 " })
      )
    ).toBe(true);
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

describe("ASR_PROVIDER_PRESETS 排序、默认与文案契约", () => {
  it("预设严格按百炼 -> 浏览器内置离线 -> Groq -> 腾讯云 -> OpenRouter -> 硅基流动 -> DeepSeek -> 本地 Whisper -> 自定义排序且默认百炼", () => {
    expect(ASR_PROVIDER_PRESETS.map((preset) => preset.id)).toEqual([
      BAILIAN_ASR_PRESET_ID,
      BUILTIN_OFFLINE_ASR_PRESET_ID,
      GROQ_ASR_PRESET_ID,
      TENCENT_ASR_PRESET_ID,
      OPENROUTER_ASR_PRESET_ID,
      SILICONFLOW_ASR_PRESET_ID,
      DEEPSEEK_ASR_PRESET_ID,
      "local-whisper",
      "custom"
    ]);
    expect(PROVIDER_FAMILY_ROWS.asr.editor.defaultPresetId(ASR_PROVIDER_PRESETS)).toBe(BAILIAN_ASR_PRESET_ID);

    const bailian = ASR_PROVIDER_PRESETS[0];
    const builtinOffline = ASR_PROVIDER_PRESETS[1];
    const groq = ASR_PROVIDER_PRESETS[2];
    const tencent = ASR_PROVIDER_PRESETS[3];
    const openrouter = ASR_PROVIDER_PRESETS[4];
    const siliconflow = ASR_PROVIDER_PRESETS[5];
    const deepseek = ASR_PROVIDER_PRESETS[6];

    expect(bailian?.name).toContain("推荐");
    expect(bailian?.name).toContain("国内直连");
    expect(bailian?.name).toContain("每月 10h 免费");

    expect(builtinOffline).toMatchObject({
      id: BUILTIN_OFFLINE_ASR_PRESET_ID,
      name: "浏览器内置离线（SenseVoice · 免 Key）",
      type: "builtin-offline",
      baseUrl: "",
      model: "sensevoice-small-int8",
      supportsTimestamps: true,
      requiresKey: false,
      concurrency: 1
    });
    expect(builtinOffline?.note).toContain("230 MB");
    expect(builtinOffline?.note).toContain("本地 Whisper 服务");

    expect(groq?.name).toContain("需国外网络");
    expect(groq?.name).toContain("每日 8h 免费");

    expect(tencent?.name).toContain("国内直连");
    expect(tencent?.name).toContain("每月 10h 免费");

    expect(openrouter?.name).toContain("需国外网络");
    expect(openrouter?.name).toContain("免费模型");
    expect(openrouter?.model).toBe("fish-audio/transcribe-2-pro:free");

    expect(siliconflow?.name).toContain("按量计费");
    expect(siliconflow?.name).not.toContain("免费");
    expect(siliconflow?.note).toContain("XingChenAGI/*");
    expect(siliconflow?.note).toContain("按量计费");
    expect(siliconflow?.note).not.toContain("免费");

    expect(deepseek?.name).toContain("无时间戳");
  });

  it("builtin-offline 不需要 API Key 与外部预设域名权限", () => {
    const setupState = resolveAsrSetupState({
      asrAutoFallback: true,
      activeAsrProviderId: "offline-1",
      providers: [
        {
          id: "offline-1",
          presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
          type: "builtin-offline",
          hasSavedKey: false
        }
      ]
    });
    expect(setupState.kind).toBe("provider-config");
    expect(setupState.providerStatus).toBe("provider-config");
    expect(setupState.needsProviderSetup).toBe(false);

    expect(
      resolveAsrPermissionOrigins({
        baseUrl: "",
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline"
      })
    ).toEqual([]);
  });

  it("翻译侧硅基流动 tencent/Hunyuan-MT-7B（免费）保持原样未受影响", () => {
    expect(SILICONFLOW_TRANSLATE_MODEL_OPTIONS).toContainEqual(
      expect.objectContaining({
        id: "tencent/Hunyuan-MT-7B",
        label: "tencent/Hunyuan-MT-7B（免费）",
        available: true,
        isDefault: true
      })
    );
  });
});
