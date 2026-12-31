import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { classifyBridgeTarget } from "./target-input.mjs";

export const MAX_TRANSCRIPTION_WAIT_SECONDS = 165;
export const isTranscriptionTaskId = value => typeof value === "string" && /^asr_[0-9a-f]{32}$/.test(value);

export function isAsyncTranscription(options) {
  return options?.background === true || options?.wait_seconds !== undefined;
}

export function resolveBridgeAction(command, options) {
  if (command === "remote-bound" || command === "bound-request") {
    command = options?.command;
    options = options?.options;
  }
  return { action: command === "remote-video" ? options?.command : command, options };
}

export function usesTranscriptionTask(command, request) {
  const { action, options } = resolveBridgeAction(command, request);
  return action === "task-status" || (action === "transcribe" && isAsyncTranscription(options));
}

export function mayStartTranscription(command, request) {
  return resolveBridgeAction(command, request).action === "transcribe";
}

export function needsReadOnlySubtitles(command, request) {
  const { action, options } = resolveBridgeAction(command, request);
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
