import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOpenRouterTranscriptionPayload,
  isOpenRouterAsrProvider,
  transcribe as transcribeOpenAi
} from "@biliscript/core/asr/adapters/openai-transcriptions";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import {
  resolveAsrConcurrency,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { encodeWav } from "@biliscript/core/asr/chunker";
import { classifyAsrFailure } from "@biliscript/core/asr/failure-kind";
import { formatAsrFailureDetail } from "@biliscript/core/settings/asr-failure-notice";
import {
  ASR_PROVIDER_PRESETS,
  GROQ_ASR_BASE_URL,
  GROQ_ASR_PRESET_ID,
  OPENROUTER_API_KEY_URL,
  OPENROUTER_ASR_BASE_URL,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import { isRetryableNetworkError } from "@biliscript/core/shared/error-helpers";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { ASR_PRESET_CREDENTIAL_META } from "../../packages/reader/src/ui/preset-credentials.js";

const http = createBrowserHttpStreamPort();

const OPENROUTER_PROVIDER: AsrProvider = {
  id: "asr-openrouter",
  presetId: OPENROUTER_ASR_PRESET_ID,
  name: "OpenRouter（需国外网络 · 免费模型）",
  type: "openai-transcriptions",
  baseUrl: OPENROUTER_ASR_BASE_URL,
  model: "fish-audio/transcribe-2-pro:free",
  supportsTimestamps: true,
  enabled: true,
  apiKey: "sk-or-v1-test-123456",
  language: "auto"
};

const GROQ_PROVIDER: AsrProvider = {
  id: "asr-groq",
  presetId: GROQ_ASR_PRESET_ID,
  name: "Groq（推荐 · 需国外网络 · 每日 8h 免费）",
  type: "openai-transcriptions",
  baseUrl: GROQ_ASR_BASE_URL,
  model: "whisper-large-v3-turbo",
  supportsTimestamps: true,
  enabled: true,
  apiKey: "gsk_test_123456",
  language: "auto"
};

function makeJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function readHeader(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

function readErrorProps(error: unknown): Record<string, unknown> {
  if (typeof error !== "object" || error === null) {
    return {};
  }
  const out: Record<string, unknown> = {};
  if ("message" in error) out.message = error.message;
  if ("status" in error) out.status = error.status;
  if ("detail" in error) out.detail = error.detail;
  if ("kind" in error) out.kind = error.kind;
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OpenRouter ASR 预设元数据、排序、凭证与权限契约", () => {
  it("OpenRouter 位于腾讯云 ASR 之后、硅基流动之前，配置完整且绑定 OPENROUTER_API_KEY_URL", () => {
    const tencentIdx = ASR_PROVIDER_PRESETS.findIndex((item) => item.id === TENCENT_ASR_PRESET_ID);
    const openrouterIdx = ASR_PROVIDER_PRESETS.findIndex((item) => item.id === OPENROUTER_ASR_PRESET_ID);
    const siliconflowIdx = ASR_PROVIDER_PRESETS.findIndex((item) => item.id === SILICONFLOW_ASR_PRESET_ID);

    expect(tencentIdx).toBeGreaterThanOrEqual(0);
    expect(openrouterIdx).toBe(tencentIdx + 1);
    expect(siliconflowIdx).toBe(openrouterIdx + 1);

    const preset = ASR_PROVIDER_PRESETS[openrouterIdx];
    expect(preset).toMatchObject({
      id: OPENROUTER_ASR_PRESET_ID,
      name: "OpenRouter（需国外网络 · 免费模型）",
      type: "openai-transcriptions",
      baseUrl: OPENROUTER_ASR_BASE_URL,
      model: "fish-audio/transcribe-2-pro:free",
      supportsTimestamps: true,
      requiresKey: true,
      concurrency: 2,
      credentialMode: "api-key"
    });
    expect(preset?.note).toContain("fish-audio/transcribe-2-pro:free");
    expect(preset?.note).toContain("需国外网络");
    expect(preset?.note).toContain("$0.50");

    const cred = ASR_PRESET_CREDENTIAL_META[OPENROUTER_ASR_PRESET_ID];
    expect(cred).toBeDefined();
    expect(cred?.href).toBe(OPENROUTER_API_KEY_URL);
    expect(cred?.label).toContain("获取 OpenRouter Key");
    expect(cred?.placeholder).toBe("sk-or-v1-...");

    expect(
      resolveAsrPermissionOrigins({
        presetId: OPENROUTER_ASR_PRESET_ID,
        type: "openai-transcriptions",
        baseUrl: OPENROUTER_ASR_BASE_URL
      })
    ).toEqual([OPENROUTER_ASR_BASE_URL]);

    expect(resolveAsrConcurrency(OPENROUTER_PROVIDER)).toBe(2);
    expect(
      resolveAsrConcurrency({
        type: "openai-transcriptions",
        presetId: "custom",
        baseUrl: OPENROUTER_ASR_BASE_URL
      })
    ).toBe(2);
  });

  it("isOpenRouterAsrProvider 按 presetId 或 openrouter.ai 域名（大小写不敏感）精准识别", () => {
    expect(isOpenRouterAsrProvider({ presetId: OPENROUTER_ASR_PRESET_ID, baseUrl: "https://proxy.example.com/v1" })).toBe(true);
    expect(isOpenRouterAsrProvider({ presetId: "custom", baseUrl: "https://OpenRouter.AI/api/v1" })).toBe(true);
    expect(isOpenRouterAsrProvider({ presetId: "custom", baseUrl: "https://api.openrouter.ai/v1" })).toBe(true);
    expect(isOpenRouterAsrProvider({ presetId: "custom", baseUrl: "https://evil-openrouter.ai/v1" })).toBe(false);
    expect(isOpenRouterAsrProvider(GROQ_PROVIDER)).toBe(false);
  });
});

describe("OpenRouter STT JSON input_audio 请求、降级与解析", () => {
  it("首次请求发送 JSON input_audio Base64 WAV + verbose_json，并解析 text / segments / words 与透传 signal", async () => {
    const sampleBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 255, 0, 128]);
    const wavBlob = new Blob([sampleBytes], { type: "audio/wav" });
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return makeJsonResponse({
        text: "  你好，OpenRouter 语音转写测试。 ",
        segments: [
          { start: 0.0, end: 1.5, text: " 你好，" },
          { start: 1.5, end: 3.2, text: " OpenRouter 语音转写测试。" }
        ],
        words: [
          { word: " 你好", start: 0.0, end: 0.8 },
          { word: "OpenRouter", start: 1.5, end: 2.2 }
        ]
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const controller = new AbortController();
    const onProgress = vi.fn();
    const result = await transcribeOpenAi({
      wavBlob,
      provider: { ...OPENROUTER_PROVIDER, language: "zh-CN" },
      http,
      signal: controller.signal,
      onProgress
    });

    expect(capturedUrl).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.signal).toBe(controller.signal);
    expect(readHeader(capturedInit?.headers, "Authorization")).toBe("Bearer sk-or-v1-test-123456");
    expect(readHeader(capturedInit?.headers, "Content-Type")).toBe("application/json");
    expect(readHeader(capturedInit?.headers, "Accept")).toBe("application/json");
    expect(typeof capturedInit?.body).toBe("string");

    const parsedBody = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    expect(parsedBody).toEqual({
      model: "fish-audio/transcribe-2-pro:free",
      input_audio: {
        data: bytesToBase64(sampleBytes),
        format: "wav"
      },
      response_format: "verbose_json",
      language: "zh"
    });
    expect(base64ToBytes((parsedBody.input_audio as { data: string }).data)).toEqual(sampleBytes);

    expect(result).toEqual({
      text: "你好，OpenRouter 语音转写测试。",
      segments: [
        { start: 0, end: 1.5, text: "你好，" },
        { start: 1.5, end: 3.2, text: "OpenRouter 语音转写测试。" }
      ],
      words: [
        { word: "你好", start: 0, end: 0.8 },
        { word: "OpenRouter", start: 1.5, end: 2.2 }
      ]
    });
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("buildOpenRouterTranscriptionPayload 对 ISO-639-1 language 精准保留，auto 或空值省略 language 字段", async () => {
    const wavBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" });

    const enPayload = await buildOpenRouterTranscriptionPayload(
      wavBlob,
      { ...OPENROUTER_PROVIDER, language: "en-US" },
      "verbose_json"
    );
    expect(enPayload.language).toBe("en");
    expect(enPayload.response_format).toBe("verbose_json");

    const autoPayload = await buildOpenRouterTranscriptionPayload(
      wavBlob,
      { ...OPENROUTER_PROVIDER, language: "auto" },
      "verbose_json"
    );
    expect("language" in autoPayload).toBe(false);

    const emptyPayload = await buildOpenRouterTranscriptionPayload(
      wavBlob,
      { ...OPENROUTER_PROVIDER, language: "" }
    );
    expect("language" in emptyPayload).toBe(false);
    expect("response_format" in emptyPayload).toBe(false);
  });

  it.each([400, 422] as const)(
    "HTTP %i（不支持 verbose_json）时干净回退为不带 response_format 的 JSON 重试并保留 input_audio 与 language",
    async (status) => {
      const requests: Array<Record<string, unknown>> = [];
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async (_input, init) => {
          requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response('{"error":{"message":"verbose_json unsupported"}}', { status });
        })
        .mockImplementationOnce(async (_input, init) => {
          requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return makeJsonResponse({ text: "plain json fallback ok" });
        });
      vi.stubGlobal("fetch", fetchMock);

      const wavBytes = new Uint8Array([9, 8, 7, 6]);
      const result = await transcribeOpenAi({
        wavBlob: new Blob([wavBytes], { type: "audio/wav" }),
        provider: { ...OPENROUTER_PROVIDER, language: "english" },
        http
      });

      expect(result).toEqual({ text: "plain json fallback ok" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(requests[0]).toEqual({
        model: "fish-audio/transcribe-2-pro:free",
        input_audio: { data: bytesToBase64(wavBytes), format: "wav" },
        response_format: "verbose_json",
        language: "en"
      });
      expect(requests[1]).toEqual({
        model: "fish-audio/transcribe-2-pro:free",
        input_audio: { data: bytesToBase64(wavBytes), format: "wav" },
        language: "en"
      });
      expect("response_format" in requests[1]!).toBe(false);
    }
  );

  it("1s 静音 WAV 探活返回空文本时正常成功且仅请求 1 次", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => makeJsonResponse({ text: "" }));
    vi.stubGlobal("fetch", fetchMock);
    const onProgress = vi.fn();

    const silentWav = encodeWav(new Float32Array(16000), 16000);
    const result = await transcribeOpenAi({
      wavBlob: silentWav,
      provider: OPENROUTER_PROVIDER,
      http,
      onProgress
    });

    expect(result).toEqual({ text: "" });
    expect("segments" in result).toBe(false);
    expect("words" in result).toBe(false);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("Groq 与其他非 OpenRouter 平台仍保持 multipart/form-data 请求路径不变", async () => {
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedInit = init;
      return makeJsonResponse({ text: "groq multipart ok" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeOpenAi({
      wavBlob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }),
      provider: GROQ_PROVIDER,
      http
    });

    expect(result).toEqual({ text: "groq multipart ok" });
    expect(capturedInit?.body).toBeInstanceOf(Uint8Array);
    expect(readHeader(capturedInit?.headers, "Content-Type")).toMatch(/^multipart\/form-data;\s*boundary=/);
    expect(readHeader(capturedInit?.headers, "Accept")).toBeNull();
  });
});

describe("OpenRouter 错误分类（429 限流 / 401·403 鉴权 / 国外网络不可达）", () => {
  it("429 裸报文与限流报文均归类为 asr-ratelimit 且不重复请求", async () => {
    expect(
      classifyAsrFailure({
        source: "platform",
        status: 429,
        body: "",
        provider: OPENROUTER_PROVIDER
      })
    ).toBe("asr-ratelimit");

    const rateLimitBody = JSON.stringify({
      error: {
        message: "Rate limit exceeded: free-models-per-min",
        code: 429
      }
    });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(rateLimitBody, { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: OPENROUTER_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(readErrorProps(caught)).toMatchObject({
      status: 429,
      kind: "asr-ratelimit",
      detail: rateLimitBody.slice(0, 200)
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403] as const)("HTTP %i 鉴权失败归类为 asr-auth 且不降级重试", async (status) => {
    const authBody = JSON.stringify({
      error: { message: "No auth credentials found", code: status }
    });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(authBody, { status }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: OPENROUTER_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(readErrorProps(caught)).toMatchObject({
      status,
      kind: "asr-auth",
      detail: authBody.slice(0, 200)
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetch 网络不可达归类为 asr-network，提示 OpenRouter 需国外网络环境且保持可重试语义", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: OPENROUTER_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TypeError);
    expect(isRetryableNetworkError(caught)).toBe(true);
    const props = readErrorProps(caught);
    expect(props.kind).toBe("asr-network");
    expect(String(props.detail || "")).toContain("OpenRouter 需国外网络环境");
    expect(String(props.detail || "")).toContain("Failed to fetch");
  });

  it("HTTP 402 音频余额预检失败归类为 asr-quota，返回完整中文提示且不被 80 字详情截断", async () => {
    const body = JSON.stringify({
      error: {
        message:
          "This request requires at least $0.50 in balance for audio. To increase, visit https://openrouter.ai/workspaces/default/keys/test-hash"
      }
    });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(body, { status: 402 }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: OPENROUTER_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    const props = readErrorProps(caught);
    expect(props).toMatchObject({
      status: 402,
      kind: "asr-quota"
    });
    expect(String(props.message || "")).toContain("HTTP 402");
    expect(String(props.message || "")).toContain("$0.50");
    expect(String(props.message || "")).toContain("免费模型不扣费");
    expect(String(props.message || "")).not.toContain("test-hash");
    expect(formatAsrFailureDetail({ status: 402, detail: String(props.detail || "") })).toContain("调高 Key 限额");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("HTTP 402 通用余额不足报文同样返回 OpenRouter 中文提示，非 OpenRouter 平台保持原始报文", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{"error":{"message":"Insufficient credits"}}', { status: 402 }))
      .mockResolvedValueOnce(new Response('{"error":{"message":"Insufficient credits"}}', { status: 402 }));
    vi.stubGlobal("fetch", fetchMock);

    let openRouterErr: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: OPENROUTER_PROVIDER,
        http
      });
    } catch (error) {
      openRouterErr = error;
    }
    const openRouterProps = readErrorProps(openRouterErr);
    expect(openRouterProps).toMatchObject({ status: 402, kind: "asr-quota" });
    expect(String(openRouterProps.message || "")).toContain("OpenRouter 余额或 Key 额度不足");

    let groqErr: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: GROQ_PROVIDER,
        http
      });
    } catch (error) {
      groqErr = error;
    }
    const groqProps = readErrorProps(groqErr);
    expect(groqProps).toMatchObject({
      status: 402,
      kind: "asr-quota",
      detail: '{"error":{"message":"Insufficient credits"}}'
    });
  });
});
