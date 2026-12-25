import type { DanmakuBinaryTransport } from "@biliscript/core/bilibili/danmaku";
import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { isExtensionContextInvalidated, toReadableText } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { isBiliUrl, type JsonRequestOptions } from "@biliscript/core/bilibili/gateway-core";

export const contentFetchDanmakuSegment: DanmakuBinaryTransport = async (cid, segmentIndex, signal) => {
  signal?.throwIfAborted();
  const resp = await sendRuntimeMessage({ type: "fetch-danmaku-segment", cid, segmentIndex });
  signal?.throwIfAborted();
  if (!resp.ok) throw new Error(toReadableText(resp.error, "后台未能获取弹幕分段，请重试。"));
  return base64ToBytes(resp.dataBase64);
};

export async function contentFetchJson(url: string, options?: JsonRequestOptions): Promise<unknown> {
  if (!isBiliUrl(url)) {
    const response = await fetch(url, { credentials: "include", cache: "no-store", ...(options?.signal && { signal: options.signal }) });
    if (!response.ok) throw new Error(`请求失败：${response.status}`);
    return response.json();
  }

  try {
    const resp = await sendRuntimeMessage({
      type: "fetch-json",
      url,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
    if (!resp?.ok) throw new Error(toReadableText(resp?.error, "Background fetch failed"));
    return resp.data;
  } catch (error) {
    if (isExtensionContextInvalidated(error)) {
      throw new Error("扩展刚刚更新，请刷新当前页面后重试。");
    }
    throw error;
  }
}
