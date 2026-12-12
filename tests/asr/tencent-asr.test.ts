import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_FREE_ENGINES,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_PRESET_ID,
  TENCENT_ASR_UI_ENGINES
} from "@biliscript/core/settings/presets";
import type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import { asrProviderStore } from "../../apps/extension/src/asr/asr-provider-store.js";
import {
  TENCENT_ASR_MAX_BASE64_BYTES,
  TENCENT_ASR_QUOTA_ERROR_MESSAGE,
  TENCENT_FLASH_APPID_FORMAT_ERROR_MESSAGE,
  TENCENT_FLASH_AUTH_ERROR_MESSAGE,
  inferTencentEngineFromMetadata,
  isTencentFlashSupportedEngine,
  resolveTencentFlashWordInfo,
  resolveTencentFreeEngine,
  resolveTencentResTextFormat,
  signTencentFlashRequest,
  signTencentTc3Request,
  transcribeTencentAsr as rawTranscribeTencentAsr,
  type TencentAsrRuntimeOptions
} from "@biliscript/core/asr/adapters/tencent-asr";
import type { AsrTranscribeArgs, TranscriptionResult } from "@biliscript/core/asr/protocol";
import {
  TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE,
  defaultTencentFlashQuotaStore,
  formatLocalYearMonth,
  getTencentFlashExhaustedMonthMemory,
  markTencentFlashExhaustedMonth,
  readTencentFlashExhaustedMonthFromStorage,
  resetTencentFlashExhaustedMonthMemory
} from "../../apps/extension/src/asr/tencent-flash-quota.js";
import { buildChunkPlan, encodeWav } from "@biliscript/core/asr/chunker";
import { synthesizeChunk } from "../../apps/extension/src/asr/pipeline.js";
import {
  decodeTencentCredentials,
  encodeTencentCredentials,
  encodeTencentCredentialsDraft,
  hasValidTencentCredentials,
  mergeTencentCredentials
} from "@biliscript/core/asr/tencent-credentials";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

function transcribeTencentAsr(
  args: AsrTranscribeArgs,
  options: Omit<TencentAsrRuntimeOptions, "http"> & { fetchImpl?: typeof fetch } = {}
): Promise<TranscriptionResult> {
  const { fetchImpl, flashQuotaStore, ...rest } = options;
  return rawTranscribeTencentAsr(args, {
    ...rest,
    http: createBrowserHttpStreamPort(fetchImpl ? { fetchImpl } : {}),
    flashQuotaStore: flashQuotaStore ?? defaultTencentFlashQuotaStore
  });
}

function makeProvider(
  overrides: Partial<AsrProvider & { apiKey: string; language?: string }> = {}
): AsrProvider & { apiKey: string; language?: string } {
  return {
    id: "asr_tx",
    presetId: TENCENT_ASR_PRESET_ID,
    name: "腾讯云 ASR",
    type: "tencent-asr",
    baseUrl: TENCENT_ASR_BASE_URL,
    model: "16k_zh",
    supportsTimestamps: true,
    enabled: true,
    apiKey: encodeTencentCredentials({ secretId: "AKID_TEST_ID", secretKey: "SECRET_TEST_KEY" }),
    ...overrides
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function makeSmallWavBlob(seconds = 1): Blob {
  return encodeWav(new Float32Array(Math.max(1, Math.round(seconds * 16000))), 16000);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

describe("signTencentTc3Request (TC3-HMAC-SHA256)", () => {
  it("与固定时间戳及载荷的确定性 TC3-HMAC-SHA256 签名向量完全一致", async () => {
    const payload = JSON.stringify({
      EngineModelType: "16k_zh",
      ChannelNum: 1,
      ResTextFormat: 2,
      SourceType: 1,
      Data: "UklGRg==",
      DataLen: 4
    });

    const signed = await signTencentTc3Request({
      secretId: "AKIDz8krbsJ5yKBZQpn74WFkmLPx3gnPhESA",
      secretKey: "Gu5t9xGARNpq86cd98joQYCN3Cozk1qA",
      action: "CreateRecTask",
      payload,
      timestamp: 1700000000,
      host: "asr.tencentcloudapi.com"
    });

    const expectedSignature = "156962a106791f312bf33a7e12715183a1a752000b85c417794cec9ed9bf666b";
    const expectedAuthorization = `TC3-HMAC-SHA256 Credential=AKIDz8krbsJ5yKBZQpn74WFkmLPx3gnPhESA/2023-11-14/asr/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=${expectedSignature}`;

    expect(signed.utcDate).toBe("2023-11-14");
    expect(signed.credentialScope).toBe("2023-11-14/asr/tc3_request");
    expect(signed.canonicalRequest).toBe(
      "POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:asr.tencentcloudapi.com\nx-tc-action:createrecTask".replace(
        "createrecTask",
        "createrectask"
      ) + "\n\ncontent-type;host;x-tc-action\nbf85062ceec12e2f177ea2f1ad7f4085f1c58d95b2c6de70b895aa23fbb6e0b3"
    );
    expect(signed.stringToSign).toBe(
      "TC3-HMAC-SHA256\n1700000000\n2023-11-14/asr/tc3_request\n78ddf1be0564e75773a764513a41cbd73832e0f4559170e1f0bce6e7439be649"
    );
    expect(signed.signature).toBe(expectedSignature);
    expect(signed.authorization).toBe(expectedAuthorization);
    expect(signed.headers).toEqual({
      Authorization: expectedAuthorization,
      "Content-Type": "application/json; charset=utf-8",
      Host: "asr.tencentcloudapi.com",
      "X-TC-Action": "CreateRecTask",
      "X-TC-Timestamp": "1700000000",
      "X-TC-Version": "2019-06-14"
    });
  });

  it("支持 DescribeTaskStatus、自定义主机名及腾讯云官方 TC3 文档向量", async () => {
    const signedPoll = await signTencentTc3Request({
      secretId: "AKID_CUSTOM",
      secretKey: "KEY_CUSTOM",
      action: "DescribeTaskStatus",
      payload: JSON.stringify({ TaskId: 987654321 }),
      timestamp: 1712345678,
      host: "asr.ap-shanghai.tencentcloudapi.com"
    });

    expect(signedPoll.signature).toBe("ccd2c12ff77bf33bf70f636371602bb66b91df88061cb03545303cc90490db93");
    expect(signedPoll.headers.Host).toBe("asr.ap-shanghai.tencentcloudapi.com");
    expect(signedPoll.headers["X-TC-Action"]).toBe("DescribeTaskStatus");

    const signedOfficial = await signTencentTc3Request({
      secretId: "AKIDz8krbsJ5yKBZQpn74WFkmLPx3gnPhESA",
      secretKey: "Gu5t9xGARNpq86cd98joQYCN3Cozk1qA",
      action: "DescribeInstances",
      payload: '{"Limit": 1, "Filters": [{"Values": ["\\u672a\\u547d\\u540d"], "Name": "instance-name"}]}',
      timestamp: 1551113065,
      host: "cvm.tencentcloudapi.com",
      service: "cvm",
      version: "2017-03-12"
    });

    expect(signedOfficial.utcDate).toBe("2019-02-25");
    expect(signedOfficial.signature).toBe("2220c8c846efab6e5158c3ae545e315ad80a246c20d35d53b8723eee82f2601d");
  });
});

describe("transcribeTencentAsr", () => {
  it("直传 CreateRecTask（无增值参数、DataLen 为原始字节数）并按阶梯间隔轮询 DescribeTaskStatus 解析句词时间戳", async () => {
    const wavBlob = makeSmallWavBlob(1);
    const expectedRawBytes = new Uint8Array(await wavBlob.arrayBuffer());
    const sleepCalls: number[] = [];
    const progressSpy = vi.fn();

    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 424242 }, RequestId: "req-1" } }))
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { Status: 0, StatusStr: "waiting" } } }))
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { Status: 1, StatusStr: "doing" } } }))
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { Status: 1, StatusStr: "doing" } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              StatusStr: "success",
              Result: "[0:0.100,0:2.500]  你好世界\n[0:3.000,0:5.000]  测试通过",
              ResultDetail: [
                {
                  FinalSentence: "你好世界",
                  StartMs: 100,
                  EndMs: 2500,
                  Words: [
                    { Word: "你好", OffsetStartMs: 0, OffsetEndMs: 900 },
                    { Word: "世界", OffsetStartMs: 900, OffsetEndMs: 2400 }
                  ]
                },
                {
                  FinalSentence: "测试通过",
                  StartMs: 3000,
                  EndMs: 5000,
                  Words: [
                    { Word: "测试", OffsetStartMs: 3000, OffsetEndMs: 3800 },
                    { Word: "通过", OffsetStartMs: 3800, OffsetEndMs: 5000 }
                  ]
                }
              ]
            }
          }
        })
      );

    const result = await transcribeTencentAsr(
      {
        wavBlob,
        durationSec: 5,
        provider: makeProvider({ model: "16k_zh-PY" }),
        onProgress: progressSpy
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000,
        sleep: async (ms) => {
          sleepCalls.push(ms);
        }
      }
    );

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(sleepCalls).toEqual([500, 800, 1000]);
    expect(progressSpy).toHaveBeenCalled();

    const createCall = fetchMock.mock.calls[0];
    expect(createCall?.[0]).toBe("https://asr.tencentcloudapi.com/");
    const createHeaders = createCall?.[1]?.headers as Record<string, string>;
    expect(createHeaders["X-TC-Action"]).toBe("CreateRecTask");
    expect(createHeaders["X-TC-Version"]).toBe("2019-06-14");
    expect(createHeaders["Content-Type"]).toBe("application/json; charset=utf-8");
    expect(createHeaders["X-TC-Timestamp"]).toBe("1700000000");
    expect(createHeaders.Authorization).toContain("TC3-HMAC-SHA256 Credential=AKID_TEST_ID/2023-11-14/asr/tc3_request");

    const createBody = JSON.parse(String(createCall?.[1]?.body)) as Record<string, unknown>;
    expect(Object.keys(createBody).sort()).toEqual([
      "ChannelNum",
      "Data",
      "DataLen",
      "EngineModelType",
      "ResTextFormat",
      "SourceType"
    ]);
    expect(createBody.EngineModelType).toBe("16k_zh-PY");
    expect(createBody.ChannelNum).toBe(1);
    expect(createBody.ResTextFormat).toBe(2);
    expect(createBody.SourceType).toBe(1);
    expect(createBody.DataLen).toBe(expectedRawBytes.byteLength);
    expect(String(createBody.Data).length).toBeGreaterThan(expectedRawBytes.byteLength);
    expect(base64ToBytes(String(createBody.Data))).toEqual(expectedRawBytes);

    const pollCall = fetchMock.mock.calls[1];
    const pollHeaders = pollCall?.[1]?.headers as Record<string, string>;
    expect(pollHeaders["X-TC-Action"]).toBe("DescribeTaskStatus");
    expect(JSON.parse(String(pollCall?.[1]?.body))).toEqual({ TaskId: 424242 });

    expect(result.text).toBe("你好世界测试通过");
    expect(result.segments).toEqual([
      { start: 0.1, end: 2.5, text: "你好世界" },
      { start: 3, end: 5, text: "测试通过" }
    ]);
    expect(result.words).toEqual([
      { word: "你好", start: 0.1, end: 1 },
      { word: "世界", start: 1, end: 2.5 },
      { word: "测试", start: 3, end: 3.8 },
      { word: "通过", start: 3.8, end: 5 }
    ]);
  });

  it("1 秒静音探针返回空 ResultDetail/Result 时正常成功并输出空文本", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 1001 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              Result: "",
              ResultDetail: null
            }
          }
        })
      );

    const result = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        durationSec: 1,
        provider: makeProvider({ model: "" })
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000,
        sleep: async () => {}
      }
    );

    const createBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(createBody.EngineModelType).toBe("16k_zh");
    expect(result).toEqual({ text: "" });
  });

  it("无 ResultDetail 时解析 Data.Result 中的 [start,end] 句级时间轴，纯无时间戳文本才回退纯文本", async () => {
    const timedFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 1002 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              Result: "[0:0.000,0:1.200]  Hello world\n[0:1.300,0:2.400]  from Tencent"
            }
          }
        })
      );

    const timedResult = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        provider: makeProvider({ model: "16k_en" })
      },
      {
        fetchImpl: timedFetch,
        nowSeconds: () => 1700000000,
        sleep: async () => {}
      }
    );

    expect(timedResult).toEqual({
      text: "Hello world from Tencent",
      segments: [
        { start: 0, end: 1.2, text: "Hello world" },
        { start: 1.3, end: 2.4, text: "from Tencent" }
      ]
    });

    const plainFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 1003 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              Result: "No timestamp line one\nNo timestamp line two"
            }
          }
        })
      );

    const plainResult = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        provider: makeProvider({ model: "16k_ja" })
      },
      {
        fetchImpl: plainFetch,
        nowSeconds: () => 1700000000,
        sleep: async () => {}
      }
    );

    expect(plainResult).toEqual({
      text: "No timestamp line one No timestamp line two"
    });
  });

  it("支持全部 20 个免费 16k 通用引擎并按引擎动态切换 ResTextFormat (2 vs 0)", async () => {
    const format2Engines = new Set(["16k_zh", "16k_zh-PY", "16k_en", "16k_yue", "16k_zh-TW"]);

    for (const engine of TENCENT_ASR_FREE_ENGINES) {
      const expectedFormat = format2Engines.has(engine) ? 2 : 0;
      expect(resolveTencentResTextFormat(engine)).toBe(expectedFormat);

      const fetchMock = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 2001 } } }))
        .mockResolvedValueOnce(
          makeJsonResponse({
            Response: {
              Data: {
                Status: 2,
                Result: "[0:0.000,0:1.500] sample",
                ResultDetail: null
              }
            }
          })
        );

      const result = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeProvider({ model: engine })
        },
        {
          fetchImpl: fetchMock,
          nowSeconds: () => 1700000000,
          sleep: async () => {}
        }
      );

      const createBody: unknown = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(createBody).toMatchObject({
        EngineModelType: engine,
        ResTextFormat: expectedFormat
      });
      expect(result.segments).toEqual([{ start: 0, end: 1.5, text: "sample" }]);
    }
  });

  it("ResTextFormat=0 兼容分秒/时分秒/说话人列/跨行续行与时长钳位，并在分片合成时精准叠加 startSec 偏移", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 3001 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              Result: [
                "[0:0.000,0:3.280]  こんにちは世界",
                "続きのテキスト",
                "[0:58.500,1:02.250,0]  跨分钟句子",
                "[0:01:05.000,0:01:12.500]  带小时时间轴"
              ].join("\n"),
              ResultDetail: []
            }
          }
        })
      );

    const result = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        durationSec: 70,
        provider: makeProvider({ model: "16k_ja" })
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000,
        sleep: async () => {}
      }
    );

    const createBody: unknown = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(createBody).toMatchObject({
      EngineModelType: "16k_ja",
      ResTextFormat: 0
    });
    expect(result).toEqual({
      text: "こんにちは世界続きのテキスト跨分钟句子带小时时间轴",
      segments: [
        { start: 0, end: 3.28, text: "こんにちは世界続きのテキスト" },
        { start: 58.5, end: 62.25, text: "跨分钟句子" },
        { start: 65, end: 70, text: "带小时时间轴" }
      ]
    });

    const shifted = synthesizeChunk({
      startSec: 120,
      durationSec: 70,
      result
    });
    expect(shifted).toEqual([
      { from: 120, to: 123.28, content: "こんにちは世界続きのテキスト" },
      { from: 178.5, to: 182.25, content: "跨分钟句子" },
      { from: 185, to: 190, content: "带小时时间轴" }
    ]);
  });

  it("轮询过程中收到 AbortSignal 立即中止并不再发请求", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 777 } } }))
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { Status: 1 } } }));

    const pending = transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        provider: makeProvider(),
        signal: controller.signal
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000,
        pollDelaysMs: [10_000]
      }
    );

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("严格校验免费通用引擎白名单：拦截付费大模型引擎与 8k 电话引擎且零网络请求", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const blockedModels = [
      "16k_zh_en_2.0",
      "16k_zh_en",
      "16k_multi_lang",
      "16k_en_large",
      "16k_zh_large",
      "8k_zh_large",
      "16k_zh_dialect",
      "8k_zh",
      "8k_en"
    ];

    for (const model of blockedModels) {
      await expect(
        transcribeTencentAsr(
          {
            wavBlob: makeSmallWavBlob(1),
            provider: makeProvider({ model })
          },
          { fetchImpl: fetchMock }
        )
      ).rejects.toMatchObject({
        kind: "no-asr-config"
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("缺少 SecretId 或 SecretKey 时拒绝发请求并归类为 asr-auth", async () => {
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          provider: makeProvider({ apiKey: encodeTencentCredentials({ secretId: "AKID_ONLY", secretKey: "" }) })
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({ kind: "asr-auth" });

    await expect(
      transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          provider: makeProvider({ apiKey: "" })
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({ kind: "asr-auth" });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("音频 Base64 体积超出 5MB 上限时拦截发请求并归类为 asr-media", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const oversizedBlob = new Blob([new Uint8Array(4_000_000)], { type: "audio/wav" });

    await expect(
      transcribeTencentAsr(
        {
          wavBlob: oversizedBlob,
          provider: makeProvider()
        },
        { fetchImpl: fetchMock }
      )
    ).rejects.toMatchObject({ kind: "asr-media" });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("HTTP 200 Response.Error 精准归类：免费额度耗尽 / 鉴权失败 / 限流 / 任务失败 / 网络失败", async () => {
    const quotaFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        Response: {
          Error: {
            Code: "FailedOperation.UserHasNoFreeAmount",
            Message: "User has no free amount."
          }
        }
      })
    );
    await expect(
      transcribeTencentAsr({ wavBlob: makeSmallWavBlob(1), provider: makeProvider() }, { fetchImpl: quotaFetch })
    ).rejects.toMatchObject({
      kind: "asr-quota",
      message: TENCENT_ASR_QUOTA_ERROR_MESSAGE
    });

    const authFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        Response: {
          Error: {
            Code: "AuthFailure.SignatureFailure",
            Message: "The provided credentials could not be validated."
          }
        }
      })
    );
    await expect(
      transcribeTencentAsr({ wavBlob: makeSmallWavBlob(1), provider: makeProvider() }, { fetchImpl: authFetch })
    ).rejects.toMatchObject({ kind: "asr-auth" });

    const rateFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        Response: {
          Error: {
            Code: "RequestLimitExceeded",
            Message: "Request rate limit exceeded."
          }
        }
      })
    );
    await expect(
      transcribeTencentAsr({ wavBlob: makeSmallWavBlob(1), provider: makeProvider() }, { fetchImpl: rateFetch })
    ).rejects.toMatchObject({ kind: "asr-ratelimit" });

    const status3Fetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 909 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 3,
              ErrorMsg: "FailedOperation.UserHasNoFreeAmount: no free quota"
            }
          }
        })
      );
    await expect(
      transcribeTencentAsr(
        { wavBlob: makeSmallWavBlob(1), provider: makeProvider() },
        { fetchImpl: status3Fetch, sleep: async () => {} }
      )
    ).rejects.toMatchObject({ kind: "asr-quota" });

    const networkFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(
      transcribeTencentAsr({ wavBlob: makeSmallWavBlob(1), provider: makeProvider() }, { fetchImpl: networkFetch })
    ).rejects.toMatchObject({ kind: "asr-network" });
  });
});

describe("腾讯云分片计划与 5MB Base64 预算 + 双凭证编解码", () => {
  it("buildChunkPlan('tencent-asr') 分片时长 <= 120s 且满片 WAV 的 Base64 严格小于 5MB", async () => {
    const plan = buildChunkPlan("tencent-asr");
    expect(plan.firstChunkSeconds).toBeGreaterThan(0);
    expect(plan.firstChunkSeconds).toBeLessThanOrEqual(120);
    expect(plan.chunkSeconds).toBeGreaterThan(0);
    expect(plan.chunkSeconds).toBeLessThanOrEqual(120);

    const fullChunkWav = encodeWav(new Float32Array(plan.chunkSeconds * 16000), 16000);
    const rawLen = (await fullChunkWav.arrayBuffer()).byteLength;
    const base64Len = Math.ceil(rawLen / 3) * 4;
    expect(base64Len).toBeLessThan(TENCENT_ASR_MAX_BASE64_BYTES);
    expect(TENCENT_ASR_FREE_ENGINES).toEqual([
      "16k_zh",
      "16k_zh-PY",
      "16k_en",
      "16k_yue",
      "16k_zh-TW",
      "16k_zh_medical",
      "16k_ja",
      "16k_ko",
      "16k_vi",
      "16k_ms",
      "16k_id",
      "16k_fil",
      "16k_th",
      "16k_pt",
      "16k_tr",
      "16k_ar",
      "16k_es",
      "16k_hi",
      "16k_fr",
      "16k_de"
    ]);
    expect(TENCENT_ASR_UI_ENGINES).toEqual([
      TENCENT_ASR_AUTO_ENGINE,
      "16k_zh",
      "16k_zh-PY",
      "16k_en",
      "16k_ja",
      "16k_ko",
      "16k_yue"
    ]);
    const tencentPreset = ASR_PROVIDER_PRESETS.find((preset) => preset.id === TENCENT_ASR_PRESET_ID);
    expect(tencentPreset?.model).toBe(TENCENT_ASR_AUTO_ENGINE);
  });

  it("auto 语种启发式路由：按纯文字脚本区分日/韩/英/中，避免单「の」误判与中文关键词猜测，且标题优先于简介", () => {
    expect(inferTencentEngineFromMetadata({ title: "【歌ってみた】夜に駆ける / YOASOBI" })).toBe("16k_ja");
    expect(inferTencentEngineFromMetadata({ title: "日本語の勉強をしよう！初心者向け" })).toBe("16k_ja");
    expect(inferTencentEngineFromMetadata({ title: "【速報】新幹線の新型車両が登場" })).toBe("16k_ja");
    expect(inferTencentEngineFromMetadata({ title: "React + TypeScript で作るWebアプリ完全ガイド" })).toBe("16k_ja");

    expect(inferTencentEngineFromMetadata({ title: "某某の日常" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "我的のVlog" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "关于我の周末旅行の记录" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "【深度解析】为什么《推しの子》这部番剧能火遍全网" })).toBe("16k_zh");

    expect(inferTencentEngineFromMetadata({ title: "한국어 공부 브이로그" })).toBe("16k_ko");
    expect(inferTencentEngineFromMetadata({ title: "[MV] IU(아이유) - 밤편지 (Through the Night)" })).toBe("16k_ko");
    expect(inferTencentEngineFromMetadata({ title: "如何用韩语说「안녕」以及日常打招呼用语教学" })).toBe("16k_zh");

    expect(inferTencentEngineFromMetadata({ title: "How to Build a Compiler in TypeScript (2025) 🚀" })).toBe("16k_en");
    expect(inferTencentEngineFromMetadata({ title: "Quantum Mechanics: α-Decay Explained" })).toBe("16k_en");
    expect(inferTencentEngineFromMetadata({ title: "https://example.com/en/video 2025-01-01" })).toBe("16k_zh");

    expect(inferTencentEngineFromMetadata({ title: "TypeScript 5.8 新特性详解" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "【生肉】英语听力精讲：每日10分钟英语口语练习" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "【熟肉】日语N1备考与生肉啃读技巧" })).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "Привет мир MV" })).toBe("16k_zh");

    expect(
      inferTencentEngineFromMetadata({
        title: "今天聊聊前端框架",
        description: "In this video we talk about React, Vue, Svelte, and modern web engineering."
      })
    ).toBe("16k_zh");
    expect(
      inferTencentEngineFromMetadata({
        title: "【歌ってみた】夜に駆ける",
        description: "搬运自外网，这是一段很长的中文搬运说明与三连求关注文案。"
      })
    ).toBe("16k_ja");
    expect(
      inferTencentEngineFromMetadata({
        title: "Building a Rust Compiler from Scratch",
        description: "这是一段很长的中文搬运介绍，介绍如何从零构建编译器。"
      })
    ).toBe("16k_en");

    expect(
      inferTencentEngineFromMetadata({
        title: "2025-03-01 #12 🎬",
        description: "日本語の解説動画です。ゆっくり見ていってください。"
      })
    ).toBe("16k_ja");
    expect(
      inferTencentEngineFromMetadata({
        title: "P1",
        description: "한국어 브이로그입니다. 오늘 서울에 갔어요."
      })
    ).toBe("16k_ko");
    expect(
      inferTencentEngineFromMetadata({
        title: "",
        description: "Complete Guide to Distributed Consensus Algorithms"
      })
    ).toBe("16k_en");

    expect(inferTencentEngineFromMetadata(undefined)).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({})).toBe("16k_zh");
    expect(inferTencentEngineFromMetadata({ title: "2025-01-01 🔥🔥🔥" })).toBe("16k_zh");
  });

  it("resolveTencentFreeEngine 与 transcribeTencentAsr：auto 按元数据动态选型且无元数据安全落 16k_zh，具体引擎跳过启发式，非免费引擎仍拦截", async () => {
    expect(resolveTencentFreeEngine("auto", { title: "日本語のテスト動画です" })).toBe("16k_ja");
    expect(resolveTencentFreeEngine("", { title: "Building a Rust Compiler" })).toBe("16k_en");
    expect(resolveTencentFreeEngine("auto")).toBe("16k_zh");
    expect(resolveTencentFreeEngine("16k_en", { title: "日本語のテスト動画です" })).toBe("16k_en");
    expect(resolveTencentFreeEngine("16k_de", { title: "한국어 브이로그" })).toBe("16k_de");
    expect(() => resolveTencentFreeEngine("16k_zh_large", { title: "Hello World" })).toThrow("已拦截非免费引擎");
    expect(() => resolveTencentFreeEngine("8k_zh", { title: "Hello World" })).toThrow("已拦截非免费引擎");

    const cases: Array<{
      model: string;
      videoMeta?: { title?: string; description?: string };
      expectedEngine: string;
      expectedFormat: 0 | 2;
    }> = [
      {
        model: "auto",
        videoMeta: { title: "【歌ってみた】夜に駆ける / YOASOBI" },
        expectedEngine: "16k_ja",
        expectedFormat: 0
      },
      {
        model: "auto",
        videoMeta: { title: "How to Build a Compiler in TypeScript" },
        expectedEngine: "16k_en",
        expectedFormat: 2
      },
      {
        model: "auto",
        expectedEngine: "16k_zh",
        expectedFormat: 2
      },
      {
        model: "16k_zh-PY",
        videoMeta: { title: "How to Build a Compiler in TypeScript" },
        expectedEngine: "16k_zh-PY",
        expectedFormat: 2
      }
    ];

    for (const item of cases) {
      const fetchMock = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 5001 } } }))
        .mockResolvedValueOnce(
          makeJsonResponse({
            Response: {
              Data: {
                Status: 2,
                Result: "[0:0.000,0:1.000] ok",
                ResultDetail: []
              }
            }
          })
        );

      await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeProvider({ model: item.model }),
          ...(item.videoMeta ? { videoMeta: item.videoMeta } : {})
        },
        {
          fetchImpl: fetchMock,
          nowSeconds: () => 1700000000,
          sleep: async () => {}
        }
      );

      const createBody: unknown = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(createBody).toMatchObject({
        EngineModelType: item.expectedEngine,
        ResTextFormat: item.expectedFormat
      });
    }
  });

  it("tencent-credentials 支持编码、解码、合法性校验与局部单字段合并", () => {
    const encoded = encodeTencentCredentials({ secretId: " id-1 ", secretKey: " key-1 " });
    expect(decodeTencentCredentials(encoded)).toEqual({ secretId: "id-1", secretKey: "key-1" });
    expect(hasValidTencentCredentials(encoded)).toBe(true);
    expect(hasValidTencentCredentials(encodeTencentCredentials({ secretId: "id-1", secretKey: "" }))).toBe(false);
    expect(encodeTencentCredentials({ secretId: "", secretKey: "" })).toBe("");

    expect(
      decodeTencentCredentials(mergeTencentCredentials({ secretId: "id-2", secretKey: "" }, encoded))
    ).toEqual({ secretId: "id-2", secretKey: "key-1" });
    expect(
      decodeTencentCredentials(mergeTencentCredentials({ secretId: "", secretKey: "key-2" }, encoded))
    ).toEqual({ secretId: "id-1", secretKey: "key-2" });
    expect(decodeTencentCredentials(mergeTencentCredentials("", encoded))).toEqual({
      secretId: "id-1",
      secretKey: "key-1"
    });

    const withAppId = encodeTencentCredentials({
      secretId: " id-1 ",
      secretKey: " key-1 ",
      appId: " 1251234567 "
    });
    expect(decodeTencentCredentials(withAppId)).toEqual({
      secretId: "id-1",
      secretKey: "key-1",
      appId: "1251234567"
    });
    expect(
      decodeTencentCredentials(
        mergeTencentCredentials(
          encodeTencentCredentialsDraft({ secretId: "", secretKey: "", appId: "1309876543" }),
          encoded
        )
      )
    ).toEqual({
      secretId: "id-1",
      secretKey: "key-1",
      appId: "1309876543"
    });
    expect(
      decodeTencentCredentials(
        mergeTencentCredentials(
          encodeTencentCredentialsDraft({ secretId: "", secretKey: "", appId: "" }),
          withAppId
        )
      )
    ).toEqual({
      secretId: "id-1",
      secretKey: "key-1"
    });
  });
});

describe("腾讯云极速版同步直传、HMAC-SHA1 签名、精准回退与按月耗尽缓存 (#150b)", () => {
  beforeEach(async () => {
    resetTencentFlashExhaustedMonthMemory();
    await chrome.storage.local.remove(TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE);
  });

  function makeFlashProvider(
    overrides: Partial<AsrProvider & { apiKey: string; language?: string }> = {}
  ): AsrProvider & { apiKey: string; language?: string } {
    return makeProvider({
      apiKey: encodeTencentCredentials({
        secretId: "AKID_FLASH_ID",
        secretKey: "SECRET_FLASH_KEY",
        appId: "1250000001"
      }),
      ...overrides
    });
  }

  function mockStandardSuccess(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, text = "标准版结果"): void {
    fetchMock
      .mockResolvedValueOnce(makeJsonResponse({ Response: { Data: { TaskId: 8801 } } }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          Response: {
            Data: {
              Status: 2,
              Result: `[0:0.000,0:1.500]  ${text}`,
              ResultDetail: []
            }
          }
        })
      );
  }

  it("未填写 AppID 时完全走标准版，零极速版请求", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    mockStandardSuccess(fetchMock, "仅标准版");

    const result = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        durationSec: 2,
        provider: makeProvider({ model: "16k_zh" })
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000,
        sleep: async () => {}
      }
    );

    expect(result.text).toBe("仅标准版");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).toContain("asr.tencentcloudapi.com");
      expect(String(url)).not.toContain("asr.cloud.tencent.com");
    }
  });

  it("极速版 HMAC-SHA1 签名确定性校验：Query 字典序、Authorization 与二进制直传请求头", async () => {
    const signed = await signTencentFlashRequest({
      appId: "1250000001",
      secretId: "AKIDz8krbsJ5yKBZQpn74WFkmLPx3gnPhESA",
      secretKey: "Gu5t9xGARNpq86cd98joQYCN3Cozk1qA",
      engineType: "16k_zh",
      voiceFormat: "wav",
      timestamp: 1700000000,
      firstChannelOnly: 1,
      wordInfo: 2
    });

    const expectedQuery =
      "engine_type=16k_zh&first_channel_only=1&secretid=AKIDz8krbsJ5yKBZQpn74WFkmLPx3gnPhESA&timestamp=1700000000&voice_format=wav&word_info=2";
    const expectedSignSource = `POSTasr.cloud.tencent.com/asr/flash/v1/1250000001?${expectedQuery}`;
    const expectedAuth = "nMWeaEXhnTPTHpOQopTRnX1sLgw=";

    expect(signed.queryString).toBe(expectedQuery);
    expect(signed.signSource).toBe(expectedSignSource);
    expect(signed.authorization).toBe(expectedAuth);
    expect(signed.requestUrl).toBe(`https://asr.cloud.tencent.com/asr/flash/v1/1250000001?${expectedQuery}`);
    expect(signed.headers).toEqual({
      Authorization: expectedAuth,
      "Content-Type": "application/octet-stream"
    });
    expect(signed.queryString).not.toContain("Authorization");
  });

  it("极速版同步直传解析 flash_result 句词时间戳、时长钳位、分片偏移叠加与 text 回退", async () => {
    const wavBlob = makeSmallWavBlob(1);
    const expectedBytes = new Uint8Array(await wavBlob.arrayBuffer());
    const progressSpy = vi.fn();

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        code: 0,
        message: "",
        request_id: "flash-req-1",
        audio_duration: 4200,
        flash_result: [
          {
            channel_id: 0,
            text: "腾讯云极速版同步直传。",
            sentence_list: [
              {
                text: "腾讯云极速版",
                start_time: 100,
                end_time: 1800,
                speaker_id: 0,
                word_list: [
                  { word: "腾讯云", start_time: 100, end_time: 900 },
                  { word: "极速版", start_time: 900, end_time: 1800 }
                ]
              },
              {
                text: "同步直传。",
                start_time: 2000,
                end_time: 4500,
                speaker_id: 0,
                word_list: [
                  { word: "同步", start_time: 2000, end_time: 2900 },
                  { word: "直传。", start_time: 2900, end_time: 4500 }
                ]
              }
            ]
          }
        ]
      })
    );

    const result = await transcribeTencentAsr(
      {
        wavBlob,
        durationSec: 4,
        provider: makeFlashProvider({ model: "16k_zh" }),
        onProgress: progressSpy
      },
      {
        fetchImpl: fetchMock,
        nowSeconds: () => 1700000000
      }
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(progressSpy).toHaveBeenCalled();

    const callUrl = String(fetchMock.mock.calls[0]?.[0] ?? "");
    const callInit = fetchMock.mock.calls[0]?.[1];
    expect(callUrl).toContain("https://asr.cloud.tencent.com/asr/flash/v1/1250000001?");
    expect(callUrl).toContain("engine_type=16k_zh");
    expect(callUrl).toContain("first_channel_only=1");
    expect(callUrl).toContain("voice_format=wav");
    expect(callUrl).toContain("word_info=2");
    expect(callInit?.method).toBe("POST");
    const reqHeaders = callInit?.headers;
    const contentType =
      reqHeaders && typeof reqHeaders === "object" && "Content-Type" in reqHeaders
        ? reqHeaders["Content-Type"]
        : "";
    const authHeader =
      reqHeaders && typeof reqHeaders === "object" && "Authorization" in reqHeaders
        ? reqHeaders.Authorization
        : "";
    expect(contentType).toBe("application/octet-stream");
    expect(String(authHeader).length).toBeGreaterThan(0);
    expect(callInit?.body).toBeInstanceOf(Uint8Array);
    expect(callInit?.body).toEqual(expectedBytes);

    expect(result).toEqual({
      text: "腾讯云极速版同步直传。",
      segments: [
        { start: 0.1, end: 1.8, text: "腾讯云极速版" },
        { start: 2, end: 4, text: "同步直传。" }
      ],
      words: [
        { word: "腾讯云", start: 0.1, end: 0.9 },
        { word: "极速版", start: 0.9, end: 1.8 },
        { word: "同步", start: 2, end: 2.9 },
        { word: "直传。", start: 2.9, end: 4 }
      ]
    });

    const shifted = synthesizeChunk({ startSec: 15, durationSec: 4, result });
    expect(shifted).toEqual([
      {
        from: 15.1,
        to: 16.8,
        content: "腾讯云极速版",
        words: [
          { word: "腾讯云", start: 15.1, end: 15.9 },
          { word: "极速版", start: 15.9, end: 16.8 }
        ]
      },
      {
        from: 17,
        to: 19,
        content: "同步直传。",
        words: [
          { word: "同步", start: 17, end: 17.9 },
          { word: "直传。", start: 17.9, end: 19 }
        ]
      }
    ]);

    const textOnlyFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        code: 0,
        message: "",
        flash_result: [
          {
            channel_id: 0,
            text: "仅纯文本兜底",
            sentence_list: []
          }
        ]
      })
    );
    const fallbackTextResult = await transcribeTencentAsr(
      {
        wavBlob,
        durationSec: 2,
        provider: makeFlashProvider({ model: "16k_zh" })
      },
      {
        fetchImpl: textOnlyFetch,
        nowSeconds: () => 1700000000
      }
    );
    expect(fallbackTextResult).toEqual({ text: "仅纯文本兜底" });
  });

  it("仅标准版支持引擎（16k_zh-TW、16k_zh_medical）有 AppID 仍直走标准版；auto 解析为 16k_ja 等 18 个极速版引擎走极速版", async () => {
    expect(isTencentFlashSupportedEngine("16k_zh-TW")).toBe(false);
    expect(isTencentFlashSupportedEngine("16k_zh_medical")).toBe(false);
    expect(isTencentFlashSupportedEngine("16k_ja")).toBe(true);
    expect(isTencentFlashSupportedEngine("16k_zh")).toBe(true);
    expect(resolveTencentFlashWordInfo("16k_zh")).toBe(2);
    expect(resolveTencentFlashWordInfo("16k_ja")).toBe(0);

    for (const stdOnlyEngine of ["16k_zh-TW", "16k_zh_medical"] as const) {
      const fetchMock = vi.fn<typeof fetch>();
      mockStandardSuccess(fetchMock, `std:${stdOnlyEngine}`);

      const result = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeFlashProvider({ model: stdOnlyEngine })
        },
        {
          fetchImpl: fetchMock,
          nowSeconds: () => 1700000000,
          sleep: async () => {}
        }
      );

      expect(result.text).toBe(`std:${stdOnlyEngine}`);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain("asr.tencentcloudapi.com");
    }

    const jaFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        code: 0,
        message: "",
        flash_result: [
          {
            channel_id: 0,
            text: "こんにちは世界",
            sentence_list: [{ text: "こんにちは世界", start_time: 0, end_time: 1200 }]
          }
        ]
      })
    );

    const jaResult = await transcribeTencentAsr(
      {
        wavBlob: makeSmallWavBlob(1),
        durationSec: 2,
        provider: makeFlashProvider({ model: "auto" }),
        videoMeta: { title: "【歌ってみた】夜に駆ける / YOASOBI" }
      },
      {
        fetchImpl: jaFetch,
        nowSeconds: () => 1700000000
      }
    );

    expect(jaResult).toEqual({
      text: "こんにちは世界",
      segments: [{ start: 0, end: 1.2, text: "こんにちは世界" }]
    });
    expect(jaFetch).toHaveBeenCalledTimes(1);
    const jaUrl = String(jaFetch.mock.calls[0]?.[0]);
    expect(jaUrl).toContain("https://asr.cloud.tencent.com/asr/flash/v1/1250000001?");
    expect(jaUrl).toContain("engine_type=16k_ja");
    expect(jaUrl).toContain("word_info=0");
  });

  it("极速版返回 4004（免费额度耗尽）或 4003（服务未开通）时当前分片无感回退标准版，当月持久化并跨月自动恢复", async () => {
    const dec15Sec = Math.floor(new Date(2026, 11, 15, 12, 0, 0).getTime() / 1000);
    const dec31Sec = Math.floor(new Date(2026, 11, 31, 23, 59, 0).getTime() / 1000);
    const jan01Sec = Math.floor(new Date(2027, 0, 1, 0, 1, 0).getTime() / 1000);

    for (const fallbackCode of [4004, 4003] as const) {
      resetTencentFlashExhaustedMonthMemory();
      await chrome.storage.local.remove(TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE);

      const fetchChunk0 = vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeJsonResponse({
          code: fallbackCode,
          message:
            fallbackCode === 4004
              ? "AppID 资源包耗尽，请开通后付费或者购买资源包"
              : "AppID 服务未开通，请前往腾讯云语音识别控制台开通对应服务"
        })
      );
      mockStandardSuccess(fetchChunk0, `回退成功-${fallbackCode}`);

      const res0 = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeFlashProvider({ model: "16k_zh" })
        },
        {
          fetchImpl: fetchChunk0,
          nowSeconds: () => dec15Sec,
          sleep: async () => {}
        }
      );

      expect(res0.text).toBe(`回退成功-${fallbackCode}`);
      expect(fetchChunk0).toHaveBeenCalledTimes(3);
      expect(String(fetchChunk0.mock.calls[0]?.[0])).toContain("asr.cloud.tencent.com");
      expect(String(fetchChunk0.mock.calls[1]?.[0])).toContain("asr.tencentcloudapi.com");
      expect(getTencentFlashExhaustedMonthMemory()).toBe("2026-12");
      expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("2026-12");

      const fetchChunk1SameMonth = vi.fn<typeof fetch>();
      mockStandardSuccess(fetchChunk1SameMonth, "同月后续分片直走标准版");

      const res1 = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeFlashProvider({ model: "16k_zh" })
        },
        {
          fetchImpl: fetchChunk1SameMonth,
          nowSeconds: () => dec31Sec,
          sleep: async () => {}
        }
      );

      expect(res1.text).toBe("同月后续分片直走标准版");
      expect(fetchChunk1SameMonth).toHaveBeenCalledTimes(2);
      expect(String(fetchChunk1SameMonth.mock.calls[0]?.[0])).toContain("asr.tencentcloudapi.com");

      resetTencentFlashExhaustedMonthMemory();
      const fetchNewVideoSameMonth = vi.fn<typeof fetch>();
      mockStandardSuccess(fetchNewVideoSameMonth, "重启后同月新视频直走标准版");

      const res2 = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeFlashProvider({ model: "16k_zh" })
        },
        {
          fetchImpl: fetchNewVideoSameMonth,
          nowSeconds: () => dec31Sec,
          sleep: async () => {}
        }
      );
      expect(res2.text).toBe("重启后同月新视频直走标准版");
      expect(fetchNewVideoSameMonth).toHaveBeenCalledTimes(2);
      expect(String(fetchNewVideoSameMonth.mock.calls[0]?.[0])).toContain("asr.tencentcloudapi.com");

      const fetchNextMonth = vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeJsonResponse({
          code: 0,
          message: "",
          flash_result: [
            {
              channel_id: 0,
              text: "次月恢复极速版",
              sentence_list: [{ text: "次月恢复极速版", start_time: 0, end_time: 1000 }]
            }
          ]
        })
      );

      const resNext = await transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          durationSec: 2,
          provider: makeFlashProvider({ model: "16k_zh" })
        },
        {
          fetchImpl: fetchNextMonth,
          nowSeconds: () => jan01Sec,
          sleep: async () => {}
        }
      );

      expect(resNext.text).toBe("次月恢复极速版");
      expect(fetchNextMonth).toHaveBeenCalledTimes(1);
      expect(String(fetchNextMonth.mock.calls[0]?.[0])).toContain("asr.cloud.tencent.com");
    }
  });

  it("极速版鉴权/AppID 错误（4002 / HTTP 401/403 / 非法 AppID）严禁静默回退且不写耗尽缓存", async () => {
    const nowSec = Math.floor(new Date(2026, 11, 15, 12, 0, 0).getTime() / 1000);

    const invalidAppIdFetch = vi.fn<typeof fetch>();
    for (const badAppId of ["uin_abc", "1250000001/evil", "125 000", "abc"]) {
      await expect(
        transcribeTencentAsr(
          {
            wavBlob: makeSmallWavBlob(1),
            provider: makeProvider({
              apiKey: encodeTencentCredentials({
                secretId: "AKID_TEST",
                secretKey: "SECRET_TEST",
                appId: badAppId
              })
            })
          },
          { fetchImpl: invalidAppIdFetch, nowSeconds: () => nowSec }
        )
      ).rejects.toMatchObject({
        kind: "asr-auth",
        message: TENCENT_FLASH_APPID_FORMAT_ERROR_MESSAGE
      });
    }
    expect(invalidAppIdFetch).not.toHaveBeenCalled();
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");

    const code4002Fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        code: 4002,
        message: "authentication failed: appid does not match secretid"
      })
    );
    await expect(
      transcribeTencentAsr(
        {
          wavBlob: makeSmallWavBlob(1),
          provider: makeProvider({
            apiKey: encodeTencentCredentials({
              secretId: "AKID_TEST",
              secretKey: "SECRET_TEST",
              appId: "100012345678"
            })
          })
        },
        { fetchImpl: code4002Fetch, nowSeconds: () => nowSec }
      )
    ).rejects.toMatchObject({
      kind: "asr-auth",
      message: TENCENT_FLASH_AUTH_ERROR_MESSAGE
    });
    expect(code4002Fetch).toHaveBeenCalledTimes(1);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");

    for (const authMessage of ["invalid appid", "appid 不匹配"] as const) {
      const code4001AuthFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeJsonResponse({
          code: 4001,
          message: authMessage
        })
      );
      await expect(
        transcribeTencentAsr(
          {
            wavBlob: makeSmallWavBlob(1),
            provider: makeFlashProvider()
          },
          { fetchImpl: code4001AuthFetch, nowSeconds: () => nowSec }
        )
      ).rejects.toMatchObject({
        kind: "asr-auth",
        message: TENCENT_FLASH_AUTH_ERROR_MESSAGE
      });
      expect(code4001AuthFetch).toHaveBeenCalledTimes(1);
      expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");
    }

    for (const status of [401, 403] as const) {
      const httpAuthFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeJsonResponse({ code: 4002, message: "Unauthorized" }, status)
      );
      await expect(
        transcribeTencentAsr(
          {
            wavBlob: makeSmallWavBlob(1),
            provider: makeFlashProvider()
          },
          { fetchImpl: httpAuthFetch, nowSeconds: () => nowSec }
        )
      ).rejects.toMatchObject({
        kind: "asr-auth",
        message: TENCENT_FLASH_AUTH_ERROR_MESSAGE
      });
      expect(httpAuthFetch).toHaveBeenCalledTimes(1);
      expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");
    }
  });

  it("极速版并发超限（4006）、解码失败（4007）、5xx 与网络错误均不回退标准版且不写月度耗尽缓存", async () => {
    const nowSec = Math.floor(new Date(2026, 11, 15, 12, 0, 0).getTime() / 1000);

    const rateFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ code: 4006, message: "concurrent request limit exceeded" })
    );
    await expect(
      transcribeTencentAsr(
        { wavBlob: makeSmallWavBlob(1), provider: makeFlashProvider() },
        { fetchImpl: rateFetch, nowSeconds: () => nowSec }
      )
    ).rejects.toMatchObject({ kind: "asr-ratelimit" });
    expect(rateFetch).toHaveBeenCalledTimes(1);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");

    const decodeFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ code: 4007, message: "audio decode failed" })
    );
    await expect(
      transcribeTencentAsr(
        { wavBlob: makeSmallWavBlob(1), provider: makeFlashProvider() },
        { fetchImpl: decodeFetch, nowSeconds: () => nowSec }
      )
    ).rejects.toMatchObject({ kind: "asr-media" });
    expect(decodeFetch).toHaveBeenCalledTimes(1);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");

    const serverFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ code: 5000, message: "internal error" }, 502)
    );
    await expect(
      transcribeTencentAsr(
        { wavBlob: makeSmallWavBlob(1), provider: makeFlashProvider() },
        { fetchImpl: serverFetch, nowSeconds: () => nowSec }
      )
    ).rejects.toMatchObject({ kind: "asr-server" });
    expect(serverFetch).toHaveBeenCalledTimes(1);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");

    const networkFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(
      transcribeTencentAsr(
        { wavBlob: makeSmallWavBlob(1), provider: makeFlashProvider() },
        { fetchImpl: networkFetch, nowSeconds: () => nowSec }
      )
    ).rejects.toMatchObject({ kind: "asr-network" });
    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");
  });

  it("asrProviderStore 修改腾讯云凭证或删除腾讯云平台立即清除月度耗尽缓存；仅改模型名不误清", async () => {
    const initialProvider = {
      id: "asr_tx_store",
      presetId: TENCENT_ASR_PRESET_ID,
      name: "腾讯云 ASR",
      type: "tencent-asr",
      baseUrl: TENCENT_ASR_BASE_URL,
      model: "auto",
      supportsTimestamps: true,
      enabled: true,
      apiKey: encodeTencentCredentials({
        secretId: "AKID_1",
        secretKey: "KEY_1",
        appId: "1250000001"
      })
    };

    await asrProviderStore.saveProviders([initialProvider]);
    const currentMonth = formatLocalYearMonth(new Date(2026, 11, 15).getTime());
    await markTencentFlashExhaustedMonth(currentMonth);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("2026-12");

    await asrProviderStore.saveProviders([{ ...initialProvider, model: "16k_ja", apiKey: "" }]);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("2026-12");

    await asrProviderStore.saveProviders([
      {
        ...initialProvider,
        apiKey: encodeTencentCredentials({
          secretId: "AKID_1",
          secretKey: "KEY_1",
          appId: "1300000002"
        })
      }
    ]);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");
    expect(getTencentFlashExhaustedMonthMemory()).toBe("");

    await markTencentFlashExhaustedMonth(currentMonth);
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("2026-12");

    await asrProviderStore.deleteProvider("asr_tx_store");
    expect(await readTencentFlashExhaustedMonthFromStorage()).toBe("");
    expect(getTencentFlashExhaustedMonthMemory()).toBe("");
  });
});
