import { isExtensionContextInvalidated, toReadableText } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { isBiliUrl, type JsonRequestOptions } from "@biliscript/core/bilibili/gateway-core";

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
