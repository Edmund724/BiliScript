import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTranscriptionMultipart,
  buildTranscriptionUrl,
  normalizeTranscriptionLanguage,
  transcribe as transcribeOpenAi
} from "@biliscript/core/asr/adapters/openai-transcriptions";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import {
  isGroqAsrProvider,
  resolveAsrConcurrency,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { encodeWav } from "@biliscript/core/asr/chunker";
import { classifyAsrFailure } from "@biliscript/core/asr/failure-kind";
import {
  ASR_PROVIDER_PRESETS,
  GROQ_API_KEY_URL,
  GROQ_ASR_BASE_URL,
  GROQ_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import { isRetryableNetworkError } from "@biliscript/core/shared/error-helpers";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { ASR_PRESET_CREDENTIAL_META } from "../../packages/reader/src/ui/preset-credentials.js";

const http = createBrowserHttpStreamPort();

async function parseMultipart(body: Uint8Array, contentType: string): Promise<FormData> {
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return new Response(copy, { headers: { "Content-Type": contentType } }).formData();
}

async function parseRequestMultipart(init: RequestInit | undefined): Promise<FormData> {
  const contentType = readHeader(init?.headers, "Content-Type") ?? "";
  expect(init?.body).toBeInstanceOf(Uint8Array);
  return parseMultipart(init?.body as Uint8Array, contentType);
}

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

describe("Groq Whisper 预设元数据、权限与并发契约", () => {
  it("预设包含 Groq 标注（需国外网络）、双 Whisper 模型与凭证引导", () => {
    const preset = ASR_PROVIDER_PRESETS.find((item) => item.id === GROQ_ASR_PRESET_ID);
    expect(preset).toBeDefined();
    expect(preset?.type).toBe("openai-transcriptions");
    expect(preset?.baseUrl).toBe(GROQ_ASR_BASE_URL);
    expect(preset?.model).toBe("whisper-large-v3-turbo");
    expect(preset?.modelOptions).toEqual(["whisper-large-v3-turbo", "whisper-large-v3"]);
    expect(preset?.supportsTimestamps).toBe(true);
    expect(preset?.requiresKey).toBe(true);
    expect(preset?.name).toContain("需国外网络");
    expect(preset?.note).toContain("需国外网络");

    const credentialMeta = ASR_PRESET_CREDENTIAL_META[GROQ_ASR_PRESET_ID];
    expect(credentialMeta).toBeDefined();
    expect(credentialMeta?.href).toBe(GROQ_API_KEY_URL);
    expect(credentialMeta?.label).toContain("需国外网络");
    expect(credentialMeta?.placeholder).toContain("gsk_");
  });

  it("resolveAsrPermissionOrigins 仅返回 Groq 单个 origin，不附带其他平台域名", () => {
    expect(
      resolveAsrPermissionOrigins({
        presetId: GROQ_ASR_PRESET_ID,
        type: "openai-transcriptions",
        baseUrl: GROQ_ASR_BASE_URL
      })
    ).toEqual([GROQ_ASR_BASE_URL]);
  });

  it("resolveAsrConcurrency 对 Groq 预设及自定义指向 api.groq.com 均限制在 2-3 并发", () => {
    const byPreset = resolveAsrConcurrency(GROQ_PROVIDER);
    expect(byPreset).toBeGreaterThanOrEqual(2);
    expect(byPreset).toBeLessThanOrEqual(3);
    expect(byPreset).toBe(2);

    const byHost = resolveAsrConcurrency({
      presetId: "custom",
      type: "openai-transcriptions",
      baseUrl: "https://api.groq.com/openai/v1/"
    });
    expect(isGroqAsrProvider({ presetId: "custom", baseUrl: "https://api.groq.com/openai/v1/" })).toBe(true);
    expect(byHost).toBe(2);
  });
});

describe("OpenAI 兼容适配器语言参数修复（无 URL query，FormData 传 ISO-639-1）", () => {
  it("buildTranscriptionUrl 始终剥离尾斜杠且不附加 ?language 查询参数", () => {
    expect(buildTranscriptionUrl("https://api.groq.com/openai/v1")).toBe(
      "https://api.groq.com/openai/v1/audio/transcriptions"
    );
    expect(buildTranscriptionUrl("https://api.groq.com/openai/v1///")).toBe(
      "https://api.groq.com/openai/v1/audio/transcriptions"
    );
  });

  it.each<readonly [string | undefined, "zh" | "en" | undefined]>([
    ["zh", "zh"],
    ["ZH", "zh"],
    ["zh-cn", "zh"],
    ["zh-CN", "zh"],
    ["zh_TW", "zh"],
    ["chinese", "zh"],
    ["en", "en"],
    ["EN", "en"],
    ["en-us", "en"],
    ["en_GB", "en"],
    ["english", "en"],
    ["auto", undefined],
    ["", undefined],
    ["   ", undefined],
    [undefined, undefined]
  ])("normalizeTranscriptionLanguage(%s) -> %s", (input, expected) => {
    expect(normalizeTranscriptionLanguage(input)).toBe(expected);
  });

  it("buildTranscriptionMultipart 按 ISO-639-1 写入 language，auto/空值不传 language 字段", async () => {
    const wavBlob = new Blob([new Uint8Array(16)], { type: "audio/wav" });

    const zhEncoded = await buildTranscriptionMultipart(wavBlob, { ...GROQ_PROVIDER, language: "zh-CN" }, "verbose_json");
    const zhForm = await parseMultipart(zhEncoded.body, zhEncoded.contentType);
    expect(zhForm.get("language")).toBe("zh");
    expect(zhForm.get("model")).toBe("whisper-large-v3-turbo");
    expect(zhForm.get("response_format")).toBe("verbose_json");

    const enEncoded = await buildTranscriptionMultipart(wavBlob, { ...GROQ_PROVIDER, language: "english" }, "verbose_json");
    const enForm = await parseMultipart(enEncoded.body, enEncoded.contentType);
    expect(enForm.get("language")).toBe("en");

    const autoEncoded = await buildTranscriptionMultipart(wavBlob, { ...GROQ_PROVIDER, language: "auto" }, "verbose_json");
    const autoForm = await parseMultipart(autoEncoded.body, autoEncoded.contentType);
    expect(autoForm.has("language")).toBe(false);
    expect(autoForm.get("language")).toBeNull();

    const emptyEncoded = await buildTranscriptionMultipart(wavBlob, { ...GROQ_PROVIDER, language: "" }, "verbose_json");
    const emptyForm = await parseMultipart(emptyEncoded.body, emptyEncoded.contentType);
    expect(emptyForm.has("language")).toBe(false);
  });

  it("transcribeOpenAi 实际请求 URL 不含 ?language=，multipart 含 ISO-639-1 且降级 json 时保留 language", async () => {
    const requests: Array<{ url: string; language: FormDataEntryValue | null; format: FormDataEntryValue | null }> = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (input, init) => {
        const form = await parseRequestMultipart(init);
        requests.push({
          url: String(input),
          language: form.get("language"),
          format: form.get("response_format")
        });
        return new Response('{"error":{"message":"verbose_json not supported"}}', { status: 400 });
      })
      .mockImplementationOnce(async (input, init) => {
        const form = await parseRequestMultipart(init);
        requests.push({
          url: String(input),
          language: form.get("language"),
          format: form.get("response_format")
        });
        return makeJsonResponse({ text: "fallback ok" });
      });
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeOpenAi({
      wavBlob: new Blob([new Uint8Array(16)], { type: "audio/wav" }),
      provider: { ...GROQ_PROVIDER, language: "en-US" },
      http
    });

    expect(result).toEqual({ text: "fallback ok" });
    expect(requests).toEqual([
      {
        url: "https://api.groq.com/openai/v1/audio/transcriptions",
        language: "en",
        format: "verbose_json"
      },
      {
        url: "https://api.groq.com/openai/v1/audio/transcriptions",
        language: "en",
        format: "json"
      }
    ]);
  });
});

describe("Groq Whisper verbose_json 解析与 1s 静音探活", () => {
  it.each(["whisper-large-v3-turbo", "whisper-large-v3"] as const)(
    "%s：verbose_json 提取句级 segments 与词级 words 时间戳",
    async (model) => {
      let capturedUrl = "";
      let capturedInit: RequestInit | undefined;
      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return makeJsonResponse({
          task: "transcribe",
          language: "Chinese",
          duration: 6.4,
          text: "大家好，欢迎观看本期视频。",
          segments: [
            { id: 0, start: 0.12, end: 2.35, text: " 大家好，" },
            { id: 1, start: 2.4, end: 5.8, text: " 欢迎观看本期视频。" }
          ],
          words: [
            { word: " 大家好", start: 0.12, end: 1.2 },
            { word: "欢迎", start: 2.4, end: 3.1 }
          ],
          x_groq: { id: "req_groq_1" }
        });
      });
      vi.stubGlobal("fetch", fetchMock);
      const onProgress = vi.fn();

      const result = await transcribeOpenAi({
        wavBlob: encodeWav(new Float32Array(16000), 16000),
        provider: { ...GROQ_PROVIDER, model, language: "zh" },
        http,
        onProgress
      });

      expect(capturedUrl).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
      expect(readHeader(capturedInit?.headers, "Authorization")).toBe("Bearer gsk_test_123456");
      const body = await parseRequestMultipart(capturedInit);
      expect(body.get("model")).toBe(model);
      expect(body.get("language")).toBe("zh");
      expect(body.get("response_format")).toBe("verbose_json");

      expect(result).toEqual({
        text: "大家好，欢迎观看本期视频。",
        segments: [
          { start: 0.12, end: 2.35, text: "大家好，" },
          { start: 2.4, end: 5.8, text: "欢迎观看本期视频。" }
        ],
        words: [
          { word: "大家好", start: 0.12, end: 1.2 },
          { word: "欢迎", start: 2.4, end: 3.1 }
        ]
      });
      expect(onProgress).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it("1s 静音 WAV 探活返回空文本与空 segments 时正常成功，不报错且只请求 1 次", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        task: "transcribe",
        language: "English",
        duration: 1,
        text: "",
        segments: [],
        x_groq: { id: "req_probe_silent" }
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const onProgress = vi.fn();

    const silentWav = encodeWav(new Float32Array(16000), 16000);
    const result = await transcribeOpenAi({
      wavBlob: silentWav,
      provider: GROQ_PROVIDER,
      http,
      onProgress
    });

    expect(result).toEqual({ text: "" });
    expect("segments" in result).toBe(false);
    expect("words" in result).toBe(false);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Groq 错误分类（429 限流 / 401·403 鉴权 / 国外网络不可达）", () => {
  it("429 限流（ASH / TPM / audio seconds per minute）归类为 asr-ratelimit 并保留可读 detail", async () => {
    const ashBody = JSON.stringify({
      error: {
        message: "Rate limit reached for model whisper-large-v3-turbo on audio seconds per hour (ASH): Limit 28800, Used 28800.",
        type: "tokens",
        code: "rate_limit_exceeded"
      }
    });
    expect(
      classifyAsrFailure({
        source: "platform",
        status: 429,
        body: ashBody,
        provider: GROQ_PROVIDER
      })
    ).toBe("asr-ratelimit");

    const fetchMock = vi.fn<typeof fetch>(async () => new Response(ashBody, { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: GROQ_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(readErrorProps(caught)).toMatchObject({
      status: 429,
      kind: "asr-ratelimit",
      detail: ashBody.slice(0, 200)
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("429 TPM / audio seconds per minute 报文即使走自定义代理域名也归类为 asr-ratelimit", async () => {
    const tpmBody = JSON.stringify({
      error: {
        message: "Limit reached for audio seconds per minute (ASPM) and tokens per minute (TPM).",
        type: "tokens"
      }
    });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(tpmBody, { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: {
          ...GROQ_PROVIDER,
          presetId: "custom",
          baseUrl: "https://my-proxy.example.com/openai/v1"
        },
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(readErrorProps(caught)).toMatchObject({
      status: 429,
      kind: "asr-ratelimit",
      detail: tpmBody.slice(0, 200)
    });
  });

  it.each([401, 403] as const)("HTTP %i 鉴权失败归类为 asr-auth 且只发 1 次请求", async (status) => {
    const authBody = JSON.stringify({
      error: {
        message: "Invalid API Key",
        type: "invalid_request_error",
        code: "invalid_api_key"
      }
    });
    expect(
      classifyAsrFailure({
        source: "platform",
        status,
        body: authBody,
        provider: GROQ_PROVIDER
      })
    ).toBe("asr-auth");

    const fetchMock = vi.fn<typeof fetch>(async () => new Response(authBody, { status }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: GROQ_PROVIDER,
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

  it("fetch 网络不可达（TypeError: Failed to fetch）归类为 asr-network，携带国外网络 detail 且保持可重试语义", async () => {
    expect(
      classifyAsrFailure({
        source: "platform",
        body: "Failed to fetch",
        provider: GROQ_PROVIDER
      })
    ).toBe("asr-network");

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: GROQ_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TypeError);
    expect(isRetryableNetworkError(caught)).toBe(true);
    const props = readErrorProps(caught);
    expect(props.kind).toBe("asr-network");
    expect(String(props.detail || "")).toContain("需国外网络");
    expect(String(props.detail || "")).toContain("Failed to fetch");
  });

  it("fetch 抛出非标准连接重置异常（如 ERR_CONNECTION_RESET）也兜底归类为 asr-network", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("ERR_CONNECTION_RESET");
    });
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown = null;
    try {
      await transcribeOpenAi({
        wavBlob: new Blob([new Uint8Array(8)]),
        provider: GROQ_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    const props = readErrorProps(caught);
    expect(props.kind).toBe("asr-network");
    expect(String(props.detail || "")).toContain("需国外网络");
    expect(String(props.detail || "")).toContain("ERR_CONNECTION_RESET");
  });
});
