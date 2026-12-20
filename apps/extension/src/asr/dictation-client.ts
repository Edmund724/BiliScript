import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import { requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import { DICTATION_PORT } from "./protocol.js";

let pendingGrant: { key: string; origins: string[] } | undefined;

function waitForReply<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    void request.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

export async function prepareDictation(signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await waitForReply(sendRuntimeMessage({ type: "dictation-source" }), signal);
  signal.throwIfAborted();
  if (!response.ok) throw new Error(response.error || "无法检查语音识别服务，请刷新页面后重试。");
  const { key, notice, maxSeconds, confirmed, missingOrigins } = response;
  pendingGrant = missingOrigins.length ? { key, origins: missingOrigins } : undefined;
  return { key, notice, maxSeconds, confirmed };
}

export async function confirmDictation(key: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (pendingGrant?.key === key) {
    const permission = await waitForReply(requestProviderOriginsViaBackground(pendingGrant.origins), signal);
    signal.throwIfAborted();
    if (!permission.ok) throw new Error(permission.error || "未获语音识别服务的域名权限，请重新授权。");
  }
  const response = await waitForReply(sendRuntimeMessage({ type: "dictation-source", confirmKey: key }), signal);
  signal.throwIfAborted();
  if (!response.ok) throw new Error(response.error || "无法确认语音识别服务，请重试。");
  pendingGrant = undefined;
}

export async function transcribeDictation(key: string, pcm: Float32Array, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const ready = await waitForReply(sendRuntimeMessage({ type: "ensure-offscreen-chat" }), signal);
  signal.throwIfAborted();
  if (!ready.ok || !ready.ensured) throw new Error("无法启动语音识别服务，请刷新页面后重试。");
  const port = chrome.runtime.connect({ name: DICTATION_PORT });
  try {
    const result = new Promise<string>((resolve, reject) => {
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        reject(new Error("语音识别连接已中断，请重新录音。"));
      });
      port.onMessage.addListener((reply) => {
        if (isRecord(reply) && reply.ok === true && typeof reply.text === "string") {
          resolve(reply.text);
          return;
        }
        reject(new Error(isRecord(reply) && typeof reply.error === "string" ? reply.error : "语音转写失败，请重新录音。"));
      });
      const pcmBase64 = bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      port.postMessage({ key, pcmBase64 });
    });
    return await waitForReply(result, signal);
  } finally {
    port.disconnect();
  }
}
