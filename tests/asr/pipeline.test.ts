import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installSendMessageHost } from "../helpers/chrome-runtime-host.js";
import type { AsrChunkResult, OffscreenChunkHost } from "../../apps/extension/src/asr/offscreen-bridge.page.js";
import type { AsrProvider } from "../../apps/extension/src/asr/asr-provider-store.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

const http = createBrowserHttpStreamPort();

async function parseMultipartRequest(init?: RequestInit): Promise<FormData> {
  const headers = new Headers(init?.headers);
  const contentType = headers.get("content-type") ?? "";
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  expect(init?.body).toBeInstanceOf(Uint8Array);
  return new Response(init?.body as BodyInit, {
    headers: { "Content-Type": contentType }
  }).formData();
}

function makeSynthTaskHost(
  chunks: Array<{ startSec: number; durationSec: number; result: AsrChunkResult }>
): ReturnType<typeof vi.fn<OffscreenChunkHost>> {
  return vi.fn<OffscreenChunkHost>(async () => ({
    results: chunks.map((chunk, index) => ({
      index,
      startSec: chunk.startSec,
      durationSec: chunk.durationSec,
      result: chunk.result
    })),
    totalChunks: chunks.length,
    skippedSegments: 0,
    failedChunks: 0
  }));
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readErrorProps(error: unknown): {
  message?: unknown;
  status?: unknown;
  kind?: unknown;
  detail?: unknown;
} {
  const bag: Record<string, unknown> = {};
  if (error instanceof Error) {
    Object.assign(bag, error);
    bag.message = error.message;
  } else if (isRecord(error)) {
    Object.assign(bag, error);
  }
  return {
    message: bag.message,
    status: bag.status,
    kind: bag.kind,
    detail: bag.detail
  };
}

function readHeader(headers: HeadersInit | undefined, name: string): string | null {
  return new Headers(headers).get(name);
}

const OPENAI_PROVIDER: AsrProvider = {
  id: "siliconflow-xingchen",
  presetId: "custom",
  name: "SiliconFlow 硅基流动",
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "XingChenAGI/XingChenASR-V3.2",
  supportsTimestamps: true,
  enabled: true,
  apiKey: "sk-test"
};

let pipeline: typeof import("../../apps/extension/src/asr/pipeline.js");
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  resetModuleState();
  installSendMessageHost({
    "fetch-json": () => ({
      ok: true,
      data: {
        code: 0,
        data: {
          dash: {
            audio: [
              {
                baseUrl: "https://example.com/audio.m4s",
                backupUrl: [],
                bandwidth: 64000
              }
            ]
          }
        }
      }
    })
  });
  pipeline = await import("../../apps/extension/src/asr/pipeline.js");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => makeJsonResponse({ text: "" }))
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

describe("openai-transcriptions 适配器", () => {
  it("verbose_json 有 segments：正常映射片内相对秒", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeJsonResponse({
        text: "你好世界",
        segments: [
          { start: 0.5, end: 1.2, text: "你好" },
          { start: 1.5, end: 2.4, text: "世界" }
        ]
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    const wavBlob = new Blob([new Uint8Array(16000 * 2 * 2)]);
    const result = await adapter.transcribe({ wavBlob, startSec: 0, durationSec: 60, provider: OPENAI_PROVIDER, http });

    expect(result.text).toBe("你好世界");
    expect(result.segments).toEqual([
      { start: 0.5, end: 1.2, text: "你好" },
      { start: 1.5, end: 2.4, text: "世界" }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("2xx 仅返回 { text }（无 segments，如 SiliconFlow SenseVoiceSmall）→ 直接复用 text，只 fetch 1 次不重复上传", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ text: "单行第一句。单行第二句！" }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    const result = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 60,
      provider: OPENAI_PROVIDER,
      http
    });

    expect(result).toEqual({ text: "单行第一句。单行第二句！" });
    expect(result.segments).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const items = pipeline.synthesizeChunk({ startSec: 0, durationSec: 60, result });
    expect(items).toHaveLength(2);
    expect(items[0].content).toBe("单行第一句。");
    expect(items[1].content).toBe("单行第二句！");
    expect(items[0].from).toBeLessThan(items[0].to);
    expect(items[1].from).toBe(items[0].to);
    expect(items[1].from).toBeLessThan(items[1].to);
  });

  it.each([400, 422])(
    "verbose_json 返回 HTTP %i（不支持 verbose_json）→ 降级重发 response_format=json（共 2 次 fetch）",
    async (status) => {
      const formats: string[] = [];
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(async (_url, init) => {
          const form = await parseMultipartRequest(init);
          formats.push(String(form.get("response_format")));
          return new Response('{"error":{"message":"response_format verbose_json is not supported"}}', {
            status
          });
        })
        .mockImplementationOnce(async (_url, init) => {
          const form = await parseMultipartRequest(init);
          formats.push(String(form.get("response_format")));
          return makeJsonResponse({ text: `降级成功-${status}` });
        });
      vi.stubGlobal("fetch", fetchMock);
      const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
      const result = await adapter.transcribe({
        wavBlob: new Blob([new Uint8Array(8)]),
        startSec: 0,
        durationSec: 60,
        provider: OPENAI_PROVIDER,
        http
      });

      expect(result).toEqual({ text: `降级成功-${status}` });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(formats).toEqual(["verbose_json", "json"]);
    }
  );

  it("verbose_json 同时返回 words 数组：归一化保留 { word, start, end }，缺省时不附带 words 键", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          text: "Hello world",
          segments: [{ start: 0, end: 1.5, text: "Hello world" }],
          words: [
            { word: " Hello", start: "0.1", end: 0.6 },
            { word: "   ", start: 0.6, end: 0.7 },
            { word: "invalid", start: "not-a-number", end: 0.8 },
            { word: "world", start: 0.7, end: 1.4 }
          ]
        })
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          text: "星辰结果",
          segments: [{ start: 0, end: 1, text: "星辰结果" }]
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");

    const withWords = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      provider: OPENAI_PROVIDER,
      http
    });
    expect(withWords).toEqual({
      text: "Hello world",
      segments: [{ start: 0, end: 1.5, text: "Hello world" }],
      words: [
        { word: "Hello", start: 0.1, end: 0.6 },
        { word: "world", start: 0.7, end: 1.4 }
      ]
    });

    const withoutWords = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      provider: OPENAI_PROVIDER,
      http
    });
    expect(withoutWords).toEqual({
      text: "星辰结果",
      segments: [{ start: 0, end: 1, text: "星辰结果" }]
    });
    expect("words" in withoutWords).toBe(false);
  });

  it("2xx 但响应体不是合法 JSON（status=-1）：仍走 json 降级（平台兼容问题，共 2 次 fetch）", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("<html>not json</html>", { status: 200 }))
      .mockResolvedValueOnce(makeJsonResponse({ text: "降级文本" }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    const result = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 60,
      provider: OPENAI_PROVIDER,
      http
    });

    expect(result).toEqual({ text: "降级文本" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("已知无时间戳模型（SenseVoiceSmall / supportsTimestamps=false）直接发送 response_format=json，跳过 verbose_json 试探", async () => {
    const formats: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const form = await parseMultipartRequest(init);
      formats.push(String(form.get("response_format")));
      return makeJsonResponse({ text: "纯文本结果" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");

    const byKnownModel = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 12,
      provider: {
        ...OPENAI_PROVIDER,
        model: "FunAudioLLM/SenseVoiceSmall",
        supportsTimestamps: true
      },
      http
    });
    const byFlag = await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 12,
      provider: {
        ...OPENAI_PROVIDER,
        model: "custom-plain-model",
        supportsTimestamps: false
      },
      http
    });

    expect(byKnownModel).toEqual({ text: "纯文本结果" });
    expect(byFlag).toEqual({ text: "纯文本结果" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(formats).toEqual(["json", "json"]);
  });

  it("verbose_json 500：直接抛 HTTP 错误且只 fetch 1 次（非 2xx 不再降级第二次 POST）", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("internal error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    const wavBlob = new Blob([new Uint8Array(16000 * 2 * 2)]);

    await expect(
      adapter.transcribe({ wavBlob, startSec: 0, durationSec: 60, provider: OPENAI_PROVIDER, http })
    ).rejects.toMatchObject({ message: "HTTP 500: internal error", status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetch 网络拒绝：错误原样上抛并挂 kind=asr-network，消息形态可被 isRetryableNetworkError 命中", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    const { isRetryableNetworkError } = await import("@biliscript/core/shared/error-helpers");

    let caught: unknown = null;
    try {
      await adapter.transcribe({
        wavBlob: new Blob([new Uint8Array(8)]),
        startSec: 0,
        durationSec: 60,
        provider: OPENAI_PROVIDER,
        http
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TypeError);
    expect(readErrorProps(caught).message).toBe("Failed to fetch");
    expect(isRetryableNetworkError(caught)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("抛出物携带 kind / detail（分类在完整报文还在手上时完成）", () => {
    function stubHttpResponse({ status, body }: { status: number; body: string }) {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response(body, { status }));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    async function catchTranscribeError(): Promise<ReturnType<typeof readErrorProps>> {
      const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
      try {
        await adapter.transcribe({
          wavBlob: new Blob([new Uint8Array(8)]),
          startSec: 0,
          durationSec: 60,
          provider: OPENAI_PROVIDER,
          http
        });
      } catch (error) {
        return readErrorProps(error);
      }
      throw new Error("transcribe 应当抛出");
    }

    it.each<readonly [number, string, string]>([
      [401, "invalid api key", "asr-auth"],
      [402, '{"code":30014,"message":"余额不足"}', "asr-quota"],
      [403, '{"detail":"Invalid API key."}', "asr-auth"],
      [404, "Not Found", "no-asr-config"],
      [415, '{"detail":"Failed to decode audio. The provided file type is not supported."}', "asr-media"],
      [500, "internal error", "asr-server"],
      [429, '{"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}', "asr-quota"],
      [429, '{"error":{"message":"Rate limit reached","type":"rate_limit_exceeded"}}', "asr-ratelimit"]
    ])("HTTP %s → kind=%s（message 与 status 形状不变）", async (status, body, kind) => {
      const fetchMock = stubHttpResponse({ status, body });

      const error = await catchTranscribeError();

      expect(error).toMatchObject({ status, kind, detail: body.slice(0, 200) });
      expect(error.message).toBe(`HTTP ${status}: ${body.slice(0, 200)}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("detail 为截断到 200 字符的展示片段，kind 判定仍基于完整报文", async () => {
      const body = `{"error":"${"x".repeat(300)}","type":"insufficient_quota"}`;
      stubHttpResponse({ status: 429, body });

      const error = await catchTranscribeError();

      expect(error.kind).toBe("asr-quota");
      expect(typeof error.detail).toBe("string");
      expect(String(error.detail).length).toBe(200);
      expect(error.detail).not.toContain("insufficient_quota");
    });

    it("响应体非 JSON（status=-1 哨兵）：走 json 降级，降级也失败则 kind=asr-unknown", async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response("<html>not json</html>", { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      const error = await catchTranscribeError();

      expect(error).toMatchObject({ status: -1, kind: "asr-unknown", detail: "响应体不是合法 JSON" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("平台 baseUrl 未配置：无网络交互，kind=no-asr-config", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);
      const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");

      let caught: unknown = null;
      try {
        await adapter.transcribe({
          wavBlob: new Blob([new Uint8Array(8)]),
          startSec: 0,
          durationSec: 60,
          provider: { ...OPENAI_PROVIDER, baseUrl: "" },
          http
        });
      } catch (error) {
        caught = error;
      }

      const props = readErrorProps(caught);
      expect(props).toMatchObject({ message: "平台 baseUrl 未配置", kind: "no-asr-config" });
      expect(props.status).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("language=en 时 URL 不带 ?language 查询参数，multipart 传入 ISO-639-1 language=en", async () => {
    const capturedUrls: string[] = [];
    const capturedLanguages: Array<FormDataEntryValue | null> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrls.push(String(input));
      const form = await parseMultipartRequest(init);
      capturedLanguages.push(form.get("language"));
      return makeJsonResponse({ text: "hello" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 60,
      provider: { ...OPENAI_PROVIDER, language: "en" },
      http
    });

    expect(capturedUrls).toEqual([
      "https://api.siliconflow.cn/v1/audio/transcriptions"
    ]);
    expect(capturedLanguages).toEqual(["en"]);
  });

  it("apiKey 为空时不带 Authorization 头", async () => {
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedInit = init;
      return makeJsonResponse({ text: "ok" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = await import("@biliscript/core/asr/adapters/openai-transcriptions");
    await adapter.transcribe({
      wavBlob: new Blob([new Uint8Array(8)]),
      startSec: 0,
      durationSec: 60,
      provider: { ...OPENAI_PROVIDER, apiKey: "" },
      http
    });
    expect(readHeader(capturedInit?.headers, "Authorization")).toBeNull();
    expect(readHeader(capturedInit?.headers, "Content-Type")).toMatch(/^multipart\/form-data;\s*boundary=/);
  });
});

describe("pipeline 时间戳合成与偏移合并", () => {
  it("25 分钟视频分 2 片（自建 1200s/片，不依赖生产片长）→ 全局偏移正确且递增", async () => {
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      onProgress: vi.fn(),
      chunkHost: makeSynthTaskHost([
        {
          startSec: 0,
          durationSec: 1200,
          result: {
            text: "片一",
            segments: [
              { start: 0, end: 1, text: "第一句" },
              { start: 2, end: 3, text: "第二句" }
            ]
          }
        },
        {
          startSec: 1200,
          durationSec: 300,
          result: {
            text: "片二",
            segments: [
              { start: 0, end: 1, text: "第三句" },
              { start: 1.5, end: 2.5, text: "第四句" }
            ]
          }
        }
      ])
    });

    expect(body).toEqual([
      { from: 0, to: 1, content: "第一句" },
      { from: 2, to: 3, content: "第二句" },
      { from: 1200, to: 1201, content: "第三句" },
      { from: 1201.5, to: 1202.5, content: "第四句" }
    ]);
    expect(body.slice(1).every((item, idx) => item.from > body[idx].from)).toBe(true);
  });

  it("任务参数：host 收到音轨地址与 onProgress 透传，进度文本原样中继，不再携带 isStale", async () => {
    const onProgress = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async ({ onProgress: relay }) => {
      relay?.("语音识别中 1 片…");
      return {
        results: [{ index: 0, startSec: 0, durationSec: 60, result: { text: "片文本" } }],
        totalChunks: 1,
        skippedSegments: 0,
        failedChunks: 0
      };
    });

    await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      onProgress,
      chunkHost: host
    });

    expect(host).toHaveBeenCalledTimes(1);
    const hostArgs = host.mock.calls[0][0];
    expect(hostArgs.sourceMode).toBe("url");
    expect(hostArgs.sourceMode === "url" ? hostArgs.audioUrl : "").toBe("https://example.com/audio.m4s");
    expect(hostArgs.sourceMode === "url" ? hostArgs.backupUrls : null).toEqual([]);
    expect("isStale" in hostArgs).toBe(false);
    expect(onProgress).toHaveBeenCalledWith("无字幕轨，正在获取音频流…");
    expect(onProgress).toHaveBeenCalledWith("音频下载与解码中…");
    expect(onProgress).toHaveBeenCalledWith("语音识别中 1 片…");
  });

  it("无 segments（降级路径）：单句无标点整片一条粗粒度字幕 {from,to,content}", async () => {
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      onProgress: vi.fn(),
      chunkHost: makeSynthTaskHost([
        { startSec: 0, durationSec: 600, result: { text: "整片文本" } }
      ])
    });

    expect(body).toEqual([{ from: 0, to: 600, content: "整片文本" }]);
  });

  it("无 segments 多句纯文本：按标点与换行切分并按字符权重线性插值，连续不重叠", async () => {
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      onProgress: vi.fn(),
      chunkHost: makeSynthTaskHost([
        { startSec: 100, durationSec: 60, result: { text: "这是第一句。这是第二句！" } }
      ])
    });

    expect(body).toHaveLength(2);
    expect(body[0]).toEqual({ from: 100, to: 130, content: "这是第一句。" });
    expect(body[1]).toEqual({ from: 130, to: 160, content: "这是第二句！" });
  });

  it("to 不超过片末边界（segments 越界被截断）", async () => {
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: makeSynthTaskHost([
        {
          startSec: 0,
          durationSec: 120,
          result: { text: "x", segments: [{ start: 0, end: 99999, text: "越界句" }] }
        }
      ])
    });
    expect(body[0]).toEqual({ from: 0, to: 120, content: "越界句" });
  });

  it("转写与视频切换解耦：runId 过期（fetchRunId 前进）不再中止管线", async () => {
    const { clipState } = await import("@biliscript/reader/state/page-state");
    clipState.setFetchRunId(99);

    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      onProgress: vi.fn(),
      chunkHost: makeSynthTaskHost([
        { startSec: 0, durationSec: 600, result: { text: "片文本" } }
      ])
    });
    expect(body).toEqual([{ from: 0, to: 600, content: "片文本" }]);
  });
});

describe("pipeline 空结果与诊断", () => {
  it("全部 text 为空白 → 返回 []", async () => {
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: makeSynthTaskHost([
        { startSec: 0, durationSec: 60, result: { text: "   " } }
      ])
    });
    expect(body).toEqual([]);
  });

  it("空结果诊断：分片数/各片文本长度/事件诊断拼进文案", async () => {
    const onEmptyDiagnostic = vi.fn();
    await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: makeSynthTaskHost([
        { startSec: 0, durationSec: 60, result: { text: "", _asrDiag: { noSpeech: true } } }
      ]),
      onEmptyDiagnostic
    });

    expect(onEmptyDiagnostic).toHaveBeenCalledTimes(1);
    const diagText = onEmptyDiagnostic.mock.calls[0][0];
    expect(diagText).toContain("分片 1 片");
    expect(diagText).toContain("各片文本长度[0]");
    expect(diagText).toContain("事件诊断");
    expect(diagText).not.toContain("转写失败");
  });

  it("空结果诊断追加失败计数：N 片转写失败、M 段解码失败已跳过", async () => {
    const onEmptyDiagnostic = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [],
      totalChunks: 3,
      skippedSegments: 2,
      failedChunks: 1
    }));

    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: host,
      onEmptyDiagnostic
    });

    expect(body).toEqual([]);
    const diagText = onEmptyDiagnostic.mock.calls[0][0];
    expect(diagText).toContain("分片 3 片");
    expect(diagText).toContain("1 片转写失败");
    expect(diagText).toContain("2 段解码失败已跳过");
  });

  it("非空结果不追加失败计数（不改变成功路径文案）", async () => {
    const onEmptyDiagnostic = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [{ index: 0, startSec: 0, durationSec: 60, result: { text: "有内容" } }],
      totalChunks: 2,
      skippedSegments: 1,
      failedChunks: 1
    }));

    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: host,
      onEmptyDiagnostic
    });

    expect(body).toEqual([{ from: 0, to: 60, content: "有内容" }]);
    expect(onEmptyDiagnostic).not.toHaveBeenCalled();
  });
});

describe("pipeline onAttemptOutcome（整轮重试判定用失败面）", () => {
  it("补片返回数量相同但时间边界不匹配时拒绝合并", async () => {
    const gap = { index: 1, startSec: 60, durationSec: 60 };
    await expect(pipeline.runAsrPipeline({
      bvid: "BV1test", cid: "101",
      chunkHost: async () => ({
        results: [{ ...gap, startSec: 0, result: { text: "错位" } }],
        totalChunks: 1, skippedSegments: 0, failedChunks: 0
      }),
      retry: { records: [], chunks: [gap] }
    })).rejects.toThrow("音频分片与原转写不匹配");
  });

  it("补片只请求失败的区间，按原序号合并首尾，再次失败只留下未补齐的片", async () => {
    const first = { index: 0, startSec: 0, durationSec: 60, result: { text: "开头" } };
    const last = { index: 3, startSec: 180, durationSec: 60, result: { text: "结尾" } };
    const missing = { index: 1, startSec: 60, durationSec: 60 };
    const failed = { index: 2, startSec: 120, durationSec: 60 };
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [{ ...missing, result: { text: "中段" } }],
      totalChunks: 2, skippedSegments: 0, failedChunks: 1, retryChunks: [failed]
    }));
    const onAttemptOutcome = vi.fn();
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test", cid: "101", chunkHost: host, onAttemptOutcome,
      retry: { records: [first, last], chunks: [missing, failed] }
    });
    expect(host.mock.calls[0][0].retryChunks).toEqual([missing, failed]);
    expect(body.map(item => item.content)).toEqual(["开头", "中段", "结尾"]);
    expect(onAttemptOutcome.mock.calls[0][0].retry).toMatchObject({
      chunks: [failed], records: [first, { index: 1 }, last]
    });
  });

  it("空结果：回调携带 totalChunks/failedChunks/elapsedMs", async () => {
    const onAttemptOutcome = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [],
      totalChunks: 3,
      skippedSegments: 1,
      failedChunks: 2
    }));

    await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: host,
      onAttemptOutcome
    });

    expect(onAttemptOutcome).toHaveBeenCalledTimes(1);
    const outcome = onAttemptOutcome.mock.calls[0][0];
    expect(outcome.totalChunks).toBe(3);
    expect(outcome.failedChunks).toBe(2);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("非空结果：同样上报（failedChunks 反映部分片失败）", async () => {
    const onAttemptOutcome = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [{ index: 0, startSec: 0, durationSec: 60, result: { text: "有内容" } }],
      totalChunks: 2,
      skippedSegments: 0,
      failedChunks: 1
    }));

    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: host,
      onAttemptOutcome
    });

    expect(body).toEqual([{ from: 0, to: 60, content: "有内容" }]);
    expect(onAttemptOutcome).toHaveBeenCalledTimes(1);
    expect(onAttemptOutcome.mock.calls[0][0].failedChunks).toBe(1);
  });

  it("失败信号透传：宿主结果的 failedKind/failedStatus/failedDetail 进 outcome", async () => {
    const onAttemptOutcome = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [],
      totalChunks: 2,
      skippedSegments: 0,
      failedChunks: 2,
      failedKind: "asr-quota" as const,
      failedStatus: 402,
      failedDetail: '{"code":30014,"message":"余额不足"}'
    }));

    await pipeline.runAsrPipeline({ bvid: "BV1test", cid: "101", chunkHost: host, onAttemptOutcome });

    expect(onAttemptOutcome.mock.calls[0][0]).toMatchObject({
      failedKind: "asr-quota",
      failedStatus: 402,
      failedDetail: '{"code":30014,"message":"余额不足"}'
    });
  });

  it("宿主未带失败信号（成功路径）→ outcome 不多出失败字段", async () => {
    const onAttemptOutcome = vi.fn();
    const host = vi.fn<OffscreenChunkHost>(async () => ({
      results: [{ index: 0, startSec: 0, durationSec: 60, result: { text: "有内容" } }],
      totalChunks: 1,
      skippedSegments: 0,
      failedChunks: 0
    }));

    await pipeline.runAsrPipeline({ bvid: "BV1test", cid: "101", chunkHost: host, onAttemptOutcome });

    const outcome = onAttemptOutcome.mock.calls[0][0];
    expect("failedKind" in outcome).toBe(false);
    expect("failedStatus" in outcome).toBe(false);
    expect("failedDetail" in outcome).toBe(false);
  });
});

describe("工单 01：纯文本分句与过短碎句合并 (splitTextIntoSentences)", () => {
  it("按换行符（\\n / \\r\\n）切分，自动剔除空行", async () => {
    const { splitTextIntoSentences } = await import("../../apps/extension/src/asr/pipeline.js");
    const res = splitTextIntoSentences("第一行内容\r\n\n第二行内容\n第三行内容");
    expect(res).toEqual(["第一行内容", "第二行内容", "第三行内容"]);
  });

  it("全句仅有一句超短单句时保留不丢弃", async () => {
    const { splitTextIntoSentences } = await import("../../apps/extension/src/asr/pipeline.js");
    expect(splitTextIntoSentences("好。")).toEqual(["好。"]);
    expect(splitTextIntoSentences("OK")).toEqual(["OK"]);
  });

  it("空文本或纯空白字符串返回空数组", async () => {
    const { splitTextIntoSentences } = await import("../../apps/extension/src/asr/pipeline.js");
    expect(splitTextIntoSentences("")).toEqual([]);
    expect(splitTextIntoSentences("   \n\t  ")).toEqual([]);
  });

  it("单行无换行混合中英文标点、省略号、域名（Node.js）与闭合引号/方括号切分正确，英文短句合并保留空格", async () => {
    const { splitTextIntoSentences } = await import("../../apps/extension/src/asr/pipeline.js");
    expect(splitTextIntoSentences('He said "Hi." Node.js works... Really?! Yes……')).toEqual([
      'He said "Hi."',
      "Node.js works...",
      "Really?!",
      "Yes……"
    ]);
    expect(splitTextIntoSentences("First sentence. OK. Second sentence.")).toEqual([
      "First sentence. OK.",
      "Second sentence."
    ]);
    expect(splitTextIntoSentences("他说：“太精彩了！”[注]真的吗？")).toEqual([
      "他说：“太精彩了！”",
      "[注]真的吗？"
    ]);
  });
});

describe("工单 01：纯文本线性插值 (interpolateSentenceTimestamps)", () => {
  it("单句占满整个 [startSec, startSec + durationSec] 区间", async () => {
    const { interpolateSentenceTimestamps } = await import("../../apps/extension/src/asr/pipeline.js");
    const res = interpolateSentenceTimestamps({
      sentences: ["单句完整内容。"],
      startSec: 10,
      durationSec: 60
    });
    expect(res).toEqual([{ from: 10, to: 70, content: "单句完整内容。" }]);
  });

  it("多句按字符长度严格按比例线性分配，首尾对齐且连续不重叠", async () => {
    const { interpolateSentenceTimestamps } = await import("../../apps/extension/src/asr/pipeline.js");
    const sentences = ["一二三四五六七八九十", "一二三四五六七八九十一二三四五六七八九十"];
    const res = interpolateSentenceTimestamps({
      sentences,
      startSec: 100,
      durationSec: 60
    });
    expect(res).toHaveLength(2);
    expect(res[0]).toEqual({ from: 100, to: 120, content: sentences[0] });
    expect(res[1]).toEqual({ from: 120, to: 160, content: sentences[1] });
    expect(res[0].to).toBe(res[1].from);
  });

  it("durationSec <= 0 边界处理返回起点相同的时间戳，不抛出异常", async () => {
    const { interpolateSentenceTimestamps } = await import("../../apps/extension/src/asr/pipeline.js");
    const res = interpolateSentenceTimestamps({
      sentences: ["第一句", "第二句"],
      startSec: 50,
      durationSec: 0
    });
    expect(res).toEqual([
      { from: 50, to: 50, content: "第一句" },
      { from: 50, to: 50, content: "第二句" }
    ]);
  });

  it("空句子列表返回空数组", async () => {
    const { interpolateSentenceTimestamps } = await import("../../apps/extension/src/asr/pipeline.js");
    expect(interpolateSentenceTimestamps({ sentences: [], startSec: 0, durationSec: 60 })).toEqual([]);
  });
});

describe("工单 01：synthesizeChunk 与多分片合并排序", () => {
  it("有效 segments 保留原有的句级相对秒偏移与片末截断行为", async () => {
    const { synthesizeChunk } = await import("../../apps/extension/src/asr/pipeline.js");
    const res = synthesizeChunk({
      startSec: 60,
      durationSec: 60,
      result: {
        text: "片文本",
        segments: [
          { start: 1, end: 5, text: "句一" },
          { start: 50, end: 999, text: "越界句" }
        ]
      }
    });
    expect(res).toEqual([
      { from: 61, to: 65, content: "句一" },
      { from: 110, to: 120, content: "越界句" }
    ]);
  });

  it("segments 包含空白文本时自动跳过", async () => {
    const { synthesizeChunk } = await import("../../apps/extension/src/asr/pipeline.js");
    const res = synthesizeChunk({
      startSec: 0,
      durationSec: 60,
      result: {
        text: "片文本",
        segments: [
          { start: 0, end: 1, text: "  " },
          { start: 2, end: 3, text: "有效句" }
        ]
      }
    });
    expect(res).toEqual([{ from: 2, to: 3, content: "有效句" }]);
  });

  it("多分片合并严格按 from 升序排列，乱序输入的片段正确归并", async () => {
    const { mergeChunkResults } = await import("../../apps/extension/src/asr/pipeline.js");
    const records = [
      {
        index: 2,
        startSec: 120,
        durationSec: 60,
        result: { text: "第三片内容。" }
      },
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        result: { text: "第一片第一句。第一片第二句。" }
      },
      {
        index: 1,
        startSec: 60,
        durationSec: 60,
        result: {
          text: "第二片",
          segments: [{ start: 5, end: 10, text: "第二片独立句" }]
        }
      }
    ];

    const merged = mergeChunkResults(records);
    expect(merged.length).toBeGreaterThanOrEqual(4);
    expect(merged.slice(1).every((item, idx) => item.from >= merged[idx].from)).toBe(true);
    expect(merged[0].content).toBe("第一片第一句。");
    expect(merged[merged.length - 1].content).toBe("第三片内容。");
  });

  it("空白片段不产生空字幕条目", async () => {
    const { mergeChunkResults } = await import("../../apps/extension/src/asr/pipeline.js");
    const records = [
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        result: { text: "   \n\t " }
      },
      {
        index: 1,
        startSec: 60,
        durationSec: 60,
        result: { text: "有效单句。" }
      },
      {
        index: 2,
        startSec: 120,
        durationSec: 60,
        result: null
      }
    ];

    const merged = mergeChunkResults(records);
    expect(merged).toEqual([{ from: 60, to: 120, content: "有效单句。" }]);
  });
});

describe("重叠区去重与跨分片未闭合尾句缝合", () => {
  it("全程满幅正弦波触发 1.5s 微重叠时，pipeline 正确去重并平滑取中间时间点衔接", async () => {
    const { streamAsrAudioChunks } = await import("@biliscript/core/asr/vad-pipeline");
    const { mergeChunkResults } = await import("../../apps/extension/src/asr/pipeline.js");

    const rate = 16000;
    const totalSec = 80;
    const sine = new Float32Array(totalSec * rate);
    for (let i = 0; i < sine.length; i += 1) {
      sine[i] = Math.sin((2 * Math.PI * 440 * i) / rate);
    }

    const emitted: Array<{ index: number; startSec: number; durationSec: number; overlapLeadSec: number }> = [];
    await streamAsrAudioChunks([sine], {
      mode: "fixed",
      plan: { chunkSeconds: 60 },
      decodeSegment: async (seg) => {
        if (seg instanceof Float32Array) {
          return seg;
        }
        throw new Error("expected Float32Array segment");
      },
      onChunk: (chunk) => {
        emitted.push({
          index: chunk.index,
          startSec: chunk.startSec,
          durationSec: chunk.durationSec,
          overlapLeadSec: chunk.overlapLeadSec
        });
      }
    });

    expect(emitted).toHaveLength(2);
    expect(emitted[1].startSec).toBeCloseTo(58.5, 6);
    expect(emitted[1].overlapLeadSec).toBeCloseTo(1.5, 6);

    const mergedExact = mergeChunkResults([
      {
        ...emitted[0],
        result: {
          text: "前面正常内容。今天我们要讲解",
          segments: [
            { start: 10, end: 15, text: "前面正常内容。" },
            { start: 58.6, end: 60, text: "今天我们要讲解。" }
          ],
          words: [
            { word: "今天", start: 58.6, end: 59.1 },
            { word: "我们要", start: 59.1, end: 59.6 },
            { word: "讲解。", start: 59.6, end: 60.0 }
          ]
        }
      },
      {
        ...emitted[1],
        result: {
          text: "今天我们要讲解核心原理。",
          segments: [
            { start: 0.1, end: 3.5, text: "今天我们要讲解核心原理。" }
          ],
          words: [
            { word: "今天", start: 0.1, end: 0.6 },
            { word: "我们要", start: 0.6, end: 1.1 },
            { word: "讲解", start: 1.1, end: 1.5 },
            { word: "核心", start: 1.6, end: 2.4 },
            { word: "原理。", start: 2.4, end: 3.5 }
          ]
        }
      }
    ]);

    expect(mergedExact).toHaveLength(3);
    expect(mergedExact[1].content).toBe("今天我们要讲解。");
    expect(mergedExact[2].content).toBe("核心原理。");
    expect(mergedExact[1].to).toBeCloseTo(59.3, 6);
    expect(mergedExact[2].from).toBeCloseTo(59.3, 6);
    expect(mergedExact[2].to).toBeCloseTo(62.0, 6);
    expect(mergedExact[2].words?.map((w) => w.word)).toEqual([
      "核心",
      "原理。"
    ]);

    const mergedFuzzy = mergeChunkResults([
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        overlapLeadSec: 0,
        result: {
          text: "welcome to the sh",
          segments: [{ start: 58.6, end: 59.95, text: "welcome to the sh" }]
        }
      },
      {
        index: 1,
        startSec: 58.5,
        durationSec: 21.5,
        overlapLeadSec: 1.5,
        result: {
          text: "welcome to the show today.",
          segments: [{ start: 0.1, end: 3.0, text: "welcome to the show today." }]
        }
      }
    ]);

    expect(mergedFuzzy).toEqual([
      { from: 58.6, to: 61.5, content: "welcome to the show today." }
    ]);

    const mergedClosedFuzzy = mergeChunkResults([
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        overlapLeadSec: 0,
        result: {
          text: "nice show. wh",
          segments: [{ start: 58.6, end: 59.95, text: "nice show. wh" }]
        }
      },
      {
        index: 1,
        startSec: 58.5,
        durationSec: 21.5,
        overlapLeadSec: 1.5,
        result: {
          text: "nice show. what is next?",
          segments: [{ start: 0.1, end: 3.0, text: "nice show. what is next?" }]
        }
      }
    ]);

    expect(mergedClosedFuzzy).toHaveLength(2);
    expect(mergedClosedFuzzy[0].content).toBe("nice show.");
    expect(mergedClosedFuzzy[1].content).toBe("what is next?");
    expect(mergedClosedFuzzy[0].to).toBeCloseTo(mergedClosedFuzzy[1].from, 6);
    expect(mergedClosedFuzzy[0].to).toBeCloseTo((58.6 + 59.95) / 2, 6);
  });

  it("乱序到达（分片 1 先于分片 0，或 0/2 先到、1 后到）：暂态可先展示，两片齐备后准确缝合并保持时间单调不重叠", async () => {
    const { createProgressiveChunkMerger } = await import("../../apps/extension/src/asr/pipeline.js");
    const merger = createProgressiveChunkMerger();

    const snap1 = merger.push({
      index: 1,
      startSec: 60,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        text: "第二片内容",
        segments: [
          { start: 0.05, end: 0.15, text: "[掌声]" },
          { start: 0.2, end: 3.0, text: "构建高可用架构。" },
          { start: 4.0, end: 7.0, text: "这是下一句。" }
        ]
      }
    });
    expect(snap1.mergedItems).toHaveLength(3);

    const snap2 = merger.push({
      index: 0,
      startSec: 0,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        text: "第一片内容",
        segments: [
          { start: 1.0, end: 4.0, text: "大家好。" },
          { start: 57.5, end: 59.75, text: "今天我们一起来学习如何" },
          { start: 59.8, end: 59.95, text: "[音乐]" }
        ]
      }
    });
    expect(snap2.updatedChunkIndices).toEqual([0, 1]);
    expect(snap2.mergedItems).toEqual([
      { from: 1.0, to: 4.0, content: "大家好。" },
      { from: 57.5, to: 63.0, content: "今天我们一起来学习如何构建高可用架构。" },
      { from: 64.0, to: 67.0, content: "这是下一句。" }
    ]);
    expect(snap2.mergedItems.slice(1).every((item, idx) => item.from >= snap2.mergedItems[idx].to)).toBe(true);

    const progressive = createProgressiveChunkMerger();
    const firstView = progressive.push({
      index: 0,
      startSec: 0,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        text: "We are going to",
        segments: [{ start: 57.0, end: 59.8, text: "We are going to" }],
        words: [
          { word: "We", start: 57.0, end: 57.5 },
          { word: "are", start: 57.5, end: 58.2 },
          { word: "going", start: 58.2, end: 59.0 },
          { word: "to", start: 59.0, end: 59.8 }
        ]
      }
    });
    expect(firstView.mergedItems).toHaveLength(1);
    expect(firstView.mergedItems[0].content).toBe("We are going to");

    const updatedView = progressive.push({
      index: 1,
      startSec: 60,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        text: "build this system.",
        segments: [{ start: 0.1, end: 2.5, text: "build this system." }],
        words: [
          { word: "build", start: 0.1, end: 0.8 },
          { word: "this", start: 0.8, end: 1.5 },
          { word: "system.", start: 1.5, end: 2.5 }
        ]
      }
    });
    expect(updatedView.updatedChunkIndices).toEqual([0, 1]);
    expect(updatedView.mergedItems).toHaveLength(1);
    expect(updatedView.mergedItems[0].from).toBe(57.0);
    expect(updatedView.mergedItems[0].to).toBe(62.5);
    expect(updatedView.mergedItems[0].content).toBe("We are going to build this system.");
    expect(updatedView.mergedItems[0].words).toHaveLength(7);
  });

  it("跨片缝合守卫：句末含标点、距边界 >= 0.45s 或合并后 > 10s 时不误缝合", async () => {
    const { mergeChunkResults } = await import("../../apps/extension/src/asr/pipeline.js");

    const closed = mergeChunkResults([
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "他说：“结束了。”", segments: [{ start: 57, end: 59.8, text: "他说：“结束了。”" }] }
      },
      {
        index: 1,
        startSec: 60,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "下一句。", segments: [{ start: 0.1, end: 2.0, text: "下一句。" }] }
      }
    ]);
    expect(closed).toHaveLength(2);

    const farFromEdge = mergeChunkResults([
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "未闭合但离边界太远", segments: [{ start: 56, end: 59.4, text: "未闭合但离边界太远" }] }
      },
      {
        index: 1,
        startSec: 60,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "接不上", segments: [{ start: 0.1, end: 2.0, text: "接不上。" }] }
      }
    ]);
    expect(farFromEdge).toHaveLength(2);

    const tooLong = mergeChunkResults([
      {
        index: 0,
        startSec: 0,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "很长的半句", segments: [{ start: 52, end: 59.9, text: "很长的半句" }] }
      },
      {
        index: 1,
        startSec: 60,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { text: "也很长的后半句。", segments: [{ start: 0.1, end: 4.0, text: "也很长的后半句。" }] }
      }
    ]);
    expect(tooLong).toHaveLength(2);
  });

  it("runAsrPipeline 乱序分片回传：onStreamEvent 携带增量重算 snapshot，终态直接复用渐进快照且与 mergeChunkResults 等价", async () => {
    const snapshots: Array<{ index: number; updated: number[]; mergedLen: number }> = [];
    const seenEventTypes: string[] = [];
    let lastMergedItems: unknown = null;
    const rec1 = {
      index: 1,
      startSec: 58.5,
      durationSec: 21.5,
      overlapLeadSec: 1.5,
      result: {
        text: "后半段内容继续说下去。",
        segments: [
          { start: 0.2, end: 1.5, text: "先讲前半句" },
          { start: 1.5, end: 4.0, text: "再讲后半句。" }
        ]
      }
    };
    const rec0 = {
      index: 0,
      startSec: 0,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        text: "开头。先讲前半句",
        segments: [
          { start: 1.0, end: 3.0, text: "开头。" },
          { start: 58.7, end: 59.9, text: "先讲前半句" }
        ]
      }
    };
    const body = await pipeline.runAsrPipeline({
      bvid: "BV1test",
      cid: "101",
      chunkHost: async ({ onStreamEvent }) => {
        onStreamEvent?.({ type: "chunk-plan", plan: { firstChunkSeconds: 15, chunkSeconds: 60 } });
        onStreamEvent?.({ type: "chunk-queued", chunk: { index: 0, startSec: 0, durationSec: 60 } });
        onStreamEvent?.({ type: "chunk-result", record: rec1 });
        onStreamEvent?.({ type: "chunk-result", record: rec0 });
        onStreamEvent?.({ type: "slicing-done", totalChunks: 2 });
        return { results: [rec1, rec0], totalChunks: 2, skippedSegments: 0, failedChunks: 0 };
      },
      onStreamEvent: (event) => {
        seenEventTypes.push(event.type);
        if (event.type === "chunk-result") {
          lastMergedItems = event.snapshot?.mergedItems ?? null;
          snapshots.push({
            index: event.record.index,
            updated: event.snapshot?.updatedChunkIndices ?? [],
            mergedLen: event.snapshot?.mergedItems.length ?? 0
          });
        }
      }
    });

    expect(seenEventTypes).toEqual([
      "chunk-plan",
      "chunk-queued",
      "chunk-result",
      "chunk-result",
      "slicing-done"
    ]);
    expect(snapshots).toEqual([
      { index: 1, updated: [1], mergedLen: 2 },
      { index: 0, updated: [0, 1], mergedLen: 2 }
    ]);
    expect(body).toBe(lastMergedItems);
    expect(body).toEqual(pipeline.mergeChunkResults([rec1, rec0]));
    expect(body).toEqual([
      { from: 1.0, to: 3.0, content: "开头。" },
      { from: 58.7, to: 62.5, content: "先讲前半句再讲后半句。" }
    ]);
  });

  it("runAsrPipeline 中 onStreamEvent 抛错时通过 logWarn 记录且后续分片继续交付", async () => {
    const logging = await import("@biliscript/core/shared/logging");
    logging.registerDebugGate(() => true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deliveredIndices: number[] = [];

    try {
      const body = await pipeline.runAsrPipeline({
        bvid: "BV1test",
        cid: "101",
        chunkHost: async ({ onStreamEvent }) => {
          const rec0 = {
            index: 0,
            startSec: 0,
            durationSec: 60,
            overlapLeadSec: 0,
            result: {
              text: "第一段。",
              segments: [{ start: 1.0, end: 2.5, text: "第一段。" }]
            }
          };
          const rec1 = {
            index: 1,
            startSec: 60,
            durationSec: 20,
            overlapLeadSec: 0,
            result: {
              text: "第二段。",
              segments: [{ start: 0.5, end: 2.0, text: "第二段。" }]
            }
          };
          onStreamEvent?.({ type: "chunk-result", record: rec0 });
          onStreamEvent?.({ type: "chunk-result", record: rec1 });
          return { results: [rec0, rec1], totalChunks: 2, skippedSegments: 0, failedChunks: 0 };
        },
        onStreamEvent: (event) => {
          if (event.type !== "chunk-result") return;
          deliveredIndices.push(event.record.index);
          if (event.record.index === 0) {
            throw new Error("ui render failed");
          }
        }
      });

      expect(deliveredIndices).toEqual([0, 1]);
      expect(body).toEqual([
        { from: 1.0, to: 2.5, content: "第一段。" },
        { from: 60.5, to: 62.0, content: "第二段。" }
      ]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        "[BILISCRIPT] asr onStreamEvent callback failed",
        expect.objectContaining({
          eventType: "chunk-result",
          chunkIndex: 0,
          error: expect.any(Error)
        })
      );
    } finally {
      warnSpy.mockRestore();
      logging.registerDebugGate(() => false);
    }
  });

  it("YouTube 站点：runAsrPipeline 未传 streamSource 时通过 resolveStreamSource 自动装配流源，不请求 B 站音频接口", async () => {
    const fakeStreamSource = vi.fn(async function* () {});
    const resolveStreamSource = vi.fn(async () => fakeStreamSource);
    const sourceTransport = vi.fn(async () => {
      throw new Error("YouTube ASR 严禁调用 B 站 getSourceAudioUrl");
    });
    const chunkHost = vi.fn<OffscreenChunkHost>(async (args) => {
      expect(args.sourceMode).toBe("stream");
      if (args.sourceMode === "stream") {
        expect(args.streamSource).toBe(fakeStreamSource);
      }
      return {
        results: [
          {
            index: 0,
            startSec: 0,
            durationSec: 12,
            result: { text: "Hello YouTube ASR.", segments: [{ start: 0, end: 4, text: "Hello YouTube ASR." }] }
          }
        ],
        totalChunks: 1,
        skippedSegments: 0,
        failedChunks: 0
      };
    });

    const body = await pipeline.runAsrPipeline({
      bvid: "dQw4w9WgXcQ",
      cid: "yt",
      site: "youtube",
      resolveStreamSource,
      sourceTransport,
      chunkHost
    });

    expect(resolveStreamSource).toHaveBeenCalledWith(
      expect.objectContaining({ site: "youtube", bvid: "dQw4w9WgXcQ" })
    );
    expect(sourceTransport).not.toHaveBeenCalled();
    expect(body).toEqual([{ from: 0, to: 4, content: "Hello YouTube ASR." }]);

    await expect(
      pipeline.runAsrPipeline({
        bvid: "dQw4w9WgXcQ",
        cid: "yt",
        site: "youtube",
        resolveStreamSource: async () => undefined,
        chunkHost
      })
    ).rejects.toThrow("YouTube 语音转写需要页内音频流采集源");
  });

  it("prepareSiteAsrTarget 统一装配双站 ASR 身份与 YouTube audioTrackId 缓存键，探针失败优雅降级", async () => {
    const { prepareSiteAsrTarget } = await import("../../apps/extension/src/asr/site-session.js");
    const probeYoutubeAudioTrack = vi.fn(async () => ({ audioTrackId: "en.4" }));

    const ytTarget = await prepareSiteAsrTarget({
      site: "youtube",
      bvid: "ytTarget001",
      cid: "yt",
      deps: {
        getSettings: async () => ({ activeAsrProviderId: "p1", asrLanguage: "en" }),
        loadProviders: async () => [{ id: "p1", model: "whisper-1", enabled: true, hasSavedKey: true }],
        probeYoutubeAudioTrack
      }
    });

    expect(probeYoutubeAudioTrack).toHaveBeenCalledWith("ytTarget001");
    expect(ytTarget.audioTrackId).toBe("en.4");
    expect(ytTarget.identity).toEqual({
      kind: "asr",
      providerId: "p1",
      model: "whisper-1",
      lang: "en",
      audioTrackId: "en.4"
    });
    expect(ytTarget.cacheKey).toContain("yt~ytTarget001");
    expect(ytTarget.cacheKey).toContain(":track~en.4");

    const degradedTarget = await prepareSiteAsrTarget({
      site: "youtube",
      bvid: "ytTarget002",
      cid: "yt",
      deps: {
        getSettings: async () => ({ activeAsrProviderId: "p1", asrLanguage: "auto" }),
        loadProviders: async () => [{ id: "p1", model: "whisper-1", enabled: true, hasSavedKey: true }],
        probeYoutubeAudioTrack: async () => {
          throw new Error("probe timeout");
        }
      }
    });
    expect(degradedTarget.audioTrackId).toBe("");
    expect(degradedTarget.identity).toEqual({
      kind: "asr",
      providerId: "p1",
      model: "whisper-1",
      lang: "auto"
    });
    expect(degradedTarget.cacheKey).toContain("yt~ytTarget002");
    expect(degradedTarget.cacheKey).not.toContain(":track~");
  });

  it("增量分片合并在 640 片顺序与并发乱序（含跨片缝合、重叠去重与覆写）下与全量 mergeChunkResults 逐项等价", async () => {
    const { createProgressiveChunkMerger, mergeChunkResults } = await import(
      "@biliscript/core/asr/pipeline"
    );

    const buildVadChunk = (idx: number) => {
      const startSec = idx * 8;
      const mode = idx % 5;
      const overlapLeadSec = mode === 3 && idx > 0 ? 1.5 : 0;
      const text =
        mode === 0
          ? `第${idx}片未闭合前半句`
          : mode === 1
            ? `接上句结束${idx}。第二句${idx}。`
            : mode === 2
              ? `独立完整句${idx}。`
              : mode === 3
                ? `独立完整句${idx - 1}。重叠后新句${idx}。`
                : `英文片段 ${idx} continues cleanly.`;
      return {
        index: idx,
        startSec: overlapLeadSec > 0 ? startSec - overlapLeadSec : startSec,
        durationSec: 8 + overlapLeadSec,
        overlapLeadSec,
        result: {
          text,
          segments:
            mode === 0
              ? [{ start: 6.2, end: 7.9, text }]
              : mode === 1
                ? [
                    { start: 0.1, end: 2.4, text: `接上句结束${idx}。` },
                    { start: 3.1, end: 6.0, text: `第二句${idx}。` }
                  ]
                : mode === 3
                  ? [
                      { start: 0.0, end: 1.4, text: `独立完整句${idx - 1}。` },
                      { start: 1.5, end: 6.5, text: `重叠后新句${idx}。` }
                    ]
                  : [{ start: 0.3, end: 7.2, text }]
        }
      };
    };

    const records = Array.from({ length: 640 }, (_, i) => buildVadChunk(i));
    const expectedFull = mergeChunkResults(records);

    const seqMerger = createProgressiveChunkMerger();
    const seqLast = records.reduce(
      (_acc, rec) => seqMerger.push(rec),
      seqMerger.getSnapshot()
    );
    expect(seqLast.mergedItems).toEqual(expectedFull);
    expect(seqLast.islands).toHaveLength(1);
    expect(seqLast.completedChunkIndices).toHaveLength(640);

    const outOfOrder = records
      .map((rec, i) => ({ rec, key: Math.floor(i / 8) * 8 + ((i * 5 + 3) % 8) }))
      .sort((a, b) => a.key - b.key)
      .map((entry) => entry.rec);
    const oooMerger = createProgressiveChunkMerger();
    const oooAfterAll = outOfOrder.reduce(
      (_acc, rec) => oooMerger.push(rec),
      oooMerger.getSnapshot()
    );
    expect(oooAfterAll.mergedItems).toEqual(expectedFull);

    const overwritten = {
      ...records[320]!,
      result: { text: "覆写后的中间分片。", segments: [{ start: 0.5, end: 4.5, text: "覆写后的中间分片。" }] }
    };
    const nextRecords = records.map((rec, i) => (i === 320 ? overwritten : rec));
    const afterOverwrite = oooMerger.push(overwritten);
    expect(afterOverwrite.updatedChunkIndices).toContain(320);
    expect(afterOverwrite.mergedItems).toEqual(mergeChunkResults(nextRecords));
  });

  it("增量规则断句 segmentSubtitlesIncremental 在中文/英文/非语音逐步追加与尾部改写下与全量 segmentSubtitles 逐项等价", async () => {
    const { segmentSubtitles, segmentSubtitlesIncremental } = await import(
      "@biliscript/core/subtitle/segmentation"
    );

    const rawItems = Array.from({ length: 180 }, (_, idx) => {
      const from = idx * 3.2;
      const kind = idx % 6;
      const content =
        kind === 0
          ? "我们今天来聊一下长视频语音转写"
          : kind === 1
            ? "在前端流式渲染里的性能问题。"
            : kind === 2
              ? "[音乐]"
              : kind === 3
                ? "Let's check how incremental segmentation"
                : kind === 4
                  ? "handles streaming updates cleanly."
                  : "短句停顿测试，继续补充下一段内容！";
      return { from, to: from + (kind === 0 || kind === 3 ? 3.1 : 2.2), content };
    });

    const opts = {
      strategy: "rule" as const,
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "语音转写",
      origin: "asr" as const
    };

    const checkpoints = [1, 2, 5, 12, 37, 89, 140, 179, 180];
    const finalState = checkpoints.reduce((prevState, len) => {
      const slice = rawItems.slice(0, len);
      const nextState = segmentSubtitlesIncremental(slice, opts, prevState);
      expect(nextState.segmented).toEqual(segmentSubtitles(slice, opts));
      return nextState;
    }, null as ReturnType<typeof segmentSubtitlesIncremental> | null);

    const mutated = [
      ...rawItems.slice(0, 178),
      { from: 178 * 3.2, to: 178 * 3.2 + 3.0, content: "被接缝合并后的新句子。" },
      { from: 179 * 3.2, to: 179 * 3.2 + 2.5, content: "新增尾句结束。" }
    ];
    const mutatedState = segmentSubtitlesIncremental(mutated, opts, finalState);
    expect(mutatedState.segmented).toEqual(segmentSubtitles(mutated, opts));

    const passthrough = segmentSubtitlesIncremental(mutated, { ...opts, strategy: "off" }, null);
    expect(passthrough.segmented).toEqual(segmentSubtitles(mutated, { ...opts, strategy: "off" }));
  });

  it("createHeadlessAsrPreviewSessionController 增量覆盖时长准确且远端 chunk-queued 不触发冗余提交", async () => {
    const {
      computeAsrCoveredDurationSec,
      createHeadlessAsrPreviewSessionController
    } = await import("@biliscript/core/asr/preview-session");

    const snapshots: Array<ReturnType<typeof Object>> = [];
    const ac = new AbortController();
    const controller = createHeadlessAsrPreviewSessionController({
      runId: 7,
      clipKey: "bilibili|BV1vadperf|1",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isGuardPassing: () => true,
      onCommitSnapshot: (snap) => {
        snapshots.push(snap);
      },
      onClearSnapshot: () => {}
    });

    expect(snapshots).toHaveLength(1);
    controller.handleStreamEvent({ type: "chunk-queued", chunk: { index: 0, startSec: 0, durationSec: 8 } });
    controller.handleStreamEvent({ type: "chunk-queued", chunk: { index: 1, startSec: 8, durationSec: 8 } });
    expect(snapshots).toHaveLength(1);

    const chunks = [
      { index: 0, startSec: 0, durationSec: 10, result: { text: "片零。" } },
      { index: 2, startSec: 18, durationSec: 12, result: { text: "片二。" } },
      { index: 1, startSec: 9, durationSec: 11, result: { text: "片一。" } }
    ];
    chunks.forEach((record) => {
      controller.handleStreamEvent({ type: "chunk-result", record });
    });
    expect(snapshots).toHaveLength(4);
    const afterChunks = snapshots[snapshots.length - 1] as { coveredDurationSec: number; maxKnownChunkIndex: number };
    expect(afterChunks.coveredDurationSec).toBeCloseTo(computeAsrCoveredDurationSec(chunks), 6);

    controller.handleStreamEvent({ type: "chunk-queued", chunk: { index: 18, startSec: 150, durationSec: 8 } });
    expect(snapshots).toHaveLength(4);

    controller.handleStreamEvent({ type: "chunk-queued", chunk: { index: 5, startSec: 40, durationSec: 8 } });
    expect(snapshots).toHaveLength(5);
    const afterVisibleQueue = snapshots[snapshots.length - 1] as { maxKnownChunkIndex: number };
    expect(afterVisibleQueue.maxKnownChunkIndex).toBe(18);
  });
});
