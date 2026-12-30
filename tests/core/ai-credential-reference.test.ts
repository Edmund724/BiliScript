import { describe, expect, it } from "vitest";
import {
  AI_CREDENTIAL_REFERENCE_SPECS,
  annotateAiCredentialRows,
  getAiCredentialSourceLabel,
  getAiCredentialStatusText,
  isOfficialAiCredentialEndpoint,
  queryAiCredentialKey,
  resolveAiCredentialEndpointBaseUrl,
  resolveAiCredentialKey,
  resolveAiCredentialReference,
  usesAiCredentialReference
} from "@biliscript/core/settings/ai-credential-reference";

const OFFICIAL_GEMINI = {
  id: "p_gemini",
  presetId: "gemini",
  name: "Gemini",
  baseUrl: "https://generativelanguage.googleapis.com",
  enabled: true,
  hasSavedKey: true
};

describe("官方端点判定（host 严格判等 + 仅 https）", () => {
  it("Gemini Live 正例与反例", () => {
    expect(
      isOfficialAiCredentialEndpoint("gemini-live", "https://generativelanguage.googleapis.com")
    ).toBe(true);
    expect(
      isOfficialAiCredentialEndpoint("gemini-live", "HTTPS://GENERATIVELANGUAGE.GOOGLEAPIS.COM/")
    ).toBe(true);
    expect(
      isOfficialAiCredentialEndpoint("gemini-live", "http://generativelanguage.googleapis.com")
    ).toBe(false);
    expect(
      isOfficialAiCredentialEndpoint("gemini-live", "https://gemini-proxy.example.com")
    ).toBe(false);
    expect(
      isOfficialAiCredentialEndpoint(
        "gemini-live",
        "https://generativelanguage.googleapis.com.evil.example"
      )
    ).toBe(false);
  });
});

describe("凭据引用记录解析（resolveAiCredentialReference）", () => {
  it("Gemini Live：四态（ok / no-record / unofficial / no-key）完整区分", () => {
    const okResult = resolveAiCredentialReference("gemini-live", [
      { ...OFFICIAL_GEMINI, id: "disabled", enabled: false },
      { ...OFFICIAL_GEMINI, id: "other", presetId: "qwen" },
      OFFICIAL_GEMINI
    ]);
    expect(okResult.status).toBe("ok");
    expect(okResult.record?.id).toBe("p_gemini");

    expect(resolveAiCredentialReference("gemini-live", []).status).toBe("no-record");
    expect(
      resolveAiCredentialReference("gemini-live", [{ ...OFFICIAL_GEMINI, enabled: false }]).status
    ).toBe("no-record");
    expect(
      resolveAiCredentialReference("gemini-live", [
        { ...OFFICIAL_GEMINI, baseUrl: "https://proxy.example.com" }
      ]).status
    ).toBe("unofficial");
    expect(
      resolveAiCredentialReference("gemini-live", [{ ...OFFICIAL_GEMINI, hasSavedKey: false }])
        .status
    ).toBe("no-key");
  });
});

describe("内存态 Key 解析（resolveAiCredentialKey）", () => {
  it("按合格记录 id 从 aiProviderKeys 取值并 trim，Key 缺失时降级为 no-key", () => {
    expect(
      resolveAiCredentialKey("gemini-live", [OFFICIAL_GEMINI], { p_gemini: "  gm-key  " })
    ).toEqual({ key: "gm-key", status: "ok" });

    expect(resolveAiCredentialKey("gemini-live", [OFFICIAL_GEMINI], {})).toEqual({
      key: "",
      status: "no-key"
    });
    expect(resolveAiCredentialKey("gemini-live", [], { p_gemini: "gm" })).toEqual({
      key: "",
      status: "no-record"
    });
    expect(
      resolveAiCredentialKey(
        "gemini-live",
        [{ ...OFFICIAL_GEMINI, baseUrl: "https://proxy.example.com" }],
        { p_gemini: "gm" }
      )
    ).toEqual({ key: "", status: "unofficial" });
  });
});

describe("运行时消息 Key 查询（queryAiCredentialKey）", () => {
  it("Gemini Live 按合格记录 id 读取 AI 平台 Key", async () => {
    const messages: unknown[] = [];
    const result = await queryAiCredentialKey("gemini-live", async (message) => {
      messages.push(message);
      if (message.type === "ai-providers-list") return { ok: true, providers: [OFFICIAL_GEMINI] };
      if (message.type === "get-ai-provider-key") return { ok: true, apiKey: "  shared-gemini-key  " };
      return { ok: false };
    });
    expect(result).toEqual({ key: "shared-gemini-key", status: "ok" });
    expect(messages).toEqual([
      { type: "ai-providers-list" },
      { type: "get-ai-provider-key", providerId: "p_gemini" }
    ]);
  });

  it("无合格记录、非官方端点、无 Key 或消息异常时返回空 Key 与对应状态", async () => {
    expect(
      await queryAiCredentialKey("gemini-live", async () => ({ ok: true, providers: [] }))
    ).toEqual({ key: "", status: "no-record" });

    expect(
      await queryAiCredentialKey("gemini-live", async () => ({
        ok: true,
        providers: [{ ...OFFICIAL_GEMINI, baseUrl: "https://proxy.example.com" }]
      }))
    ).toEqual({ key: "", status: "unofficial" });

    expect(
      await queryAiCredentialKey("gemini-live", async () => ({
        ok: true,
        providers: [{ ...OFFICIAL_GEMINI, hasSavedKey: false }]
      }))
    ).toEqual({ key: "", status: "no-key" });

    expect(
      await queryAiCredentialKey("gemini-live", async () => {
        throw new Error("transport error");
      })
    ).toEqual({ key: "", status: "no-record" });
  });
});

describe("声明式规格、UI 字段显隐与行状态文案注入", () => {
  it("usesAiCredentialReference 仅匹配声明式 (consumerKind, consumerPresetId) 二元组", () => {
    expect(usesAiCredentialReference("live", "gemini-live")).toBe(true);
    expect(usesAiCredentialReference("search", "deepseek")).toBe(false);
    expect(usesAiCredentialReference("ai", "gemini")).toBe(false);
    expect(usesAiCredentialReference("search", "tavily")).toBe(false);
    expect(usesAiCredentialReference("live", "moss-live")).toBe(false);
  });

  it("四态文案表与 annotateAiCredentialRows 行注解一致（含结构化凭据状态与命中来源）", () => {
    expect(AI_CREDENTIAL_REFERENCE_SPECS["gemini-live"].officialHost).toBe(
      "generativelanguage.googleapis.com"
    );
    expect(getAiCredentialStatusText("gemini-live", "ok")).toBe("已复用 AI 平台 Key");
    expect(getAiCredentialStatusText("gemini-live", "unofficial")).toBe(
      "AI 平台配置的并非 Gemini 官方接口地址"
    );
    expect(getAiCredentialSourceLabel("gemini-live", { ...OFFICIAL_GEMINI, name: "Gemini 官方" })).toBe(
      "Gemini 官方"
    );
    expect(getAiCredentialSourceLabel("gemini-live", OFFICIAL_GEMINI)).toBe("Gemini");

    const liveRows = annotateAiCredentialRows(
      "live",
      [{ id: "l1", presetId: "gemini-live" }],
      []
    );
    expect(liveRows).toEqual([
      {
        id: "l1",
        presetId: "gemini-live",
        statusNote: "尚未配置官方 Gemini AI Key",
        credentialStatus: "no-record"
      }
    ]);
  });

  it("DeepSeek ASR：兼容 OpenAI 与 Anthropic 官方地址，拒绝中转代理并正确注解 ASR 列表行", () => {
    const officialAnthropicDs = {
      id: "p_ds",
      presetId: "deepseek",
      name: "DeepSeek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      enabled: true,
      hasSavedKey: true
    };
    expect(usesAiCredentialReference("asr", "deepseek-asr")).toBe(true);
    expect(usesAiCredentialReference("asr", "siliconflow-sensevoice")).toBe(false);
    expect(resolveAiCredentialReference("deepseek-asr", [officialAnthropicDs]).status).toBe("ok");
    expect(
      resolveAiCredentialKey("deepseek-asr", [officialAnthropicDs], { p_ds: "  ds-key  " })
    ).toEqual({ key: "ds-key", status: "ok" });
    expect(
      resolveAiCredentialReference("deepseek-asr", [
        { ...officialAnthropicDs, baseUrl: "https://relay.example.com/v1" }
      ]).status
    ).toBe("unofficial");
    expect(
      annotateAiCredentialRows("asr", [{ id: "asr_ds", presetId: "deepseek-asr" }], [officialAnthropicDs])
    ).toEqual([
      {
        id: "asr_ds",
        presetId: "deepseek-asr",
        statusNote: "已复用 AI 平台 Key",
        credentialStatus: "ok",
        credentialSource: "DeepSeek"
      }
    ]);
  });

  it("Magpie ASR：复用 AI 平台 Magpie 的本地地址与可选 Key，不因未保存 Key 降级", async () => {
    const magpie = {
      id: "p_magpie",
      presetId: "magpie",
      name: "Magpie",
      baseUrl: "http://127.0.0.1:4123/v1",
      enabled: true,
      hasSavedKey: false
    };
    expect(usesAiCredentialReference("asr", "magpie")).toBe(true);
    expect(
      isOfficialAiCredentialEndpoint("magpie-asr", "http://127.0.0.1:4123/v1")
    ).toBe(true);
    expect(
      isOfficialAiCredentialEndpoint("magpie-asr", "http://127.0.0.1:4123/v1/extra")
    ).toBe(false);
    expect(resolveAiCredentialReference("magpie-asr", [magpie]).status).toBe("ok");
    expect(
      resolveAiCredentialEndpointBaseUrl("magpie-asr", resolveAiCredentialReference("magpie-asr", [magpie]).record)
    ).toBe("http://127.0.0.1:4123/v1");
    expect(resolveAiCredentialKey("magpie-asr", [magpie], {})).toEqual({
      key: "",
      status: "ok"
    });
    expect(await queryAiCredentialKey("magpie-asr", async () => ({
      ok: true,
      providers: [magpie]
    }))).toEqual({ key: "", status: "ok" });

    expect(
      annotateAiCredentialRows(
        "asr",
        [{ id: "asr_magpie", presetId: "magpie" }],
        [magpie]
      )
    ).toEqual([
      {
        id: "asr_magpie",
        presetId: "magpie",
        statusNote: "已复用 AI 平台 Magpie 网关配置",
        credentialStatus: "ok",
        credentialSource: "Magpie"
      }
    ]);
    expect(
      annotateAiCredentialRows(
        "asr",
        [{ id: "asr_magpie", presetId: "magpie" }],
        []
      )
    ).toEqual([
      {
        id: "asr_magpie",
        presetId: "magpie",
        statusNote: "未配置 AI 平台 Magpie，使用默认本机网关（免 Key）"
      }
    ]);
  });
});
