import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isKeylessAsrProvider,
  isKnownTimestamplessAsrModel,
  isMagpieAsrProvider,
  normalizeAsrProvider,
  shouldProbeCloudTimestamps,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { transcribe as transcribeOpenAi } from "@biliscript/core/asr/adapters/openai-transcriptions";
import { describeDictation, resolveDictationProvider } from "@biliscript/core/asr/dictation";
import {
  ASR_PROVIDER_PRESETS,
  MAGPIE_ASR_BASE_URL,
  MAGPIE_ASR_MODEL_ID,
  MAGPIE_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import { resolveAsrSetupState } from "../../apps/extension/src/asr/asr-setup.js";
import { PROVIDER_FAMILY_ROWS } from "../../apps/extension/src/ui/provider-family.js";
import { resolveProviderPresetPolicy } from "../../apps/extension/src/ui/provider-preset-policy.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

const http = createBrowserHttpStreamPort();

const MAGPIE_PROVIDER: AsrProvider = {
  id: "asr-magpie",
  presetId: MAGPIE_ASR_PRESET_ID,
  name: "Magpie（本机网关 · WorkBuddy 转写）",
  type: "openai-transcriptions",
  baseUrl: MAGPIE_ASR_BASE_URL,
  model: MAGPIE_ASR_MODEL_ID,
  supportsTimestamps: false,
  enabled: true,
  language: "auto"
};

function makeJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

async function parseRequestMultipart(init: RequestInit | undefined): Promise<FormData> {
  const headers = new Headers(init?.headers);
  const contentType = headers.get("content-type") ?? "";
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  expect(init?.body).toBeInstanceOf(Uint8Array);
  return new Response(init?.body as BodyInit, {
    headers: { "Content-Type": contentType }
  }).formData();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Magpie ASR 预设元数据、免 Key 判定与权限", () => {
  it("预设指向本机 Magpie WorkBuddy 转写且无时间戳、免 Key", () => {
    const preset = ASR_PROVIDER_PRESETS.find((item) => item.id === MAGPIE_ASR_PRESET_ID);
    expect(preset).toMatchObject({
      id: MAGPIE_ASR_PRESET_ID,
      type: "openai-transcriptions",
      baseUrl: MAGPIE_ASR_BASE_URL,
      model: MAGPIE_ASR_MODEL_ID,
      supportsTimestamps: false,
      requiresKey: false
    });
    expect(preset?.name).toContain("Magpie");
    expect(preset?.name).toContain("WorkBuddy");
    expect(preset?.note).toContain("Magpie");
    expect(preset?.note).toContain("时间戳");

    const policy = resolveProviderPresetPolicy("asr", preset);
    expect(policy.credentialMode).toBe("api-key");
    expect(policy.showPresetNote).toBe(true);
    expect(policy.modelMode).toBe("editable");

    expect(
      resolveAsrPermissionOrigins({
        presetId: MAGPIE_ASR_PRESET_ID,
        type: "openai-transcriptions",
        baseUrl: MAGPIE_ASR_BASE_URL
      })
    ).toEqual([MAGPIE_ASR_BASE_URL]);
  });

  it("归一化与无时间戳识别覆盖预设和 WorkBuddy 模型", () => {
    const normalized = normalizeAsrProvider({
      id: "asr-magpie",
      presetId: MAGPIE_ASR_PRESET_ID,
      type: "openai-transcriptions",
      baseUrl: "http://127.0.0.1:3425/v1/",
      model: MAGPIE_ASR_MODEL_ID,
      supportsTimestamps: true
    });
    expect(normalized).toMatchObject({
      presetId: MAGPIE_ASR_PRESET_ID,
      baseUrl: MAGPIE_ASR_BASE_URL,
      model: MAGPIE_ASR_MODEL_ID,
      supportsTimestamps: false
    });

    expect(isMagpieAsrProvider({ presetId: MAGPIE_ASR_PRESET_ID })).toBe(true);
    expect(isMagpieAsrProvider({ presetId: "custom", model: MAGPIE_ASR_MODEL_ID })).toBe(true);
    expect(isMagpieAsrProvider({ presetId: "local-whisper", model: "whisper-large-v3" })).toBe(false);

    expect(
      isKnownTimestamplessAsrModel({
        type: "openai-transcriptions",
        presetId: "custom",
        model: MAGPIE_ASR_MODEL_ID
      })
    ).toBe(true);
    expect(
      shouldProbeCloudTimestamps({
        type: "openai-transcriptions",
        presetId: MAGPIE_ASR_PRESET_ID,
        baseUrl: MAGPIE_ASR_BASE_URL,
        model: MAGPIE_ASR_MODEL_ID,
        supportsTimestamps: true
      })
    ).toBe(false);

    expect(isKeylessAsrProvider({ presetId: MAGPIE_ASR_PRESET_ID, type: "openai-transcriptions" })).toBe(true);
    expect(isKeylessAsrProvider({ presetId: "local-whisper", type: "openai-transcriptions" })).toBe(true);
    expect(isKeylessAsrProvider({ presetId: "deepseek-asr", type: "deepseek-asr" })).toBe(false);
    expect(isKeylessAsrProvider({ presetId: "custom", type: "openai-transcriptions" })).toBe(false);
  });

  it("语音输入可用性与 ASR setup 接受 Magpie 免 Key 配置", () => {
    const active = { ...MAGPIE_PROVIDER, apiKey: "" };
    const selected = resolveDictationProvider(active, "", false);
    expect(selected.presetId).toBe(MAGPIE_ASR_PRESET_ID);
    expect(describeDictation(selected).notice).toContain("Magpie");

    const setupState = resolveAsrSetupState({
      asrAutoFallback: "on-demand",
      activeAsrProviderId: "asr-magpie",
      providers: [
        {
          id: "asr-magpie",
          presetId: MAGPIE_ASR_PRESET_ID,
          type: "openai-transcriptions",
          hasSavedKey: false
        }
      ]
    });
    expect(setupState.providerStatus).toBe("provider-config");
    expect(setupState.needsProviderSetup).toBe(false);
  });

  it("编辑器保存 Magpie 预设落盘无时间戳与空密钥", () => {
    const preset = ASR_PROVIDER_PRESETS.find((item) => item.id === MAGPIE_ASR_PRESET_ID)!;
    const serialized = PROVIDER_FAMILY_ROWS.asr.editor.serializeUpsert({
      id: "asr-magpie",
      preset,
      name: preset.name,
      baseUrl: MAGPIE_ASR_BASE_URL,
      apiKey: "",
      hasSavedKey: false,
      models: [],
      model: MAGPIE_ASR_MODEL_ID,
      protocol: "openai"
    });
    expect(serialized.upsert).toMatchObject({
      id: "asr-magpie",
      presetId: MAGPIE_ASR_PRESET_ID,
      type: "openai-transcriptions",
      baseUrl: MAGPIE_ASR_BASE_URL,
      model: MAGPIE_ASR_MODEL_ID,
      supportsTimestamps: false,
      apiKey: "",
      hasSavedKey: false
    });
  });
});

describe("Magpie WorkBuddy 转写请求", () => {
  it("无 Key 直接发送 response_format=json，跳过 verbose_json 试探", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return makeJsonResponse({ text: "  WorkBuddy 转写结果。 " });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeOpenAi({
      wavBlob: new Blob([new Uint8Array(8)], { type: "audio/wav" }),
      provider: { ...MAGPIE_PROVIDER, supportsTimestamps: true },
      http
    });

    expect(capturedUrl).toBe(`${MAGPIE_ASR_BASE_URL}/audio/transcriptions`);
    expect(new Headers(capturedInit?.headers).has("Authorization")).toBe(false);
    const form = await parseRequestMultipart(capturedInit);
    expect(form.get("model")).toBe(MAGPIE_ASR_MODEL_ID);
    expect(form.get("response_format")).toBe("json");
    expect(form.has("language")).toBe(false);
    expect(result).toEqual({ text: "WorkBuddy 转写结果。" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
