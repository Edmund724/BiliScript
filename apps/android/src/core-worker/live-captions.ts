import {
  createStreamingProtocolDriver,
  describeStreamingCloseError,
  describeStreamingErrorRetryable,
  type StreamingProtocolDriver
} from "@biliscript/core/asr/streaming";
import { decodeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { liveCaptionConfig } from "./settings";
import { describeProvider } from "./diagnostics";

declare function __captionPcm(): Uint8Array;
declare function __captionSend(data: string | Uint8Array): boolean;

let driver: StreamingProtocolDriver;

export async function openLiveCaption(storage: StoragePort, id: string, mode: "stream" | "probe") {
  const { provider, apiKey } = await liveCaptionConfig(storage, id, mode);
  const { type, streamingUrl, streamingProtocol, streamingModel, streamingLanguage } = provider;
  describeProvider({ presetId: provider.presetId, baseUrl: streamingUrl, model: streamingModel });
  const credentials = type === "tencent-asr" ? decodeTencentCredentials(apiKey) : undefined;
  driver = await createStreamingProtocolDriver({
    type,
    protocol: streamingProtocol,
    streamingUrl: streamingUrl ?? "",
    model: type === "tencent-asr" && streamingModel === "auto" ? "" : streamingModel ?? "",
    language: streamingLanguage,
    apiKey,
    ...(credentials?.appId ? { tencent: { ...credentials, appId: credentials.appId } } : {})
  });
  return {
    url: driver.url,
    authorization: driver.authHeaderValue,
    initial: driver.buildInitialMessages(),
    stop: driver.buildStopMessage(),
    readyOnOpen: driver.readyOnOpen
  };
}

function failure(message: string, retryable: boolean) {
  if (/鉴权|密钥|auth|forbidden|invalid.?key|token|signature/i.test(message)) {
    return { message: "实时识别鉴权失败，请检查平台凭据。", retryable: false, code: "auth" };
  }
  if (/并发|额度|资源包|欠费|quota|rate.limit|throttl|balance|billing/i.test(message)) {
    return { message: "实时识别额度或并发受限，请检查平台用量。", retryable: false, code: "rate-limit" };
  }
  return {
    message: retryable ? "实时识别服务暂时不可用，请稍后重试。" : "实时识别请求失败，请检查模型、协议和服务开通状态。",
    retryable,
    code: retryable ? "network" : "unknown"
  };
}

export function captionMessage(data: string) {
  const events = driver.handleMessage(data)
    .filter(event => event.kind !== "error" || event.fatal)
    .map(event => event.kind !== "error" ? event : {
      kind: "error",
      ...failure(event.message, event.retryable ?? describeStreamingErrorRetryable(event.message))
    });
  return { events, outgoing: driver.drainOutgoing() };
}

export function captionClose(code: number) {
  const { message, retryable } = describeStreamingCloseError(code, "");
  return failure(message, retryable);
}

export function sendCaptionAudio(): string {
  const data = driver.buildAudioMessage(__captionPcm());
  const frames = Array.isArray(data) ? data : [data];
  return frames.every(frame => __captionSend(frame)) ? "sent" : "closed";
}
