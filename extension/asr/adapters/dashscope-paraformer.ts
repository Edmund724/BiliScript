import {
  makeAsrTranscriptionError,
  type AsrTranscribeArgs,
  type TranscriptionResult
} from "../protocol.js";

export async function transcribeDashScopeParaformer(
  _args: AsrTranscribeArgs
): Promise<TranscriptionResult> {
  throw makeAsrTranscriptionError("阿里云百炼 Paraformer-v2 适配器尚未实现", {
    detail: "not implemented yet",
    kind: "asr-unknown"
  });
}
