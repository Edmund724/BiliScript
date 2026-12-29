import { describe, expect, it } from "vitest";
import {
  BRIDGE_ERROR_CODES,
  buildBridgeErrorEnvelope,
  classifyBridgeError
} from "../../agent-bridge/error-envelope.mjs";
import {
  createBridgeError,
  createErrorFromBridgeResponse,
  serializeBridgeErrorFields
} from "../../apps/extension/src/agent-bridge/error-meta.js";

describe("agent-bridge 统一结构化错误信封分类与归一化", () => {
  it.each([
    [
      "B 站未登录",
      new Error("未登录 B 站，无法获取视频自带字幕。请在浏览器登录 B 站后重试。"),
      BRIDGE_ERROR_CODES.AUTH_REQUIRED,
      false,
      "登录 B 站"
    ],
    [
      "大会员受限",
      new Error("该剧集或课程需开通大会员或付费购买后才能获取完整音轨，无法进行 ASR 转写。"),
      BRIDGE_ERROR_CODES.AUTH_REQUIRED,
      false,
      "大会员"
    ],
    [
      "扩展离线",
      Object.assign(new Error("扩展未连接，请在扩展的「设置 → 本地 Agent」开启连接或点击「去连接」"), {
        extensionOnline: false
      }),
      BRIDGE_ERROR_CODES.AUTH_REQUIRED,
      false,
      "配对"
    ],
    [
      "B 站 HTTP 412 风控",
      Object.assign(new Error("HTTP 412"), { status: 412 }),
      BRIDGE_ERROR_CODES.BILI_412,
      true,
      "412"
    ],
    [
      "B 站 -352 风控",
      Object.assign(new Error("B 站风控校验失败（-352），拿不到热评目录"), { code: -352 }),
      BRIDGE_ERROR_CODES.BILI_RISK_352,
      true,
      "-352"
    ],
    [
      "视频无字幕且未开启自动 ASR",
      new Error("该视频没有可用字幕，且扩展「无字幕自动语音转写」未开启。"),
      BRIDGE_ERROR_CODES.NO_SUBTITLE,
      false,
      "biliscript_transcribe"
    ],
    [
      "ASR 硅基流动按量计费阻断",
      new Error("当前激活的硅基流动语音转写模型已转为按量计费，已阻止静默扣费。"),
      BRIDGE_ERROR_CODES.NO_SUBTITLE,
      false,
      "免费平台"
    ],
    [
      "无效 URL 白名单拒绝",
      new Error("仅支持 B 站与 YouTube 视频页"),
      BRIDGE_ERROR_CODES.INVALID_URL,
      false,
      "B 站与 YouTube"
    ],
    [
      "裸 ep 编号歧义",
      new Error("裸 ep12345 存在歧义，请使用 bangumi:ep12345 或 cheese:ep12345"),
      BRIDGE_ERROR_CODES.INVALID_URL,
      false,
      "bangumi:"
    ],
    [
      "桥接响应超时",
      new Error("等待本地 Bridge 响应超时"),
      BRIDGE_ERROR_CODES.TIMEOUT,
      true,
      "超时"
    ],
    [
      "截帧超时",
      new Error("视频截帧超时（95000 毫秒）"),
      BRIDGE_ERROR_CODES.TIMEOUT,
      true,
      "180 秒"
    ],
    [
      "瞬态连接波动",
      Object.assign(new Error("本地 Bridge 连接已断开"), { code: "ECONNRESET" }),
      BRIDGE_ERROR_CODES.INTERNAL_ERROR,
      true,
      "重试"
    ],
    [
      "未知内部异常",
      new Error("未预期的渲染状态异常"),
      BRIDGE_ERROR_CODES.INTERNAL_ERROR,
      false,
      "biliscript_status"
    ]
  ] as const)(
    "准确归一化高频场景：%s",
    (_label, error, expectedCode, expectedRetryable, expectedHintSubstring) => {
      const envelope = buildBridgeErrorEnvelope(error);
      expect(envelope).toMatchObject({
        ok: false,
        error_code: expectedCode,
        retryable: expectedRetryable
      });
      expect(typeof envelope.error).toBe("string");
      expect(envelope.error.length).toBeGreaterThan(0);
      expect(envelope.repair_hint).toContain(expectedHintSubstring);
    }
  );

  it("优先透传源头标记的结构化 error_code、retryable 与 repair_hint", () => {
    const sourceTagged = {
      message: "自定义底层提示",
      error_code: BRIDGE_ERROR_CODES.NO_SUBTITLE,
      retryable: false,
      repair_hint: "源头提供的精确修复建议"
    };
    const envelope = buildBridgeErrorEnvelope(sourceTagged);
    expect(envelope).toEqual({
      ok: false,
      error_code: "NO_SUBTITLE",
      retryable: false,
      error: "自定义底层提示",
      repair_hint: "源头提供的精确修复建议"
    });
  });

  it("错误正文与 repair_hint 均彻底脱敏 API Key、Bearer Token、B 站 Cookie 与自定义密钥", () => {
    const customSecret = "bridge-secret-token-0123456789abcdef";
    const err = {
      message: `请求失败 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig sk-liveSecretKey1234567890 SESSDATA=abc123%2Cdef bili_jct=csrf999 token=${customSecret}`,
      error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
      retryable: false,
      repair_hint: `请检查 sk-anotherSecretKey9876543210 与 ${customSecret}`
    };
    const envelope = buildBridgeErrorEnvelope(err, {
      redact: (text: string) => text.replaceAll(customSecret, "[redacted]")
    });
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain(customSecret);
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(serialized).not.toContain("sk-liveSecretKey1234567890");
    expect(serialized).not.toContain("sk-anotherSecretKey9876543210");
    expect(serialized).not.toContain("abc123%2Cdef");
    expect(serialized).not.toContain("csrf999");
    expect(envelope.error).toContain("[redacted]");
    expect(envelope.repair_hint).toContain("[redacted]");
  });

  it("扩展侧 error-meta 源头标记与跨消息往返保留完整结构化字段", () => {
    const tagged = createBridgeError("无字幕轨道", "NO_SUBTITLE", {
      repair_hint: "调用 biliscript_transcribe 进行语音转写"
    });
    const wire = serializeBridgeErrorFields(tagged);
    expect(wire).toEqual({
      error: "无字幕轨道",
      error_code: "NO_SUBTITLE",
      retryable: false,
      repair_hint: "调用 biliscript_transcribe 进行语音转写"
    });

    const reconstructed = createErrorFromBridgeResponse(wire, "fallback");
    expect(classifyBridgeError(reconstructed)).toEqual({
      error_code: "NO_SUBTITLE",
      retryable: false,
      error: "无字幕轨道",
      repair_hint: "调用 biliscript_transcribe 进行语音转写"
    });

    const bili352 = serializeBridgeErrorFields(Object.assign(new Error("风控拦截"), { code: -352 }));
    expect(bili352).toMatchObject({
      error_code: "BILI_RISK_352",
      retryable: true
    });

    const bili412 = serializeBridgeErrorFields(Object.assign(new Error("HTTP 412"), { status: 412 }));
    expect(bili412).toMatchObject({
      error_code: "BILI_412",
      retryable: true
    });
  });

  it("真实 command-router 错误文案与兜底 INTERNAL_ERROR 不会误分类或给错 repair_hint", () => {
    const invalidTargetMsg = "请传入有效的 BV 号、av 号、bangumi:ep|ss<id>、cheese:ep|ss<id>、YouTube 视频 ID 或视频链接";
    const invalidTargetEnvelope = buildBridgeErrorEnvelope(new Error(invalidTargetMsg));
    expect(invalidTargetEnvelope).toMatchObject({
      ok: false,
      error_code: "INVALID_URL",
      retryable: false
    });
    expect(invalidTargetEnvelope.repair_hint).not.toContain("裸 ep/ss");

    const unopenedFrameEnvelope = buildBridgeErrorEnvelope(
      new Error("目标视频未在标签页中打开；未打开视频请使用 --time <sec> 截取历史帧")
    );
    expect(unopenedFrameEnvelope).toMatchObject({
      ok: false,
      error_code: "INVALID_URL",
      retryable: false
    });

    const extFallbackPrecondition = buildBridgeErrorEnvelope({
      error: "412 Precondition Failed",
      error_code: "INTERNAL_ERROR",
      retryable: false,
      repair_hint: "扩展执行遇到内部异常"
    });
    expect(extFallbackPrecondition).toMatchObject({
      ok: false,
      error_code: "BILI_412",
      retryable: true
    });

    const extFallbackMedialist = serializeBridgeErrorFields(
      new Error("链接 https://www.bilibili.com/list/ml123 是不含具体单集参数（bvid/oid）的播单入口，无法直接执行单视频操作。")
    );
    expect(extFallbackMedialist).toMatchObject({
      error_code: "INVALID_URL",
      retryable: false
    });
    expect(extFallbackMedialist.repair_hint).toContain("biliscript_collections");

    const ambiguousEpisode = buildBridgeErrorEnvelope(
      new Error("无法区分 ep12345 属于番剧还是课堂（两套编号空间独立）。请传入完整链接，或使用显式前缀 bangumi:ep12345 / cheese:ep12345。")
    );
    expect(ambiguousEpisode).toMatchObject({
      ok: false,
      error_code: "INVALID_URL",
      retryable: false
    });
    expect(ambiguousEpisode.repair_hint).toContain("裸 ep/ss");

    const bridgeClosed = buildBridgeErrorEnvelope("本地 Bridge 已关闭");
    expect(bridgeClosed).toMatchObject({
      ok: false,
      error_code: "INTERNAL_ERROR",
      retryable: true
    });
    expect(bridgeClosed.extensionOnline).toBeUndefined();
  });

  it("递归脱敏 extra 中的嵌套对象与数组凭据", () => {
    const customSecret = "nested-secret-998877665544";
    const envelope = buildBridgeErrorEnvelope(new Error("请求异常"), {
      redact: (text: string) => text.replaceAll(customSecret, "[redacted]"),
      extra: {
        detail: {
          header: `Bearer eyJhbGciOiJIUzI1NiJ9.nested.sig`,
          items: [`sk-nestedSecretKey1234567890`, `token=${customSecret}`]
        }
      }
    });
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(serialized).not.toContain("sk-nestedSecretKey1234567890");
    expect(serialized).not.toContain(customSecret);
  });
});
