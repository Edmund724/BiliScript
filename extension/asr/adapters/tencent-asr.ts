import {
  makeAsrTranscriptionError,
  type AsrTranscribeArgs,
  type TranscriptionResult
} from "../protocol.js";

export async function transcribeTencentAsr(
  _args: AsrTranscribeArgs
): Promise<TranscriptionResult> {
  throw makeAsrTranscriptionError("腾讯云 ASR 适配器尚未实现", {
    detail: "not implemented yet",
    kind: "asr-unknown"
  });
}
