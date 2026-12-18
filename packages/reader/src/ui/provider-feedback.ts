import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { getHostPermissionGateStatus, hostPermissionErrorMessage } from "@biliscript/core/shared/host-permission-errors";

export function providerHttpCode(error: unknown): string | undefined {
  const message = typeof error === "string" ? error : readErrorMessage(error, "");
  return /\bHTTP\s+([45]\d\d)\b/i.exec(message)?.[1];
}

export function describeProviderFailure(error: unknown, task: "list" | "test"): string {
  const gate = getHostPermissionGateStatus(error);
  if (gate) return hostPermissionErrorMessage(gate);
  const code = providerHttpCode(error);
  const message = typeof error === "string" ? error : readErrorMessage(error, "");
  if (code === "401" || code === "403" || /invalid api key|unauthorized/i.test(message)) {
    return "平台未授权，请检查 API Key 和访问权限";
  }
  if (code === "429" || /quota exceeded/i.test(message)) {
    return "请求过于频繁或额度不足，请稍后重试或检查额度";
  }
  if (code === "404" || /model not found/i.test(message)) {
    return task === "list" ? "平台未提供模型列表，请返回手动填写模型" : "找不到模型，请检查模型名称和接口地址";
  }
  return task === "list"
    ? "暂时无法获取模型列表，请稍后重试或手动填写模型"
    : "暂时无法连接平台，请检查网络和接口地址后重试";
}
