import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDeepSeekAsrUrl, transcribe } from "@biliscript/core/asr/adapters/deepseek-asr";
import { normalizeAsrProvider, type AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import { classifyAsrFailure } from "@biliscript/core/asr/failure-kind";
import { DEEPSEEK_ASR_BASE_URL, DEEPSEEK_ASR_PRESET_ID } from "@biliscript/core/settings/presets";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

const http = createBrowserHttpStreamPort();

async function parseMultipartBody(init?: RequestInit): Promise<FormData> {
  const headers = new Headers(init?.headers);
  const contentType = headers.get("content-type") ?? "";
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  return new Response(init?.body as BodyInit, {
    headers: { "Content-Type": contentType }
  }).formData();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeProvider(overrides: Partial<AsrProvider> = {}): AsrProvider {
  return {
    id: "asr_ds",
    presetId: DEEPSEEK_ASR_PRESET_ID,
    name: "DeepSeek",
    type: "deepseek-asr",
    baseUrl: DEEPSEEK_ASR_BASE_URL,
    model: "",
    supportsTimestamps: false,
    enabled: true,
    apiKey: "ds-official-key",
    ...overrides
  };
}

describe("DeepSeek ASR 协议归一化、切片与错误分类", () => {
  it("normalizeAsrProvider 固定官方地址、清空 model 且强制 supportsTimestamps=false", () => {
    const normalized = normalizeAsrProvider({
      id: "asr_ds",
      presetId: DEEPSEEK_ASR_PRESET_ID,
      name: "DeepSeek",
      type: "deepseek-asr",
      baseUrl: "https://proxy.example.com/v1",
      model: "whisper-1",
      supportsTimestamps: true
    });
    expect(normalized).toEqual({
      id: "asr_ds",
      presetId: DEEPSEEK_ASR_PRESET_ID,
      name: "DeepSeek",
      type: "deepseek-asr",
      baseUrl: DEEPSEEK_ASR_BASE_URL,
      model: "",
      supportsTimestamps: false,
      enabled: true
    });
  });

  it("buildChunkPlan 为 deepseek-asr 返回 25 秒切片", () => {
    expect(buildChunkPlan("deepseek-asr")).toEqual({ firstChunkSeconds: 25, chunkSeconds: 25 });
  });

  it("buildDeepSeekAsrUrl 兼容根域名、/v1 与完整端点", () => {
    expect(buildDeepSeekAsrUrl("https://api.deepseek.com/v1")).toBe("https://api.deepseek.com/v1/tools/asr");
    expect(buildDeepSeekAsrUrl("https://api.deepseek.com/v1/")).toBe("https://api.deepseek.com/v1/tools/asr");
    expect(buildDeepSeekAsrUrl("https://api.deepseek.com")).toBe("https://api.deepseek.com/v1/tools/asr");
    expect(buildDeepSeekAsrUrl("https://api.deepseek.com/v1/tools/asr")).toBe("https://api.deepseek.com/v1/tools/asr");
  });

  it("错误分类：402 归类 asr-quota、413 归类 asr-media、DeepSeek 429 默认归类 asr-ratelimit", () => {
    const provider = { baseUrl: DEEPSEEK_ASR_BASE_URL, type: "deepseek-asr" };
    expect(classifyAsrFailure({ source: "platform", status: 402, body: "insufficient balance", provider })).toBe(
      "asr-quota"
    );
    expect(classifyAsrFailure({ source: "platform", status: 413, body: "payload too large", provider })).toBe(
      "asr-media"
    );
    expect(classifyAsrFailure({ source: "platform", status: 429, body: "busy", provider })).toBe("asr-ratelimit");
  });
});

describe("DeepSeek ASR 适配器（transcribe）", () => {
  it("仅上传 file 字段并携带 Bearer Key，解析纯文本响应（无 segments/words）", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const form = await parseMultipartBody(init);
      expect(Array.from(form.keys())).toEqual(["file"]);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer ds-official-key");
      return new Response(
        JSON.stringify({ request_id: "req-1", text: "  上海今天天气不错  ", duration_ms: 3200 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const onProgress = vi.fn();

    const result = await transcribe({
      wavBlob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }),
      provider: makeProvider(),
      http,
      onProgress
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.deepseek.com/v1/tools/asr",
      expect.objectContaining({ method: "POST" })
    );
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ text: "上海今天天气不错" });
  });

  it("缺少 API Key 时直接抛出 no-asr-config，不发请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      transcribe({
        wavBlob: new Blob([new Uint8Array([1])], { type: "audio/wav" }),
        provider: makeProvider({ apiKey: "" }),
        http
      })
    ).rejects.toMatchObject({ kind: "no-asr-config" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("HTTP 402 抛出带 status=402 与 kind=asr-quota 的错误", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"error":"insufficient balance"}', { status: 402 }))
    );

    await expect(
      transcribe({
        wavBlob: new Blob([new Uint8Array([1])], { type: "audio/wav" }),
        provider: makeProvider(),
        http
      })
    ).rejects.toMatchObject({ status: 402, kind: "asr-quota" });
  });
});
