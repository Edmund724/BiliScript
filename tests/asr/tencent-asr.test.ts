import { describe, expect, it, vi } from "vitest";
import {
  TENCENT_ASR_FREE_ENGINES,
  TENCENT_ASR_BASE_URL,
  TENCENT_ASR_PRESET_ID,
  TENCENT_ASR_UI_ENGINES
} from "../../extension/core/presets.js";
import type { AsrProvider } from "../../extension/asr/asr-provider-normalize.js";
import {
  TENCENT_ASR_MAX_BASE64_BYTES,
  TENCENT_ASR_QUOTA_ERROR_MESSAGE,
  resolveTencentResTextFormat,
  signTencentTc3Request,
  transcribeTencentAsr
} from "../../extension/asr/adapters/tencent-asr.js";
import { buildChunkPlan, encodeWav } from "../../extension/asr/chunker.js";
import { synthesizeChunk } from "../../extension/asr/pipeline.js";
import {
  decodeTencentCredentials,
  encodeTencentCredentials,
  hasValidTencentCredentials,
  mergeTencentCredentials
} from "../../extension/asr/tencent-credentials.js";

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
      "16k_zh",
      "16k_zh-PY",
      "16k_en",
      "16k_ja",
      "16k_ko",
      "16k_yue"
    ]);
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
  });
});
