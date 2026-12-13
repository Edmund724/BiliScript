import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDashScopeLanguageHints,
  normalizeDashScopeBaseUrl,
  normalizeDashScopeTranscriptPayload,
  transcribeDashScopeParaformer as rawTranscribeDashScopeParaformer,
  type DashScopeParaformerOptions
} from "@biliscript/core/asr/adapters/dashscope-paraformer";
import type { AsrTranscribeArgs, TranscriptionResult } from "@biliscript/core/asr/protocol";
import { resolveAsrPermissionOrigins } from "../../apps/extension/src/asr/asr-origins.js";
import { resolveAsrConcurrency, type AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import {
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS
} from "@biliscript/core/settings/presets";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

const dashScopeHttp = createBrowserHttpStreamPort();

function transcribeDashScopeParaformer(
  args: AsrTranscribeArgs,
  options: Omit<DashScopeParaformerOptions, "http"> = {}
): Promise<TranscriptionResult> {
  return rawTranscribeDashScopeParaformer(args, { ...options, http: dashScopeHttp });
}

async function parseMultipartUpload(init: RequestInit | undefined): Promise<FormData> {
  const headers = new Headers(init?.headers);
  const contentType = headers.get("content-type") ?? "";
  expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  expect(init?.body).toBeInstanceOf(Uint8Array);
  return new Response(init?.body as BodyInit, {
    headers: { "Content-Type": contentType }
  }).formData();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type BailianTestProvider = AsrProvider & { apiKey: string; language?: string };

function makeProvider(overrides: Partial<BailianTestProvider> = {}): BailianTestProvider {
  return {
    id: "asr_bailian",
    presetId: BAILIAN_ASR_PRESET_ID,
    name: "阿里云百炼",
    type: "dashscope-paraformer",
    baseUrl: BAILIAN_ASR_BASE_URL,
    model: "paraformer-v2",
    supportsTimestamps: true,
    enabled: true,
    apiKey: "sk-bailian-beijing-key",
    language: "zh",
    ...overrides
  };
}

function makeWavBlob(): Blob {
  return new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00])], {
    type: "audio/wav"
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function makePolicyResponse(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    request_id: "req-policy-1",
    data: {
      policy: "eyJleHBpcmF0aW9uIjoiMjAyNi0xMi0wOFQxNDowMDowMFoifQ==",
      signature: "sig-xyz-123",
      upload_dir: "dashscope-instant/uid/2026-12-08/dir/",
      upload_host: "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com",
      oss_access_key_id: "LTAI-test-ak",
      x_oss_object_acl: "private",
      x_oss_forbid_overwrite: "true",
      ...overrides
    }
  });
}

function makeSubmitResponse(taskId = "task-abc-123"): Response {
  return jsonResponse({
    request_id: "req-submit-1",
    output: {
      task_id: taskId,
      task_status: "PENDING"
    }
  });
}

function readHeadersMap(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function createSequenceFetch(responses: Array<Response | Error>) {
  let index = 0;
  return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => {
    const next = responses[index];
    index += 1;
    if (next instanceof Error) {
      throw next;
    }
    if (!next) {
      throw new Error(`unexpected fetch call #${index}`);
    }
    return next;
  });
}

describe("阿里云百炼 Paraformer-v2 规范化、语言提示与权限/并发解析", () => {
  it("normalizeDashScopeBaseUrl 默认回退官方域名并去除尾部斜杠与 /api/v1 后缀", () => {
    expect(normalizeDashScopeBaseUrl("")).toBe(BAILIAN_ASR_BASE_URL);
    expect(normalizeDashScopeBaseUrl(undefined)).toBe(BAILIAN_ASR_BASE_URL);
    expect(normalizeDashScopeBaseUrl("https://dashscope.aliyuncs.com/")).toBe(
      "https://dashscope.aliyuncs.com"
    );
    expect(normalizeDashScopeBaseUrl("https://dashscope.aliyuncs.com/api/v1")).toBe(
      "https://dashscope.aliyuncs.com"
    );
    expect(normalizeDashScopeBaseUrl("https://dashscope.aliyuncs.com/api/v1/")).toBe(
      "https://dashscope.aliyuncs.com"
    );
    expect(normalizeDashScopeBaseUrl("https://proxy.example.com/api/v1/")).toBe(
      "https://proxy.example.com"
    );
  });

  it("buildDashScopeLanguageHints 映射 zh/en 并在 auto 或空值时省略", () => {
    expect(buildDashScopeLanguageHints("zh")).toEqual(["zh"]);
    expect(buildDashScopeLanguageHints("en")).toEqual(["en"]);
    expect(buildDashScopeLanguageHints("ZH")).toEqual(["zh"]);
    expect(buildDashScopeLanguageHints("auto")).toBeUndefined();
    expect(buildDashScopeLanguageHints("")).toBeUndefined();
    expect(buildDashScopeLanguageHints(undefined)).toBeUndefined();
  });

  it("resolveAsrPermissionOrigins 为百炼返回 API 域名与 OSS 额外权限域名", () => {
    expect(
      resolveAsrPermissionOrigins({
        presetId: BAILIAN_ASR_PRESET_ID,
        type: "dashscope-paraformer",
        baseUrl: BAILIAN_ASR_BASE_URL
      })
    ).toEqual([BAILIAN_ASR_BASE_URL, ...BAILIAN_EXTRA_PERMISSION_ORIGINS]);

    expect(
      resolveAsrPermissionOrigins({
        baseUrl: "https://dashscope.aliyuncs.com/api/v1"
      })
    ).toEqual(["https://dashscope.aliyuncs.com/api/v1", ...BAILIAN_EXTRA_PERMISSION_ORIGINS]);
  });

  it("百炼并发上限为 3 且切片计划为首片 15s / 后续 60s", () => {
    expect(resolveAsrConcurrency(makeProvider())).toBe(3);
    expect(buildChunkPlan("dashscope-paraformer")).toEqual({
      firstChunkSeconds: 15,
      chunkSeconds: 60
    });
  });
});

describe("阿里云百炼 Paraformer-v2 完整四步管线与时间戳规范化", () => {
  it("按序完成获取凭证、OSS 表单上传、异步提交、多轮轮询并下载规范化句/词时间戳", async () => {
    const resultUrl = "https://dashscope-result-wlcb.oss-cn-wulanchabu.aliyuncs.com/result-1.json?Expires=999";
    const uploadResponse = new Response("", { status: 200 });
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      uploadResponse,
      makeSubmitResponse("task-001"),
      jsonResponse({ output: { task_id: "task-001", task_status: "PENDING" } }),
      jsonResponse({ output: { task_id: "task-001", task_status: "RUNNING" } }),
      jsonResponse({
        output: {
          task_id: "task-001",
          task_status: "SUCCEEDED",
          results: [{ subtask_status: "SUCCEEDED", transcription_url: resultUrl }]
        }
      }),
      jsonResponse({
        transcripts: [
          {
            channel_id: 0,
            text: "大家好，欢迎来到今天的分享。",
            sentences: [
              {
                begin_time: 120,
                end_time: 1500,
                text: "大家好，",
                words: [
                  { begin_time: 120, end_time: 700, text: "大家", punctuation: "" },
                  { begin_time: 700, end_time: 1500, text: "好", punctuation: "，" }
                ]
              },
              {
                begin_time: 1600,
                end_time: 4250,
                text: "欢迎来到今天的分享。",
                words: [
                  { begin_time: 1600, end_time: 2300, text: "欢迎", punctuation: "" },
                  { begin_time: 2300, end_time: 4250, text: "来到今天的分享", punctuation: "。" }
                ]
              }
            ]
          }
        ]
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const sleepCalls: number[] = [];
    const onProgress = vi.fn();

    const result = await transcribeDashScopeParaformer(
      {
        wavBlob: makeWavBlob(),
        provider: makeProvider({
          baseUrl: "https://dashscope.aliyuncs.com/api/v1/",
          model: "",
          language: "zh"
        }),
        onProgress
      },
      {
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
        now: () => 1700000000000,
        randomId: () => "abc123"
      }
    );

    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(uploadResponse.bodyUsed).toBe(true);

    const [policyUrl, policyInit] = fetchMock.mock.calls[0] ?? [];
    expect(policyUrl).toBe("https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=paraformer-v2");
    expect(policyInit?.method).toBe("GET");
    expect(readHeadersMap(policyInit?.headers)).toEqual({
      authorization: "Bearer sk-bailian-beijing-key",
      accept: "application/json"
    });

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1] ?? [];
    expect(uploadUrl).toBe("https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com");
    expect(uploadInit?.method).toBe("POST");
    const form = await parseMultipartUpload(uploadInit);
    expect(Array.from(form.keys())).toEqual([
      "OSSAccessKeyId",
      "Signature",
      "policy",
      "x-oss-object-acl",
      "x-oss-forbid-overwrite",
      "key",
      "success_action_status",
      "file"
    ]);
    expect(form.get("OSSAccessKeyId")).toBe("LTAI-test-ak");
    expect(form.get("Signature")).toBe("sig-xyz-123");
    expect(form.get("policy")).toBe("eyJleHBpcmF0aW9uIjoiMjAyNi0xMi0wOFQxNDowMDowMFoifQ==");
    expect(form.get("x-oss-object-acl")).toBe("private");
    expect(form.get("x-oss-forbid-overwrite")).toBe("true");
    expect(form.get("key")).toBe("dashscope-instant/uid/2026-12-08/dir/chunk-1700000000000-abc123.wav");
    expect(form.get("success_action_status")).toBe("200");
    expect(form.get("file")).toBeInstanceOf(Blob);

    const [submitUrl, submitInit] = fetchMock.mock.calls[2] ?? [];
    expect(submitUrl).toBe("https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription");
    expect(submitInit?.method).toBe("POST");
    expect(readHeadersMap(submitInit?.headers)).toEqual({
      authorization: "Bearer sk-bailian-beijing-key",
      "content-type": "application/json",
      "x-dashscope-async": "enable",
      "x-dashscope-ossresourceresolve": "enable"
    });
    expect(JSON.parse(String(submitInit?.body))).toEqual({
      model: "paraformer-v2",
      input: {
        file_urls: ["oss://dashscope-instant/uid/2026-12-08/dir/chunk-1700000000000-abc123.wav"]
      },
      parameters: {
        language_hints: ["zh"]
      }
    });

    const [pollUrl, pollInit] = fetchMock.mock.calls[3] ?? [];
    expect(pollUrl).toBe("https://dashscope.aliyuncs.com/api/v1/tasks/task-001");
    expect(pollInit?.method).toBe("GET");
    expect(readHeadersMap(pollInit?.headers)).toEqual({
      authorization: "Bearer sk-bailian-beijing-key",
      accept: "application/json"
    });
    expect(sleepCalls).toEqual([500, 800, 1000]);

    const [downloadUrl, downloadInit] = fetchMock.mock.calls[6] ?? [];
    expect(downloadUrl).toBe(resultUrl);
    expect(downloadInit?.method).toBe("GET");
    expect(downloadInit?.headers).toBeUndefined();

    expect(onProgress).toHaveBeenCalledTimes(4);
    expect(result).toEqual({
      text: "大家好，欢迎来到今天的分享。",
      segments: [
        { start: 0.12, end: 1.5, text: "大家好，" },
        { start: 1.6, end: 4.25, text: "欢迎来到今天的分享。" }
      ],
      words: [
        { word: "大家", start: 0.12, end: 0.7 },
        { word: "好，", start: 0.7, end: 1.5 },
        { word: "欢迎", start: 1.6, end: 2.3 },
        { word: "来到今天的分享。", start: 2.3, end: 4.25 }
      ]
    });
  });

  it("language=auto 时省略 parameters 且 OSS policy 缺省可选字段时不附加对应表单项", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse({ x_oss_object_acl: undefined, x_oss_forbid_overwrite: undefined }),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-auto"),
      jsonResponse({
        output: {
          task_id: "task-auto",
          task_status: "SUCCEEDED",
          results: [
            {
              subtask_status: "SUCCEEDED",
              transcription_url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/auto.json"
            }
          ]
        }
      }),
      jsonResponse({
        transcripts: [{ sentences: [{ begin_time: 0, end_time: 1000, text: "Hello world" }] }]
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeDashScopeParaformer(
      {
        wavBlob: makeWavBlob(),
        provider: makeProvider({ language: "auto" })
      },
      { sleep: async () => {}, now: () => 1700000000001, randomId: () => "xyz999" }
    );

    const form = await parseMultipartUpload(fetchMock.mock.calls[1]?.[1]);
    expect(Array.from(form.keys())).toEqual([
      "OSSAccessKeyId",
      "Signature",
      "policy",
      "key",
      "success_action_status",
      "file"
    ]);

    const submitBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(submitBody).toEqual({
      model: "paraformer-v2",
      input: {
        file_urls: ["oss://dashscope-instant/uid/2026-12-08/dir/chunk-1700000000001-xyz999.wav"]
      }
    });
    expect("parameters" in submitBody).toBe(false);
    expect(result).toEqual({
      text: "Hello world",
      segments: [{ start: 0, end: 1, text: "Hello world" }]
    });
  });

  it("language=en 时发送 language_hints=['en']", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-en"),
      jsonResponse({
        output: {
          task_id: "task-en",
          task_status: "SUCCEEDED",
          results: []
        }
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    await transcribeDashScopeParaformer(
      {
        wavBlob: makeWavBlob(),
        provider: makeProvider({ language: "en" })
      },
      { sleep: async () => {} }
    );

    const submitBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(submitBody.parameters).toEqual({ language_hints: ["en"] });
  });

  it("normalizeDashScopeTranscriptPayload 完整保留中英文词级独立 punctuation 字段且不重复拼接", () => {
    const normalized = normalizeDashScopeTranscriptPayload({
      transcripts: [
        {
          text: "Welcome back, everyone! Ready? Yes.",
          sentences: [
            {
              begin_time: 0,
              end_time: 2600,
              text: "Welcome back, everyone! Ready? Yes.",
              words: [
                { begin_time: 0, end_time: 400, text: "Welcome", punctuation: "" },
                { begin_time: 420, end_time: 800, text: "back", punctuation: ", " },
                { begin_time: 820, end_time: 1400, text: "everyone", punctuation: "!" },
                { begin_time: 1600, end_time: 2100, text: "Ready?", punctuation: "?" },
                { begin_time: 2200, end_time: 2600, text: "Yes", punctuation: "." }
              ]
            }
          ]
        }
      ]
    });

    expect(normalized.words).toEqual([
      { word: "Welcome", start: 0, end: 0.4 },
      { word: "back,", start: 0.42, end: 0.8 },
      { word: "everyone!", start: 0.82, end: 1.4 },
      { word: "Ready?", start: 1.6, end: 2.1 },
      { word: "Yes.", start: 2.2, end: 2.6 }
    ]);
  });
});

describe("1 秒静音连通性探测空结果兼容", () => {
  it("SUCCEEDED 但 results 为空或无 transcription_url 时返回 { text: '' }", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-silent-1"),
      jsonResponse({
        output: {
          task_id: "task-silent-1",
          task_status: "SUCCEEDED",
          results: []
        }
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeDashScopeParaformer(
      { wavBlob: makeWavBlob(), provider: makeProvider() },
      { sleep: async () => {} }
    );

    expect(result).toEqual({ text: "" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("transcription_url 返回空 transcripts / 空 sentences 时返回 { text: '' }", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-silent-2"),
      jsonResponse({
        output: {
          task_id: "task-silent-2",
          task_status: "SUCCEEDED",
          results: [
            {
              subtask_status: "SUCCEEDED",
              transcription_url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/silent.json"
            }
          ]
        }
      }),
      jsonResponse({ transcripts: [{ channel_id: 0, text: "", sentences: [] }] })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeDashScopeParaformer(
      { wavBlob: makeWavBlob(), provider: makeProvider() },
      { sleep: async () => {} }
    );

    expect(result).toEqual({ text: "" });
  });

  it("任务终态 FAILED 且为 SUCCESS_WITH_NO_VALID_FRAGMENT 时视为无人声空结果", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-silent-3"),
      jsonResponse({
        output: {
          task_id: "task-silent-3",
          task_status: "FAILED",
          results: [
            {
              subtask_status: "FAILED",
              code: "SUCCESS_WITH_NO_VALID_FRAGMENT",
              message: "SUCCESS_WITH_NO_VALID_FRAGMENT"
            }
          ]
        }
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeDashScopeParaformer(
      { wavBlob: makeWavBlob(), provider: makeProvider() },
      { sleep: async () => {} }
    );

    expect(result).toEqual({ text: "" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("子任务 subtask_status=FAILED 且为 SUCCESS_WITH_NO_VALID_FRAGMENT 时视为无人声空结果", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-silent-4"),
      jsonResponse({
        output: {
          task_id: "task-silent-4",
          task_status: "SUCCEEDED",
          results: [
            {
              subtask_status: "FAILED",
              code: "SUCCESS_WITH_NO_VALID_FRAGMENT",
              message: "SUCCESS_WITH_NO_VALID_FRAGMENT"
            }
          ]
        }
      })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeDashScopeParaformer(
      { wavBlob: makeWavBlob(), provider: makeProvider() },
      { sleep: async () => {} }
    );

    expect(result).toEqual({ text: "" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("轮询中断与超时控制", () => {
  it("已中止的 AbortSignal 直接抛出 AbortError 且不发起网络请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(
      transcribeDashScopeParaformer({
        wavBlob: makeWavBlob(),
        provider: makeProvider(),
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("轮询等待期间触发 AbortSignal 立即抛出 AbortError 并停止后续轮询", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-abort"),
      jsonResponse({ output: { task_id: "task-abort", task_status: "RUNNING" } })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const pending = transcribeDashScopeParaformer({
      wavBlob: makeWavBlob(),
      provider: makeProvider(),
      signal: controller.signal
    });
    const rejection = expect(pending).rejects.toMatchObject({ name: "AbortError" });

    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    controller.abort();
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("轮询超出 maxWaitMs 时抛出 asr-network 超时错误", async () => {
    const fetchMock = createSequenceFetch([
      makePolicyResponse(),
      new Response("", { status: 200 }),
      makeSubmitResponse("task-timeout"),
      jsonResponse({ output: { task_id: "task-timeout", task_status: "PENDING" } }),
      jsonResponse({ output: { task_id: "task-timeout", task_status: "RUNNING" } })
    ]);
    vi.stubGlobal("fetch", fetchMock);

    let clock = 1000;
    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        {
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
          maxWaitMs: 1000,
          pollIntervalsMs: [500, 600]
        }
      )
    ).rejects.toMatchObject({ kind: "asr-network" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe("输入校验与百炼错误分类", () => {
  it("空 API Key 抛出 asr-auth 并提示配置华北2·北京地域 API Key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      transcribeDashScopeParaformer({
        wavBlob: makeWavBlob(),
        provider: makeProvider({ apiKey: "   " })
      })
    ).rejects.toMatchObject({
      kind: "asr-auth",
      message: expect.stringMatching(/华北2.*北京/)
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401 InvalidApiKey 与 403 地域不匹配归类 asr-auth 并附带华北2（北京）地域提示", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        jsonResponse({ code: "InvalidApiKey", message: "Invalid API-key provided." }, 401)
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 401,
      kind: "asr-auth",
      message: expect.stringMatching(/华北2.*北京/)
    });

    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        jsonResponse(
          { code: "Workspace.AccessDenied", message: "API key does not match cn-beijing workspace region." },
          403
        )
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 403,
      kind: "asr-auth",
      message: expect.stringMatching(/华北2.*北京/)
    });
  });

  it("403 AllocationQuota.FreeTierOnly 与 Arrearage 归类 asr-quota 并附带用完即停提示", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        jsonResponse(
          { code: "AllocationQuota.FreeTierOnly", message: "Free quota exhausted for model." },
          403
        )
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 403,
      kind: "asr-quota",
      message: expect.stringMatching(/用完即停/)
    });

    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        jsonResponse({ code: "Arrearage", message: "Account is in arrearage." }, 400)
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 400,
      kind: "asr-quota",
      message: expect.stringMatching(/免费额度/)
    });
  });

  it("429 Throttling 归类 asr-ratelimit 并保留 status=429", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        jsonResponse({ code: "Throttling.RateQuota", message: "Requests rate limit exceeded." }, 429)
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 429,
      kind: "asr-ratelimit"
    });
  });

  it("临时 OSS 上传 403 XML 错误归类 asr-auth", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response(
          "<Error><Code>SignatureDoesNotMatch</Code><Message>The request signature does not match.</Message></Error>",
          { status: 403 }
        )
      ])
    );

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({
      status: 403,
      kind: "asr-auth"
    });
  });

  it("子任务 subtask_status=FAILED 按子任务 code/message 分类抛出错误", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-subfail-1"),
        jsonResponse({
          output: {
            task_id: "task-subfail-1",
            task_status: "SUCCEEDED",
            results: [
              {
                subtask_status: "FAILED",
                code: "FILE_DOWNLOAD_FAILED",
                message: "Failed to download oss audio."
              }
            ]
          }
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {} }
      )
    ).rejects.toMatchObject({
      kind: "asr-server",
      detail: expect.stringContaining("FILE_DOWNLOAD_FAILED")
    });

    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-subfail-2"),
        jsonResponse({
          output: {
            task_id: "task-subfail-2",
            task_status: "SUCCEEDED",
            results: [
              {
                subtask_status: "FAILED",
                code: "FreeQuotaExhausted",
                message: "Free quota reached limit."
              }
            ]
          }
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {} }
      )
    ).rejects.toMatchObject({
      kind: "asr-quota"
    });
  });

  it("任务终态 FAILED / CANCELED / UNKNOWN 按 code/message 分类", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-failed-quota"),
        jsonResponse({
          output: {
            task_id: "task-failed-quota",
            task_status: "FAILED",
            code: "Arrearage",
            message: "Account overdue."
          }
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {} }
      )
    ).rejects.toMatchObject({ kind: "asr-quota" });

    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-canceled"),
        jsonResponse({
          output: {
            task_id: "task-canceled",
            task_status: "CANCELED",
            message: "Task canceled by system."
          }
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {} }
      )
    ).rejects.toMatchObject({ kind: "asr-server" });

    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-throttled"),
        jsonResponse({
          output: {
            task_id: "task-throttled",
            task_status: "FAILED",
            code: "Throttling",
            message: "Too many concurrent tasks."
          }
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {} }
      )
    ).rejects.toMatchObject({ kind: "asr-ratelimit" });
  });

  it("预签名转写结果 URL 返回 404 时归类为 asr-server 而非 no-asr-config", async () => {
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse({ upload_dir: "/dashscope-instant/uid/dir/" }),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-res-404"),
        jsonResponse({
          output: {
            task_id: "task-res-404",
            task_status: "SUCCEEDED",
            results: [
              {
                subtask_status: "SUCCEEDED",
                transcription_url: "https://dashscope-result-wlcb.oss-cn-wulanchabu.aliyuncs.com/missing.json"
              }
            ]
          }
        }),
        new Response("<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>", {
          status: 404
        })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {}, now: () => 1700000000002, randomId: () => "k1" }
      )
    ).rejects.toMatchObject({
      status: 404,
      kind: "asr-server"
    });
  });

  it("OSS 503 与 404 XML 含 <HostId>...oss-cn-beijing 时不得误判为 asr-auth", async () => {
    const oss503Xml =
      "<Error><Code>ServiceUnavailable</Code><Message>Please reduce your request rate.</Message><HostId>dashscope-file-mgr.oss-cn-beijing.aliyuncs.com</HostId></Error>";
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response(oss503Xml, { status: 503 })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {}, now: () => 1700000000003, randomId: () => "k503" }
      )
    ).rejects.toMatchObject({
      status: 503,
      kind: "asr-server"
    });

    const oss404Xml =
      "<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message><HostId>dashscope-file-mgr.oss-cn-beijing.aliyuncs.com</HostId></Error>";
    vi.stubGlobal(
      "fetch",
      createSequenceFetch([
        makePolicyResponse(),
        new Response("", { status: 200 }),
        makeSubmitResponse("task-oss-404"),
        jsonResponse({
          output: {
            task_id: "task-oss-404",
            task_status: "SUCCEEDED",
            results: [
              {
                subtask_status: "SUCCEEDED",
                transcription_url: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/missing.json"
              }
            ]
          }
        }),
        new Response(oss404Xml, { status: 404 })
      ])
    );

    await expect(
      transcribeDashScopeParaformer(
        { wavBlob: makeWavBlob(), provider: makeProvider() },
        { sleep: async () => {}, now: () => 1700000000004, randomId: () => "k404" }
      )
    ).rejects.toMatchObject({
      status: 404,
      kind: "asr-server"
    });
  });

  it("fetch 抛出网络异常时附加 kind=asr-network", async () => {
    vi.stubGlobal("fetch", createSequenceFetch([new TypeError("Failed to fetch")]));

    await expect(
      transcribeDashScopeParaformer({ wavBlob: makeWavBlob(), provider: makeProvider() })
    ).rejects.toMatchObject({ kind: "asr-network" });
  });

  it("normalizeDashScopeTranscriptPayload 忽略无效句子并钳位异常毫秒边界", () => {
    expect(normalizeDashScopeTranscriptPayload(null)).toEqual({ text: "" });
    expect(normalizeDashScopeTranscriptPayload({ transcripts: [] })).toEqual({ text: "" });
    expect(
      normalizeDashScopeTranscriptPayload({
        transcripts: [
          {
            sentences: [
              { begin_time: -50, end_time: 100, text: "第一句", words: [{ begin_time: -20, end_time: 50, text: "第一" }] },
              { begin_time: 500, end_time: 300, text: "倒置时间" },
              { begin_time: "bad", end_time: 1000, text: "无效时间" },
              { begin_time: 1000, end_time: 1200, text: "   " }
            ]
          }
        ]
      })
    ).toEqual({
      text: "第一句 倒置时间 无效时间",
      segments: [
        { start: 0, end: 0.1, text: "第一句" },
        { start: 0.5, end: 0.5, text: "倒置时间" }
      ],
      words: [{ word: "第一", start: 0, end: 0.05 }]
    });
  });
});
