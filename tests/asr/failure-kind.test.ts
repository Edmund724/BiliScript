import { describe, expect, it } from "vitest";
import { classifyAsrFailure } from "../../apps/extension/src/asr/failure-kind.js";
import type { AsrFailureInput, AsrFailureKind, AsrFailureSource } from "../../apps/extension/src/asr/failure-kind.js";

function platform(status: number | null | undefined, body?: string | null, baseUrl?: unknown): AsrFailureInput {
  return {
    source: "platform",
    ...(status !== undefined ? { status } : {}),
    ...(body !== undefined ? { body } : {}),
    provider: baseUrl === undefined ? null : { baseUrl }
  };
}

function media(message?: string | null): AsrFailureInput {
  return {
    source: "media",
    ...(message !== undefined ? { body: message } : {})
  };
}

const SHAPES = {
  openAiQuota:
    '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","param":null,"code":null}}',
  openAiRateLimit: '{"error":{"message":"Rate limit reached for requests","type":"rate_limit_exceeded","param":null,"code":null}}',
  openAiFormat:
    '{"error":{"message":"Invalid file format. Please use one of the supported formats: flac, m4a, mp3, mp4, mpeg, mpga, oga, ogg, wav, webm.","type":"invalid_request_error","param":null,"code":null}}',
  siliconFlowModel: '{"code":20012,"message":"Model does not exist. Please check it carefully.","data":null}',
  fastApiModelMissing:
    '{"detail":"Model \'whisper-large-v3\' is not installed locally. You can download the model using `POST /v1/models`"}',
  fastApiRouteMissing: '{"detail":"Not Found"}',
  fastApiFormat: '{"detail":"Failed to decode audio. The provided file type is not supported."}',
  fastApiAuthRequired:
    '{"detail":"API key required. Please provide an API key using the Authorization header with Bearer scheme."}',
  fastApiAuthInvalid: '{"detail":"Invalid API key. The provided API key is incorrect."}',
  plainNotFound: "Not Found"
} as const;

describe("判定次序 0a：适配器哨兵 status === -1", () => {
  it("status=-1 且带 media 关键词也不改判（哨兵优先于关键词）", () => {
    expect(classifyAsrFailure(platform(-1, "仅支持 fMP4 音轨"))).toBe("asr-unknown");
  });
});

describe("判定次序 0b：408 不看来源一律 asr-network", () => {
  it("media + 408 → asr-network（0b 优先于 0c 的媒体来源短路）", () => {
    expect(classifyAsrFailure({ source: "media", status: 408 })).toBe("asr-network");
  });

  it("408 带配置类文案仍 → asr-network（状态码优先于关键词）", () => {
    expect(classifyAsrFailure(platform(408, '{"detail":"Model is not installed locally"}'))).toBe("asr-network");
  });
});

describe("判定次序 0c：media 来源的 CDN 状态码绝不落进平台语义（CDN 陷阱）", () => {
  it("平台侧状态码与媒体侧完全对照（同一张表两种来源）", () => {
    const expected: Array<[number, AsrFailureKind, AsrFailureKind]> = [
      [401, "asr-auth", "asr-media"],
      [402, "asr-quota", "asr-media"],
      [403, "asr-auth", "asr-media"],
      [404, "no-asr-config", "asr-media"],
      [415, "asr-media", "asr-media"],
      [500, "asr-server", "asr-media"]
    ];
    for (const [status, platformKind, mediaKind] of expected) {
      expect(classifyAsrFailure({ source: "platform", status })).toBe(platformKind);
      expect(classifyAsrFailure({ source: "media", status })).toBe(mediaKind);
    }
  });
});

describe("判定次序 1：平台侧状态码表（401/402/403/404/415/5xx）", () => {
  it("表外状态码（418/405/409/451）→ asr-unknown", () => {
    for (const status of [418, 405, 409, 451]) {
      expect(classifyAsrFailure(platform(status, ""))).toBe("asr-unknown");
    }
  });
});

describe("判定次序 1：400 的三分（格式 → media / 模型不存在 → config / 其余 unknown）", () => {
  it("400 + 中文「模型不存在」→ no-asr-config", () => {
    expect(classifyAsrFailure(platform(400, '{"message":"模型不存在"}'))).toBe("no-asr-config");
  });

  it("400 无特征报文 → asr-unknown（不猜）", () => {
    expect(classifyAsrFailure(platform(400, ""))).toBe("asr-unknown");
    expect(classifyAsrFailure(platform(400, '{"detail":"参数不正确"}'))).toBe("asr-unknown");
  });

  it("400 格式关键词优先于模型关键词（含两者的报文按 media 判）", () => {
    expect(classifyAsrFailure(platform(400, '{"message":"Invalid file format for model does not exist"}'))).toBe(
      "asr-media"
    );
  });
});

describe("判定次序 1：429 双义（额度 vs 限流）", () => {
  it("429 + rate_limit_exceeded → asr-ratelimit", () => {
    expect(classifyAsrFailure(platform(429, SHAPES.openAiRateLimit))).toBe("asr-ratelimit");
  });

  it("429 报文的额度关键词优先于 siliconflow host 默认（报文永远比 host 更具体）", () => {
    expect(classifyAsrFailure(platform(429, '{"message":"余额不足"}', "https://api.siliconflow.cn/v1"))).toBe(
      "asr-quota"
    );
  });
});

describe("host 解析边界（429 分流靠 provider.baseUrl）", () => {
  it("带端口 / http 与 https 的本地 host 都识别为本地", () => {
    expect(classifyAsrFailure(platform(429, "", "http://localhost"))).toBe("asr-ratelimit");
    expect(classifyAsrFailure(platform(429, "", "https://127.0.0.1:443/v1/audio"))).toBe("asr-ratelimit");
    expect(classifyAsrFailure(platform(429, "", "http://localhost:8000"))).toBe("asr-ratelimit");
  });

  it("host 含 siliconflow 或腾讯云极速版域名 → asr-ratelimit", () => {
    expect(classifyAsrFailure(platform(429, "", "https://api.siliconflow.cn/v1"))).toBe("asr-ratelimit");
    expect(classifyAsrFailure(platform(429, "", "http://siliconflow.internal:8000/v1"))).toBe("asr-ratelimit");
    expect(classifyAsrFailure(platform(429, "", "https://asr.cloud.tencent.com"))).toBe("asr-ratelimit");
  });

  it("localhost 出现在 path 里不算本地 host", () => {
    expect(classifyAsrFailure(platform(429, "", "https://api.openai.com/localhost/v1"))).toBe("asr-quota");
  });
});

describe("判定次序 0d：无有效状态码时的关键词表", () => {
  it("媒体关键词（格式 / format / unsupported media / 仅支持）→ asr-media", () => {
    for (const body of [
      "音频格式不支持",
      "Invalid file format.",
      "unsupported media type",
      "仅支持 fMP4 音轨"
    ]) {
      expect(classifyAsrFailure(platform(undefined, body))).toBe("asr-media");
    }
  });

  it("关键词优先级：网络 > 配置 > 额度 > 限流 > 媒体", () => {
    expect(classifyAsrFailure(platform(undefined, "Failed to fetch: 模型不存在"))).toBe("asr-network");
    expect(classifyAsrFailure(platform(undefined, "模型不存在，额度不足"))).toBe("no-asr-config");
    expect(classifyAsrFailure(platform(undefined, "余额不足，请降低请求频率"))).toBe("asr-quota");
    expect(classifyAsrFailure(platform(undefined, "限流，格式不支持"))).toBe("asr-ratelimit");
  });

  it("鉴权关键词（Token is invalid / invalid_api_key）无状态码或 200 封装均归 asr-auth", () => {
    expect(classifyAsrFailure(platform(undefined, '{"code":30014,"message":"Token is invalid."}'))).toBe("asr-auth");
    expect(classifyAsrFailure(platform(200, '{"error":{"code":"invalid_api_key"}}'))).toBe("asr-auth");
  });
});

describe("判定次序 0d：来源与关键词的先后（媒体来源的兜底）", () => {
  it("source=media + 无任何关键词 → asr-media（媒体来源默认落媒体类）", () => {
    expect(classifyAsrFailure(media("音频切片为空，无法转写"))).toBe("asr-media");
    expect(classifyAsrFailure(media("视频过长"))).toBe("asr-media");
  });

  it("媒体来源的配置类文案落 no-asr-config（域名未授权在管线侧抛出）", () => {
    expect(classifyAsrFailure(media("该平台域名未授权，请在保存时允许权限"))).toBe("no-asr-config");
  });
});

describe("判定次序 2：无状态码无关键词的兜底", () => {
  it("平台侧无状态码无关键词 → asr-unknown", () => {
    expect(classifyAsrFailure(platform(undefined, "转写请求失败"))).toBe("asr-unknown");
    expect(classifyAsrFailure(platform(null, ""))).toBe("asr-unknown");
  });
});

describe("输入容错：非法 status", () => {
  it("status <= 0（0 与 -5）不算有效状态码，走关键词", () => {
    expect(classifyAsrFailure(platform(0, "模型不存在"))).toBe("no-asr-config");
    expect(classifyAsrFailure(platform(-5, "Failed to fetch"))).toBe("asr-network");
  });

  it("status 传字符串（\"401\" / \"403\" / \"404\"）与数字等价", () => {
    expect(classifyAsrFailure(platform("401" as unknown as number))).toBe("asr-auth");
    expect(classifyAsrFailure(platform("403" as unknown as number))).toBe("asr-auth");
    expect(classifyAsrFailure(platform("404" as unknown as number))).toBe("no-asr-config");
  });
});
