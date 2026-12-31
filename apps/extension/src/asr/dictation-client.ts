import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { isRecord } from "@biliscript/core/shared/record";
import { isHostPermissionGateError, requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { openOffscreenPort, type OffscreenPortConnection } from "../core/offscreen-port-client.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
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
  let connection: OffscreenPortConnection;
  try {
    connection = await openOffscreenPort({
      name: DICTATION_PORT,
      policy: "idempotent",
      signal
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    if (isHostPermissionGateError(error)) {
      throw new Error("无法启动语音识别服务，请刷新页面后重试。");
    }
    throw error;
  }
  try {
    if (signal.aborted) throw signal.reason;
    const result = new Promise<string>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        callback();
      };
      connection.onDisconnect((reason) => {
        const aborted = signal.aborted || reason === "aborted";
        finish(() => reject(
          aborted
            ? signal.reason ?? new Error("语音识别连接已中断，请重新录音。")
            : new Error("语音识别连接已中断，请重新录音。")
        ));
      });
      connection.onMessage((reply) => {
        if (isRecord(reply) && reply.ok === true && typeof reply.text === "string") {
          const text = reply.text;
          finish(() => resolve(text));
          return;
        }
        finish(() => reject(new Error(isRecord(reply) && typeof reply.error === "string" ? reply.error : "语音转写失败，请重新录音。")));
      });
      const pcmBase64 = bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      connection.postMessage({ key, pcmBase64 });
    });
    return await waitForReply(result, signal);
  } finally {
    connection.close();
  }
}
