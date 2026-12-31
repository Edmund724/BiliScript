import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { classifyBridgeTarget } from "./target-input.mjs";

export function mayStartTranscription(command, options) {
  const action = command === "remote-video" ? options?.command : command;
  if (action === "transcribe") return true;
  if (action !== "fetch" && action !== "subtitles") return false;
  if (options?.remote?.allowTranscribe === false) return false;
  if (options?.tabId !== undefined || !options?.bvid) return true;
  const kind = classifyBridgeTarget(options.bvid);
  return kind !== "web-url" && kind !== "bili-article";
}

export function unknownTranscriptionError() {
  return attachBridgeErrorMeta(new Error("请求已发出，未收到执行结果。语音转写可能已启动，为避免重复计费，已停止重派。"), {
    error_code: BRIDGE_ERROR_CODES.EXECUTION_UNKNOWN, retryable: false
  });
}
