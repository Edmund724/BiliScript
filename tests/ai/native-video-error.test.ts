import { describe, expect, it } from "vitest";
import {
  classifyNativeVideoRuntimeError,
  formatNativeVideoRuntimeError,
  type NativeVideoRuntimeErrorKind
} from "../../apps/extension/src/ai/native-video-error.js";

describe("classifyNativeVideoRuntimeError", () => {
  it.each([
    ["HTTP 403 status property", Object.assign(new Error("Forbidden"), { status: 403 })],
    ["HTTP 404 status property", Object.assign(new Error("Not Found"), { status: 404 })],
    ["HTTP 403 text", "HTTP 403: Forbidden"],
    ["HTTP 404 text", "Gemini API (404) not found"],
    ["PERMISSION_DENIED", "PERMISSION_DENIED: Cannot access YouTube URL"],
    ["NOT_FOUND", "NOT_FOUND: Requested entity was not found"],
    ["FAILED_PRECONDITION", "FAILED_PRECONDITION: Unable to process YouTube video"],
    ["private video", new Error("This YouTube video is private")],
    ["unlisted video", "Video is unlisted and cannot be read"],
    ["members-only video", "This video is members-only"],
    ["channel member restriction", "Only channel member accounts can view this video"],
    ["age restricted", "Age restricted content cannot be accessed"],
    ["region restricted", "Video is blocked in this region"],
    ["country restricted", "Not available in your country"],
    ["restricted video", "Playback is restricted"],
    ["video unavailable", "Video unavailable"],
    ["cannot access", "Gemini cannot access the provided video URL"],
    ["not accessible", "Media URI is not accessible"],
    ["video not found", "YouTube video not found"],
    ["youtube inaccessible detail", "YouTube URL failed to fetch due to access policy"]
  ])("classifies %s as inaccessible", (_label, input) => {
    const info = classifyNativeVideoRuntimeError(input);
    expect(info.kind).toBe("inaccessible");
    expect(info.message).toContain("无法被 Gemini 访问");
    expect(info.message).toContain("改用字幕重试");
    expect(formatNativeVideoRuntimeError(input)).toBe(info.message);
  });

  it.each([
    ["8 hours message", "Exceeded 8 hours of YouTube video processing"],
    ["daily limit message", "Daily video processing limit reached"],
    ["per day message", "You have reached the maximum YouTube duration per day"],
    ["free tier message", "Free tier video quota limit exceeded"],
    ["quota exceeded message", "Quota exceeded for video analysis"],
    [
      "429 RESOURCE_EXHAUSTED with quota",
      Object.assign(new Error("RESOURCE_EXHAUSTED: You exceeded your current quota"), { status: 429 })
    ],
    [
      "nested Gemini JSON error with quota",
      { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for quota metric" } }
    ],
    ["Chinese daily limit notice", "每日视频处理额度已达到上限"]
  ])("classifies %s as daily-limit before rate-limit", (_label, input) => {
    const info = classifyNativeVideoRuntimeError(input);
    expect(info.kind).toBe("daily-limit");
    expect(info.message).toContain("每日视频处理额度上限");
    expect(info.message).toContain("8 小时/天");
    expect(info.message).toContain("改用字幕重试");
  });

  it.each([
    ["HTTP 429 status property", Object.assign(new Error("Too Many Requests"), { status: 429 })],
    ["http-error formatted 429", "HTTP 429：请求过于频繁或额度不足"],
    ["RESOURCE_EXHAUSTED without quota", "RESOURCE_EXHAUSTED: Rate limit exceeded for requests per minute"],
    ["rate limit phrase", "Rate limit reached, slow down"],
    ["too many requests phrase", "Too many requests from this key"]
  ])("classifies %s as rate-limit", (_label, input) => {
    const info = classifyNativeVideoRuntimeError(input);
    expect(info.kind).toBe("rate-limit");
    expect(info.message).toContain("限流（429）");
    expect(info.message).toContain("改用字幕重试");
  });

  it.each([
    ["HTTP 408 status property", Object.assign(new Error("Request Timeout"), { status: 408 })],
    ["HTTP 504 status property", Object.assign(new Error("Gateway Timeout"), { status: 504 })],
    ["HTTP 504 text", "HTTP 504: Gateway Timeout"],
    ["DEADLINE_EXCEEDED", "DEADLINE_EXCEEDED: Model took too long to respond"],
    ["timeout English", "Upstream request timeout"],
    ["timed out English", "Connection timed out while reading video"],
    ["idle timeout Chinese", "模型响应空闲超时"],
    ["generic timeout Chinese", "长视频分析超时"]
  ])("classifies %s as timeout", (_label, input) => {
    const info = classifyNativeVideoRuntimeError(input);
    expect(info.kind).toBe("timeout");
    expect(info.message).toContain("超时");
    expect(info.message).toContain("改用字幕重试");
  });

  it.each<[string, unknown, NativeVideoRuntimeErrorKind, string]>([
    ["503 service unavailable is not misclassified as inaccessible", "HTTP 503 Service Unavailable", "other", "HTTP 503 Service Unavailable"],
    ["word message does not trigger age pattern", "Invalid message payload from upstream", "other", "Invalid message payload from upstream"],
    ["generic 500 error", new Error("HTTP 500: Internal Server Error"), "other", "HTTP 500: Internal Server Error"],
    ["strips duplicate native prefix", "原生看片失败：模型返回空内容", "other", "模型返回空内容"]
  ])("handles %s as other without duplicate prefixes", (_label, input, expectedKind, expectedFragment) => {
    const info = classifyNativeVideoRuntimeError(input);
    expect(info.kind).toBe(expectedKind);
    expect(info.message).toBe(`原生看片失败：${expectedFragment}。可点击「改用字幕重试」。`);
  });

  it("returns fallback detail for empty or nullish errors", () => {
    const info = classifyNativeVideoRuntimeError(null);
    expect(info.kind).toBe("other");
    expect(info.message).toBe("原生看片失败：模型服务返回异常。可点击「改用字幕重试」。");
    expect(info.rawDetail).toBeUndefined();
  });

  it.each<[string, unknown, NativeVideoRuntimeErrorKind]>([
    ["inaccessible", { status: 403, message: "PERMISSION_DENIED" }, "inaccessible"],
    ["daily-limit", "Free tier 8 hours per day limit reached", "daily-limit"],
    ["rate-limit", { status: 429, message: "RESOURCE_EXHAUSTED" }, "rate-limit"],
    ["timeout", { status: 504, message: "DEADLINE_EXCEEDED" }, "timeout"],
    ["other", new Error("HTTP 500: Internal Server Error"), "other"]
  ])(
    "uses manual toggle-off guidance for %s when allowSubtitleRetryAction is false",
    (_label, input, expectedKind) => {
      const info = classifyNativeVideoRuntimeError(input, { allowSubtitleRetryAction: false });
      const formatted = formatNativeVideoRuntimeError(input, { allowSubtitleRetryAction: false });
      expect(info.kind).toBe(expectedKind);
      expect(formatted).toBe(info.message);
      expect(formatted.endsWith("请关闭原生看片开关后重试。")).toBe(true);
      expect(formatted).not.toContain("改用字幕重试");
    }
  );
});
