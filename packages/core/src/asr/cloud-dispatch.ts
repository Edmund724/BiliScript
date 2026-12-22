import type { HttpStreamPort } from "../ports/http-stream.js";
import { transcribeBcut } from "./adapters/bcut-asr.js";
import { transcribe as transcribeOpenAi } from "./adapters/openai-transcriptions.js";
import { transcribe as transcribeDeepSeek } from "./adapters/deepseek-asr.js";
import {
  transcribeDashScopeParaformer,
  type DashScopeParaformerOptions
} from "./adapters/dashscope-paraformer.js";
import {
  transcribeTencentAsr,
  type TencentAsrRuntimeOptions
} from "./adapters/tencent-asr.js";
import { makeAsrTranscriptionError, type AsrTranscribeArgs, type TranscriptionResult } from "./protocol.js";

export interface CloudAsrDispatcherOptions {
  readonly http: HttpStreamPort;
  readonly dashScope?: Omit<DashScopeParaformerOptions, "http">;
  readonly tencent?: Omit<TencentAsrRuntimeOptions, "http">;
}

export function createCloudAsrTranscriber(
  options: CloudAsrDispatcherOptions
): (args: AsrTranscribeArgs) => Promise<TranscriptionResult> {
  return async (args: AsrTranscribeArgs): Promise<TranscriptionResult> => {
    switch (args.provider.type) {
      case "bcut-asr":
        return transcribeBcut(args, options.http);
      case "openai-transcriptions":
        return transcribeOpenAi({ ...args, http: options.http });
      case "deepseek-asr":
        return transcribeDeepSeek({ ...args, http: options.http });
      case "dashscope-paraformer":
        return transcribeDashScopeParaformer(args, {
          ...options.dashScope,
          http: options.http
        });
      case "tencent-asr":
        return transcribeTencentAsr(args, {
          ...options.tencent,
          http: options.http
        });
      case "builtin-offline":
        throw makeAsrTranscriptionError("离线语音模型不可在无头云端调度器中运行", {
          detail: "builtin-offline unsupported in cloud dispatcher",
          kind: "no-asr-config"
        });
      case "custom-streaming":
        throw makeAsrTranscriptionError("自定义流式端点仅支持直播字幕", {
          detail: "custom-streaming unsupported in batch dispatcher",
          kind: "no-asr-config"
        });
      default: {
        const _exhaustive: never = args.provider.type;
        return _exhaustive;
      }
    }
  };
}
