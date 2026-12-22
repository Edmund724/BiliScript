import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { getHostPermissionGateStatus, hostPermissionErrorMessage } from "@biliscript/core/shared/host-permission-errors";

export function providerHttpCode(error: unknown): string | undefined {
  const message = typeof error === "string" ? error : readErrorMessage(error, "");
  return /\bHTTP\s+([45]\d\d)\b/i.exec(message)?.[1];
}

const MODEL_PROVIDER_UNSUPPORTED_RE = /\bhas\s+no\s+provider\s+supported\b/i;
const COMPLETED_MODEL_PROVIDER_UNSUPPORTED_RE = /已下线或暂无可用上游/;
const MAX_PROVIDER_ERROR_DETAIL_LENGTH = 200;

function readHttpErrorDetail(message: string): string {
  const match = /\bHTTP\s+[45]\d\d\b/i.exec(message);
  if (!match) return "";
  const detail = message
    .slice(match.index + match[0].length)
    .replace(/^\s*[:：]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  return detail.length > MAX_PROVIDER_ERROR_DETAIL_LENGTH
    ? `${detail.slice(0, MAX_PROVIDER_ERROR_DETAIL_LENGTH)}…`
    : detail;
}

export function describeProviderFailure(error: unknown, task: "list" | "test"): string {
  const gate = getHostPermissionGateStatus(error);
  if (gate) return hostPermissionErrorMessage(gate);
  const message = typeof error === "string" ? error : readErrorMessage(error, "");
  if (COMPLETED_MODEL_PROVIDER_UNSUPPORTED_RE.test(message)) {
    return message.trim();
  }
  if (MODEL_PROVIDER_UNSUPPORTED_RE.test(message)) {
    const modelId = /\bModel id\s*[:：]\s*(.+?)\s*,\s*has\s+no\s+provider\s+supported/i.exec(message)?.[1]?.trim();
    return `${modelId ? `模型 ${modelId} ` : "当前模型"}在该平台暂无可用上游，请更换模型或重新拉取模型列表后重试`;
  }
  const code = providerHttpCode(error);
  if (code === "401" || code === "403" || /invalid api key|unauthorized/i.test(message)) {
    return "平台未授权，请检查 API Key 和访问权限";
  }
  if (code === "429" || /quota exceeded/i.test(message)) {
    return "请求过于频繁或额度不足，请稍后重试或检查额度";
  }
  if (code === "404" || /model not found/i.test(message)) {
    return task === "list" ? "平台未提供模型列表，请返回手动填写模型" : "找不到模型，请检查模型名称和接口地址";
  }
  if (code) {
    const detail = readHttpErrorDetail(message);
    return detail
      ? `平台返回错误（HTTP ${code}）：${detail}`
      : `平台返回错误（HTTP ${code}），请稍后重试或检查平台配置`;
  }
  return task === "list"
    ? "暂时无法获取模型列表，请稍后重试或手动填写模型"
    : "暂时无法连接平台，请检查网络和接口地址后重试";
}
